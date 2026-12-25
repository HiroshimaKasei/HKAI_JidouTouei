"""Who may talk to the server: only this PC, and only the window that was used last."""

from __future__ import annotations

from pathlib import Path

from fastapi import HTTPException
from fastapi.testclient import TestClient
import pytest

import app.main as main_module
from app import config
from app.main import app
from app.services import lifecycle
from app.services.operator_session_service import OperatorSessionService


def test_only_this_pc_is_answered(monkeypatch) -> None:
    monkeypatch.setattr(main_module, "LOCAL_NAMES", {"127.0.0.1", "localhost", "::1"})
    here = f"http://127.0.0.1:{config.PORT}"
    assert config.HOST == "127.0.0.1"
    assert TestClient(app, here, client=("127.0.0.1", 5)).get("/api/health/").json()["app"] == config.APP_ID
    assert TestClient(app, here, client=("192.168.10.25", 5)).get("/api/health/").status_code == 403
    # A web page that points its own name at this PC asks for that name.
    assert TestClient(app, "http://evil.example", client=("127.0.0.1", 5)).get("/api/settings").status_code == 403


def test_the_newest_window_takes_over_and_never_locks_the_program() -> None:
    service = OperatorSessionService()
    assert not service.assert_active("")
    first = service.claim("window-a")
    assert service.claim("window-a") == first and service.assert_active(first)
    second = service.claim("window-b")
    assert service.assert_active(second) and not service.assert_active(first)


def test_only_the_program_window_can_stop_the_server(monkeypatch) -> None:
    stopped = []
    lifecycle.set_stop(lambda: stopped.append(True))
    client = TestClient(app)
    assert client.post("/api/system/quit").status_code == 403 and not lifecycle.quit_requested()
    monkeypatch.setattr(lifecycle.threading, "Timer", lambda _delay, action: type("Now", (), {"start": lambda self: action()})())
    assert client.post("/api/system/quit", headers={"X-HKAI-Window": "1"}).json() == {"ok": True}
    assert stopped == [True] and lifecycle.quit_requested()
    lifecycle.set_stop(None)
    assert client.post("/api/system/quit", headers={"X-HKAI-Window": "1"}).json() == {"ok": False}


def test_app_page_is_revalidated_so_rebuilt_frontends_are_not_served_stale(tmp_path: Path, monkeypatch) -> None:
    (tmp_path / "index.html").write_text("<!doctype html><title>app</title>", encoding="utf-8")
    (tmp_path / "inspection-camera.ico").write_bytes(b"icon")
    monkeypatch.setattr(main_module, "FRONTEND_DIST_DIR", tmp_path)

    for path in ("", "some/client/route", "inspection-camera.ico"):
        response = main_module._serve_spa_path(path)
        assert response.headers["cache-control"] == "no-cache", path

    assert Path(main_module._serve_spa_path("some/client/route").path) == tmp_path / "index.html"
    with pytest.raises(HTTPException):
        main_module._serve_spa_path("api/missing")
