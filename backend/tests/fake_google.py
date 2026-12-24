"""An in-memory Google (sign-in and Drive v3) behind an httpx transport.

It follows the documented behaviour this application relies on and refuses
requests that leave out what the real service requires.
"""
from __future__ import annotations

import base64
from dataclasses import dataclass, field
import hashlib
import itertools
import json
import re
from typing import Any
from urllib.parse import parse_qs, urlsplit

import httpx

CLIENT_ID = "1234567890-test.apps.googleusercontent.com"
CLIENT_SECRET = "test-secret"
CLIENT_FILE = json.dumps({"installed": {"client_id": CLIENT_ID, "client_secret": CLIENT_SECRET,
                                        "redirect_uris": ["http://localhost"]}}).encode()
FOLDER = "application/vnd.google-apps.folder"
SCOPE = "https://www.googleapis.com/auth/drive"


class PlainVault:
    """Stands in for Windows DPAPI; reversible, but not readable at a glance."""

    def protect(self, data: bytes) -> bytes:
        return b"vault:" + data[::-1]

    def unprotect(self, data: bytes) -> bytes:
        assert data.startswith(b"vault:")
        return data[6:][::-1]


def _md5(data: bytes) -> str:
    return hashlib.md5(data).hexdigest()


def _error(status: int, reason: str) -> httpx.Response:
    return httpx.Response(status, json={"error": {"code": status, "errors": [{"reason": reason}]}})


@dataclass
class FakeGoogle:
    files: dict[str, dict[str, Any]] = field(default_factory=dict)
    content: dict[str, bytes] = field(default_factory=dict)
    drives: dict[str, str] = field(default_factory=dict)
    email: str = "operator@example.com"
    granted_scope: str = SCOPE
    # Answers used up before the normal behaviour: (path fragment, response or exception).
    trouble: list[tuple[str, Any]] = field(default_factory=list)
    log: list[tuple[str, str]] = field(default_factory=list)

    def __post_init__(self) -> None:
        self._numbers = itertools.count(1)
        self._codes: dict[str, dict[str, str]] = {}
        self.refresh_tokens: set[str] = set()
        self.access_tokens: set[str] = set()
        self._sessions: dict[str, dict[str, Any]] = {}
        self._ids: set[str] = set()
        self.root = self.folder("My Drive", None, file_id="root-folder-id")

    # -- arranging --
    def _next(self, prefix: str) -> str:
        return f"{prefix}{next(self._numbers):010d}"

    def folder(self, name: str, parent: str | None, *, file_id: str = "", writable: bool = True) -> str:
        return self.add(name, parent, None, FOLDER, file_id=file_id, writable=writable)

    def shared_drive(self, name: str) -> str:
        drive_id = self._next("shareddrive")
        self.drives[drive_id] = name
        self.files[drive_id] = {"id": drive_id, "name": "Drive", "mimeType": FOLDER, "driveId": drive_id, "trashed": False,
                                "parents": [], "writable": True, "modifiedTime": "2026-01-01T00:00:00Z", "appProperties": {}}
        return drive_id

    def add(self, name: str, parent: str | None, data: bytes | None, mime: str = "application/pdf", *, file_id: str = "",
            writable: bool = True, shared: bool = False, properties: dict[str, str] | None = None) -> str:
        file_id = file_id or self._next("file")
        number = next(self._numbers)
        entry = {"id": file_id, "name": name, "mimeType": mime, "parents": [parent] if parent else [], "trashed": False,
                 "writable": writable, "shared": shared, "appProperties": properties or {},
                 "modifiedTime": f"2026-12-01T00:00:00.{number:03d}Z", "webViewLink": f"https://drive.google.com/file/d/{file_id}/view"}
        drive = self.files.get(parent or "", {}).get("driveId")
        if drive:
            entry["driveId"] = drive
        self.files[file_id] = entry
        if data is not None:
            self.set_content(file_id, data)
        return file_id

    def set_content(self, file_id: str, data: bytes) -> None:
        self.content[file_id] = data
        self.files[file_id].update(md5Checksum=_md5(data), size=str(len(data)))

    def named(self, name: str) -> list[dict[str, Any]]:
        return [item for item in self.files.values() if item["name"] == name]

    def consent(self, auth_url: str) -> dict[str, str]:
        """What a person's "Allow" on the Google page sends back."""
        query = {key: value[0] for key, value in parse_qs(urlsplit(auth_url).query).items()}
        assert auth_url.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
        assert query["response_type"] == "code" and query["client_id"] == CLIENT_ID
        assert query["code_challenge_method"] == "S256" and query["access_type"] == "offline"
        assert urlsplit(query["redirect_uri"]).hostname == "127.0.0.1"
        code = self._next("code")
        self._codes[code] = query
        return {"state": query["state"], "code": code}

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self.handle))

    # -- answering --
    def handle(self, request: httpx.Request) -> httpx.Response:
        url = urlsplit(str(request.url))
        self.log.append((request.method, url.path))
        for index, (fragment, answer) in enumerate(self.trouble):
            if fragment in f"{request.method} {url.path}":
                del self.trouble[index]
                if isinstance(answer, Exception):
                    raise answer
                return answer
        query = {key: value[0] for key, value in parse_qs(url.query).items()}
        if url.hostname == "oauth2.googleapis.com":
            form = {key: value[0] for key, value in parse_qs(request.content.decode()).items()}
            return self._oauth(url.path, form)
        assert url.hostname == "www.googleapis.com" and url.scheme == "https"
        if request.headers.get("Authorization", "").removeprefix("Bearer ") not in self.access_tokens:
            return _error(401, "authError")
        if url.path.startswith("/upload/"):
            return self._upload(request, url.path, query)
        return self._drive(url.path.removeprefix("/drive/v3"), query)

    def _oauth(self, path: str, form: dict[str, str]) -> httpx.Response:
        if path == "/revoke":
            self.refresh_tokens.discard(form["token"])
            return httpx.Response(200)
        if form.get("client_id") != CLIENT_ID or form.get("client_secret") != CLIENT_SECRET:
            return httpx.Response(401, json={"error": "invalid_client"})
        access = self._next("access")
        if form["grant_type"] == "refresh_token":
            if form["refresh_token"] not in self.refresh_tokens:
                return httpx.Response(400, json={"error": "invalid_grant"})
            self.access_tokens.add(access)
            return httpx.Response(200, json={"access_token": access, "expires_in": 3600, "scope": self.granted_scope})
        asked = self._codes.pop(form["code"], None)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(form["code_verifier"].encode()).digest()).rstrip(b"=").decode()
        if asked is None or asked["code_challenge"] != challenge or asked["redirect_uri"] != form["redirect_uri"]:
            return httpx.Response(400, json={"error": "invalid_grant"})
        refresh = self._next("refresh")
        self.refresh_tokens.add(refresh)
        self.access_tokens.add(access)
        return httpx.Response(200, json={"access_token": access, "refresh_token": refresh, "expires_in": 3600,
                                         "scope": self.granted_scope})

    def _view(self, item: dict[str, Any], fields: str) -> dict[str, Any]:
        shown = {**item, "capabilities": {"canAddChildren": item["writable"], "canListChildren": True}}
        inner = re.search(r"files\((.*)\)$", fields)
        names = re.findall(r"\w+", re.sub(r"\(.*?\)", "", inner.group(1) if inner else fields))
        return {name: shown[name] for name in names if name in shown}

    def _drive(self, path: str, query: dict[str, str]) -> httpx.Response:
        if path == "/about":
            return httpx.Response(200, json={"user": {"emailAddress": self.email}})
        if path == "/drives":
            return httpx.Response(200, json={"drives": [{"id": key, "name": name} for key, name in self.drives.items()]})
        if path.startswith("/drives/"):
            return httpx.Response(200, json={"name": self.drives[path.removeprefix("/drives/")]})
        if path == "/files/generateIds":
            new = self._next("generated")
            self._ids.add(new)
            return httpx.Response(200, json={"ids": [new]})
        if path == "/files":
            return self._list(query)
        file_id = path.removeprefix("/files/")
        item = self.files.get(self.root if file_id == "root" else file_id)
        if item is None or (item.get("driveId") and query.get("supportsAllDrives") != "true"):
            return _error(404, "notFound")
        if query.get("alt") == "media":
            return httpx.Response(200, content=self.content[file_id])
        return httpx.Response(200, json=self._view(item, query["fields"]))

    def _list(self, query: dict[str, str]) -> httpx.Response:
        text = query["q"]
        assert "trashed = false" in text and int(query["pageSize"]) <= 1000
        parents = re.findall(r"'([^']+)' in parents", text)
        kinds = re.findall(r"mimeType = '([^']+)'", text)
        not_kinds = re.findall(r"mimeType != '([^']+)'", text)
        labels = re.findall(r"appProperties has \{ key='([^']+)' and value='([^']+)' \}", text)
        found = []
        for item in self.files.values():
            if item["trashed"] or (parents and not set(parents) & set(item["parents"])):
                continue
            if "sharedWithMe = true" in text and not item.get("shared"):
                continue
            if kinds and not not_kinds and item["mimeType"] not in kinds:
                continue
            if any(item["appProperties"].get(key) != value for key, value in labels):
                continue
            if item.get("driveId") and (query.get("includeItemsFromAllDrives") != "true" or query.get("supportsAllDrives") != "true"
                                        or query.get("corpora") != "drive" or query.get("driveId") != item["driveId"]):
                continue
            found.append(self._view(item, query["fields"]))
        # Small pages, so following nextPageToken is always exercised.
        start = int(query.get("pageToken", "0"))
        page: dict[str, Any] = {"files": found[start:start + 3]}
        if start + 3 < len(found):
            page["nextPageToken"] = str(start + 3)
        return httpx.Response(200, json=page)

    def _upload(self, request: httpx.Request, path: str, query: dict[str, str]) -> httpx.Response:
        if request.method != "PUT":
            assert query["uploadType"] == "resumable" and query["supportsAllDrives"] == "true"
            metadata = json.loads(request.content)
            target = path.removeprefix("/upload/drive/v3/files").strip("/")
            if request.method == "POST":
                if metadata["id"] in self.files:
                    return _error(409, "fileIdInUse")
                if metadata["id"] not in self._ids:
                    return _error(400, "invalid")
                parent = self.files.get(metadata["parents"][0])
                if parent is None:
                    return _error(404, "notFound")
                if not parent["writable"]:
                    return _error(403, "insufficientFilePermissions")
            elif request.method != "PATCH" or target not in self.files:
                return _error(404, "notFound")
            session = self._next("session")
            self._sessions[session] = {"target": target, "metadata": metadata, "fields": query["fields"], "data": b"",
                                       "size": int(request.headers["X-Upload-Content-Length"])}
            return httpx.Response(200, headers={"Location": f"https://www.googleapis.com/upload/drive/v3/files?upload_id={session}"})
        upload = self._sessions.get(query["upload_id"])
        if upload is None:
            return _error(404, "notFound")
        spread = re.fullmatch(r"bytes (?:(\d+)-(\d+)|\*)/(\d+)", request.headers["Content-Range"])
        assert spread and int(spread.group(3)) == upload["size"]
        if spread.group(1) is not None:
            assert int(spread.group(1)) == len(upload["data"]) and int(spread.group(2)) == int(spread.group(1)) + len(request.content) - 1
            upload["data"] += request.content
        if len(upload["data"]) < upload["size"]:
            assert not spread.group(1) or len(request.content) % (256 * 1024) == 0
            headers = {"Range": f"bytes=0-{len(upload['data']) - 1}"} if upload["data"] else {}
            return httpx.Response(308, headers=headers)
        file_id = upload["target"]
        if not file_id:
            meta = upload["metadata"]
            file_id = self.add(meta["name"], meta["parents"][0], None, meta["mimeType"], file_id=meta["id"], properties=meta["appProperties"])
        self.set_content(file_id, upload["data"])
        return httpx.Response(200, json=self._view(self.files[file_id], upload["fields"]))
