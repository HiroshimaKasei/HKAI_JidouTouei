"""Start-up progress in one small file, data/startup.json, which the program window shows while it waits.

    {"session": 1765700000.1, "updated": 1765700004.2,
     "steps": {"update": {"state": "done", "code": "up_to_date", "args": {"head": "ebb73fa"}}, ...}}

Steps: update, install (scripts/run.ps1), server (run_server.py). States: running, done, skipped, warn,
failed. `code` picks the text in loading.html. The PowerShell side is Set-Status in scripts/_common.ps1.
Writing never raises: showing progress must never stop a start.
"""

from __future__ import annotations

import contextlib
import json
import os
from pathlib import Path
import time
from typing import Any

from app import config


def read(path: Path | None = None) -> dict[str, Any] | None:
    try:
        data = json.loads((path or config.STARTUP_FILE).read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("steps", {}), dict):
        return None
    return data


def write(step: str, state: str, code: str = "", path: Path | None = None, **args: object) -> None:
    path = path or config.STARTUP_FILE
    now = time.time()
    data = read(path) or {"session": now, "steps": {}}
    data.setdefault("steps", {})[step] = {"state": state, "code": code, "args": {k: str(v) for k, v in args.items()}}
    data["updated"] = now
    with contextlib.suppress(OSError):
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f"{path.name}.{os.getpid()}.tmp")
        temporary.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        for _ in range(5):  # the window may be reading it at this moment
            try:
                os.replace(temporary, path)
                return
            except PermissionError:
                time.sleep(0.05)
        temporary.unlink(missing_ok=True)
