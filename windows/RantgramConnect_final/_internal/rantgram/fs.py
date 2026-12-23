"""Rantgram Connect — high-level file operations (encrypt → chunk → upload).

This is the engine the CLI and the FUSE/WinFsp mount both call into.
"""

import hashlib
import io
import json
import logging
import tempfile
from pathlib import Path

from . import crypto, chunker, metadata, telegram
from .config import CHUNK_SIZE

logger = logging.getLogger("rantgram.fs")


def _norm_vpath(path: str) -> str:
    """Normalize to a virtual path: leading /, no trailing / (except root)."""
    p = "/" + path.strip("/\\")
    return p if p != "/" else "/"


# ── Upload flow ───────────────────────────────────────────────
def put_file(local_path: str, vpath: str | None = None) -> dict:
    """Encrypt, chunk, upload a local file to Saved Messages.

    1. Read local file → encrypt to a temp blob (streamed, 64 KiB slices)
    2. Hash blob, split into ≤CHUNK_SIZE parts
    3. Upload each part as its own message, record msg ids
    4. Encrypt + upload manifest, link in metadata DB
    """
    src = Path(local_path)
    if not src.is_file():
        raise FileNotFoundError(local_path)

    vp = _norm_vpath(vpath or src.name)
    metadata.init_schema()

    with tempfile.TemporaryDirectory(prefix="rg-put-") as td:
        blob_path = str(Path(td) / "blob.enc")
        with open(src, "rb") as fin, open(blob_path, "wb") as fout:
            crypto.encrypt_stream(fin, fout, path_hint=vp)

        h = hashlib.sha256()
        with open(blob_path, "rb") as f:
            for block in iter(lambda: f.read(1024 * 1024), b""):
                h.update(block)
        blob_sha = h.hexdigest()

        blob_size = Path(blob_path).stat().st_size
        parts = chunker.split_blob(blob_path)
        logger.info("put_file: %s → blob %d bytes → %d parts", vp, blob_size, len(parts))

        # Upload parts
        for part in parts:
            data = Path(part["path"]).read_bytes()
            msg_id = telegram.upload_blob(
                data,
                filename=f"{Path(vp).stem}.rgpart{part['index']:04d}",
                caption=f"rantgram:part:{vp}:{part['index']}",
            )
            part["msg_id"] = msg_id
            logger.info("  part %d → msg %d", part["index"], msg_id)
            telegram.signal_upload(vp, part["index"], msg_id, len(parts))

        # Upload manifest
        manifest = chunker.make_manifest(vp, src.stat().st_size, blob_sha, parts)
        manifest["msg_ids"] = [p["msg_id"] for p in parts]
        manifest_msg = telegram.upload_manifest(manifest)

        # Record locally
        metadata.register_file(vp, Path(vp).name, src.stat().st_size, blob_sha, parts)
        for p in parts:
            metadata.set_part_msg(vp, p["index"], p["msg_id"])
        metadata.set_manifest_msg(vp, manifest_msg)

    return {
        "vpath": vp,
        "size": src.stat().st_size,
        "parts": len(parts),
        "manifest_msg": manifest_msg,
    }


# ── Download flow ─────────────────────────────────────────────
def get_file(vpath: str, dest_path: str) -> str:
    """Fetch manifest + parts from Telegram, verify hashes, reassemble,
    decrypt to dest_path. Falls back to manifest in Telegram if local
    metadata is missing."""
    vp = _norm_vpath(vpath)

    meta = metadata.get_file(vp)
    parts = metadata.get_parts(vp)

    if meta is None or not parts or not all(p["uploaded"] for p in parts):
        # Rebuild from the Telegram manifest
        if meta is None or meta.get("manifest_msg") is None:
            raise FileNotFoundError(f"No manifest known for {vp}")
        manifest = telegram.download_manifest(meta["manifest_msg"])
        meta = {
            "vpath": vp,
            "name": Path(manifest["original_path"]).name,
            "size": manifest["original_size"],
            "blob_sha256": manifest["blob_sha256"],
            "manifest_msg": meta["manifest_msg"],
        }
        parts = [
            {"index": i, "size": m["size"], "sha256": m["sha256"], "msg_id": mid, "uploaded": 1}
            for i, (m, mid) in enumerate(zip(manifest["parts"], manifest["msg_ids"]))
        ]

    with tempfile.TemporaryDirectory(prefix="rg-get-") as td:
        # Download each part, verify sha256
        part_paths = []
        for p in sorted(parts, key=lambda x: x["index"]):
            data = telegram.download_blob(p["msg_id"])
            got = hashlib.sha256(data).hexdigest()
            if got != p["sha256"]:
                raise crypto.CryptoError(
                    f"Part {p['index']} hash mismatch (expected {p['sha256']}, got {got})"
                )
            pp = Path(td) / f"part{p['index']:04d}"
            pp.write_bytes(data)
            part_paths.append(str(pp))
            telegram.signal_download(vp, p["index"], p["msg_id"])

        # Reassemble blob
        blob_path = str(Path(td) / "blob.enc")
        chunker.join_parts(part_paths, blob_path)

        if not chunker.verify_blob(blob_path, meta["blob_sha256"]):
            raise crypto.CryptoError("Reassembled blob hash mismatch")

        # Decrypt
        dest = Path(dest_path)
        dest.parent.mkdir(parents=True, exist_ok=True)
        crypto.decrypt_file(blob_path, str(dest))

    logger.info("get_file: %s → %s", vp, dest_path)
    return str(dest_path)


# ── Delete flow ───────────────────────────────────────────────
def delete_file(vpath: str, delete_messages: bool = True) -> int:
    """Remove a file from metadata and (optionally) delete its Telegram
    messages. Returns number of messages deleted."""
    vp = _norm_vpath(vpath)
    meta = metadata.get_file(vp)
    parts = metadata.get_parts(vp)

    msg_ids = [p["msg_id"] for p in parts if p["msg_id"]]
    if meta and meta.get("manifest_msg"):
        msg_ids.append(meta["manifest_msg"])

    deleted = 0
    if delete_messages and msg_ids:
        deleted = telegram.delete_messages(msg_ids)

    metadata.delete_file(vp)
    return deleted


# ── Listing ───────────────────────────────────────────────────
def ls(prefix: str = "/") -> dict:
    vp = _norm_vpath(prefix)
    files = metadata.list_files(vp)
    dirs = metadata.list_dirs(vp)
    return {"files": files, "dirs": dirs}


def full_resync() -> int:
    """Rebuild local metadata by scanning Saved Messages manifests.
    Returns number of files recovered. Message IDs of parts are
    matched by caption (rantgram:part:<vpath>:<index>)."""
    manifests = telegram.scan_manifests()
    count = 0
    for m in manifests:
        metadata.register_file(
            _norm_vpath(m["original_path"]),
            Path(m["original_path"]).name,
            m["original_size"],
            m["blob_sha256"],
            [{"index": p["index"], "size": p["size"], "sha256": p["sha256"]} for p in m["parts"]],
        )
        count += 1
    return count
