"""Google Drive access: folders to choose from, files below a folder, download, upload.

Only the calls this application needs. It never deletes, moves or shares
anything in Drive.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
from pathlib import Path
import re
import threading
import time
from typing import Any, Callable, Iterator
from urllib.parse import urlsplit

import httpx

from app.services.drawing_service import MAX_RESULTS, MAX_SCANNED_PDFS, _fold
from app.services.google_account import GoogleAccount, GoogleError

API = "https://www.googleapis.com/drive/v3"
UPLOAD_API = "https://www.googleapis.com/upload/drive/v3"
FOLDER = "application/vnd.google-apps.folder"
SHARED_WITH_ME = "shared-with-me"
FILE_FIELDS = "id,name,mimeType,size,md5Checksum,modifiedTime,parents,driveId,trashed,webViewLink"
CHUNK_BYTES = 8 * 1024 * 1024  # a multiple of 256 KiB, as resumable uploads require
PARENTS_PER_QUERY = 20
MAX_FOLDERS = 5000
MAX_BROWSE = 500
INDEX_SECONDS = 60

_BUSY_REASONS = {"rateLimitExceeded", "userRateLimitExceeded", "sharingRateLimitExceeded", "dailyLimitExceeded",
                 "backendError"}
_FULL_REASONS = {"storageQuotaExceeded", "teamDriveFileLimitExceeded", "numChildrenInNonRootLimitExceeded"}


def valid_id(value: str) -> bool:
    return value == "root" or bool(re.fullmatch(r"[A-Za-z0-9_-]{10,200}", value))


def folder_id_from(text: str) -> str:
    """Accept a folder link copied from Drive, or the bare folder ID."""
    value = text.strip()
    match = re.search(r"/folders/([A-Za-z0-9_-]+)", value) or re.search(r"[?&]id=([A-Za-z0-9_-]+)", value)
    if match:
        value = match.group(1)
    if not valid_id(value):
        raise GoogleError("bad_link")
    return value


def _is_google(url: str) -> bool:
    """The sign-in token must never travel anywhere but to Google's API over HTTPS."""
    parts = urlsplit(url)
    return parts.scheme == "https" and (parts.hostname or "").endswith(".googleapis.com")


def _quote(value: str) -> str:
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def _problem(response: httpx.Response) -> GoogleError:
    try:
        error = response.json().get("error", {})
        reason = str((error.get("errors") or [{}])[0].get("reason", ""))
    except (ValueError, AttributeError, IndexError, TypeError):
        reason = ""
    status = response.status_code
    detail = f"HTTP {status} {reason}".strip()
    if status == 429 or status >= 500 or reason in _BUSY_REASONS:
        return GoogleError("busy", retry=True, detail=detail)
    if status == 401:
        return GoogleError("reconnect", detail=detail)
    if reason == "accessNotConfigured":
        return GoogleError("api_disabled", detail=detail)
    if reason in _FULL_REASONS:
        return GoogleError("full", detail=detail)
    if status == 403:
        return GoogleError("forbidden", detail=detail)
    if status == 404:
        return GoogleError("not_found", detail=detail)
    if status == 409:
        return GoogleError("exists", detail=detail)
    return GoogleError("rejected", detail=detail)


class GoogleDrive:
    def __init__(self, account: GoogleAccount) -> None:
        self.account = account

    def _send(self, method: str, url: str, *, params: dict[str, Any] | None = None, json: Any = None,
              content: bytes | None = None, headers: dict[str, str] | None = None,
              accept: tuple[int, ...] = (200,)) -> httpx.Response:
        for renew in (False, True):
            token = self.account.access_token(renew=renew)
            try:
                response = self.account.http.request(
                    method, url, params=params, json=json, content=content,
                    headers={**(headers or {}), "Authorization": f"Bearer {token}"})
            except httpx.TransportError as exc:
                raise GoogleError("offline", retry=True) from exc
            if response.status_code != 401 or renew:
                break
        if response.status_code not in accept:
            raise _problem(response)
        return response

    # -- reading --
    def file(self, file_id: str, fields: str = FILE_FIELDS) -> dict[str, Any]:
        if not valid_id(file_id):
            raise GoogleError("not_found")
        return self._send("GET", f"{API}/files/{file_id}", params={"fields": fields, "supportsAllDrives": "true"}).json()

    def _pages(self, query: str, drive_id: str = "", fields: str = FILE_FIELDS) -> Iterator[dict[str, Any]]:
        params: dict[str, Any] = {
            "q": query, "pageSize": 1000, "fields": f"nextPageToken,files({fields})",
            "supportsAllDrives": "true", "includeItemsFromAllDrives": "true",
        }
        if drive_id:
            params.update(corpora="drive", driveId=drive_id)
        while True:
            page = self._send("GET", f"{API}/files", params=params).json()
            yield from page.get("files", [])
            if not page.get("nextPageToken"):
                return
            params["pageToken"] = page["nextPageToken"]

    def _shared_drives(self) -> list[dict[str, str]]:
        drives: list[dict[str, str]] = []
        params: dict[str, Any] = {"pageSize": 100, "fields": "nextPageToken,drives(id,name)"}
        while True:
            page = self._send("GET", f"{API}/drives", params=params).json()
            drives += [{"id": item["id"], "name": item["name"]} for item in page.get("drives", [])]
            if not page.get("nextPageToken"):
                return drives
            params["pageToken"] = page["nextPageToken"]

    def _drive_name(self, drive_id: str) -> str:
        return str(self._send("GET", f"{API}/drives/{drive_id}", params={"fields": "name"}).json().get("name", ""))

    def folder(self, folder_id: str) -> dict[str, Any]:
        """Name, place and permissions of a folder, for choosing and checking it."""
        fields = "id,name,mimeType,trashed,parents,driveId,capabilities(canAddChildren,canListChildren)"
        found = self.file(folder_id, fields)
        if found.get("mimeType") != FOLDER or found.get("trashed"):
            raise GoogleError("not_a_folder")
        names: list[str] = []
        parent = ""
        current = found
        for _ in range(20):
            in_root_of_drive = current["id"] == current.get("driveId")
            names.insert(0, self._drive_name(current["id"]) if in_root_of_drive else str(current.get("name", "")))
            above = current.get("parents") or []
            if current is found:
                parent = above[0] if above and not in_root_of_drive else ""
            if in_root_of_drive or not above:
                break
            try:
                current = self.file(above[0], fields)
            except GoogleError as exc:
                if exc.code in {"not_found", "forbidden"}:
                    break  # Shared with this account from here downwards only.
                raise
        rights = found.get("capabilities", {})
        return {
            "id": found["id"],
            "path": " / ".join(names),
            "parent": parent,
            "drive_id": str(found.get("driveId", "")),
            "writable": bool(rights.get("canAddChildren")),
            "readable": bool(rights.get("canListChildren")),
        }

    def browse(self, parent: str = "") -> dict[str, Any]:
        """Folders for the chooser. Without a parent: My Drive, shared drives, shared items."""
        if not parent:
            mine = self.file("root", "id,name")
            folders = [{"id": mine["id"], "name": str(mine.get("name", "")), "kind": "mine"}]
            folders += [{**item, "kind": "shared_drive"} for item in sorted(self._shared_drives(), key=lambda d: _fold(d["name"]))]
            folders.append({"id": SHARED_WITH_ME, "name": "", "kind": "shared_with_me"})
            return {"folder": None, "folders": folders, "truncated": False}
        only_folders = f"mimeType = {_quote(FOLDER)} and trashed = false"
        if parent == SHARED_WITH_ME:
            info = None
            found = self._pages(f"sharedWithMe = true and {only_folders}", fields="id,name")
        else:
            info = self.folder(parent)
            found = self._pages(f"{_quote(info['id'])} in parents and {only_folders}", info["drive_id"], "id,name")
        folders, truncated = [], False
        for item in found:
            if len(folders) >= MAX_BROWSE:
                truncated = True
                break
            folders.append({"id": item["id"], "name": str(item.get("name", "")), "kind": "folder"})
        folders.sort(key=lambda item: _fold(item["name"]))
        return {"folder": info, "folders": folders, "truncated": truncated}

    def files_below(self, folder_id: str, wanted: str) -> tuple[list[dict[str, Any]], bool]:
        """Files matching the query below a folder, each with its path. (files, stopped early)"""
        root = self.folder(folder_id)
        if not root["readable"]:
            raise GoogleError("forbidden")
        places = {root["id"]: ""}
        waiting = [root["id"]]
        files: list[dict[str, Any]] = []
        while waiting:
            batch, waiting = waiting[:PARENTS_PER_QUERY], waiting[PARENTS_PER_QUERY:]
            parents = " or ".join(f"{_quote(item)} in parents" for item in batch)
            query = f"({parents}) and trashed = false and (mimeType = {_quote(FOLDER)} or {wanted})"
            for item in self._pages(query, root["drive_id"]):
                place = next((places[p] for p in item.get("parents", []) if p in places), "")
                if item.get("mimeType") == FOLDER:
                    if item["id"] not in places:
                        if len(places) >= MAX_FOLDERS:
                            return files, True
                        places[item["id"]] = f"{place}/{item['name']}" if place else str(item["name"])
                        waiting.append(item["id"])
                    continue
                if len(files) >= MAX_SCANNED_PDFS:
                    return files, True
                files.append({**item, "folder": place})
        return files, False

    def download(self, file_id: str, target: Path, limit: int, md5: str = "") -> None:
        if not valid_id(file_id):
            raise GoogleError("not_found")
        for renew in (False, True):
            token = self.account.access_token(renew=renew)
            digest, size = hashlib.md5(usedforsecurity=False), 0
            try:
                with self.account.http.stream("GET", f"{API}/files/{file_id}", params={"alt": "media", "supportsAllDrives": "true"},
                                              headers={"Authorization": f"Bearer {token}"}) as response:
                    if response.status_code == 401 and not renew:
                        continue
                    if response.status_code != 200:
                        response.read()
                        raise _problem(response)
                    with target.open("wb") as output:
                        for chunk in response.iter_bytes(1024 * 1024):
                            size += len(chunk)
                            if size > limit:
                                raise GoogleError("too_large")
                            digest.update(chunk)
                            output.write(chunk)
            except httpx.TransportError as exc:
                raise GoogleError("offline", retry=True) from exc
            if md5 and digest.hexdigest() != md5:
                raise GoogleError("damaged", retry=True)
            return

    # -- writing --
    def new_id(self) -> str:
        """An ID fixed before the upload, so repeating it can never create a second file."""
        params = {"count": 1, "space": "drive", "fields": "ids"}
        return str(self._send("GET", f"{API}/files/generateIds", params=params).json()["ids"][0])

    def find_uploaded(self, folder_id: str, properties: dict[str, str]) -> list[dict[str, Any]]:
        """Files this application uploaded earlier, newest first."""
        info = self.folder(folder_id)
        tests = "".join(f" and appProperties has {{ key={_quote(k)} and value={_quote(v)} }}" for k, v in properties.items())
        found = list(self._pages(f"{_quote(info['id'])} in parents and trashed = false{tests}", info["drive_id"]))
        return sorted(found, key=lambda item: str(item.get("modifiedTime", "")), reverse=True)

    def create(self, file_id: str, name: str, folder_id: str, source: Path, mime: str, properties: dict[str, str]) -> dict[str, Any]:
        metadata = {"id": file_id, "name": name, "parents": [folder_id], "mimeType": mime, "appProperties": properties}
        return self._upload("POST", f"{UPLOAD_API}/files", metadata, source, mime)

    def replace(self, file_id: str, source: Path, mime: str) -> dict[str, Any]:
        """New content for a file; Drive keeps the earlier one in its version history."""
        return self._upload("PATCH", f"{UPLOAD_API}/files/{file_id}", {}, source, mime)

    def _upload(self, method: str, url: str, metadata: dict[str, Any], source: Path, mime: str) -> dict[str, Any]:
        size = source.stat().st_size
        started = self._send(method, url, json=metadata,
                             params={"uploadType": "resumable", "supportsAllDrives": "true", "fields": FILE_FIELDS},
                             headers={"X-Upload-Content-Type": mime, "X-Upload-Content-Length": str(size)})
        session = started.headers.get("Location", "")
        if not _is_google(session):
            raise GoogleError("busy", retry=True, detail="no upload session")
        try:
            return self._send_content(session, source, size)
        except GoogleError as exc:
            if exc.code in {"not_found", "rejected"}:
                # The session expired or was refused: the next attempt starts a new one.
                raise GoogleError("busy", retry=True, detail=str(exc)) from exc
            raise

    def _send_content(self, session: str, source: Path, size: int) -> dict[str, Any]:
        sent, interruptions = 0, 0
        with source.open("rb") as data:
            while True:
                data.seek(sent)
                chunk = data.read(CHUNK_BYTES)
                last = sent + len(chunk) - 1
                spread = f"bytes {sent}-{last}/{size}" if size else "bytes */0"
                try:
                    response = self._send("PUT", session, content=chunk, headers={"Content-Range": spread}, accept=(200, 201, 308))
                except GoogleError as exc:
                    interruptions += 1
                    if not exc.retry or interruptions > 3:
                        raise
                    time.sleep(interruptions)
                    response = self._send("PUT", session, headers={"Content-Range": f"bytes */{size}"}, accept=(200, 201, 308))
                if response.status_code != 308:
                    return response.json()
                received = re.fullmatch(r"bytes=0-(\d+)", response.headers.get("Range", ""))
                sent = int(received.group(1)) + 1 if received else 0


@dataclass
class _Listing:
    made: float
    files: dict[str, dict[str, Any]]
    truncated: bool


class DriveLibrary:
    """Searchable list of one kind of file below the approved folder.

    A file can only be opened when it is in this list, so a browser cannot use
    the application to read anything else the Google account can see.
    """

    def __init__(self, drive: GoogleDrive, wanted: str, keep: Callable[[dict[str, Any]], bool]) -> None:
        self._drive = drive
        self._wanted = wanted
        self._keep = keep
        self._lock = threading.Lock()
        self._listings: dict[str, _Listing] = {}

    def _listing(self, folder_id: str, fresh: bool = False) -> _Listing:
        with self._lock:
            # Checked every time: after signing out, nothing is served from memory.
            self._drive.account.access_token()
            known = self._listings.get(folder_id)
            if known is None or fresh or time.monotonic() - known.made > INDEX_SECONDS:
                files, truncated = self._drive.files_below(folder_id, self._wanted)
                known = _Listing(time.monotonic(), {item["id"]: item for item in files if self._keep(item)}, truncated)
                self._listings = {folder_id: known}
            return known

    def forget(self) -> None:
        with self._lock:
            self._listings = {}

    def search(self, folder_id: str, query: str = "") -> dict[str, Any]:
        listing = self._listing(folder_id)
        needle = _fold(query.strip())
        found = [item for item in listing.files.values() if needle in _fold(f"{item['folder']}/{item['name']}")]
        found.sort(key=lambda item: (_fold(item["name"]), item["folder"], item["id"]))
        return {
            "files": [{
                "path": item["id"],
                "name": Path(item["name"]).stem,
                "file_name": item["name"],
                "folder": item["folder"],
                "size": int(item.get("size", 0) or 0),
                "modified": item.get("modifiedTime", ""),
            } for item in found[:MAX_RESULTS]],
            "truncated": listing.truncated or len(found) > MAX_RESULTS,
        }

    def get(self, folder_id: str, file_id: str) -> dict[str, Any]:
        item = self._listing(folder_id).files.get(file_id) or self._listing(folder_id, fresh=True).files.get(file_id)
        if item is None:
            raise GoogleError("not_found")
        # The list may be a minute old; the content and its checksum must match.
        current = self._drive.file(file_id)
        if current.get("trashed"):
            raise GoogleError("not_found")
        return {**item, **current}


def drawing_library(drive: GoogleDrive) -> DriveLibrary:
    return DriveLibrary(drive, "mimeType = 'application/pdf'", lambda item: True)


def project_library(drive: GoogleDrive) -> DriveLibrary:
    # By name, because files uploaded by hand get a generic type.
    return DriveLibrary(drive, "mimeType != 'application/vnd.google-apps.folder'",
                        lambda item: str(item.get("name", "")).lower().endswith(".hkai"))
