"""Ending the server when the program window is closed."""

from __future__ import annotations

from collections.abc import Callable
import threading

# Exit codes that scripts/run.ps1 knows.
ALREADY_RUNNING_EXIT = 75
QUIT_EXIT = 76
PORT_IN_USE_EXIT = 78

_stop: Callable[[], None] | None = None
_requested = False


def set_stop(stop: Callable[[], None] | None) -> None:
    global _stop, _requested
    _stop, _requested = stop, False


def quit_requested() -> bool:
    return _requested


def request_quit(delay_s: float = 0.3) -> bool:
    """Stop shortly, so that the answer still gets out. False when this server cannot be stopped from here."""
    global _requested
    if _stop is None:
        return False
    _requested = True
    timer = threading.Timer(delay_s, _stop)
    timer.daemon = True
    timer.start()
    return True
