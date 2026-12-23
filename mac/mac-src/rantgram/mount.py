"""Rantgram Connect — native filesystem mounts.

Windows  : WinFsp (needs winfsp installed + pip install winfsp)
Linux    : FUSE3 via fusepy (needs libfuse)
macOS    : FUSE-T or macFUSE via fusepy

The mount exposes the metadata DB as a read/write drive. Reads pull
+ decrypt from Telegram on demand (with a local disk cache); writes
stage to a local spool then upload in the background.
"""

import errno
import logging
import os
import platform
import stat as stat_module
import threading
import time
from pathlib import Path

from . import fs as vfs

logger = logging.getLogger("rantgram.mount")

CACHE_DIR = Path(__file__).resolve().parent.parent / "data" / "cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)


# ── Shared VFS logic (works under both FUSE and WinFsp) ───────
class RantgramVfs:
    """Path→content layer. Cache-backed, Telegram-backed."""

    def __init__(self):
        self._cache_lock = threading.Lock()

    def _local_cache_path(self, vpath: str) -> Path:
        # /docs/a.pdf → data/cache/docs/a.pdf
        rel = vpath.strip("/").replace("\\", "_")
        return CACHE_DIR / rel

    def listdir(self, vpath: str) -> list[str]:
        tree = vfs.ls(vpath)
        names = [Path(d).name for d in tree["dirs"]]
        names += [f["name"] for f in tree["files"]]
        return sorted(set(names))

    def is_dir(self, vpath: str) -> bool:
        if vpath == "/":
            return True
        return vpath in vfs.list_dirs()

    def is_file(self, vpath: str) -> bool:
        return vfs.get_file(vpath) is not None

    def getattr(self, vpath: str) -> dict:
        now = time.time()
        if self.is_dir(vpath):
            return dict(
                st_mode=(stat_module.S_IFDIR | 0o755),
                st_size=4096, st_atime=now, st_mtime=now, st_ctime=now,
            )
        f = vfs.get_file(vpath)
        if f:
            return dict(
                st_mode=(stat_module.S_IFREG | 0o644),
                st_size=f["size"],
                st_atime=now,
                st_mtime=now,
                st_ctime=now,
            )
        raise FileNotFoundError(errno.ENOENT, vpath)

    def read(self, vpath: str, offset: int, size: int) -> bytes:
        """Read a slice. Simple strategy: cache whole decrypted file
        locally on first read, then serve slices from disk."""
        vp = "/" + vpath.strip("/")
        cache = self._local_cache_path(vp)
        with self._cache_lock:
            if not cache.exists():
                f = vfs.get_file(vp)
                if f is None:
                    raise FileNotFoundError(errno.ENOENT, vp)
                cache.parent.mkdir(parents=True, exist_ok=True)
                vfs.get_file(vp, str(cache))
        with open(cache, "rb") as f:
            f.seek(offset)
            return f.read(size)

    def write(self, vpath: str, data: bytes, offset: int = -1) -> int:
        """Buffered write strategy: accumulate in a spool file, then a
        flush() uploads the whole file (full-file semantics — Telegram
        blobs are immutable)."""
        vp = "/" + vpath.strip("/")
        cache = self._local_cache_path(vp)
        cache.parent.mkdir(parents=True, exist_ok=True)
        mode = "r+b" if cache.exists() and offset >= 0 else "wb"
        with open(cache, mode) as f:
            if offset >= 0:
                f.seek(offset)
            f.write(data)
        return len(data)

    def flush(self, vpath: str) -> None:
        """Upload the locally-cached file to Telegram."""
        vp = "/" + vpath.strip("/")
        cache = self._local_cache_path(vp)
        if cache.exists():
            vfs.put_file(str(cache), vp)

    def unlink(self, vpath: str) -> None:
        vfs.delete_file("/" + vpath.strip("/"))
        cache = self._local_cache_path(vpath)
        if cache.exists():
            cache.unlink()

    def mkdir(self, vpath: str) -> None:
        from . import metadata
        metadata.mkdir("/" + vpath.strip("/"))


# ── FUSE backend (Linux / macOS) ──────────────────────────────
def _mount_fuse(mount_point: str, foreground: bool = False) -> None:
    from fuse import FUSE, Operations

    class RantgramFuse(Operations):
        def __init__(self, vfs: RantgramVfs):
            self.vfs = vfs

        def readdir(self, path, fh):
            yield "."
            yield ".."
            yield from self.vfs.listdir(path)

        def getattr(self, path, fh=None):
            return self.vfs.getattr(path)

        def read(self, path, size, offset, fh):
            return self.vfs.read(path, offset, size)

        def write(self, path, data, offset, fh):
            self.vfs.write(path, data, offset)
            return len(data)

        def release(self, path, fh):
            # On close, push to Telegram
            try:
                self.vfs.flush(path)
            except Exception as e:
                logger.error("flush failed for %s: %s", path, e)

        def create(self, path, mode):
            self.vfs.write(path, b"")
            return 0

        def mknod(self, path, mode, dev):
            self.vfs.write(path, b"")
            return 0

        def mkdir(self, path, mode):
            self.vfs.mkdir(path)
            return 0

        def unlink(self, path):
            self.vfs.unlink(path)
            return 0

        def rmdir(self, path):
            self.vfs.unlink(path)
            return 0

        def open(self, path, flags):
            return 0

        def truncate(self, path, length, fh=None):
            data = self.vfs.read(path, 0, length) if self.vfs.is_file(path) else b""
            self.vfs.write(path, data[:length])
            return 0

    FUSE(RantgramFuse(RantgramVfs()), mount_point, foreground=foreground, allow_other=True)


# ── WinFsp backend (Windows) ──────────────────────────────────
def _mount_winfsp(mount_point: str) -> None:
    try:
        from winfsp import fuse as wfuse  # winfsp ships a FUSE-compat API
    except ImportError as e:
        raise RuntimeError(
            "Windows mounting needs WinFsp (https://winfsp.dev/rel) "
            "and 'pip install winfsp'"
        ) from e

    vfs = RantgramVfs()

    def getattr_(path, fh=None):
        return vfs.getattr(path)

    def readdir(path, fh):
        yield "."
        yield ".."
        yield from vfs.listdir(path)

    ops = {
        "getattr": getattr_,
        "readdir": readdir,
        "read": lambda path, size, offset, fh: vfs.read(path, offset, size),
        "write": lambda path, data, offset, fh: vfs.write(path, data, offset),
        "create": lambda path, mode, fh=0: (vfs.write(path, b""), 0)[1],
        "mkdir": lambda path, mode: vfs.mkdir(path),
        "unlink": lambda path: vfs.unlink(path),
        "open": lambda path, flags: 0,
    }

    wfuse.main(
        mountpoint=mount_point,
        ops=ops,
        foreground=True,
    )


# ── Public API ────────────────────────────────────────────────
def mount(mount_point: str | None = None, foreground: bool = False) -> None:
    mp = mount_point or _default_mount()
    system = platform.system()
    logger.info("Mounting rantgram at %s (%s)", mp, system)

    if system == "Windows":
        _mount_winfsp(mp)
    else:
        Path(mp).mkdir(parents=True, exist_ok=True)
        _mount_fuse(mp, foreground=foreground)


def unmount(mount_point: str | None = None) -> bool:
    import subprocess
    mp = mount_point or _default_mount()
    system = platform.system()
    try:
        if system == "Windows":
            subprocess.run(["winfsp-x86", "-u", mp], capture_output=True)
            subprocess.run(["net", "use", mp, "/delete"], capture_output=True)
        elif system == "Darwin":
            subprocess.run(["diskutil", "unmount", mp], capture_output=True)
        else:
            subprocess.run(["fusermount3", "-u", mp], capture_output=True)
            subprocess.run(["fusermount", "-u", mp], capture_output=True)
        return True
    except FileNotFoundError:
        return False


def _default_mount() -> str:
    from .config import default_mount_point
    return default_mount_point()
