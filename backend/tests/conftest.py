from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pytest

from app.services import ic4_camera

# No test may open a camera that happens to be connected. Imported before app.state, which starts the camera thread.
ic4_camera.ic4 = None


@pytest.fixture(autouse=True)
def isolated_settings(tmp_path, monkeypatch):
    """Never let a test read or write the workstation's real data/settings.json.

    Without this, a save test on a configured PC would copy its fixture files
    into the real export folder.
    """
    from app.services.settings_service import SettingsService

    service = SettingsService(tmp_path / "isolated-settings.json")
    for module in ("app.state", "app.routers.project", "app.routers.settings", "app.routers.drawings"):
        monkeypatch.setattr(f"{module}.settings_service", service)
    return service


@pytest.fixture(autouse=True)
def isolated_google(tmp_path, monkeypatch, isolated_settings):
    """Never let a test use the workstation's Google account or reach the internet."""
    import httpx

    import app.state
    from app.services.google_account import GoogleAccount
    from app.services.google_services import GoogleServices, upload_target

    def refuse(request):
        raise AssertionError(f"unexpected Google request: {request.method} {request.url}")

    root = tmp_path / "isolated-google"
    account = GoogleAccount(root, httpx.Client(transport=httpx.MockTransport(refuse)))
    services = GoogleServices(lambda: upload_target(isolated_settings.get()), app.state.project_service.project_dir,
                              account, root, background=False)
    monkeypatch.setattr("app.state.google", services)
    monkeypatch.setattr("app.config.GOOGLE_DIR", root)
    return services


@pytest.fixture(autouse=True)
def isolated_model_downloads(monkeypatch):
    """Never let a test download a real model."""
    import app.state
    from app.services.model_download import ModelDownloads

    def refuse():
        raise AssertionError("unexpected model download")

    downloads = ModelDownloads(http=refuse, waits=())
    monkeypatch.setattr(app.state, "model_downloads", downloads)
    return downloads


@pytest.fixture(autouse=True)
def isolated_calibration(tmp_path, monkeypatch):
    """Never let a test read or replace the workstation's real data/calibration."""
    import app.state
    from app.services.calibration_service import CalibrationService

    service = CalibrationService(tmp_path / "isolated-calibration")
    for module in ("app.state", "app.routers.calibration", "app.routers.camera"):
        monkeypatch.setattr(f"{module}.calibration_service", service)
    monkeypatch.setattr(app.state.camera_service, "_flatten", service.flatten)
    monkeypatch.setattr(app.state.camera_service, "_plate_id", service.plate_id)
    monkeypatch.setattr(app.state.camera_service, "_mm_per_px", service.mm_per_px)
    return service


@pytest.fixture(autouse=True)
def isolated_daily_check(tmp_path, monkeypatch, isolated_settings, isolated_calibration):
    """Never let a test write into the workstation's record of daily checks."""
    import app.state
    from app.services.daily_check import DailyCheck

    check = DailyCheck(isolated_settings.get, app.state.camera_service, app.state.sam_service, isolated_calibration, tmp_path / "isolated-daily")
    monkeypatch.setattr(app.state, "daily_check", check)
    return check


@pytest.fixture(autouse=True)
def isolated_camera(tmp_path, monkeypatch):
    """Never let a test read or replace the workstation's real data/camera.json."""
    import app.state
    from app.services.camera_settings import CameraSettingsStore

    store = CameraSettingsStore(tmp_path / "isolated-camera.json")
    monkeypatch.setattr(app.state.camera_service, "_store", store)
    return store


@pytest.fixture(autouse=True)
def test_client_counts_as_this_pc(monkeypatch):
    """TestClient calls itself "testclient" and asks for "testserver"; real requests must be local."""
    import app.main

    monkeypatch.setattr(app.main, "LOCAL_NAMES", app.main.LOCAL_NAMES | {"testclient", "testserver"})


@pytest.fixture(autouse=True)
def isolated_assistant(tmp_path, monkeypatch, isolated_settings):
    """No test may start the real AI model, download it, or write the workstation's command log."""
    import app.state
    from app import config
    from app.assistant.service import Assistant

    class NoCard:
        def memory(self):
            return None

        name = driver = memory

    def refuse():
        raise AssertionError("unexpected download for the assistant")

    monkeypatch.setattr(config, "LOG_DIR", tmp_path / "isolated-logs")
    assistant = Assistant(isolated_settings.get, NoCard())
    assistant.local.download._http = refuse
    assistant.local.voice.server_class = refuse
    monkeypatch.setattr(app.state, "assistant", assistant)
    yield assistant
    assistant.close()
