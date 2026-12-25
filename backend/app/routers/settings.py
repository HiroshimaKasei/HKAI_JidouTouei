from __future__ import annotations

from dataclasses import asdict, replace
from functools import lru_cache
import os
from pathlib import Path
import subprocess
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
import torch

from app import config
from app import state as app_state
from app.desktop import startup_status
from app.routers._operator_guard import require_operator_lock
from app.services.drawing_service import browse_folders
from app.services.google_account import GoogleError
from app.services.sam_models import describe_models, get_model_spec, model_status
from app.services.settings_service import AppSettings, SettingsValidationError, folder_problem
from app.state import sam_service, settings_service

router = APIRouter(prefix="/api/settings", tags=["settings"])

# Comes with every NVIDIA driver.
NVIDIA_DRIVER = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "nvml.dll"


class SettingsUpdate(BaseModel):
    drawings_dir: str | None = None
    export_dir: str | None = None
    export_result_pdf: bool | None = None
    export_archive: bool | None = None
    drawing_selection: str | None = None
    sam_model: str | None = None
    sam_device: str | None = None
    auto_outline: bool | None = None
    auto_update: bool | None = None
    assistant_enabled: bool | None = None
    assistant_operate: bool | None = None
    assistant_style: str | None = None
    assistant_voice: bool | None = None
    assistant_speaker: str | None = None
    assistant_ears: str | None = None
    assistant_volume: float | None = None
    mcp_enabled: bool | None = None
    mcp_operate: bool | None = None
    drawing_scale: float | None = None
    daily_size_mm: float | None = None
    daily_other_mm: float | None = None
    daily_tolerance_mm: float | None = None
    daily_area: list[float] | None = None
    drawing_source: str | None = None
    google_drawings_folder: str | None = None
    google_export_folder: str | None = None


def _folder_state(value: str, *, must_be_writable: bool = False) -> dict[str, Any]:
    if not value:
        return {"configured": False, "ok": False, "code": ""}
    code = folder_problem(value, must_be_writable=must_be_writable)
    return {"configured": True, "ok": not code, "code": code}


def _google_folder_state(folder_id: str) -> dict[str, Any]:
    """From what is known here; opening the settings must not wait for Google."""
    account = app_state.google.account.state
    ok = bool(folder_id) and account == "connected"
    return {"configured": bool(folder_id), "ok": ok, "code": "" if ok or not folder_id else f"google_{account}"}


def _check_google_folders(candidate: AppSettings, current: AppSettings) -> tuple[AppSettings, list[dict[str, str]]]:
    """Ask Google about a folder only when it was changed, and keep its name for display."""
    errors: list[dict[str, str]] = []
    for name, right in (("google_drawings", "readable"), ("google_export", "writable")):
        field = f"{name}_folder"
        folder_id = getattr(candidate, field).strip()
        if folder_id == getattr(current, field):
            continue
        path = ""
        if folder_id:
            try:
                info = app_state.google.drive.folder(folder_id)
                if not info[right]:
                    raise GoogleError("forbidden")
                path = info["path"]
            except GoogleError as exc:
                errors.append({"field": field, "code": f"google_{exc.code}"})
                continue
        candidate = replace(candidate, **{field: folder_id, f"{name}_path": path})
    return candidate, errors


@lru_cache
def program_version() -> str:
    """Commit and date of the running program; empty when this folder is not a git clone."""
    try:
        answer = subprocess.run(["git", "-C", str(config.ROOT_DIR), "log", "-1", "--format=%h (%cs)"], capture_output=True,
                                text=True, timeout=10, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.SubprocessError):
        return ""
    return answer.stdout.strip() if answer.returncode == 0 else ""


def _cuda_problem() -> str:
    """Why SAM cannot use a graphics card: not every reason is a missing one."""
    if torch.cuda.is_available():
        return ""
    if not NVIDIA_DRIVER.exists():
        return "no_card"
    return "cpu_build" if torch.version.cuda is None else "driver"


def _describe() -> dict[str, Any]:
    settings = settings_service.get()
    sam_status = sam_service.gpu_status()
    return {
        "settings": asdict(settings),
        "folders": {
            "drawings": _folder_state(settings.drawings_dir),
            "export": _folder_state(settings.export_dir, must_be_writable=True),
            "google_drawings": _google_folder_state(settings.google_drawings_folder),
            "google_export": _google_folder_state(settings.google_export_folder),
        },
        "sam": {
            "models": describe_models(),
            "download": app_state.model_downloads.status(),
            "cuda_available": bool(torch.cuda.is_available()),
            "cuda_problem": _cuda_problem(),
            "active_device": sam_status.get("active_device", "cpu"),
            "error": sam_status.get("error", ""),
        },
        "storage": {
            "projects_dir": str(config.PROJECTS_DIR),
            "models_dir": str(config.MODELS_DIR),
        },
        "program": {
            "version": program_version(),
            "update": ((startup_status.read() or {}).get("steps") or {}).get("update"),
        },
        "load_error": settings_service.load_error,
    }


@router.get("")
def read_settings() -> dict[str, Any]:
    return _describe()


@router.post("")
def update_settings(
    update: SettingsUpdate,
    _token: str = Depends(require_operator_lock),
) -> dict[str, Any]:
    current = settings_service.get()
    errors: list[dict[str, str]] = []
    candidate: AppSettings = current
    try:
        candidate = settings_service.validate(update.model_dump(exclude_none=True))
        candidate, google_errors = _check_google_folders(candidate, current)
        errors.extend(google_errors)
    except SettingsValidationError as exc:
        errors.extend(exc.errors)

    # A model or device is only checked when it is being changed, so an
    # unrelated edit still saves if the current checkpoint has gone missing.
    model_id = update.sam_model if update.sam_model is not None else current.sam_model
    if model_id != current.sam_model:
        spec = get_model_spec(model_id)
        if spec is None:
            errors.append({"field": "sam_model", "code": "invalid_choice"})
        elif model_status(spec) != "ready":
            errors.append({"field": "sam_model", "code": "model_unavailable"})
    device = update.sam_device if update.sam_device is not None else current.sam_device
    if device == "cuda" and device != current.sam_device and not torch.cuda.is_available():
        errors.append({"field": "sam_device", "code": "cuda_unavailable"})
    if errors:
        raise HTTPException(status_code=400, detail={"errors": errors})

    saved = settings_service.save(candidate)
    sam_changed = sam_service.configure(saved.sam_model, saved.sam_device)
    if (saved.google_export_folder, saved.export_result_pdf, saved.export_archive) != (
            current.google_export_folder, current.export_result_pdf, current.export_archive):
        app_state.google.uploads.kick(failed_too=True)
    app_state.assistant.apply(saved, current)
    payload = _describe()
    payload["sam_changed"] = sam_changed
    return payload


def _models() -> dict[str, Any]:
    return {"models": describe_models(), "download": app_state.model_downloads.status()}


@router.get("/sam-models")
def sam_models() -> dict[str, Any]:
    """The models and the progress of a download."""
    return _models()


@router.post("/sam-models/{model_id}/download")
def download_sam_model(model_id: str, _token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    spec = get_model_spec(model_id)
    status = model_status(spec) if spec else ""
    if status not in ("ready", "missing_checkpoint"):
        raise HTTPException(status_code=400, detail="This model cannot be downloaded")
    if status == "missing_checkpoint" and not app_state.model_downloads.start(spec):
        raise HTTPException(status_code=409, detail="Another model is being downloaded")
    return _models()


@router.post("/sam-models/download/cancel")
def cancel_sam_model_download(_token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    app_state.model_downloads.cancel()
    return _models()


@router.get("/folders")
def list_folders(path: str = Query("")) -> dict[str, Any]:
    """Folder chooser for the settings page."""
    try:
        return browse_folders(str(Path(path)) if path else "")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
