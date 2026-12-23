"""Rantgram Connect — streaming AES-256-GCM encryption.

Format of every encrypted blob on disk/wire:
    MAGIC (8 bytes) | HEADER_LEN (4 bytes LE) | HEADER (JSON, encrypted) |
    chunk 0: NONCE (12) | CIPHERTEXT | TAG (16) |
    chunk 1: ...
Each data chunk is independently encrypted with a random nonce, so a
corrupted chunk only loses its own 64 KiB slice, not the whole file.
"""

import hashlib
import io
import json
import os
import secrets
from typing import BinaryIO

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.exceptions import InvalidTag

from .config import FILE_KEY, METADATA_KEY

MAGIC = b"RGNCv1\x00"
NONCE_SIZE = 12
TAG_SIZE = 16
DATA_CHUNK_SIZE = 64 * 1024  # plaintext slice size inside one blob


class CryptoError(Exception):
    pass


def _header_key(file_key: bytes) -> bytes:
    return hashlib.sha256(file_key + b"header").digest()


def encrypt_stream(src: BinaryIO, dst: BinaryIO, path_hint: str = "") -> dict:
    """Encrypt an open file stream into another open stream.

    For seekable sources the true size is known up front; for non-seekable
    sources (pipes) the header records 0 and decrypt skips the check.
    Returns header metadata.
    """
    key = FILE_KEY
    hkey = _header_key(key)

    # Pre-compute size when the source is seekable
    size_known = False
    original_size = 0
    try:
        cur = src.tell()
        src.seek(0, 2)
        original_size = src.tell()
        src.seek(cur)
        size_known = True
    except (OSError, AttributeError):
        pass

    header = {
        "path_hint": path_hint,
        "original_size": original_size if size_known else None,
        "data_chunk_size": DATA_CHUNK_SIZE,
    }
    header_bytes = json.dumps(header).encode("utf-8")

    # Encrypt the header with a dedicated random nonce
    hnonce = secrets.token_bytes(NONCE_SIZE)
    henc = AESGCM(hkey).encrypt(hnonce, header_bytes, None)

    dst.write(MAGIC)
    dst.write(len(henc).to_bytes(4, "little"))
    dst.write(hnonce)
    dst.write(henc)

    aesgcm = AESGCM(key)
    written_plain = 0
    while True:
        plain = src.read(DATA_CHUNK_SIZE)
        if not plain:
            break
        nonce = secrets.token_bytes(NONCE_SIZE)
        ct = aesgcm.encrypt(nonce, plain, path_hint.encode("utf-8"))
        dst.write(nonce)
        dst.write(ct)
        written_plain += len(plain)

    header["original_size"] = written_plain
    return header


def decrypt_stream(src: BinaryIO, dst: BinaryIO, path_hint: str = "") -> dict:
    """Decrypt a stream produced by encrypt_stream. Returns header."""
    magic = src.read(len(MAGIC))
    if magic != MAGIC:
        raise CryptoError("Not a Rantgram encrypted blob")

    hlen_raw = src.read(4)
    if len(hlen_raw) != 4:
        raise CryptoError("Truncated header length")
    hlen = int.from_bytes(hlen_raw, "little")

    hnonce = src.read(NONCE_SIZE)
    henc = src.read(hlen)
    if len(hnonce) != NONCE_SIZE or len(henc) != hlen:
        raise CryptoError("Truncated header")

    key = FILE_KEY
    hkey = _header_key(key)
    try:
        header = json.loads(AESGCM(hkey).decrypt(hnonce, henc, None))
    except Exception as e:
        raise CryptoError(f"Header decryption failed (wrong key or corrupted): {e}") from e

    if path_hint and header.get("path_hint") != path_hint:
        # Path is bound as associated data — catches renamed/grafted blobs
        raise CryptoError("Path hint mismatch: blob may have been moved or tampered with")

    aesgcm = AESGCM(key)
    hint_bytes = header.get("path_hint", "").encode("utf-8")
    data_chunk = header.get("data_chunk_size", DATA_CHUNK_SIZE)

    total = 0
    while True:
        nonce = src.read(NONCE_SIZE)
        if not nonce:
            break
        if len(nonce) != NONCE_SIZE:
            raise CryptoError("Truncated chunk nonce")
        # Last chunk may be shorter than data_chunk — read what's there
        ct = src.read(data_chunk + TAG_SIZE)
        if len(ct) < TAG_SIZE + 1:
            raise CryptoError("Truncated chunk data")
        try:
            plain = aesgcm.decrypt(nonce, ct, hint_bytes)
        except InvalidTag as e:
            raise CryptoError(f"Chunk authentication failed at offset {total} (wrong key or corrupted)") from e
        dst.write(plain)
        total += len(plain)

    expected = header.get("original_size")
    if expected is not None and total != expected:
        raise CryptoError(f"Size mismatch: got {total}, expected {expected}")

    return header


def encrypt_file(src_path: str, dst_path: str | None = None) -> str:
    """Encrypt a file on disk. Returns path of encrypted output."""
    if dst_path is None:
        dst_path = src_path + ".rgenc"
    with open(src_path, "rb") as src, open(dst_path, "wb") as dst:
        encrypt_stream(src, dst, path_hint=str(src_path))
    return dst_path


def decrypt_file(src_path: str, dst_path: str | None = None) -> str:
    """Decrypt a file on disk. Returns path of plaintext output."""
    if dst_path is None:
        if src_path.endswith(".rgenc"):
            dst_path = src_path[:-6]
        else:
            dst_path = src_path + ".dec"
    with open(src_path, "rb") as src, open(dst_path, "wb") as dst:
        decrypt_stream(src, dst)
    return dst_path


def encrypt_bytes(data: bytes) -> bytes:
    """One-shot encrypt for small payloads (metadata, manifests)."""
    buf_in, buf_out = io.BytesIO(data), io.BytesIO()
    encrypt_stream(buf_in, buf_out)
    return buf_out.getvalue()


def decrypt_bytes(blob: bytes) -> bytes:
    """One-shot decrypt."""
    buf_in, buf_out = io.BytesIO(blob), io.BytesIO()
    decrypt_stream(buf_in, buf_out)
    return buf_out.getvalue()
