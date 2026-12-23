"""Rantgram Connect — Windows launcher.

Starts the Flask UI and opens the default browser. This is what the
installed desktop shortcut points at — no terminal, ever.
"""

import sys
import threading
import time
import webbrowser

import app as flask_app


def _open_browser(port: int) -> None:
    time.sleep(1.5)
    webbrowser.open(f"http://127.0.0.1:{port}")


def main() -> None:
    port = 5000
    threading.Thread(target=_open_browser, args=(port,), daemon=True).start()
    flask_app.run(host="127.0.0.1", port=port, debug=False)


if __name__ == "__main__":
    main()
