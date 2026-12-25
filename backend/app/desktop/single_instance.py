"""One server and one window per PC, with Windows named mutexes.

Windows frees them when the process ends, also after a crash, so no stale lock is ever left behind.
"""

from __future__ import annotations

import ctypes
import sys

SERVER = "Global\\HKAI-JidouTouei-server"
WINDOW = "Local\\HKAI-JidouTouei-window"
LAUNCHER = "Local\\HKAI-JidouTouei-launcher"  # held by scripts/run.ps1 until the server has ended
WINDOW_TITLE = "AI自動投影"
_ERROR_ALREADY_EXISTS = 183


class InstanceLock:
    """`acquired` is False when another process holds the name."""

    def __init__(self, name: str) -> None:
        self.acquired = True
        self._handle: int | None = None
        if sys.platform != "win32":
            return
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.restype = ctypes.c_void_p
        kernel32.CreateMutexW.argtypes = (ctypes.c_void_p, ctypes.c_bool, ctypes.c_wchar_p)
        self._handle = kernel32.CreateMutexW(None, False, name)
        if self._handle and ctypes.get_last_error() == _ERROR_ALREADY_EXISTS:
            self.release()
            self.acquired = False

    def release(self) -> None:
        if self._handle:
            ctypes.WinDLL("kernel32").CloseHandle(ctypes.c_void_p(self._handle))
            self._handle = None


def is_held(name: str) -> bool:
    lock = InstanceLock(name)
    lock.release()
    return not lock.acquired


def bring_window_to_front(title: str = WINDOW_TITLE) -> bool:
    if sys.platform != "win32":
        return False
    user32 = ctypes.WinDLL("user32")
    user32.FindWindowW.restype = ctypes.c_void_p
    user32.FindWindowW.argtypes = (ctypes.c_wchar_p, ctypes.c_wchar_p)
    window = user32.FindWindowW(None, title)
    if not window:
        return False
    window = ctypes.c_void_p(window)
    if user32.IsIconic(window):
        user32.ShowWindow(window, 9)  # SW_RESTORE
    user32.SetForegroundWindow(window)
    return True
