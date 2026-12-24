from __future__ import annotations

from dataclasses import asdict, replace
import ipaddress
from pathlib import Path
import socket
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel
import torch

from app import config
from app import state as app_state
from app.routers._operator_guard import require_operator_lock
from app.services.drawing_service import browse_folders
from app.services.google_account import GoogleError
from app.services.sam_models import describe_models, get_model_spec, model_status
from app.services.settings_service import AppSettings, SettingsValidationError, folder_problem
from app.state import sam_service, settings_service

router = APIRouter(prefix="/api/settings", tags=["settings"])


class SettingsUpdate(BaseModel):
    drawings_dir: str | None = None
    export_dir: str | None = None
    export_result_pdf: bool | None = None
    export_archive: bool | None = None
    drawing_selection: str | None = None
    sam_model: str | None = None
    sam_device: str | None = None
    auto_outline: bool | None = None
    drawing_source: str | None = None
    google_drawings_folder: str | None = None
    google_export_folder: str | None = None


def is_main_pc(request: Request) -> bool:
    """True only for a browser running on the main PC itself (loopback).

    This is a location check, not user authentication: anyone sitting at the
    main PC can change settings. It only works while the server is reached
    directly; behind a reverse proxy every request would look local.
    """
    host = request.client.host if request.client else ""
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    return address.is_loopback


def require_main_pc(request: Request) -> None:
    if not is_main_pc(request):
        raise HTTPException(status_code=403, detail="Settings can only be changed on the main PC")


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


def _lan_addresses() -> list[str]:
    addresses: set[str] = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, family=socket.AF_INET, type=socket.SOCK_STREAM):
            address = info[4][0]
            if address and not address.startswith("127."):
                addresses.add(address)
    except OSError:
        pass
    return sorted(addresses)


def _describe(request: Request) -> dict[str, Any]:
    settings = settings_service.get()
    local = is_main_pc(request)
    values = asdict(settings)
    if not local:
        # Folder locations, network ranges and server paths stay on the main PC.
        values["drawings_dir"] = ""
        values["export_dir"] = ""
        for name in ("google_drawings_folder", "google_drawings_path", "google_export_folder", "google_export_path"):
            values[name] = ""
    sam_status = sam_service.gpu_status()
    payload: dict[str, Any] = {
        "editable": local,
        "settings": values,
        "folders": {
            "drawings": _folder_state(settings.drawings_dir),
            "export": _folder_state(settings.export_dir, must_be_writable=True),
            "google_drawings": _google_folder_state(settings.google_drawings_folder),
            "google_export": _google_folder_state(settings.google_export_folder),
        },
        "sam": {
            "models": describe_models(),
            "cuda_available": bool(torch.cuda.is_available()),
            "active_device": sam_status.get("active_device", "cpu"),
            "error": sam_status.get("error", ""),
        },
        "network": None,
        "storage": None,
        "load_error": settings_service.load_error if local else "",
    }
    if local:
        payload["network"] = {
            "port": request.url.port or config.LAN_DEFAULT_PORT,
            "lan_addresses": _lan_addresses(),
            "trusted_cidrs": list(config.TRUSTED_LAN_CIDRS),
            "operator_lock_seconds": config.OPERATOR_LOCK_TTL_SECONDS,
        }
        payload["storage"] = {
            "projects_dir": str(config.PROJECTS_DIR),
            "models_dir": str(config.MODELS_DIR),
        }
    return payload


@router.get("")
def read_settings(request: Request) -> dict[str, Any]:
    return _describe(request)


@router.post("")
def update_settings(
    update: SettingsUpdate,
    request: Request,
    _local: None = Depends(require_main_pc),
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
    payload = _describe(request)
    payload["sam_changed"] = sam_changed
    return payload


@router.get("/folders")
def list_folders(path: str = Query(""), _local: None = Depends(require_main_pc)) -> dict[str, Any]:
    """Folder chooser for the settings page. Main PC only: it lists server folders."""
    try:
        return browse_folders(str(Path(path)) if path else "")
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc
