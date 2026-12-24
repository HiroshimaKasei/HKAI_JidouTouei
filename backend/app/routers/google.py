from __future__ import annotations

from datetime import datetime
import hashlib
import json
import logging
from pathlib import Path
import shutil
from typing import Any
from uuid import uuid4
import zipfile

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile
from fastapi.responses import HTMLResponse
from pydantic import BaseModel

from app import config
from app import state as app_state
from app.routers._operator_guard import require_operator_lock
from app.routers.settings import is_main_pc, require_main_pc
from app.services.google_account import MAX_CLIENT_FILE_BYTES, SIGN_IN_CODES, GoogleError
from app.services.google_drive import folder_id_from
from app.services.project_service import MAX_ARCHIVE_BYTES

router = APIRouter(prefix="/api/google", tags=["google"])
CALLBACK = "/api/google/callback"
_MAIN_PC_OPERATOR = [Depends(require_main_pc), Depends(require_operator_lock)]


class _HideSignInAnswer(logging.Filter):
    """Keep the one-time sign-in code out of the server's access log."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(f"{CALLBACK}?..." if isinstance(value, str) and value.startswith(f"{CALLBACK}?") else value
                                for value in record.args)
        return True


logging.getLogger("uvicorn.access").addFilter(_HideSignInAnswer())


def google_http_error(exc: GoogleError) -> HTTPException:
    """The UI shows its own text for "google:<code>"."""
    if exc.retry or exc.code in SIGN_IN_CODES:
        status = 503
    else:
        status = {"not_found": 404, "forbidden": 403, "too_large": 413}.get(exc.code, 400)
    return HTTPException(status_code=status, detail=f"google:{exc.code}")


@router.get("")
def google_status(request: Request) -> dict[str, Any]:
    if is_main_pc(request):
        return {"editable": True, **app_state.google.account.status()}
    # Which account and client are used stays on the main PC.
    return {"editable": False, "state": app_state.google.account.state, "email": "", "connected_at": "",
            "client_id": "", "signing_in": False, "error": ""}


@router.post("/client", dependencies=_MAIN_PC_OPERATOR)
async def set_client(request: Request, file: UploadFile = File(...)) -> dict[str, Any]:
    raw = await file.read(MAX_CLIENT_FILE_BYTES + 1)
    try:
        app_state.google.account.set_client(raw)
    except GoogleError as exc:
        raise google_http_error(exc) from exc
    return google_status(request)


@router.post("/connect", dependencies=_MAIN_PC_OPERATOR)
def connect(request: Request) -> dict[str, str]:
    # Google accepts this address for desktop clients only as the loopback IP.
    server = request.scope.get("server") or ("", config.LAN_DEFAULT_PORT)
    try:
        return {"auth_url": app_state.google.account.start_sign_in(f"http://127.0.0.1:{server[1]}{CALLBACK}")}
    except GoogleError as exc:
        raise google_http_error(exc) from exc


@router.post("/connect/cancel", dependencies=_MAIN_PC_OPERATOR)
def cancel_connect(request: Request) -> dict[str, Any]:
    app_state.google.account.cancel_sign_in()
    return google_status(request)


_PAGE = """<!doctype html><html lang="ja"><meta charset="utf-8"><title>AI自動投影</title>
<style>body{{font:16px/1.8 "Noto Sans JP","Yu Gothic UI",sans-serif;margin:15vh auto;max-width:36em;padding:0 24px;color:#1f2d3a}}
h1{{font-size:22px}}small{{color:#5c6b78}}</style><h1>{ja}</h1><p>{ja_next}</p><small>{en}</small></html>"""


@router.get("/callback", dependencies=[Depends(require_main_pc)], include_in_schema=False)
def callback(state: str = Query("", max_length=200), code: str = Query("", max_length=2000),
             error: str = Query("", max_length=200)) -> HTMLResponse:
    """Google sends the browser back here. Only a sign-in started in the settings is accepted."""
    try:
        app_state.google.account.finish_sign_in(state, code, error)
    except GoogleError:
        # The reason is shown in the settings; nothing from the address is repeated here.
        page = _PAGE.format(ja="Google に接続できませんでした", ja_next="このタブを閉じて、AI自動投影の設定画面で理由を確認してください。",
                            en="Not connected to Google. Close this tab and check the reason in the settings.")
        return HTMLResponse(page, status_code=400, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})
    app_state.google.forget_listings()
    app_state.google.uploads.kick()
    page = _PAGE.format(ja="Google に接続しました", ja_next="このタブを閉じて、AI自動投影の設定画面に戻ってください。",
                        en="Connected to Google. Close this tab and return to the settings.")
    return HTMLResponse(page, headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"})


@router.post("/disconnect", dependencies=_MAIN_PC_OPERATOR)
def disconnect(request: Request) -> dict[str, Any]:
    app_state.google.account.disconnect()
    app_state.google.forget_listings()
    return google_status(request)


@router.get("/folders", dependencies=[Depends(require_main_pc)])
def folders(parent: str = Query("", max_length=200)) -> dict[str, Any]:
    try:
        return app_state.google.drive.browse(parent)
    except GoogleError as exc:
        raise google_http_error(exc) from exc


@router.get("/folder", dependencies=[Depends(require_main_pc)])
def folder_from_link(link: str = Query(..., max_length=500)) -> dict[str, Any]:
    try:
        return app_state.google.drive.folder(folder_id_from(link))
    except GoogleError as exc:
        raise google_http_error(exc) from exc


# -- saved inspections --
class OpenRequest(BaseModel):
    file_id: str


def _save_folder() -> str:
    folder = app_state.settings_service.get().google_export_folder
    if not folder:
        raise HTTPException(status_code=404, detail="google:no_folder")
    return folder


@router.get("/projects")
def saved_projects(query: str = Query("", max_length=200)) -> dict[str, Any]:
    """Project files (.hkai) in the Drive save folder."""
    try:
        return app_state.google.projects.search(_save_folder(), query)
    except GoogleError as exc:
        raise google_http_error(exc) from exc


def _md5(path: Path) -> str:
    digest = hashlib.md5(usedforsecurity=False)
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


@router.post("/projects/open")
def open_saved_project(req: OpenRequest, _token: str = Depends(require_operator_lock)) -> dict[str, str]:
    """Bring a project file from Drive to this PC so it can be edited.

    A project already on this PC is never replaced: the same or a newer local
    version is opened as it is, and a version changed elsewhere becomes a copy.
    """
    google, projects = app_state.google, app_state.project_service
    folder = _save_folder()
    try:
        found = google.projects.get(folder, req.file_id)
        with projects.upload_spool() as spool:
            archive = spool / "archive.hkai"
            google.drive.download(found["id"], archive, MAX_ARCHIVE_BYTES, str(found.get("md5Checksum", "")))
            digest = _md5(archive)
            project_id = projects.archive_project_id(archive)
            local = projects.project_dir(project_id)
            if not local.exists():
                projects.import_archive(archive)
                shutil.copyfile(archive, local / f"{project_id}.hkai")
                google.uploads.adopt(project_id, folder, {**found, "md5Checksum": digest})
                return {"project_id": project_id, "result": "imported"}
            local_archive = local / f"{project_id}.hkai"
            if local_archive.is_file() and _md5(local_archive) == digest:
                google.uploads.adopt(project_id, folder, {**found, "md5Checksum": digest})
                return {"project_id": project_id, "result": "same"}
            if google.uploads.last_md5(project_id, folder) == digest:
                return {"project_id": project_id, "result": "local_newer"}
            copy_id = f"{project_id}-drive-{datetime.now():%Y%m%d%H%M%S}-{uuid4().hex[:4]}"
            projects.import_archive(archive, as_id=copy_id)
            return {"project_id": copy_id, "result": "copy"}
    except GoogleError as exc:
        raise google_http_error(exc) from exc
    except (ValueError, KeyError, json.JSONDecodeError, zipfile.BadZipFile) as exc:
        raise HTTPException(status_code=400, detail="google:not_a_project") from exc


@router.get("/uploads")
def uploads(project_id: str = Query("", max_length=200)) -> dict[str, Any]:
    return app_state.google.uploads.status(project_id)


@router.post("/uploads/retry")
def retry_uploads(_token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    app_state.google.uploads.kick(failed_too=True)
    return app_state.google.uploads.status()
