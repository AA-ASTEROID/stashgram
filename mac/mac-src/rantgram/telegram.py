"""Rantgram Connect — Telethon client wrapper.

Two clients:
  - user client  → Saved Messages ("me"): all encrypted blobs live here
  - bot client   → optional; signals upload/download events when BOT_TOKEN is set
"""

import asyncio
import io
import json
import logging
import tempfile
from pathlib import Path

from telethon import TelegramClient

from .config import TG_API_ID, TG_API_HASH, SAVED_MESSAGES, SESSION_PATH, BOT_TOKEN, BOT_PEER_ID
from .crypto import encrypt_bytes, decrypt_bytes

logger = logging.getLogger("rantgram.telegram")

_user_client: TelegramClient | None = None
_bot_client: TelegramClient | None = None


class TelegramError(Exception):
    pass


# ── User client ───────────────────────────────────────────────
def get_client() -> TelegramClient:
    """Get/connect the user-mode Telethon client (Saved Messages)."""
    global _user_client
    if _user_client is None:
        if not TG_API_ID or not TG_API_HASH:
            raise TelegramError(
                "TG_API_ID / TG_API_HASH not set. Fill .env with values from my.telegram.org."
            )
        _user_client = TelegramClient(
            str(SESSION_PATH), TG_API_ID, TG_API_HASH, retry_delay=2, timeout=30
        )
        _user_client.connect()
    return _user_client


def is_authorized() -> bool:
    try:
        return get_client().is_user_authorized()
    except TelegramError:
        return False


def interactive_login() -> None:
    """Run the phone + code login flow. Blocks until authorized."""
    if not TG_API_ID or not TG_API_HASH:
        raise TelegramError("Set TG_API_ID and TG_API_HASH in .env first.")
    client = TelegramClient(str(SESSION_PATH), TG_API_ID, TG_API_HASH)
    client.start()
    logger.info("Login OK — session saved")
    client.disconnect()
    global _user_client
    _user_client = None


# ── Bot client (optional, for signals) ────────────────────────
def get_bot_client() -> TelegramClient:
    global _bot_client
    if _bot_client is None:
        if not BOT_TOKEN:
            raise TelegramError("BOT_TOKEN not set in .env — bot signals disabled.")
        _bot_client = TelegramClient(
            str(SESSION_PATH) + "_bot", TG_API_ID, TG_API_HASH
        )
        _bot_client.connect()
        try:
            _bot_client.sign_in(bot_token=BOT_TOKEN)
        except Exception:
            pass  # already authorized
        me = _bot_client.get_me()
        logger.info("Bot authorized: @%s", getattr(me, "username", "?"))
    return _bot_client


def bot_enabled() -> bool:
    return bool(BOT_TOKEN)


# ── Blob upload / download (user mode, Saved Messages) ────────
def upload_blob(data: bytes, filename: str, caption: str = "") -> int:
    """Upload raw bytes as a file message in Saved Messages. Returns msg id."""
    client = get_client()
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    async def _do() -> int:
        with tempfile.TemporaryDirectory(prefix="rg-upload-") as td:
            tmp = Path(td) / filename
            tmp.write_bytes(data)
            msg = await client.send_file(
                SAVED_MESSAGES, str(tmp), caption=caption, force_document=True
            )
            return msg.id

    try:
        return loop.run_until_complete(_do())
    finally:
        loop.close()


def download_blob(msg_id: int) -> bytes:
    """Download a file message from Saved Messages, return raw bytes."""
    client = get_client()
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    async def _do() -> bytes:
        msg = await client.get_messages(SAVED_MESSAGES, ids=msg_id)
        if msg is None or msg.document is None:
            raise TelegramError(f"Message {msg_id} has no file")
        buf = io.BytesIO()
        await client.download_media(msg, file=buf)
        return buf.getvalue()

    try:
        return loop.run_until_complete(_do())
    finally:
        loop.close()


def delete_messages(msg_ids: list[int]) -> int:
    """Delete messages from Saved Messages. Returns count deleted."""
    client = get_client()
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    async def _do() -> int:
        return await client.delete_messages(SAVED_MESSAGES, msg_ids)

    try:
        return loop.run_until_complete(_do())
    finally:
        loop.close()


# ── Manifest helpers ──────────────────────────────────────────
def upload_manifest(manifest: dict) -> int:
    payload = encrypt_bytes(json.dumps(manifest).encode("utf-8"))
    return upload_blob(payload, filename="manifest.rgmeta", caption="rantgram:manifest")


def download_manifest(msg_id: int) -> dict:
    blob = download_blob(msg_id)
    return json.loads(decrypt_bytes(blob).decode("utf-8"))


# ── Scan Saved Messages (index rebuild) ───────────────────────
def scan_manifests() -> list[dict]:
    client = get_client()
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)

    async def _do() -> list[dict]:
        found = []
        async for msg in client.iter_messages(SAVED_MESSAGES):
            if msg.document is None:
                continue
            name = (msg.file.name or "") if msg.file else ""
            if name == "manifest.rgmeta":
                buf = io.BytesIO()
                await client.download_media(msg, file=buf)
                try:
                    found.append(json.loads(decrypt_bytes(buf.getvalue()).decode("utf-8")))
                except Exception:
                    logger.warning("Skipping unreadable manifest at msg %s", msg.id)
        return found

    try:
        return loop.run_until_complete(_do())
    finally:
        loop.close()


# ── Bot signals (fire-and-forget, never break the main flow) ──
def signal_upload(vpath: str, part_index: int, msg_id: int, total_parts: int = 0) -> None:
    """Notify the bot that a part was uploaded. Silently no-ops when BOT_TOKEN unset."""
    if not bot_enabled():
        return
    try:
        client = get_bot_client()
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        text = (
            "📤 Rantgram upload\n"
            f"vpath: {vpath}\n"
            f"part: {part_index}/{max(total_parts - 1, 0)}\n"
            f"msg_id: {msg_id}"
        )
        loop.run_until_complete(client.send_message(BOT_PEER_ID, text))
        loop.close()
    except Exception as e:
        logger.warning("Bot signal failed (ignored): %s", e)


def signal_download(vpath: str, part_index: int, msg_id: int) -> None:
    if not bot_enabled():
        return
    try:
        client = get_bot_client()
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        text = (
            "📥 Rantgram download\n"
            f"vpath: {vpath}\n"
            f"part: {part_index}\n"
            f"msg_id: {msg_id}"
        )
        loop.run_until_complete(client.send_message(BOT_PEER_ID, text))
        loop.close()
    except Exception as e:
        logger.warning("Bot signal failed (ignored): %s", e)


def disconnect() -> None:
    global _user_client, _bot_client
    if _user_client is not None:
        _user_client.disconnect()
        _user_client = None
    if _bot_client is not None:
        _bot_client.disconnect()
        _bot_client = None
