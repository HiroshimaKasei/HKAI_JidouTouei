from __future__ import annotations

from pathlib import Path
import tempfile

import cv2
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel
from fastapi.responses import JSONResponse, Response

from app.routers._operator_guard import require_operator_lock
from app.state import calibration_service, camera_service, sam_service

router = APIRouter(prefix="/api/camera", tags=["camera"])


class CameraOrientationRequest(BaseModel):
    orientation_deg: int


def _status() -> dict[str, object]:
    source = camera_service.source_info()
    return {
        **camera_service.status(),
        "flattening": calibration_service.flattening(source["source"], source["camera_key"], source["size"]),
    }


@router.get("/status")
def status() -> dict[str, object]:
    return _status()


@router.get("/frame")
def frame(raw: bool = False) -> Response:
    """Live preview. `raw` skips flattening and cropping (calibration page)."""
    try:
        img = camera_service.get_live_preview_frame(raw=raw)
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
        camera_service.set_test_image(tmp_path)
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
            "capture_png_hex": buf.tobytes().hex(),
        }
    )


@router.post("/test-image/clear")
def clear_test_image(_token: str = Depends(require_operator_lock)) -> dict[str, object]:
    camera_service.clear_test_mode()
    return _status()
