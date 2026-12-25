"""Runs the server for this PC only. scripts/run.ps1 starts it; see app/services/lifecycle.py for the exit codes."""

from __future__ import annotations

import logging
import socket
import sys

import uvicorn

from app import config
from app.desktop import startup_status
from app.desktop.single_instance import SERVER, InstanceLock
from app.services import lifecycle


def port_in_use() -> bool:
    with socket.socket() as probe:
        probe.setsockopt(socket.SOL_SOCKET, getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR), 1)
        try:
            probe.bind((config.HOST, config.PORT))
        except OSError:
            return True
    return False


def main() -> int:
    lock = InstanceLock(SERVER)
    if not lock.acquired:
        print("AI自動投影 is already running on this PC.", file=sys.stderr)
        return lifecycle.ALREADY_RUNNING_EXIT
    if port_in_use():
        print(f"Port {config.PORT} is used by another program.", file=sys.stderr)
        return lifecycle.PORT_IN_USE_EXIT
    startup_status.write("server", "running", "starting")
    config.LOG_DIR.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s",
                        handlers=[logging.StreamHandler(), logging.FileHandler(config.LOG_DIR / "server.log", "w", encoding="utf-8")])
    # The screens ask for a camera picture several times a second; those lines would hide everything else.
    server = uvicorn.Server(uvicorn.Config("app.main:app", host=config.HOST, port=config.PORT, access_log=False,
                                           log_config=None, timeout_graceful_shutdown=5))
    lifecycle.set_stop(lambda: setattr(server, "should_exit", True))
    server.run()
    if not server.started:
        return 1
    return lifecycle.QUIT_EXIT if lifecycle.quit_requested() else 0


if __name__ == "__main__":
    sys.exit(main())
