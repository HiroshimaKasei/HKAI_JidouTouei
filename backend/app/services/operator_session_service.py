from __future__ import annotations

import secrets
import threading


class OperatorSessionService:
    """The program window that works with the camera and the inspection.

    A window claims a token and sends it with every change. The newest window wins, so a window that crashed
    never locks the program. The token travels in a header that a browser does not let other web pages send
    here, which keeps those from operating the program.
    """

    def __init__(self) -> None:
        self._client_id = ""
        self._token = ""
        self._lock = threading.Lock()

    def claim(self, client_id: str = "") -> str:
        client_id = client_id.strip()
        with self._lock:
            if not self._token or not client_id or client_id != self._client_id:
                self._client_id, self._token = client_id, secrets.token_urlsafe(32)
            return self._token

    def assert_active(self, token: str) -> bool:
        with self._lock:
            return bool(self._token) and secrets.compare_digest(self._token.encode(), token.encode())
