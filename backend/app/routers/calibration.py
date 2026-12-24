from __future__ import annotations

from typing import Any, Callable

from fastapi import APIRouter, Depends, Request
from fastapi.responses import Response
from pydantic import BaseModel

from app.routers._operator_guard import require_operator_lock
from app.routers.settings import is_main_pc, require_main_pc
from app.services.calibration_board import board_pdf
from app.services.calibration_service import CalibrationError, NativeFrame
from app.state import calibration_service, camera_service

router = APIRouter(prefix="/api/calibration", tags=["calibration"])

# Like the other settings: only from the main PC, and only by the active operator.
_GUARDS = [Depends(require_main_pc), Depends(require_operator_lock)]


class AddViewRequest(BaseModel):
    auto: bool = False


class MarginRequest(BaseModel):
    margin_squares: float = 0.0


class EnabledRequest(BaseModel):
    enabled: bool


def _status(request: Request) -> dict[str, Any]:
    source = camera_service.source_info()
    return {
        "editable": is_main_pc(request),
        **calibration_service.status(source["orientation_deg"]),
        "source": source["source"],
        "flattening": calibration_service.flattening(source["source"], source["camera_key"], source["size"]),
    }


def _frame() -> NativeFrame:
    try:
        return camera_service.native_frame()
    except RuntimeError as exc:
        raise CalibrationError("no_frame") from exc


def _answer(request: Request, action: Callable[[], dict[str, Any] | None]) -> dict[str, Any]:
    """Expected refusals (board not visible, ...) are normal answers with a code the UI explains."""
    try:
        result = action() or {"ok": True, "code": "", "params": {}}
    except CalibrationError as exc:
        result = {"ok": False, "code": exc.code, "params": exc.params}
    return {**result, "status": _status(request)}


@router.get("")
def read_status(request: Request) -> dict[str, Any]:
    return _status(request)


@router.get("/board.pdf")
def printable_board() -> Response:
    return Response(
        content=board_pdf(),
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="charuco_A3_24x16_DICT_4X4_250.pdf"'},
    )


@router.post("/detect", dependencies=_GUARDS)
def detect_board(request: Request) -> dict[str, Any]:
    return _answer(request, lambda: {"ok": True, "code": "", "params": {}, "detection": calibration_service.look(_frame())})


@router.post("/lens/views", dependencies=_GUARDS)
def add_view(req: AddViewRequest, request: Request) -> dict[str, Any]:
    return _answer(request, lambda: calibration_service.add_view(_frame(), auto=req.auto))


@router.post("/lens/views/remove-last", dependencies=_GUARDS)
def remove_last_view(request: Request) -> dict[str, Any]:
    return _answer(request, calibration_service.remove_last_view)


@router.post("/lens/views/clear", dependencies=_GUARDS)
def clear_views(request: Request) -> dict[str, Any]:
    return _answer(request, calibration_service.clear_views)


@router.post("/lens/solve", dependencies=_GUARDS)
def solve_lens(request: Request) -> dict[str, Any]:
    return _answer(request, calibration_service.solve)


@router.post("/lens/save", dependencies=_GUARDS)
def save_lens(request: Request) -> dict[str, Any]:
    return _answer(request, calibration_service.save_lens)


@router.post("/plate/detect", dependencies=_GUARDS)
def detect_plate(req: MarginRequest, request: Request) -> dict[str, Any]:
    return _answer(request, lambda: calibration_service.detect_plate(_frame(), req.margin_squares))


@router.post("/plate/preview", dependencies=_GUARDS)
def preview_plate(req: MarginRequest, request: Request) -> dict[str, Any]:
    return _answer(request, lambda: {
        "ok": True, "code": "", "params": {}, "preview": calibration_service.preview_plate(req.margin_squares)})


@router.post("/plate/save", dependencies=_GUARDS)
def save_plate(request: Request) -> dict[str, Any]:
    return _answer(request, calibration_service.save_plate)


@router.post("/plate/enabled", dependencies=_GUARDS)
def set_enabled(req: EnabledRequest, request: Request) -> dict[str, Any]:
    return _answer(request, lambda: calibration_service.set_enabled(req.enabled))
