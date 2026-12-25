from __future__ import annotations

import os
from pathlib import Path
import time

WAITS = (0.1, 0.2, 0.4, 0.8, 1.5)  # seconds


def move_folder(source: Path, target: Path) -> None:
    """Rename a folder. A virus scanner that still looks at files written a moment ago makes Windows refuse that for a
    short time, so it is tried again a few times."""
    for wait in WAITS:
        try:
            os.replace(source, target)
            return
        except PermissionError:
            time.sleep(wait)
    os.replace(source, target)
