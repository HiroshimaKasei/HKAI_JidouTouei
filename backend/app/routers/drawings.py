from __future__ import annotations

from pathlib import Path
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from app import config
from app import state as app_state
from app.routers.google import google_http_error
from app.services.drawing_service import MAX_DRAWING_BYTES, list_drawings, resolve_drawing
from app.services.google_account import GoogleError
from app.services.settings_service import folder_problem
from app.state import settings_service

router = APIRouter(prefix="/api/drawings", tags=["drawings"])


def _drawings_root() -> Path:
    settings = settings_service.get()
    if not settings.drawings_dir or settings.drawing_selection == "upload":
        raise HTTPException(status_code=404, detail="No drawing folder is configured")
    if folder_problem(settings.drawings_dir):
        raise HTTPException(status_code=503, detail="The drawing folder is not available")
    return Path(settings.drawings_dir)


def _google_folder() -> str:
    """The Drive folder when drawings come from Google Drive, otherwise empty."""
    settings = settings_service.get()
    if settings.drawing_source != "google":
        return ""
    if not settings.google_drawings_folder or settings.drawing_selection == "upload":
        raise HTTPException(status_code=404, detail="No drawing folder is configured")
    return settings.google_drawings_folder


def _google_drawing(folder: str, file_id: str) -> FileResponse:
    target = config.GOOGLE_DIR / "opening" / f"{uuid4().hex}.pdf"
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        found = app_state.google.drawings.get(folder, file_id)
        app_state.google.drive.download(found["id"], target, MAX_DRAWING_BYTES, str(found.get("md5Checksum", "")))
    except GoogleError as exc:
        target.unlink(missing_ok=True)
        raise google_http_error(exc) from exc
    return FileResponse(path=target, media_type="application/pdf", filename=found["name"],
                        background=BackgroundTask(target.unlink, missing_ok=True))


@router.get("")
def search_drawings(query: str = Query("", max_length=200)) -> dict[str, Any]:
    """Find drawings by part number / file name. Results never include the folder location."""
    folder = _google_folder()
    if folder:
        try:
            result = app_state.google.drawings.search(folder, query)
        except GoogleError as exc:
            raise google_http_error(exc) from exc
        return {"drawings": result["files"], "truncated": result["truncated"]}
    root = _drawings_root()
    try:
        return list_drawings(root, query)
    except OSError as exc:
        raise HTTPException(status_code=503, detail="The drawing folder is not available") from exc


@router.get("/file")
def drawing_file(path: str = Query(..., max_length=1000)) -> FileResponse:
    folder = _google_folder()
    if folder:
        return _google_drawing(folder, path)
    root = _drawings_root()
    try:
        target = resolve_drawing(root, path)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except OSError as exc:
        raise HTTPException(status_code=503, detail="The drawing folder is not available") from exc
    return FileResponse(path=target, media_type="application/pdf", filename=target.name)
