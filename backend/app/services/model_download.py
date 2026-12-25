"""Download of a SAM model file into models/, started from the Settings page.

Only the files listed in sam_models.py, from the address published there. A file
counts as present only after its size and SHA-256 are right; until then it is
called <name>.part. An interrupted download continues where it stopped.
"""
from __future__ import annotations

from collections.abc import Callable
import errno
import hashlib
import logging
import os
from pathlib import Path
import shutil
import threading
from typing import Any

import httpx

from app.services.google_account import make_http_client
from app.services.sam_models import SamModelSpec, checkpoint_path, part_path

log = logging.getLogger(__name__)

CHUNK = 1024 * 1024
SPARE_BYTES = 200 * 1024 * 1024  # left free on the disk
TIMEOUT = httpx.Timeout(20.0, connect=10.0)
WAITS = (1, 3, 10, 30)  # seconds between tries that brought nothing new


class DownloadProblem(RuntimeError):
    """code: offline, server, no_space, not_writable or damaged."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class _Canceled(Exception):
    pass


class ModelDownloads:
    """One download at a time, in the background; closing the Settings page does not stop it."""

    def __init__(self, on_ready: Callable[[str], None] = lambda _model: None, http: Callable[[], httpx.Client] = make_http_client,
                 waits: tuple[float, ...] = WAITS) -> None:
        self._on_ready = on_ready
        self._http = http
        self._waits = waits
        self._lock = threading.Lock()
        self._cancel = threading.Event()
        self._thread: threading.Thread | None = None
        self._state: dict[str, Any] | None = None
        self._before = 0  # bytes of the files that are finished already, when several belong together

    def status(self) -> dict[str, Any] | None:
        """The running or the last download; None before the first one."""
        with self._lock:
            return dict(self._state) if self._state else None

    def start(self, spec: SamModelSpec) -> bool:
        """False when another download is still running."""
        return self._begin(spec.id, spec.size, lambda: self._get_model(spec))

    def _begin(self, name: str, total: int, work: Callable[[], None]) -> bool:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return self._state is not None and self._state["model"] == name
            self._cancel.clear()
            self._before = 0
            self._state = {"model": name, "state": "running", "received": 0, "total": total, "code": ""}
            self._thread = threading.Thread(target=self._run, args=(name, total, work), name="model-download", daemon=True)
            self._thread.start()
            return True

    def cancel(self) -> None:
        self._cancel.set()

    def wait(self, timeout: float) -> None:
        if self._thread:
            self._thread.join(timeout)

    def _update(self, **values: Any) -> None:
        with self._lock:
            if self._state:
                self._state.update(values)

    def _get_model(self, spec: SamModelSpec) -> None:
        self._get_file(spec, part_path(spec), checkpoint_path(spec))

    def _get_file(self, spec: Any, part: Path, target: Path) -> None:
        """`spec` has url, size and sha256. The target exists only when all of that is right."""
        try:
            self._download(spec, part)
            self._update(state="checking")
            self._verify(spec, part)
        except _Canceled:
            part.unlink(missing_ok=True)
            raise
        os.replace(part, target)

    def _run(self, name: str, total: int, work: Callable[[], None]) -> None:
        try:
            work()
        except _Canceled:
            self._update(state="canceled")
        except (DownloadProblem, OSError) as exc:
            if isinstance(exc, DownloadProblem):
                code = exc.code
            else:
                code = "no_space" if exc.errno == errno.ENOSPC else "not_writable"
            log.warning("model %s was not downloaded: %s (%s)", name, code, exc.__cause__ or exc)
            self._update(state="failed", code=code)
        except Exception:
            log.exception("model %s was not downloaded", name)
            self._update(state="failed", code="server")
        else:
            log.info("model %s downloaded", name)
            self._on_ready(name)
            self._update(state="done", received=total)

    def _download(self, spec: Any, part: Path) -> None:
        part.parent.mkdir(parents=True, exist_ok=True)
        have = part.stat().st_size if part.is_file() else 0
        if have > spec.size:
            part.unlink()
            have = 0
        if shutil.disk_usage(part.parent).free < spec.size - have + SPARE_BYTES:
            raise DownloadProblem("no_space")
        failures = 0
        with self._http() as client:
            while have < spec.size:
                before = have
                cause: Exception | None = None
                try:
                    self._fetch(client, spec, part, have)
                except httpx.TransportError as exc:
                    cause = exc
                have = part.stat().st_size if part.is_file() else 0
                if have >= spec.size:
                    break
                failures = 0 if have > before else failures + 1
                if failures > len(self._waits):
                    raise DownloadProblem("offline") from cause
                if self._cancel.wait(self._waits[max(0, failures - 1)] if self._waits else 0):
                    raise _Canceled

    def _fetch(self, client: httpx.Client, spec: Any, part: Path, have: int) -> None:
        headers = {"Accept-Encoding": "identity", **({"Range": f"bytes={have}-"} if have else {})}
        with client.stream("GET", spec.url, headers=headers, timeout=TIMEOUT) as response:
            if response.status_code == 200:
                have = 0  # the whole file, also when only the rest was asked for
            elif response.status_code != 206 or not response.headers.get("content-range", "").startswith(f"bytes {have}-"):
                raise DownloadProblem("server")
            with part.open("ab" if have else "wb") as out:
                self._update(received=self._before + have)
                for chunk in response.iter_raw(CHUNK):
                    if self._cancel.is_set():
                        raise _Canceled
                    have += len(chunk)
                    if have > spec.size:
                        out.close()
                        part.unlink()
                        raise DownloadProblem("damaged")
                    out.write(chunk)
                    self._update(received=self._before + have)

    def _verify(self, spec: Any, part: Path) -> None:
        digest = hashlib.sha256()
        with part.open("rb") as stream:
            while chunk := stream.read(4 * CHUNK):
                if self._cancel.is_set():
                    raise _Canceled
                digest.update(chunk)
        if digest.hexdigest() != spec.sha256:
            part.unlink()
            raise DownloadProblem("damaged")
