from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import pytest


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
def isolated_calibration(tmp_path, monkeypatch):
    """Never let a test read or replace the workstation's real data/calibration."""
    import app.state
    from app.services.calibration_service import CalibrationService

    service = CalibrationService(tmp_path / "isolated-calibration")
    for module in ("app.state", "app.routers.calibration", "app.routers.camera"):
        monkeypatch.setattr(f"{module}.calibration_service", service)
    monkeypatch.setattr(app.state.camera_service, "_flatten", service.flatten)
    return service
