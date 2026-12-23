"""Rantgram Connect — SQLite metadata store.

Stores only *what* is stored (virtual paths, part lists, message IDs) —
never plaintext content. The DB itself can be rebuilt by scanning
Saved Messages manifests if lost.
"""

import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from .config import DB_PATH

_lock = threading.Lock()


def _conn() -> sqlite3.Connection:
    c = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA foreign_keys=ON")
    return c


def init_schema() -> None:
    with _lock, _conn() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS files (
                vpath        TEXT PRIMARY KEY,      -- virtual path, e.g. /docs/a.pdf
                name         TEXT NOT NULL,
                size         INTEGER NOT NULL,
                blob_sha256  TEXT NOT NULL,
                manifest_msg INTEGER,               -- Telegram msg id of encrypted manifest
                created_at   TEXT NOT NULL,
                updated_at   TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS parts (
                vpath      TEXT NOT NULL REFERENCES files(vpath) ON DELETE CASCADE,
                part_index INTEGER NOT NULL,
                size       INTEGER NOT NULL,
                sha256     TEXT NOT NULL,
                msg_id     INTEGER,               -- filled after upload
                uploaded   INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (vpath, part_index)
            );

            CREATE TABLE IF NOT EXISTS dirs (
                vpath      TEXT PRIMARY KEY,      -- always starts with /
                created_at TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_parts_uploaded ON parts(vpath, uploaded);
            """
        )


init_schema()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ── Files ────────────────────────────────────────────────────
def register_file(vpath: str, name: str, size: int, blob_sha256: str, parts: list[dict]) -> None:
    now = _now()
    with _lock, _conn() as c:
        c.execute(
            """INSERT INTO files (vpath, name, size, blob_sha256, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(vpath) DO UPDATE SET
                 size=excluded.size, blob_sha256=excluded.blob_sha256, updated_at=excluded.updated_at""",
            (vpath, name, size, blob_sha256, now, now),
        )
        c.execute("DELETE FROM parts WHERE vpath = ?", (vpath,))
        c.executemany(
            """INSERT INTO parts (vpath, part_index, size, sha256, uploaded)
               VALUES (?, ?, ?, ?, 0)""",
            [(vpath, p["index"], p["size"], p["sha256"]) for p in parts],
        )


def set_manifest_msg(vpath: str, msg_id: int) -> None:
    with _lock, _conn() as c:
        c.execute("UPDATE files SET manifest_msg = ? WHERE vpath = ?", (msg_id, vpath))


def set_part_msg(vpath: str, part_index: int, msg_id: int) -> None:
    with _lock, _conn() as c:
        c.execute(
            "UPDATE parts SET msg_id = ?, uploaded = 1 WHERE vpath = ? AND part_index = ?",
            (msg_id, vpath, part_index),
        )


def get_file(vpath: str) -> dict | None:
    with _lock, _conn() as c:
        row = c.execute("SELECT vpath, name, size, blob_sha256, manifest_msg, created_at, updated_at FROM files WHERE vpath = ?", (vpath,)).fetchone()
    if not row:
        return None
    return dict(zip(["vpath", "name", "size", "blob_sha256", "manifest_msg", "created_at", "updated_at"], row))


def get_parts(vpath: str) -> list[dict]:
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT part_index, size, sha256, msg_id, uploaded FROM parts WHERE vpath = ? ORDER BY part_index",
            (vpath,),
        ).fetchall()
    return [dict(zip(["index", "size", "sha256", "msg_id", "uploaded"], r)) for r in rows]


def delete_file(vpath: str) -> None:
    with _lock, _conn() as c:
        c.execute("DELETE FROM parts WHERE vpath = ?", (vpath,))
        c.execute("DELETE FROM files WHERE vpath = ?", (vpath,))


def list_files(prefix: str = "/") -> list[dict]:
    with _lock, _conn() as c:
        rows = c.execute(
            "SELECT vpath, name, size, created_at FROM files WHERE vpath LIKE ? ORDER BY vpath",
            (prefix + "%",),
        ).fetchall()
    return [dict(zip(["vpath", "name", "size", "created_at"], r)) for r in rows]


# ── Dirs ─────────────────────────────────────────────────────
def mkdir(vpath: str) -> None:
    if not vpath.startswith("/"):
        vpath = "/" + vpath
    with _lock, _conn() as c:
        c.execute(
            "INSERT OR IGNORE INTO dirs (vpath, created_at) VALUES (?, ?)", (vpath, _now())
        )


def list_dirs(prefix: str = "/") -> list[str]:
    with _lock, _conn() as c:
        rows = c.execute("SELECT vpath FROM dirs WHERE vpath LIKE ? ORDER BY vpath", (prefix + "%",)).fetchall()
    return [r[0] for r in rows]


def rmdir(vpath: str) -> None:
    with _lock, _conn() as c:
        c.execute("DELETE FROM dirs WHERE vpath = ?", (vpath,))


# ── Backup / restore ─────────────────────────────────────────
def export_db(backup_path: str) -> None:
    import shutil
    shutil.copy2(DB_PATH, backup_path)


def import_db(backup_path: str) -> None:
    import shutil
    shutil.copy2(backup_path, DB_PATH)
    init_schema()
