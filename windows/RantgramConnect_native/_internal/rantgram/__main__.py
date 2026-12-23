"""Rantgram Connect — CLI.

    python -m rantgram login
    python -m rantgram put <local-file> [vpath]
    python -m rantgram get <vpath> [-o dest]
    python -m rantgram ls [prefix]
    python -m rantgram rm <vpath>
    python -m rantgram mount [-m point]
    python -m rantgram unmount [-m point]
    python -m rantgram resync
    python -m rantgram status
"""

import argparse
import logging
import sys
from pathlib import Path

from .config import LOG_LEVEL
from . import fs as vfs, mount as mountmod, telegram
from .crypto import CryptoError


def _setup_logging():
    logging.basicConfig(
        level=getattr(logging, LOG_LEVEL, logging.INFO),
        format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
    )


def cmd_login(args):
    telegram.interactive_login()
    print("Logged in. Session saved.")


def cmd_put(args):
    result = vfs.put_file(args.file, args.vpath)
    print(f"Uploaded {result['vpath']}  "
          f"({result['size']:,} bytes in {result['parts']} part(s), "
          f"manifest msg {result['manifest_msg']})")


def cmd_get(args):
    out = args.output or Path(args.vpath).name
    path = vfs.get_file(args.vpath, str(out))
    print(f"Downloaded {args.vpath} → {path}")


def cmd_ls(args):
    tree = vfs.ls(args.prefix or "/")
    if not tree["dirs"] and not tree["files"]:
        print("(empty)")
        return
    for d in tree["dirs"]:
        print(f"  d {d}")
    for f in tree["files"]:
        print(f"  - {f['vpath']}  {f['size']:>12,} bytes")


def cmd_rm(args):
    n = vfs.delete_file(args.vpath, delete_messages=not args.keep_messages)
    print(f"Deleted {args.vpath} ({n} Telegram message(s) removed)")


def cmd_mount(args):
    print(f"Mounting at {args.mount_point or '(default)'} — Ctrl+C to stop")
    try:
        mountmod.mount(args.mount_point, foreground=not args.background)
    except KeyboardInterrupt:
        pass


def cmd_unmount(args):
    ok = mountmod.unmount(args.mount_point)
    print("Unmounted" if ok else "Unmount failed (is it mounted?)")


def cmd_resync(args):
    n = vfs.full_resync()
    print(f"Resync complete: {n} file(s) recovered from Saved Messages manifests")


def cmd_status(args):
    ok = telegram.is_authorized()
    print(f"Telegram authorized: {ok}")
    if ok:
        tree = vfs.ls("/")
        print(f"Tracked files:   {len(tree['files'])}")
        print(f"Tracked dirs:    {len(tree['dirs'])}")


def main(argv=None):
    _setup_logging()
    p = argparse.ArgumentParser(prog="rantgram", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("login", help="Interactive Telegram login").set_defaults(fn=cmd_login)

    p_put = sub.add_parser("put", help="Encrypt + upload a file")
    p_put.add_argument("file")
    p_put.add_argument("vpath", nargs="?")
    p_put.set_defaults(fn=cmd_put)

    p_get = sub.add_parser("get", help="Download + decrypt a file")
    p_get.add_argument("vpath")
    p_get.add_argument("-o", "--output")
    p_get.set_defaults(fn=cmd_get)

    p_ls = sub.add_parser("ls", help="List virtual files")
    p_ls.add_argument("prefix", nargs="?", default="/")
    p_ls.set_defaults(fn=cmd_ls)

    p_rm = sub.add_parser("rm", help="Delete a file (also deletes Telegram messages)")
    p_rm.add_argument("vpath")
    p_rm.add_argument("--keep-messages", action="store_true",
                      help="Only remove from local index, keep Telegram messages")
    p_rm.set_defaults(fn=cmd_rm)

    p_mount = sub.add_parser("mount", help="Mount as native drive")
    p_mount.add_argument("-m", "--mount-point")
    p_mount.add_argument("-b", "--background", action="store_true")
    p_mount.set_defaults(fn=cmd_mount)

    p_unmount = sub.add_parser("unmount", help="Unmount drive")
    p_unmount.add_argument("-m", "--mount-point")
    p_unmount.set_defaults(fn=cmd_unmount)

    sub.add_parser("resync", help="Rebuild index from Saved Messages").set_defaults(fn=cmd_resync)
    sub.add_parser("status", help="Show auth + index status").set_defaults(fn=cmd_status)

    args = p.parse_args(argv)
    try:
        args.fn(args)
    except CryptoError as e:
        print(f"Crypto error: {e}", file=sys.stderr)
        sys.exit(2)
    except FileNotFoundError as e:
        print(f"Not found: {e}", file=sys.stderr)
        sys.exit(3)
    except Exception as e:
        print(f"Error: {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
