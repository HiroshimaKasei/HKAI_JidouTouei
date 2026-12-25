"""The log of every command an assistant asked for: one JSON line each, one file per month. From HKAI_AIKENSA.

``logs/assistant/<YYYY-MM>.jsonl``. It cannot be switched off, and an operating command is refused when it cannot
be written. What was said in the conversation is not in it.
"""

from __future__ import annotations

import json
import threading
from datetime import datetime
from pathlib import Path
from typing import Any


class CommandLog:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self._lock = threading.Lock()

    def _file(self, when: datetime) -> Path:
        return self.folder / f"{when:%Y-%m}.jsonl"

    def check(self) -> None:
        """Raises OSError when the log cannot be written."""
        self.folder.mkdir(parents=True, exist_ok=True)
        with self._lock, self._file(datetime.now()).open("a", encoding="utf-8"):
            pass

    def add(self, **entry: Any) -> dict[str, Any]:
        now = datetime.now()
        row = {"ts": now.isoformat(timespec="milliseconds"), **entry}
        self.folder.mkdir(parents=True, exist_ok=True)
        line = json.dumps(row, ensure_ascii=False, default=str) + "\n"
        with self._lock, self._file(now).open("a", encoding="utf-8") as f:
            f.write(line)
        return row
