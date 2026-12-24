"""Google sign-in for the main PC (OAuth 2.0 for desktop apps, loopback + PKCE).

The company creates its own OAuth client of type "Desktop app" and loads its
JSON file in the settings. Sign-in happens in the browser on the main PC; the
answer comes back to 127.0.0.1. The refresh token and the client secret are
encrypted with Windows DPAPI for the Windows user that runs the server and are
never sent to any browser.
"""
from __future__ import annotations

import base64
import ctypes
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import tempfile
import threading
import time
from typing import Any, Protocol
from urllib.parse import urlencode

import certifi
import httpx

from app import config

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
ABOUT_URL = "https://www.googleapis.com/drive/v3/about"
# Saving into a folder the company already has needs write access outside files
# created by this app, which only the full Drive scope is documented to give.
SCOPE = "https://www.googleapis.com/auth/drive"
SIGN_IN_SECONDS = 600
MAX_CLIENT_FILE_BYTES = 64 * 1024


class GoogleError(Exception):
    """A Google problem with a short code the UI can explain. `retry` = may pass by itself."""

    def __init__(self, code: str, retry: bool = False, detail: str = "") -> None:
        super().__init__(detail or code)
        self.code = code
        self.retry = retry


# Codes that only a person signing in (or loading a client file) can solve.
SIGN_IN_CODES = {"no_client", "not_connected", "reconnect", "client_rejected"}


class Vault(Protocol):
    def protect(self, data: bytes) -> bytes: ...
    def unprotect(self, data: bytes) -> bytes: ...


class _Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_ulong), ("data", ctypes.POINTER(ctypes.c_char))]


class DpapiVault:
    """Windows Data Protection API, bound to the current Windows user."""

    _NO_UI = 0x1

    def _call(self, name: str, data: bytes) -> bytes:
        if os.name != "nt":
            raise GoogleError("storage", detail="Google sign-in needs Windows to protect the token")
        source = ctypes.create_string_buffer(data, len(data))
        blob_in = _Blob(len(data), ctypes.cast(source, ctypes.POINTER(ctypes.c_char)))
        blob_out = _Blob()
        function = getattr(ctypes.windll.crypt32, name)
        if not function(ctypes.byref(blob_in), None, None, None, None, self._NO_UI, ctypes.byref(blob_out)):
            raise GoogleError("storage", detail=f"{name} failed")
        try:
            return ctypes.string_at(blob_out.data, blob_out.size)
        finally:
            free = ctypes.windll.kernel32.LocalFree
            free.argtypes = [ctypes.c_void_p]
            free(ctypes.cast(blob_out.data, ctypes.c_void_p))

    def protect(self, data: bytes) -> bytes:
        return self._call("CryptProtectData", data)

    def unprotect(self, data: bytes) -> bytes:
        return self._call("CryptUnprotectData", data)


def write_json(path: Path, value: Any) -> None:
    """Replace a small state file in one step, so a crash never leaves half of it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", delete=False, dir=str(path.parent), suffix=".tmp", encoding="utf-8") as tmp:
        json.dump(value, tmp, ensure_ascii=False, indent=2)
        temporary = Path(tmp.name)
    try:
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def make_http_client() -> httpx.Client:
    # Public roots plus the Windows store: company networks may add their own.
    context = ssl.create_default_context()
    context.load_verify_locations(certifi.where())
    return httpx.Client(verify=context, timeout=httpx.Timeout(60.0, connect=10.0))


def parse_client_file(raw: bytes) -> tuple[str, str]:
    """(client id, client secret) from the JSON file downloaded from Google Cloud."""
    if len(raw) > MAX_CLIENT_FILE_BYTES:
        raise GoogleError("client_invalid")
    try:
        data = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise GoogleError("client_invalid") from exc
    if not isinstance(data, dict):
        raise GoogleError("client_invalid")
    if "web" in data and "installed" not in data:
        raise GoogleError("client_web")
    block = data.get("installed")
    client_id = block.get("client_id") if isinstance(block, dict) else None
    secret = block.get("client_secret", "") if isinstance(block, dict) else ""
    if (not isinstance(client_id, str) or not isinstance(secret, str)
            or not re.fullmatch(r"[A-Za-z0-9._-]+\.apps\.googleusercontent\.com", client_id)):
        raise GoogleError("client_invalid")
    return client_id, secret


class GoogleAccount:
    def __init__(self, root: Path | None = None, http: httpx.Client | None = None, vault: Vault | None = None) -> None:
        self._path = (root if root is not None else config.GOOGLE_DIR) / "account.json"
        self._http = http
        self._vault: Vault = vault or DpapiVault()
        self._lock = threading.RLock()
        self._access_token = ""
        self._access_until = 0.0
        self._sign_ins: dict[str, dict[str, Any]] = {}
        self._last_error = ""
        self._client_id = ""
        self._secret = ""
        self._refresh_token = ""
        self._email = ""
        self._connected_at = ""
        # The stored sign-in no longer works; the operator has to sign in again.
        self._reconnect = False
        self._load()

    # -- storage --
    def _load(self) -> None:
        if not self._path.is_file():
            return
        try:
            data = json.loads(self._path.read_text(encoding="utf-8"))
            self._client_id = str(data.get("client_id", ""))
            self._email = str(data.get("email", ""))
            self._connected_at = str(data.get("connected_at", ""))
            self._reconnect = bool(data.get("reconnect", False))
            kept = json.loads(self._vault.unprotect(base64.b64decode(data.get("protected", ""))))
            self._secret = str(kept.get("client_secret", ""))
            self._refresh_token = str(kept.get("refresh_token", ""))
        except (OSError, ValueError, AttributeError, GoogleError):
            # Damaged, or written by another Windows user: ask to set it up again.
            self._secret = self._refresh_token = ""
            self._last_error = "storage"
            self._reconnect = bool(self._email)

    def _store(self) -> None:
        kept = json.dumps({"client_secret": self._secret, "refresh_token": self._refresh_token}).encode("utf-8")
        write_json(self._path, {
            "client_id": self._client_id,
            "email": self._email,
            "connected_at": self._connected_at,
            "reconnect": self._reconnect,
            "protected": base64.b64encode(self._vault.protect(kept)).decode("ascii"),
        })

    @property
    def http(self) -> httpx.Client:
        with self._lock:
            if self._http is None:
                self._http = make_http_client()
            return self._http

    # -- state --
    @property
    def state(self) -> str:
        with self._lock:
            if not self._client_id:
                return "no_client"
            if self._reconnect:
                return "reconnect"
            return "connected" if self._refresh_token else "signed_out"

    def status(self) -> dict[str, Any]:
        with self._lock:
            now = time.time()
            self._sign_ins = {key: item for key, item in self._sign_ins.items() if item["until"] > now}
            return {
                "state": self.state,
                "email": self._email if self._refresh_token or self._reconnect else "",
                "connected_at": self._connected_at if self._refresh_token else "",
                "client_id": self._client_id,
                "signing_in": bool(self._sign_ins),
                "error": self._last_error,
            }

    def set_client(self, raw: bytes) -> None:
        client_id, secret = parse_client_file(raw)
        with self._lock:
            if client_id != self._client_id:
                # A token belongs to the client that asked for it.
                self._forget_tokens()
            self._client_id, self._secret = client_id, secret
            self._last_error = ""
            self._store()

    def _forget_tokens(self) -> None:
        self._refresh_token = self._access_token = ""
        self._access_until = 0.0
        self._email = self._connected_at = ""
        self._reconnect = False
        self._sign_ins.clear()

    # -- sign-in --
    def start_sign_in(self, redirect_uri: str) -> str:
        """The Google page to open. The answer must return within ten minutes."""
        with self._lock:
            if not self._client_id:
                raise GoogleError("no_client")
            state = secrets.token_urlsafe(32)
            verifier = secrets.token_urlsafe(64)
            self._sign_ins = {state: {"verifier": verifier, "redirect_uri": redirect_uri, "until": time.time() + SIGN_IN_SECONDS}}
            self._last_error = ""
            challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
            query = {
                "client_id": self._client_id,
                "redirect_uri": redirect_uri,
                "response_type": "code",
                "scope": SCOPE,
                "state": state,
                "code_challenge": challenge,
                "code_challenge_method": "S256",
                "access_type": "offline",
                "prompt": "consent",
            }
            if self._email:
                query["login_hint"] = self._email
            return f"{AUTH_URL}?{urlencode(query)}"

    def cancel_sign_in(self) -> None:
        with self._lock:
            self._sign_ins.clear()

    def finish_sign_in(self, state: str, code: str, error: str = "") -> None:
        with self._lock:
            # Single use, and only for a sign-in started from the settings.
            pending = self._sign_ins.pop(state, None) if state else None
            if pending is None or pending["until"] < time.time():
                raise GoogleError("state")
            try:
                if error or not code:
                    raise GoogleError("denied" if error == "access_denied" else "sign_in_failed")
                answer = self._token_request({
                    "grant_type": "authorization_code",
                    "code": code,
                    "code_verifier": pending["verifier"],
                    "redirect_uri": pending["redirect_uri"],
                })
                refresh, access = answer.get("refresh_token", ""), answer.get("access_token", "")
                if SCOPE not in str(answer.get("scope", "")).split():
                    # Google lets people untick single permissions.
                    self._revoke(refresh or access)
                    raise GoogleError("scope_missing")
                if not refresh or not access:
                    raise GoogleError("sign_in_failed")
                email = self._read_email(access)
            except GoogleError as exc:
                self._last_error = exc.code
                raise
            self._refresh_token, self._access_token = refresh, access
            self._access_until = time.time() + float(answer.get("expires_in", 0))
            self._email = email
            self._connected_at = datetime.now().astimezone().isoformat(timespec="seconds")
            self._reconnect = False
            self._last_error = ""
            self._store()

    def _read_email(self, access_token: str) -> str:
        try:
            response = self.http.get(ABOUT_URL, params={"fields": "user(emailAddress)"},
                                     headers={"Authorization": f"Bearer {access_token}"})
        except httpx.TransportError as exc:
            raise GoogleError("offline", retry=True) from exc
        if response.status_code == 403 and "accessNotConfigured" in response.text:
            raise GoogleError("api_disabled")
        if response.status_code != 200:
            raise GoogleError("sign_in_failed", detail=f"about: HTTP {response.status_code}")
        return str(response.json().get("user", {}).get("emailAddress", ""))

    def disconnect(self) -> None:
        with self._lock:
            token = self._refresh_token
            self._forget_tokens()
            self._last_error = ""
            if self._client_id:
                self._store()
        if token:
            self._revoke(token)

    def _revoke(self, token: str) -> None:
        if not token:
            return
        try:
            self.http.post(REVOKE_URL, data={"token": token})
        except httpx.TransportError:
            pass  # Already forgotten here; the user can also remove access at Google.

    # -- tokens --
    def _token_request(self, fields: dict[str, str]) -> dict[str, Any]:
        data = {"client_id": self._client_id, **fields}
        if self._secret:
            data["client_secret"] = self._secret
        try:
            response = self.http.post(TOKEN_URL, data=data)
        except httpx.TransportError as exc:
            raise GoogleError("offline", retry=True) from exc
        try:
            answer = response.json()
        except ValueError:
            answer = {}
        if response.status_code == 200 and isinstance(answer, dict):
            return answer
        reason = str(answer.get("error", "")) if isinstance(answer, dict) else ""
        if response.status_code >= 500 or response.status_code == 429:
            raise GoogleError("busy", retry=True)
        if reason in {"invalid_client", "unauthorized_client", "deleted_client"}:
            raise GoogleError("client_rejected")
        if reason == "invalid_grant":
            raise GoogleError("reconnect")
        raise GoogleError("sign_in_failed", detail=reason or f"token: HTTP {response.status_code}")

    def access_token(self, renew: bool = False) -> str:
        with self._lock:
            if not self._client_id:
                raise GoogleError("no_client")
            if self._reconnect:
                raise GoogleError("reconnect")
            if not self._refresh_token:
                raise GoogleError("not_connected")
            if self._access_token and not renew and time.time() < self._access_until - 60:
                return self._access_token
            try:
                answer = self._token_request({"grant_type": "refresh_token", "refresh_token": self._refresh_token})
            except GoogleError as exc:
                if exc.code == "reconnect":
                    self._reconnect = True
                    self._access_token = ""
                    self._store()
                raise
            self._access_token = str(answer.get("access_token", ""))
            self._access_until = time.time() + float(answer.get("expires_in", 0))
            if answer.get("refresh_token"):
                self._refresh_token = str(answer["refresh_token"])
                self._store()
            if not self._access_token:
                raise GoogleError("busy", retry=True)
            return self._access_token
