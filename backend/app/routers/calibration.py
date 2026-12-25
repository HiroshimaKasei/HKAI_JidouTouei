from __future__ import annotations

from typing import Any, Callable

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from pydantic import BaseModel

from app import state as app_state
from app.routers._operator_guard import require_operator_lock
from app.routers.daily_check import measuring_errors
from app.services.calibration_board import board_pdf
from app.services.calibration_service import CalibrationError, NativeFrame
from app.state import calibration_service, camera_service

router = APIRouter(prefix="/api/calibration", tags=["calibration"])

_GUARDS = [Depends(require_operator_lock)]


class AddViewRequest(BaseModel):
    auto: bool = False


class MarginRequest(BaseModel):
    margin_squares: float = 0.0


class EnabledRequest(BaseModel):
    enabled: bool


class AreaRequest(BaseModel):
    # Where in the picture the reference piece lies; the frame of the daily check when it is not given.
    area: list[float] | None = None


def _status() -> dict[str, Any]:
    source = camera_service.source_info()
    picture = source["source"], source["camera_key"], source["size"]
    flattening = calibration_service.flattening(*picture)
    return {
        **calibration_service.status(source["orientation_deg"]),
        "source": source["source"],
        "flattening": flattening,
        "scale_use": calibration_service.scale(*picture, flattening["state"] == "on"),
    }


def _frame() -> NativeFrame:
    try:
        return camera_service.native_frame()
    except RuntimeError as exc:
        raise CalibrationError("no_frame") from exc


def _answer(action: Callable[[], dict[str, Any] | None]) -> dict[str, Any]:
    """Expected refusals (board not visible, ...) are normal answers with a code the UI explains."""
    try:
        result = action() or {"ok": True, "code": "", "params": {}}
    except CalibrationError as exc:
        result = {"ok": False, "code": exc.code, "params": exc.params}
    return {**result, "status": _status()}


@router.get("")
def read_status() -> dict[str, Any]:
    return _status()


@router.get("/board.pdf")
def printable_board() -> Response:
    return Response(
        content=board_pdf(),
        media_type="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="charuco_A3_24x16_DICT_4X4_250.pdf"'},
    )


@router.post("/detect", dependencies=_GUARDS)
def detect_board() -> dict[str, Any]:
    return _answer(lambda: {"ok": True, "code": "", "params": {}, "detection": calibration_service.look(_frame())})


@router.post("/lens/views", dependencies=_GUARDS)
def add_view(req: AddViewRequest) -> dict[str, Any]:
    return _answer(lambda: calibration_service.add_view(_frame(), auto=req.auto))


@router.post("/lens/views/remove-last", dependencies=_GUARDS)
def remove_last_view() -> dict[str, Any]:
    return _answer(calibration_service.remove_last_view)


@router.post("/lens/views/clear", dependencies=_GUARDS)
def clear_views() -> dict[str, Any]:
    return _answer(calibration_service.clear_views)


@router.post("/lens/solve", dependencies=_GUARDS)
def solve_lens() -> dict[str, Any]:
    return _answer(calibration_service.solve)


@router.post("/lens/save", dependencies=_GUARDS)
def save_lens() -> dict[str, Any]:
    return _answer(calibration_service.save_lens)


@router.post("/plate/detect", dependencies=_GUARDS)
def detect_plate(req: MarginRequest) -> dict[str, Any]:
    return _answer(lambda: calibration_service.detect_plate(_frame(), req.margin_squares))


@router.post("/plate/preview", dependencies=_GUARDS)
def preview_plate(req: MarginRequest) -> dict[str, Any]:
    return _answer(lambda: {
        "ok": True, "code": "", "params": {}, "preview": calibration_service.preview_plate(req.margin_squares)})


@router.post("/plate/save", dependencies=_GUARDS)
def save_plate() -> dict[str, Any]:
    return _answer(calibration_service.save_plate)


@router.post("/plate/enabled", dependencies=_GUARDS)
def set_enabled(req: EnabledRequest) -> dict[str, Any]:
    return _answer(lambda: calibration_service.set_enabled(req.enabled))


@router.post("/scale/measure", dependencies=_GUARDS)
def measure_scale(req: AreaRequest) -> dict[str, Any]:
    """Measures the reference piece of the daily check. Nothing is used before /scale/save."""
    with measuring_errors():
        return _answer(lambda: app_state.daily_check.measure_scale(req.area))


@router.post("/scale/save", dependencies=_GUARDS)
def save_scale() -> dict[str, Any]:
    return _answer(calibration_service.save_scale)
