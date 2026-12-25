"""Starts the program without a black window. bat/start.bat hands over to this.

scripts/run.ps1 and all it starts (git, npm, the server) share one console that is not shown. What happens is in
the program window and in logs/.
"""

from __future__ import annotations

import ctypes
import subprocess
import sys

from app import config
from app.desktop.single_instance import WINDOW, WINDOW_TITLE, is_held


def tell(text: str) -> None:
    ctypes.WinDLL("user32").MessageBoxW(None, text, WINDOW_TITLE, 0x10 | 0x10000)


def main() -> int:
    code = subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(config.ROOT_DIR / "scripts" / "run.ps1")],
                          cwd=config.ROOT_DIR, creationflags=subprocess.CREATE_NO_WINDOW).returncode
    if code and not is_held(WINDOW):  # an open program window says it itself
        tell("起動できませんでした。もう一度起動してください。直らないときは bat\\setup.bat を実行してください。\n"
             "The program could not be started. Start it again. If that does not help, run bat\\setup.bat.\n\n"
             f"{config.LOG_DIR}")
    return code


if __name__ == "__main__":
    sys.exit(main())
