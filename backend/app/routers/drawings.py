from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse

from app.services.drawing_service import list_drawings, resolve_drawing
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


@router.get("")
def search_drawings(query: str = Query("", max_length=200)) -> dict[str, Any]:
    """Find drawings by part number / file name. Results never include the folder location."""
    root = _drawings_root()
    try:
        return list_drawings(root, query)
    except OSError as exc:
        raise HTTPException(status_code=503, detail="The drawing folder is not available") from exc


@router.get("/file")
def drawing_file(path: str = Query(..., max_length=1000)) -> FileResponse:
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
