"""Rantgram Connect — configuration & key derivation."""

import os
import hashlib
from pathlib import Path

from dotenv import load_dotenv

# ── Resolve paths ────────────────────────────────────────────
BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(exist_ok=True)
DB_PATH = DATA_DIR / "rantgram.db"
SESSION_PATH = DATA_DIR / "rantgram_session"

load_dotenv(BASE_DIR / ".env")

# ── Master key ───────────────────────────────────────────────
# Priority: env var > on-disk secret file (auto-generated).
# 32 bytes → AES-256 key. This single secret derives everything,
# so losing it means losing every stored file.
_RAW = os.getenv("RANTGRAM_MASTER_KEY", "").strip()
if _RAW:
    MASTER_KEY = hashlib.sha256(_RAW.encode("utf-8")).digest()
else:
    _SECRET_PATH = DATA_DIR / ".master_key"
    if not _SECRET_PATH.exists():
        _SECRET_PATH.write_bytes(os.urandom(32))
    MASTER_KEY = _SECRET_PATH.read_bytes()

# Domain-separated derived keys
_SALT = b"rantgram-connect-v1"
FILE_KEY = hashlib.sha256(MASTER_KEY + b"file" + _SALT).digest()
METADATA_KEY = hashlib.sha256(MASTER_KEY + b"meta" + _SALT).digest()

# ── Telegram ─────────────────────────────────────────────────
TG_API_ID = int(os.getenv("TG_API_ID", "0"))
TG_API_HASH = os.getenv("TG_API_HASH", "")

# "me" in Telethon resolves to Saved Messages
SAVED_MESSAGES = "me"

# Optional bot (auto-signal uploads/downloads). From @BotFather.
BOT_TOKEN = os.getenv("BOT_TOKEN", "").strip()
BOT_PEER_ID = os.getenv("BOT_PEER_ID", "").strip() or "me"

# ── Chunking ─────────────────────────────────────────────────
# Telegram free tier rejects single uploads > 2 GiB (Premium: 4 GiB)
CHUNK_SIZE = int(os.getenv("CHUNK_SIZE", str(2 * 1024 * 1024 * 1024)))

# ── Mount points ─────────────────────────────────────────────
DEFAULT_MOUNT_POINTS = {
    "Windows": "R:",           # drive letter (avoid Z:, often taken)
    "Linux": "/mnt/rantgram",
    "Darwin": str(Path.home() / "rantgram"),
}


def default_mount_point() -> str:
    import platform
    return os.getenv(
        "RANTGRAM_MOUNT",
        DEFAULT_MOUNT_POINTS.get(platform.system(), "rantgram-drive"),
    )

# ── Logging ──────────────────────────────────────────────────
LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
