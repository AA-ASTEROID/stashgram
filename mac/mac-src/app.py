"""Rantgram Connect — Flask web UI.

All 5 operations handled purely through the browser — no terminal commands
required. Buttons trigger server-side actions via POST requests.

Routes:
  /           — home page with file table
  /login      — Telegram phone code login
  /put        — encrypt + upload file to Telegram Saved Messages
  /get        — download + decrypt file from Telegram
  /rm         — delete file from index + optional Telegram messages
  /ls         — JSON API for file table (used by JS)
  /resync     — rebuild local metadata from Telegram manifests
  /mount      — mount native filesystem (WinFsp/FUSE) via background thread
  /unmount    — unmount native filesystem
"""

import os
import json
import logging
import threading
import tempfile
from pathlib import Path
from flask import (
    Flask,
    render_template,
    request,
    redirect,
    url_for,
    flash,
    jsonify,
    abort,
)
from dotenv import load_dotenv

from rantgram.config import LOG_LEVEL
from rantgram.metadata import (
    init_schema as _init_schema,
    register_file as _reg_file,
    get_file as _get_file,
    get_parts as _get_parts,
    delete_file as _del_file,
    list_files as _list_files,
    set_manifest_msg as _set_manifest_msg,
    set_part_msg as _set_part_msg,
    export_db as _export_db,
    import_db as _import_db,
)
from rantgram.crypto import encrypt_file as _enc_file, decrypt_file as _dec_file
from rantgram.chunker import split_blob as _split_blob, make_manifest as _make_manifest, verify_blob as _verify_blob
from rantgram.telegram import (
    is_authorized,
    interactive_login,
    signal_upload,
)
from rantgram.fs import put_file as _put_file, get_file as _get_file_fs, delete_file as _del_fs, ls as _ls, full_resync as _resync
from rantgram.mount import mount as _mount, unmount as _unmount

load_dotenv()

app = Flask(__name__)
app.secret_key = os.getenv("RANTGRAM_SECRET_KEY", "dev-secret-change-me")
log = logging.getLogger("rantgram.flask")

# ── Ensure DB schema ──────────────────────────────────────────
_init_schema()

# ── Helpers ───────────────────────────────────────────────────
def _vpath(norm: str) -> str:
    p = "/" + norm.strip("/\\")
    return p if p != "/" else "/"


# ── Routes ─────────────────────────────────────────────────────
@app.route("/", methods=["GET"])
def index():
    tree = _ls("/")
    return render_template(
        "index.html",
        files=tree["files"],
        dirs=tree["dirs"],
        logged_in=is_authorized(),
        bot_token_set=bool(os.getenv("BOT_TOKEN", "")),
    )


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        interactive_login()
        flash("Login initiated — check your Telegram for the code.", "success")
        return redirect(url_for("index"))
    return render_template("login.html")


@app.route("/put", methods=["POST"])
def api_put():
    local = request.files.get("file")
    vpath = request.form.get("vpath", "")
    auto_signal = request.form.get("auto_signal") == "1"

    if not local or local.filename == "":
        flash("No file selected.", "error")
        return redirect(url_for("index"))

    # Save temp file
    import uuid
    suff = Path(local.filename).suffix.replace(".", "")
    tmp_path = f"/tmp/rantgram_upload_{uuid.uuid4()}{suff or ''}"
    local.save(tmp_path)

    try:
        result = _put_file(tmp_path, vpath or None)

        # Optional: signal each part upload to the bot
        if auto_signal and os.getenv("BOT_TOKEN"):
            # Reconstruct manifest from result + DB
            manifest_msg = None
            # Read parts from DB to signal each one
            parts = _get_parts(result["vpath"])
            for p in parts:
                if p.get("msg_id"):
                    signal_upload(result["vpath"], p["index"], p["msg_id"])
            flash(
                f"Uploaded {result['vpath']} ({result['size']:,} bytes in {result['parts']} parts, "
                f"bot signals sent)",
                "success",
            )
        else:
            flash(
                f"Uploaded {result['vpath']} ({result['size']:,} bytes in {result['parts']} parts, "
                f"manifest msg {result['manifest_msg']})",
                "success",
            )
    except Exception as e:
        log.exception("put failed")
        flash(f"Upload failed: {e}", "error")
    finally:
        import os as _os
        if _os.path.exists(tmp_path):
            _os.unlink(tmp_path)

    return redirect(url_for("index"))


@app.route("/get", methods=["POST"])
def api_get():
    vpath = _vpath(request.form.get("vpath", ""))
    out = request.form.get("output", "")
    try:
        out_path = _get_file_fs(vpath, out or None)
        flash(f"Downloaded {vpath} → {out_path}", "success")
    except Exception as e:
        log.exception("get failed")
        flash(f"Download failed: {e}", "error")
    return redirect(url_for("index"))


@app.route("/rm", methods=["POST"])
def api_rm():
    vpath = _vpath(request.form.get("vpath", ""))
    keep = request.form.get("keep_messages") == "1"
    try:
        n = _del_fs(vpath, delete_messages=not keep)
        flash(f"Deleted {vpath} ({n} Telegram message(s) removed)", "success")
    except Exception as e:
        log.exception("rm failed")
        flash(f"Delete failed: {e}", "error")
    return redirect(url_for("index"))


@app.route("/ls")
def api_ls():
    tree = _ls("/")
    return jsonify({"files": tree["files"], "dirs": tree["dirs"]})


@app.route("/resync", methods=["POST"])
def api_resync():
    n = _resync()
    flash(f"Resync complete: {n} file(s) recovered from Saved Messages manifests", "success")
    return redirect(url_for("index"))


@app.route("/mount", methods=["POST"])
def api_mount():
    mp = request.form.get("mount_point") or None
    # Run mount in a background thread so the UI doesn't block
    def run_mount():
        try:
            _mount(mp, foreground=False)
        except Exception as e:
            log.exception("Mount failed in background thread")
    thread = threading.Thread(target=run_mount, daemon=True)
    thread.start()
    flash("Mount started in background — check server logs for status", "info")
    return redirect(url_for("index"))


@app.route("/unmount", methods=["POST"])
def api_unmount():
    _unmount(None)
    flash("Unmount initiated", "info")
    return redirect(url_for("index"))


# ── Server start ──────────────────────────────────────────────
def run(host="0.0.0.0", port=5000, debug=False):
    log.setLevel(getattr(logging, LOG_LEVEL, "INFO"))
    app.run(host=host, port=port, debug=debug)


if __name__ == "__main__":
    run()
