"""Uploads saved inspections to Google Drive in the background.

data/projects stays authoritative. A save only adds the project to this queue;
the queue is kept on disk, so it survives a restart and a network failure.
A file that somebody changed in Drive is never overwritten: the new result is
uploaded beside it under a dated name.
"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import shutil
import threading
import time
from typing import Any, Callable
from uuid import uuid4

from app import config
from app.services.google_account import SIGN_IN_CODES, GoogleError, write_json
from app.services.google_drive import GoogleDrive

KINDS = {"result_pdf": (".pdf", "application/pdf"), "project": (".hkai", "application/x-hkai")}
MAX_WAIT_SECONDS = 900
KEEP_FINISHED = 100
_OPEN = {"waiting", "uploading"}


@dataclass(frozen=True)
class UploadTarget:
    folder_id: str
    kinds: tuple[str, ...]


def _md5(path: Path) -> str:
    digest = hashlib.md5(usedforsecurity=False)
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _file_stem(project_id: str, project_name: str) -> str:
    """Drawing name first, so people can find the file in Drive."""
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", project_name).strip(" .")[:80].strip(" .")
    return f"{name}_{project_id}" if name else project_id


class DriveUploadService:
    def __init__(self, drive: GoogleDrive, target: Callable[[], UploadTarget | None],
                 project_dir: Callable[[str], Path], root: Path | None = None, background: bool = True) -> None:
        self._drive = drive
        self._target = target
        self._project_dir = project_dir
        self._root = root if root is not None else config.GOOGLE_DIR
        self._path = self._root / "uploads.json"
        self._background = background
        self._changed = threading.Condition(threading.RLock())
        self._worker: threading.Thread | None = None
        self._stopping = False
        self._items: dict[str, dict[str, Any]] = {}
        # "<project>|<kind>|<save folder>" -> the Drive file it was last uploaded to.
        self._files: dict[str, dict[str, Any]] = {}
        self._load()

    # -- storage --
    def _load(self) -> None:
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            items, files = dict(data["items"]), dict(data["files"])
        except FileNotFoundError:
            return
        except (OSError, ValueError, KeyError, TypeError):
            # Keep the damaged file. Uploads found by their labels are not duplicated.
            try:
                self._path.replace(self._path.with_name(f"uploads-unreadable-{uuid4().hex[:8]}.json"))
            except OSError:
                pass
            return
        for item in items.values():
            if item.get("state") in {"uploading", "blocked"}:
                item["state"] = "waiting"
            item["next_try"] = 0
        self._items, self._files = items, files

    def _store(self) -> None:
        finished = sorted((k for k, item in self._items.items() if item["state"] == "done"),
                          key=lambda k: self._items[k]["changed_at"])
        for project_id in finished[:-KEEP_FINISHED]:
            del self._items[project_id]
        write_json(self._path, {"items": self._items, "files": self._files})

    def _set(self, project_id: str, **values: Any) -> None:
        with self._changed:
            item = self._items.get(project_id)
            if item is not None:
                item.update(values, changed_at=datetime.now().astimezone().isoformat(timespec="seconds"))
                self._store()

    # -- queue --
    def enqueue(self, project_id: str) -> str:
        """Called after a local save. Returns "queued", or "disabled" without a Drive folder."""
        if self._target() is None:
            with self._changed:
                # The earlier upload no longer matches what is saved here.
                if self._items.get(project_id, {}).get("state") == "done":
                    del self._items[project_id]
                    self._store()
            return "disabled"
        with self._changed:
            self._items[project_id] = {
                "state": "waiting", "code": "", "request": uuid4().hex, "attempts": 0, "next_try": 0,
                "conflict": False, "links": [], "changed_at": "",
            }
            self._set(project_id)
            self.start()
            self._changed.notify_all()
        return "queued"

    def kick(self, failed_too: bool = False) -> None:
        """Try again now: after signing in, after changing the folder, or on request."""
        with self._changed:
            again = {"waiting", "blocked"} | ({"failed"} if failed_too else set())
            for item in self._items.values():
                if item["state"] in again:
                    item.update(state="waiting", next_try=0, attempts=0, code="")
            if self._items:
                self._store()
            self.start()
            self._changed.notify_all()

    def status(self, project_id: str = "") -> dict[str, Any]:
        with self._changed:
            shown = [{"project_id": key, "state": item["state"], "code": item["code"], "conflict": item["conflict"],
                      "links": item["links"], "changed_at": item["changed_at"]}
                     for key, item in self._items.items() if not project_id or key == project_id]
            shown.sort(key=lambda item: item["changed_at"], reverse=True)
            counts = {state: sum(item["state"] == state for item in self._items.values())
                      for state in ("waiting", "uploading", "blocked", "failed")}
            return {"enabled": self._target() is not None, "counts": counts, "items": shown[:50]}

    # -- worker --
    def start(self) -> None:
        with self._changed:
            if (not self._background or self._stopping or (self._worker and self._worker.is_alive())
                    or not any(item["state"] in _OPEN for item in self._items.values())):
                return
            self._worker = threading.Thread(target=self._work, name="drive-upload", daemon=True)
            self._worker.start()

    def stop(self) -> None:
        with self._changed:
            self._stopping = True
            self._changed.notify_all()

    def _work(self) -> None:
        while True:
            with self._changed:
                if self._stopping:
                    return
                due = sorted((item["next_try"], key) for key, item in self._items.items() if item["state"] == "waiting")
                if not due:
                    self._worker = None
                    return
                wait = due[0][0] - time.time()
                if wait > 0:
                    self._changed.wait(wait)
                    continue
                project_id = due[0][1]
            self.process(project_id)

    def process(self, project_id: str) -> None:
        """Upload one saved project. Never raises: the outcome is the item's state."""
        with self._changed:
            item = self._items.get(project_id)
            if item is None:
                return
            request = item["request"]
        self._set(project_id, state="uploading", code="")
        outcome: dict[str, Any]
        try:
            target = self._target()
            if target is None:
                outcome = {"state": "failed", "code": "no_folder"}
            else:
                outcome = {"state": "done", "code": "", **self._upload_project(project_id, target)}
        except GoogleError as exc:
            if exc.code in SIGN_IN_CODES:
                outcome = {"state": "blocked", "code": exc.code}
            elif exc.retry:
                attempts = item["attempts"] + 1
                outcome = {"state": "waiting", "code": exc.code, "attempts": attempts,
                           "next_try": time.time() + min(MAX_WAIT_SECONDS, 5 * 2 ** (attempts - 1))}
            else:
                outcome = {"state": "failed", "code": exc.code}
        except Exception as exc:  # A local file problem must not end the worker.
            outcome = {"state": "failed", "code": "local_file" if isinstance(exc, OSError) else "unexpected"}
        with self._changed:
            current = self._items.get(project_id)
            if current is None or current["request"] == request:
                self._set(project_id, **outcome)
            else:
                # Saved again meanwhile: the newer content still has to go up.
                self._set(project_id, state="waiting", next_try=0)

    def _upload_project(self, project_id: str, target: UploadTarget) -> dict[str, Any]:
        with self._copies(project_id, target.kinds) as (copies, stem):
            conflict, links = False, []
            for kind, copy in copies.items():
                file, was_conflict = self._put(project_id, kind, copy, target.folder_id, stem)
                conflict = conflict or was_conflict
                links.append({"kind": kind, "name": file.get("name", ""), "link": file.get("webViewLink", "")})
        return {"conflict": conflict, "links": links}

    def _copies(self, project_id: str, kinds: tuple[str, ...]):
        """A private copy of the files, because the next save replaces the folder."""
        return _Copies(self._project_dir(project_id), project_id, kinds, self._root / "sending")

    def _put(self, project_id: str, kind: str, copy: Path, folder_id: str, stem: str) -> tuple[dict[str, Any], bool]:
        suffix, mime = KINDS[kind]
        key = f"{project_id}|{kind}|{folder_id}"
        properties = {"hkai_project": project_id, "hkai_kind": kind}
        digest = _md5(copy)
        known = self._files.get(key)
        remote: dict[str, Any] | None = None
        changed_by_others = False
        if known is None:
            earlier = self._drive.find_uploaded(folder_id, properties)
            if earlier:
                # Uploaded before, but this PC no longer knows with what content.
                remote = earlier[0]
                changed_by_others = remote.get("md5Checksum") != digest
        else:
            try:
                remote = self._drive.file(known["id"])
            except GoogleError as exc:
                if exc.code != "not_found":
                    raise
            if remote is not None and remote.get("trashed"):
                remote = None
            if remote is not None and not known.get("creating"):
                ours = {digest, known["md5"], known.get("sending", "")}
                changed_by_others = remote.get("md5Checksum") not in ours

        if remote is not None and remote.get("md5Checksum") == digest:
            self._remember(key, id=remote["id"], md5=digest)
            return remote, False
        if remote is not None and not changed_by_others:
            self._remember(key, id=remote["id"], md5=known["md5"], sending=digest)
            done = self._drive.replace(remote["id"], copy, mime)
        else:
            name = f"{stem}{suffix}"
            if changed_by_others:
                name = f"{stem} ({datetime.now():%Y-%m-%d %H%M%S}){suffix}"
            if known and known.get("creating") and remote is None:
                file_id = known["id"]  # The previous attempt never arrived; reuse its ID.
            else:
                file_id = self._drive.new_id()
            self._remember(key, id=file_id, md5="", creating=True)
            done = self._drive.create(file_id, name, folder_id, copy, mime, properties)
        if done.get("md5Checksum") != digest:
            raise GoogleError("damaged", retry=True)
        self._remember(key, id=done["id"], md5=digest)
        return done, changed_by_others

    def _remember(self, key: str, **values: Any) -> None:
        with self._changed:
            self._files[key] = values
            self._store()

    # -- opening a project from Drive --
    def adopt(self, project_id: str, folder_id: str, archive: dict[str, Any]) -> None:
        """After opening a .hkai from Drive: later saves update that file, not a second one."""
        self._remember(f"{project_id}|project|{folder_id}", id=archive["id"], md5=archive.get("md5Checksum", ""))
        key = f"{project_id}|result_pdf|{folder_id}"
        if key not in self._files:
            beside = (archive.get("parents") or [folder_id])[0]
            for found in self._drive.find_uploaded(beside, {"hkai_project": project_id, "hkai_kind": "result_pdf"})[:1]:
                self._remember(key, id=found["id"], md5=found.get("md5Checksum", ""))

    def last_md5(self, project_id: str, folder_id: str) -> str:
        with self._changed:
            return str(self._files.get(f"{project_id}|project|{folder_id}", {}).get("md5", ""))


class _Copies:
    def __init__(self, project_dir: Path, project_id: str, kinds: tuple[str, ...], root: Path) -> None:
        self._from = project_dir
        self._id = project_id
        self._kinds = kinds
        self._to = root / uuid4().hex

    def __enter__(self) -> tuple[dict[str, Path], str]:
        self._to.mkdir(parents=True)
        for attempt in range(5):
            try:
                return self._copy()
            except OSError:
                # A save swaps the project folder; it is back a moment later.
                if attempt == 4:
                    self.__exit__()
                    raise
                time.sleep(0.2)
        raise AssertionError("unreachable")

    def _copy(self) -> tuple[dict[str, Path], str]:
        payload = json.loads((self._from / "project.json").read_text(encoding="utf-8"))
        copies: dict[str, Path] = {}
        if "result_pdf" in self._kinds and (self._from / "result.pdf").is_file():
            copies["result_pdf"] = self._to / "result.pdf"
            shutil.copyfile(self._from / "result.pdf", copies["result_pdf"])
        if "project" in self._kinds:
            copies["project"] = self._to / "project.hkai"
            shutil.copyfile(self._from / f"{self._id}.hkai", copies["project"])
        return copies, _file_stem(self._id, str(payload.get("project_name", "")))

    def __exit__(self, *_: object) -> None:
        shutil.rmtree(self._to, ignore_errors=True)
