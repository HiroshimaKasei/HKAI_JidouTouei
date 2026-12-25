from __future__ import annotations

from pathlib import Path
import tempfile
from typing import Any

import cv2
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel, Field
from fastapi.responses import JSONResponse, Response

from app.routers._operator_guard import require_operator_lock
from app.services.camera_settings import clean_controls
from app.services.ic4_camera import CameraError
from app.state import calibration_service, camera_service, sam_service

router = APIRouter(prefix="/api/camera", tags=["camera"])


class CameraOrientationRequest(BaseModel):
    orientation_deg: int


class CameraChoiceRequest(BaseModel):
    serial: str = Field("", max_length=100)  # empty: automatic


class CameraControlsRequest(BaseModel):
    values: dict[str, bool | float]
    save: bool = False


class CropRequest(BaseModel):
    x: int
    y: int
    width: int
    height: int
    enabled: bool = True


def _status() -> dict[str, object]:
    source = camera_service.source_info()
    return {
        **camera_service.status(),
        "crop": camera_service.crop(),
        "flattening": calibration_service.flattening(source["source"], source["camera_key"], source["size"]),
    }


@router.get("/status")
def status() -> dict[str, object]:
    return _status()


@router.get("/frame")
def frame(raw: bool = False, whole: bool = False) -> Response:
    """Live preview. `raw` skips straightening and crop (calibration), `whole` only the crop (choosing it)."""
    try:
        img = camera_service.get_live_preview_frame(raw=raw, whole=whole)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
    if not ok:
        raise HTTPException(status_code=500, detail="Failed to encode frame")
    return Response(content=buf.tobytes(), media_type="image/jpeg")


@router.post("/orientation")
def set_orientation(request: CameraOrientationRequest, _token: str = Depends(require_operator_lock)) -> dict[str, object]:
    try:
        camera_service.set_orientation(request.orientation_deg)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return _status()


@router.get("/devices")
def devices() -> dict[str, Any]:
    """The connected cameras. `problem` says why there can be none (no_sdk, no_driver)."""
    return camera_service.cameras()


@router.post("/device")
def choose_device(request: CameraChoiceRequest, _token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    camera_service.choose(request.serial)
    return camera_service.cameras()


@router.get("/controls")
def controls() -> dict[str, Any]:
    """The picture values of the connected camera with their limits."""
    try:
        return camera_service.controls()
    except CameraError as exc:
        raise HTTPException(status_code=503, detail=f"camera:{exc.code}") from exc


@router.post("/controls")
def set_controls(request: CameraControlsRequest, _token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    """Applied at once; `save` also keeps the values for the next start."""
    try:
        return camera_service.set_controls(clean_controls(request.values), request.save)
    except CameraError as exc:
        raise HTTPException(status_code=503, detail=f"camera:{exc.code}") from exc


@router.get("/crop")
def crop() -> dict[str, Any]:
    return camera_service.crop()


@router.post("/crop")
def set_crop(request: CropRequest, _token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    try:
        return camera_service.set_crop(request.x, request.y, request.width, request.height, request.enabled)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.post("/test-image")
async def upload_test_image(_token: str = Depends(require_operator_lock), file: UploadFile = File(...)) -> dict[str, object]:
    if not file.filename:
        raise HTTPException(status_code=400, detail="Missing filename")
    suffix = Path(file.filename).suffix.lower()
    if suffix not in {".png", ".jpg", ".jpeg", ".bmp", ".tif", ".tiff"}:
        raise HTTPException(status_code=400, detail="Unsupported image format")
    with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as tmp:
        tmp.write(await file.read())
        tmp_path = Path(tmp.name)
    try:
        camera_service.set_test_image(tmp_path, file.filename)
    finally:
        tmp_path.unlink(missing_ok=True)
    return _status()


@router.post("/capture")
def capture(_token: str = Depends(require_operator_lock)) -> JSONResponse:
    try:
        cap = camera_service.capture()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    sam_service.register_capture(cap.capture_id, cap.image)
    h, w = cap.image.shape[:2]
    ok, buf = cv2.imencode(".png", cap.image)
    if not ok:
        raise HTTPException(status_code=500, detail="Failed to encode capture image")
    return JSONResponse(
        {
            "capture_id": cap.capture_id,
            "width": w,
            "height": h,
            "mode": cap.mode,
            "flattened": cap.flattened,
            "mm_per_px": cap.mm_per_px,
            "capture_png_hex": buf.tobytes().hex(),
        }
    )


@router.post("/test-image/clear")
def clear_test_image(_token: str = Depends(require_operator_lock)) -> dict[str, object]:
    camera_service.clear_test_mode()
    return _status()
