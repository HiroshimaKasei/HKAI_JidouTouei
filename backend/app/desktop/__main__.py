from __future__ import annotations

import argparse
import ctypes
import sys
import traceback

from app import config
from app.desktop.single_instance import WINDOW_TITLE
from app.desktop.window import run


def main() -> int:
    parser = argparse.ArgumentParser(description="AI自動投影 program window")
    parser.add_argument("--port", type=int, default=config.PORT)
    try:
        return run(f"http://127.0.0.1:{parser.parse_args().port}")
    except Exception:
        # Started without a console, so say it in a message.
        config.LOG_DIR.mkdir(parents=True, exist_ok=True)
        (config.LOG_DIR / "window-error.log").write_text(traceback.format_exc(), encoding="utf-8")
        ctypes.WinDLL("user32").MessageBoxW(None, "画面を開けませんでした。bat\\setup.bat をもう一度実行してください。\n"
                                            "The window could not be opened. Run bat\\setup.bat again.\n\n"
                                            f"{config.LOG_DIR / 'window-error.log'}", WINDOW_TITLE, 0x10 | 0x10000)
        return 1


sys.exit(main())
