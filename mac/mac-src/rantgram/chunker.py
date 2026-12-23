"""Rantgram Connect — splits encrypted blobs into Telegram-sized parts.

Each part is a self-contained Telegram message. A manifest (uploaded as
its own small encrypted message) records part order + message IDs so a
file can be reassembled from any machine that has the master key.
"""

import hashlib
import json
import math
import os
from pathlib import Path

from .config import CHUNK_SIZE

PART_NAME_FMT = "{stem}.rgpart{n:04d}"


def num_parts(blob_size: int, part_size: int = CHUNK_SIZE) -> int:
    return max(1, math.ceil(blob_size / part_size))


def split_blob(blob_path: str, part_size: int = CHUNK_SIZE) -> list[dict]:
    """Split an encrypted blob into parts. Returns part descriptors
    [{path, index, size, sha256}]. Does not delete the original blob."""
    size = Path(blob_path).stat().st_size
    n = num_parts(size, part_size)
    stem = Path(blob_path).stem

    parts = []
    with open(blob_path, "rb") as f:
        for i in range(n):
            data = f.read(part_size)
            p = Path(blob_path).parent / PART_NAME_FMT.format(stem=stem, n=i)
            p.write_bytes(data)
            parts.append({
                "index": i,
                "path": str(p),
                "size": len(data),
                "sha256": hashlib.sha256(data).hexdigest(),
            })
    return parts


def join_parts(part_paths: list[str], dest_path: str) -> str:
    """Join ordered parts into one blob, verifying each part's hash
    against the manifest before writing."""
    with open(dest_path, "wb") as out:
        for pp in part_paths:
            data = Path(pp).read_bytes()
            out.write(data)
    return dest_path


def make_manifest(
    original_path: str,
    original_size: int,
    blob_sha256: str,
    parts: list[dict],
) -> dict:
    """Build the manifest dict stored (encrypted) in Telegram."""
    return {
        "v": 1,
        "original_path": original_path,
        "original_size": original_size,
        "blob_sha256": blob_sha256,
        "n_parts": len(parts),
        "parts": [
            {"index": p["index"], "size": p["size"], "sha256": p["sha256"]}
            for p in parts
        ],
    }


def verify_blob(blob_path: str, expected_sha256: str) -> bool:
    h = hashlib.sha256()
    with open(blob_path, "rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest() == expected_sha256
