"""The program window (pywebview with Microsoft Edge WebView2), modelled on HKAI_AIKENSA.

It opens before the update check and the server, so that a double-click shows something at once, and follows
data/startup.json until the server answers. Closing it ends the server.
"""

from __future__ import annotations

import contextlib
import ctypes
import json
import threading
import time
import traceback
from pathlib import Path
from typing import Any
import urllib.request
import webbrowser

from app import config
from app.desktop import startup_status
from app.desktop.launch import tell
from app.desktop.single_instance import LAUNCHER, WINDOW, WINDOW_TITLE, InstanceLock, bring_window_to_front, is_held

LOADING_PAGE = Path(__file__).with_name("loading.html")
ICON = config.ROOT_DIR / "frontend" / "public" / "inspection-camera.ico"
LOGO = config.ROOT_DIR / "frontend" / "public" / "inspection-camera.svg"
STALE_S = 30 * 60  # a status this much older than the window belongs to an earlier start
LONG_STEPS = ("update", "install")  # may take minutes without a sign of life
WAIT_S = 120.0
# Also keeps other web pages out: a browser does not let them send this header here.
WINDOW_HEADER = "X-HKAI-Window"


def server_ready(url: str) -> bool:
    try:
        with urllib.request.urlopen(f"{url}/api/health/", timeout=2) as answer:
            return json.load(answer).get("app") == config.APP_ID
    except (OSError, ValueError):
        return False


def quit_server(url: str) -> None:
    """End the server, also one that is still starting because the window was closed early."""
    while not server_ready(url):
        # The start has given up, or a new window has been opened that needs the server.
        if not is_held(LAUNCHER) or is_held(WINDOW):
            return
        time.sleep(0.5)
    request = urllib.request.Request(f"{url}/api/system/quit", data=b"", headers={WINDOW_HEADER: "1"})
    with contextlib.suppress(OSError):
        urllib.request.urlopen(request, timeout=5).close()


def loading_html(url: str) -> str:
    logo = LOGO.read_text(encoding="utf-8") if LOGO.is_file() else ""
    return (LOADING_PAGE.read_text(encoding="utf-8").replace("__LOGO__", logo)
            .replace("__URL__", json.dumps(url)).replace("__LOGS__", json.dumps(str(config.LOG_DIR))))


def loading_view(status: dict[str, Any] | None, now: float, opened: float, ready: bool, wait_s: float = WAIT_S) -> dict[str, Any]:
    """What the loading page shows: the steps of this start, and an error when it failed or takes too long."""
    if status is not None and float(status.get("updated") or 0) < opened - STALE_S:
        status = None
    steps: dict[str, Any] = dict((status or {}).get("steps") or {})
    rows = [{"id": name, **steps[name]} for name in LONG_STEPS if isinstance(steps.get(name), dict)]
    busy = any(row.get("state") == "running" for row in rows)
    server = steps.get("server") if isinstance(steps.get("server"), dict) else None
    if ready:
        server = {"state": "done", "code": "ready"}
    elif server is None or server.get("state") == "done":  # done but not answering: it has stopped since
        server = {"state": "pending" if busy else "running", "code": "waiting"}
    rows.append({"id": "server", **server})
    rows.append({"id": "screen", "state": "running" if ready else "pending", "code": "loading"})
    for row in rows:
        row["code"], row["args"] = row.get("code") or "", row.get("args") or {}

    error = None
    if not ready:
        failed = [row for row in rows if row.get("state") == "failed"]
        last_sign = max(opened, float((status or {}).get("updated") or 0))
        if failed:
            error = {"code": "failed", "args": failed[0]["args"]}
        elif not busy and now - last_sign > wait_s:
            error = {"code": "timeout", "args": {}}
    return {"steps": rows, "since": float((status or {}).get("session") or opened), "error": error}


class WindowApi:
    """What the page may call as window.pywebview.api.<name>()."""

    def __init__(self) -> None:
        self._question = ""

    def open_external(self, url: str) -> bool:
        """In the PC's own browser: Google does not allow its sign-in inside a program window."""
        return url.startswith("https://") and webbrowser.open(url)

    def ask_before_closing(self, question: str) -> None:
        """Text to confirm while something is not saved; empty when everything is."""
        self._question = str(question)

    def _may_close(self) -> bool:
        if not self._question:
            return True
        # Yes/No, warning sign, "No" preselected, in front of the window
        return ctypes.WinDLL("user32").MessageBoxW(None, self._question, WINDOW_TITLE, 0x4 | 0x30 | 0x100 | 0x40000 | 0x10000) == 6


def run(url: str) -> int:
    lock = InstanceLock(WINDOW)
    if not lock.acquired:
        bring_window_to_front()
        return 0
    failed = False
    try:
        show_window(url)
    except Exception:
        failed = True
        config.LOG_DIR.mkdir(parents=True, exist_ok=True)
        (config.LOG_DIR / "window-error.log").write_text(traceback.format_exc(), encoding="utf-8")
    finally:
        lock.release()
    if failed:
        tell("画面を開けませんでした。bat\\setup.bat をもう一度実行してください。\n"
             f"The window could not be opened. Run bat\\setup.bat again.\n\n{config.LOG_DIR / 'window-error.log'}")
    quit_server(url)  # also without a window: nobody would see that it still runs
    return int(failed)


def show_window(url: str) -> None:
    """Until it is closed."""
    import webview

    with contextlib.suppress(Exception):  # its own button and icon in the taskbar, not Python's
        ctypes.WinDLL("shell32").SetCurrentProcessExplicitAppUserModelID(ctypes.c_wchar_p("HKAI.JidouTouei"))
    webview.settings["ALLOW_DOWNLOADS"] = True
    api = WindowApi()
    opened = time.time()
    window = webview.create_window(WINDOW_TITLE, html=loading_html(url), js_api=api, width=1600, height=960,
                                   min_size=(1100, 700), maximized=True, background_color="#f2f5f7", text_select=True)
    closed, ready = threading.Event(), threading.Event()
    window.events.closing += api._may_close
    window.events.closed += closed.set

    def wait_for_server() -> None:
        # Its own thread: on Windows a refused connection takes about 2 s.
        while not closed.is_set() and not ready.is_set():
            if server_ready(url):
                ready.set()
            else:
                closed.wait(0.5)

    def show_progress() -> None:
        while not closed.is_set():
            is_ready = ready.is_set()
            view = loading_view(startup_status.read(), time.time(), opened, is_ready)
            with contextlib.suppress(Exception):  # the page may not be there yet, or any more
                window.evaluate_js(f"window.startupStatus&&window.startupStatus({json.dumps(view)})")
            if is_ready:
                closed.wait(0.3)
                window.load_url(url)
                return
            closed.wait(0.5)

    threading.Thread(target=wait_for_server, daemon=True).start()
    threading.Thread(target=show_progress, daemon=True).start()
    try:
        # Its own profile folder: HKAI_AIKENSA uses the same library on the same PC.
        webview.start(gui="edgechromium", private_mode=False, storage_path=str(config.DATA_DIR / "window"), icon=str(ICON))
    finally:
        closed.set()
