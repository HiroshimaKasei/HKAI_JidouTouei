"""Lens calibration, and the plate reference used to flatten and crop captures.

Two steps with the same A3 board (see `calibration_board`):

1. Lens: the board is moved around in front of the camera; the views give the
   camera matrix and distortion.
2. Plate: the board lies once on the inspection plate. Its corners give the
   homography that turns the picture into a straight-down view, and its outline
   is the crop. The board is removed afterwards.

Everything is stored in *unrotated* camera pixels. The display orientation is
applied when the maps are built, so a flattened picture keeps the orientation
of the normal preview and is never rotated twice.

The result is a flattened picture, not a measuring scale: no millimetre value
is derived from it.
"""

from __future__ import annotations

import base64
from dataclasses import dataclass, field
from datetime import datetime
import json
import math
import os
from pathlib import Path
import tempfile
import threading
from typing import Any
from uuid import uuid4

import cv2
import numpy as np

from app import config
from app.services.calibration_board import (
    COLS,
    ROWS,
    BoardDetection,
    corner_grid,
    describe_board,
    detect,
    is_well_spread,
)

# Same rules as HKAI_AIKENSA (IntrinsicsOptions / HomographyOptions).
MIN_VIEWS = 8
MIN_VIEW_CORNERS = 12
MIN_MOVE_PX = 8.0
LENS_MAX_RMS_PX = 1.0
PLATE_RANSAC_PX = 5.0
PLATE_MAX_RMS_PX = 1.5

MAX_VIEWS = 40
STILL_PX = 3.0
MIN_COVERAGE = 0.85
MIN_TILT_DEG = 10.0
MIN_TILTED_VIEWS = 3
COVERAGE_GRID = (6, 4)  # columns x rows of the unrotated frame
# The board outline is the crop, so most of the board has to be visible.
PLATE_MIN_CORNER_SHARE = 0.6
MARGIN_RANGE = (-6.0, 12.0)  # squares
MAX_OUTPUT_PX = 4096
MAX_MM_PER_PX = 5.0
SCALE_UNEVEN = 0.015  # the other side of the reference piece may be this far off before a warning


class CalibrationError(Exception):
    """An expected refusal; `code` is translated by the UI."""

    def __init__(self, code: str, **params: Any) -> None:
        super().__init__(code)
        self.code = code
        self.params = params


@dataclass(frozen=True)
class NativeFrame:
    image: np.ndarray  # unrotated BGR frame
    source: str  # "camera" | "test"
    camera_key: str
    camera_name: str
    orientation_deg: int

    @property
    def size(self) -> tuple[int, int]:
        return self.image.shape[1], self.image.shape[0]


# ---- geometry ----------------------------------------------------------------

def orient_points(points: np.ndarray, size: tuple[int, int], orientation_deg: int) -> np.ndarray:
    """Where unrotated pixels end up after CameraService rotates the frame clockwise."""
    p = np.asarray(points, np.float64).reshape(-1, 2)
    w, h = size
    if orientation_deg == 90:
        return np.c_[(h - 1) - p[:, 1], p[:, 0]]
    if orientation_deg == 180:
        return np.c_[(w - 1) - p[:, 0], (h - 1) - p[:, 1]]
    if orientation_deg == 270:
        return np.c_[p[:, 1], (w - 1) - p[:, 0]]
    return p.copy()


def oriented_size(size: tuple[int, int], orientation_deg: int) -> tuple[int, int]:
    return (size[1], size[0]) if orientation_deg in (90, 270) else size


@dataclass(frozen=True)
class Lens:
    camera_matrix: np.ndarray
    dist_coeffs: np.ndarray
    image_size: tuple[int, int]

    def undistort(self, points: np.ndarray) -> np.ndarray:
        p = np.asarray(points, np.float64).reshape(-1, 1, 2)
        return cv2.undistortPoints(p, self.camera_matrix, self.dist_coeffs, P=self.camera_matrix).reshape(-1, 2)

    def distort(self, points: np.ndarray) -> np.ndarray:
        p = np.asarray(points, np.float64).reshape(-1, 2)
        rays = (np.linalg.inv(self.camera_matrix) @ np.c_[p, np.ones(len(p))].T).T
        out, _ = cv2.projectPoints(rays.reshape(-1, 1, 3), np.zeros(3), np.zeros(3), self.camera_matrix, self.dist_coeffs)
        return out.reshape(-1, 2)


def _apply(h: np.ndarray, points: np.ndarray) -> np.ndarray:
    return cv2.perspectiveTransform(np.asarray(points, np.float64).reshape(-1, 1, 2), h).reshape(-1, 2)


@dataclass(frozen=True)
class LensSolution:
    lens: Lens
    rms_px: float
    per_view_rms_px: list[float]
    tilts_deg: list[float]


def solve_lens(views: list[BoardDetection]) -> LensSolution:
    objects, images = [], []
    for view in views:
        grid = corner_grid(view.ids)
        objects.append(np.c_[grid, np.zeros(len(grid))].astype(np.float32).reshape(-1, 1, 3))
        images.append(view.corners.astype(np.float32).reshape(-1, 1, 2))
    size = views[0].image_size
    try:
        rms, matrix, dist, rvecs, _t, _si, _se, per_view = cv2.calibrateCameraExtended(
            objects, images, size, None, None, flags=cv2.CALIB_FIX_K3
        )
    except cv2.error as exc:
        raise CalibrationError("solve_failed") from exc
    if not math.isfinite(rms) or not np.all(np.isfinite(matrix)) or not np.all(np.isfinite(dist)):
        raise CalibrationError("solve_failed")
    tilts = [math.degrees(math.acos(min(1.0, abs(float(cv2.Rodrigues(r)[0][2, 2]))))) for r in rvecs]
    return LensSolution(
        lens=Lens(matrix.astype(np.float64), dist.reshape(-1).astype(np.float64), size),
        rms_px=float(rms),
        per_view_rms_px=[float(value) for value in per_view.reshape(-1)],
        tilts_deg=tilts,
    )


@dataclass(frozen=True)
class PlatePlan:
    """Maps that flatten, crop and orient one frame in a single interpolation."""

    maps: tuple[np.ndarray, np.ndarray]
    size: tuple[int, int]
    outline: np.ndarray  # crop border in unrotated raw pixels
    rms_px: float


def build_plate_plan(
    lens: Lens, corners: np.ndarray, ids: np.ndarray, margin_squares: float, orientation_deg: int
) -> PlatePlan:
    flat = lens.undistort(corners)
    grid = corner_grid(ids)
    to_image, _ = cv2.findHomography(grid, flat, 0)
    if to_image is None:
        raise CalibrationError("plate_failed")

    # Keep the camera's own resolution, so switching flattening on does not
    # noticeably change how large a part appears.
    us, vs = np.meshgrid(np.arange(COLS + 1), np.arange(ROWS + 1))
    lattice = _apply(to_image, np.c_[us.ravel(), vs.ravel()]).reshape(ROWS + 1, COLS + 1, 2)
    steps = np.r_[
        np.linalg.norm(np.diff(lattice, axis=1), axis=2).ravel(),
        np.linalg.norm(np.diff(lattice, axis=0), axis=2).ravel(),
    ]
    scale = float(np.median(steps))
    if not math.isfinite(scale) or scale < 4:
        raise CalibrationError("plate_failed")

    left, top = -margin_squares, -margin_squares
    right, bottom = COLS + margin_squares, ROWS + margin_squares
    w, h = lens.image_size
    # Do not extend the crop past what the camera sees.
    t = np.linspace(0, 1, 33)
    frame_border = np.concatenate([
        np.c_[t * (w - 1), np.zeros_like(t)], np.c_[np.full_like(t, w - 1), t * (h - 1)],
        np.c_[t[::-1] * (w - 1), np.full_like(t, h - 1)], np.c_[np.zeros_like(t), t[::-1] * (h - 1)],
    ])
    to_board = np.linalg.inv(to_image)
    border = lens.undistort(frame_border)
    depth = np.c_[border, np.ones(len(border))] @ to_board[2]
    centre_depth = np.r_[_apply(to_image, [[COLS / 2, ROWS / 2]])[0], 1.0] @ to_board[2]
    if np.all(depth * centre_depth > 0):
        seen = _apply(to_board, border)
        left, top = max(left, float(seen[:, 0].min())), max(top, float(seen[:, 1].min()))
        right, bottom = min(right, float(seen[:, 0].max())), min(bottom, float(seen[:, 1].max()))
    if right - left < 1 or bottom - top < 1:
        raise CalibrationError("plate_failed")
    scale = min(scale, MAX_OUTPUT_PX / max(right - left, bottom - top))

    # Quarter turn that keeps "up" in the flattened picture closest to "up" in
    # the preview, however the board was laid on the plate.
    axis = orient_points(_apply(to_image, [[COLS / 2, ROWS / 2], [COLS / 2 + 1, ROWS / 2]]), (w, h), orientation_deg)
    dx, dy = axis[1] - axis[0]
    turn = round(math.atan2(dy, dx) / (math.pi / 2)) % 4
    place = {
        0: [[1, 0, -left], [0, 1, -top]],
        1: [[0, -1, bottom], [1, 0, -left]],
        2: [[-1, 0, right], [0, -1, bottom]],
        3: [[0, 1, -top], [-1, 0, right]],
    }[turn]
    span = (bottom - top, right - left) if turn in (1, 3) else (right - left, bottom - top)
    size = (max(1, round(span[0] * scale)), max(1, round(span[1] * scale)))
    # Pixel centres: board position p squares lands on pixel p * scale - 0.5.
    to_canvas = np.array([[scale, 0, -0.5], [0, scale, -0.5], [0, 0, 1]]) @ np.array([*place, [0, 0, 1]], np.float64)

    target = _apply(to_canvas, grid)
    warp, mask = cv2.findHomography(flat, target, cv2.RANSAC, PLATE_RANSAC_PX)
    if warp is None or mask is None:
        raise CalibrationError("plate_failed")
    inliers = mask.reshape(-1).astype(bool)
    if inliers.sum() < max(MIN_VIEW_CORNERS, len(ids) // 2):
        raise CalibrationError("plate_failed")
    refined, _ = cv2.findHomography(flat[inliers], target[inliers], 0)
    warp = refined if refined is not None else warp
    errors = np.linalg.norm(_apply(warp, flat) - target, axis=1)

    # Undistortion and homography fused into one map (as in HKAI_AIKENSA).
    maps = cv2.initUndistortRectifyMap(
        lens.camera_matrix, lens.dist_coeffs, np.eye(3), warp @ lens.camera_matrix, size, cv2.CV_16SC2
    )
    cw, ch = size
    canvas_border = np.concatenate([
        np.c_[t * (cw - 1), np.zeros_like(t)], np.c_[np.full_like(t, cw - 1), t * (ch - 1)],
        np.c_[t[::-1] * (cw - 1), np.full_like(t, ch - 1)], np.c_[np.zeros_like(t), t[::-1] * (ch - 1)],
    ])
    outline = lens.distort(_apply(np.linalg.inv(warp), canvas_border))
    return PlatePlan(maps=maps, size=size, outline=outline, rms_px=float(np.sqrt(np.mean(errors**2))))


# ---- service -----------------------------------------------------------------

@dataclass
class _LensSession:
    source: str = ""
    camera_key: str = ""
    camera_name: str = ""
    views: list[BoardDetection] = field(default_factory=list)
    last_seen: BoardDetection | None = None
    solved: dict[str, Any] | None = None


@dataclass
class _PendingPlate:
    record: dict[str, Any]
    frame: NativeFrame


def _new_id() -> str:
    return f"{datetime.now().strftime('%Y%m%d%H%M%S')}_{uuid4().hex[:6]}"


def _median_shift(a: BoardDetection, b: BoardDetection) -> float | None:
    """How far the board moved between two detections; None when they share too few corners."""
    common, ia, ib = np.intersect1d(a.ids, b.ids, return_indices=True)
    if len(common) < 4:
        return None
    return float(np.median(np.linalg.norm(a.corners[ia] - b.corners[ib], axis=1)))


def _usable_lens(raw: Any) -> bool:
    try:
        matrix = np.asarray(raw["camera_matrix"], np.float64)
        dist = np.asarray(raw["dist_coeffs"], np.float64)
        width, height = raw["image_size"]
        texts = all(isinstance(raw[key], str) for key in ("id", "source", "camera_key", "created_at"))
        return (texts and matrix.shape == (3, 3) and dist.ndim == 1 and len(dist) >= 4 and int(width) > 0
                and int(height) > 0 and bool(np.all(np.isfinite(matrix)) and np.all(np.isfinite(dist))))
    except (KeyError, TypeError, ValueError):
        return False


def _usable_plate(raw: Any) -> bool:
    try:
        points = np.asarray(raw["image_points"], np.float64)
        ids = np.asarray(raw["corner_ids"], np.int64)
        margin = float(raw["margin_squares"])
        width, height = raw["image_size"]
        texts = all(isinstance(raw[key], str) for key in ("id", "lens_id", "source", "camera_key", "created_at"))
        return (texts and isinstance(raw["enabled"], bool) and points.shape == (len(ids), 2) and len(ids) >= 4
                and bool(np.all(np.isfinite(points))) and int(ids.min()) >= 0
                and int(ids.max()) < (COLS - 1) * (ROWS - 1) and int(width) > 0 and int(height) > 0
                and MARGIN_RANGE[0] <= margin <= MARGIN_RANGE[1])
    except (KeyError, TypeError, ValueError):
        return False


def _usable_scale(raw: Any) -> bool:
    try:
        width, height = raw["image_size"]
        texts = all(isinstance(raw[key], str) for key in ("id", "plate_id", "source", "camera_key", "created_at"))
        return texts and 0 < float(raw["mm_per_px"]) <= MAX_MM_PER_PX and int(width) > 0 and int(height) > 0
    except (KeyError, TypeError, ValueError):
        return False


class CalibrationService:
    def __init__(self, root: Path | None = None) -> None:
        self._root = root if root is not None else config.CALIBRATION_DIR
        self._lock = threading.RLock()
        self.load_error = False
        self._lens = self._load("lens.json", _usable_lens)
        self._plate = self._load("plate.json", _usable_plate)
        self._scale = self._load("scale.json", _usable_scale)
        self._pending_scale: dict[str, Any] | None = None
        self._session = _LensSession()
        self._pending: _PendingPlate | None = None
        self._plan_cache: tuple[tuple[Any, ...], PlatePlan] | None = None

    # -- files --
    def _load(self, name: str, usable) -> dict[str, Any] | None:
        path = self._root / name
        if not path.is_file():
            return None
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raw = None
        if not usable(raw):
            # Keep the file for manual recovery and run without it.
            self.load_error = True
            return None
        return raw

    def _write(self, name: str, record: dict[str, Any], *, keep_previous: bool) -> None:
        self._root.mkdir(parents=True, exist_ok=True)
        path = self._root / name
        if keep_previous and path.is_file():
            history = self._root / "history"
            history.mkdir(exist_ok=True)
            (history / f"{path.stem}_until_{_new_id()}.json").write_bytes(path.read_bytes())
        with tempfile.NamedTemporaryFile("w", delete=False, dir=str(self._root), suffix=".tmp", encoding="utf-8") as tmp:
            json.dump(record, tmp, ensure_ascii=False, indent=1)
            tmp_path = Path(tmp.name)
        try:
            os.replace(tmp_path, path)
        finally:
            tmp_path.unlink(missing_ok=True)

    # -- helpers --
    @staticmethod
    def _lens_model(record: dict[str, Any]) -> Lens:
        return Lens(
            np.asarray(record["camera_matrix"], np.float64),
            np.asarray(record["dist_coeffs"], np.float64),
            (int(record["image_size"][0]), int(record["image_size"][1])),
        )

    @staticmethod
    def _mismatch(record: dict[str, Any], source: str, camera_key: str, size: tuple[int, int] | None) -> str:
        """Why a stored record does not belong to this picture source ("" = it does)."""
        if source == "camera":
            if record["source"] == "test":
                return "test_calibration"
            if camera_key and record["camera_key"] != camera_key:
                return "other_camera"
        if size is not None and tuple(record["image_size"]) != tuple(size):
            return "image_size"
        return ""

    def _plan(self, plate: dict[str, Any], margin: float, orientation_deg: int) -> PlatePlan:
        assert self._lens is not None
        key = (self._lens["id"], plate["id"], margin, orientation_deg)
        if self._plan_cache is None or self._plan_cache[0] != key:
            plan = build_plate_plan(
                self._lens_model(self._lens), np.asarray(plate["image_points"], np.float64),
                np.asarray(plate["corner_ids"], np.int32), margin, orientation_deg,
            )
            self._plan_cache = (key, plan)
        return self._plan_cache[1]

    # -- used by the camera --
    def flattening(self, source: str, camera_key: str, size: tuple[int, int] | None) -> dict[str, str]:
        """`none` = not set up, `off` = switched off, `on`, or `problem` with a reason."""
        with self._lock:
            if self._lens is None:
                return {"state": "none", "code": "lens_missing"}
            if self._plate is None:
                return {"state": "none", "code": "plate_missing"}
            if not self._plate["enabled"]:
                return {"state": "off", "code": ""}
            code = "lens_changed" if self._plate["lens_id"] != self._lens["id"] else self._mismatch(
                self._plate, source, camera_key, size)
            return {"state": "problem" if code else "on", "code": code}

    def plate_id(self) -> str:
        """Names the plate reference in use, so that a crop chosen with another one is not applied."""
        with self._lock:
            return str(self._plate["id"]) if self._plate else ""

    def flatten(self, frame: NativeFrame) -> np.ndarray | None:
        """Flattened, cropped and oriented picture, or None when the raw picture must be used."""
        with self._lock:
            if self.flattening(frame.source, frame.camera_key, frame.size)["state"] != "on":
                return None
            assert self._plate is not None
            plan = self._plan(self._plate, float(self._plate["margin_squares"]), frame.orientation_deg)
        return cv2.remap(frame.image, plan.maps[0], plan.maps[1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)

    # -- mm per pixel --
    def scale(self, source: str, camera_key: str, size: tuple[int, int] | None, flattened: bool) -> dict[str, Any]:
        """States as in `flattening`. `mm_per_px` is 0 unless it was measured in pictures like this one: the same camera
        and picture size, flattened by the same plate reference or not at all. Rotation and crop do not change it."""
        with self._lock:
            if self._scale is None:
                return {"state": "none", "code": "scale_missing", "mm_per_px": 0.0}
            code = self._mismatch(self._scale, source, camera_key, size)
            if not code and self._scale["plate_id"] != (self.plate_id() if flattened else ""):
                code = "plate_changed"
            return {"state": "problem" if code else "on", "code": code, "mm_per_px": 0.0 if code else float(self._scale["mm_per_px"])}

    def mm_per_px(self, frame: NativeFrame, flattened: bool) -> float:
        return self.scale(frame.source, frame.camera_key, frame.size, flattened)["mm_per_px"]

    def propose_scale(self, frame: NativeFrame, flattened: bool, side_px: float, other_px: float, size_mm: float, other_size_mm: float) -> dict[str, Any]:
        """From the measured reference piece. It is used after `save_scale` only."""
        mm_per_px = float(f"{size_mm / side_px:.6g}")
        if mm_per_px > MAX_MM_PER_PX:
            raise CalibrationError("scale_too_small")
        other_mm = other_px * mm_per_px
        with self._lock:
            self._pending_scale = {
                "id": _new_id(),
                "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                "source": frame.source,
                "camera_key": frame.camera_key,
                "camera_name": frame.camera_name,
                "image_size": list(frame.size),
                "plate_id": self.plate_id() if flattened else "",
                "mm_per_px": mm_per_px,
                "side_px": side_px,
                "size_mm": size_mm,
            }
        # The piece lies flat and the camera looks straight down only when both sides give the same scale.
        uneven = abs(other_mm / other_size_mm - 1) > SCALE_UNEVEN
        return {"mm_per_px": mm_per_px, "size_mm": size_mm, "other_mm": round(other_mm, 2), "other_size_mm": other_size_mm,
                "warnings": ["scale_uneven"] if uneven else []}

    def save_scale(self) -> None:
        with self._lock:
            if self._pending_scale is None:
                raise CalibrationError("no_pending_scale")
            self._write("scale.json", self._pending_scale, keep_previous=True)
            self._scale, self._pending_scale = self._pending_scale, None

    # -- lens step --
    def _describe_detection(self, detection: BoardDetection, frame: NativeFrame) -> dict[str, Any]:
        w, h = oriented_size(frame.size, frame.orientation_deg)
        points = orient_points(detection.corners, frame.size, frame.orientation_deg)
        return {
            "count": detection.count,
            "total": (COLS - 1) * (ROWS - 1),
            "points": [[round((x + 0.5) / w, 5), round((y + 0.5) / h, 5)] for x, y in points],
        }

    def look(self, frame: NativeFrame) -> dict[str, Any]:
        return self._describe_detection(detect(frame.image), frame)

    def add_view(self, frame: NativeFrame, *, auto: bool = False) -> dict[str, Any]:
        """Add one lens view. `auto` also waits until the board is held still."""
        detection = detect(frame.image)
        with self._lock:
            session = self._session
            described = self._describe_detection(detection, frame)
            previous, session.last_seen = session.last_seen, detection
            code, params = self._view_problem(detection, frame)
            if not code and auto:
                shift = None if previous is None else _median_shift(previous, detection)
                if shift is None or shift > STILL_PX:
                    code = "moving"
            if code:
                return {"ok": False, "code": code, "params": params, "detection": described}
            if not session.views:
                session.source, session.camera_key = frame.source, frame.camera_key
                session.camera_name = frame.camera_name
            session.views.append(detection)
            session.solved = None
            return {"ok": True, "code": "view_added", "params": {"count": detection.count}, "detection": described}

    def _view_problem(self, detection: BoardDetection, frame: NativeFrame) -> tuple[str, dict[str, Any]]:
        session = self._session
        if session.views and (
            session.views[0].image_size != frame.size or session.source != frame.source
            or session.camera_key != frame.camera_key
        ):
            return "source_changed", {}
        if len(session.views) >= MAX_VIEWS:
            return "too_many_views", {"max": MAX_VIEWS}
        if detection.count < MIN_VIEW_CORNERS:
            return "few_corners", {"count": detection.count, "need": MIN_VIEW_CORNERS}
        if not is_well_spread(detection):
            return "one_line", {}
        for view in session.views:
            shift = _median_shift(view, detection)
            if shift is not None and shift < MIN_MOVE_PX:
                return "not_moved", {}
        return "", {}

    def remove_last_view(self) -> None:
        with self._lock:
            if self._session.views:
                self._session.views.pop()
            self._session.solved = None

    def clear_views(self) -> None:
        with self._lock:
            self._session = _LensSession()

    @staticmethod
    def _coverage(views: list[BoardDetection]) -> np.ndarray:
        cols, rows = COVERAGE_GRID
        total = np.zeros((rows, cols), np.int32)
        for view in views:
            w, h = view.image_size
            cx = np.clip((view.corners[:, 0] / w * cols).astype(int), 0, cols - 1)
            cy = np.clip((view.corners[:, 1] / h * rows).astype(int), 0, rows - 1)
            hit = np.zeros((rows, cols), bool)
            hit[cy, cx] = True
            total += hit
        return total

    def solve(self) -> None:
        with self._lock:
            session = self._session
            views = list(session.views)
            if len(views) < MIN_VIEWS:
                raise CalibrationError("not_enough_views", count=len(views), need=MIN_VIEWS)
        solution = solve_lens(views)
        coverage = float(np.mean(self._coverage(views) > 0))
        tilted = sum(tilt >= MIN_TILT_DEG for tilt in solution.tilts_deg)
        warnings = []
        if solution.rms_px > LENS_MAX_RMS_PX:
            warnings.append("rms_high")
        if coverage < MIN_COVERAGE:
            warnings.append("coverage_low")
        if tilted < MIN_TILTED_VIEWS:
            warnings.append("tilt_low")
        with self._lock:
            if self._session is not session or len(session.views) != len(views):
                raise CalibrationError("views_changed")
            session.solved = {
                "id": _new_id(),
                "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                "source": session.source,
                "camera_key": session.camera_key,
                "camera_name": session.camera_name,
                "image_size": list(views[0].image_size),
                "camera_matrix": solution.lens.camera_matrix.tolist(),
                "dist_coeffs": solution.lens.dist_coeffs.tolist(),
                "rms_px": round(solution.rms_px, 4),
                "per_view_rms_px": [round(value, 4) for value in solution.per_view_rms_px],
                "tilts_deg": [round(value, 1) for value in solution.tilts_deg],
                "n_views": len(views),
                "coverage": round(coverage, 3),
                "warnings": warnings,
                "board": describe_board(),
                "views": [
                    {"corner_ids": view.ids.tolist(), "image_points": np.round(view.corners, 3).tolist()}
                    for view in views
                ],
            }

    def save_lens(self) -> None:
        with self._lock:
            solved = self._session.solved
            if solved is None:
                raise CalibrationError("not_solved")
            self._write("lens.json", solved, keep_previous=True)
            self._lens = solved
            self._session = _LensSession()
            self._pending = None
            self._plan_cache = None
            self.load_error = False

    # -- plate step --
    @staticmethod
    def _check_margin(margin: float) -> float:
        if not math.isfinite(margin) or not MARGIN_RANGE[0] <= margin <= MARGIN_RANGE[1]:
            raise CalibrationError("margin_range", min=MARGIN_RANGE[0], max=MARGIN_RANGE[1])
        return float(margin)

    def detect_plate(self, frame: NativeFrame, margin: float) -> dict[str, Any]:
        margin = self._check_margin(margin)
        with self._lock:
            if self._lens is None:
                raise CalibrationError("lens_missing")
            code = self._mismatch(self._lens, frame.source, frame.camera_key, frame.size)
            if code:
                raise CalibrationError(code)
            lens_id = self._lens["id"]
        detection = detect(frame.image)
        described = self._describe_detection(detection, frame)
        need = math.ceil((COLS - 1) * (ROWS - 1) * PLATE_MIN_CORNER_SHARE)
        if detection.count < need or not is_well_spread(detection):
            with self._lock:
                self._pending = None
            return {"ok": False, "code": "board_partly_hidden", "params": {"count": detection.count, "need": need},
                    "detection": described}
        record = {
            "id": _new_id(),
            "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "lens_id": lens_id,
            "source": frame.source,
            "camera_key": frame.camera_key,
            "camera_name": frame.camera_name,
            "image_size": list(frame.size),
            "corner_ids": detection.ids.tolist(),
            "image_points": np.round(detection.corners, 3).tolist(),
            "n_corners": detection.count,
            "margin_squares": margin,
            "enabled": True,
            "board": describe_board(),
        }
        with self._lock:
            if self._lens is None or self._lens["id"] != lens_id:
                raise CalibrationError("lens_changed")
            self._pending = _PendingPlate(record, frame)
            preview = self.preview_plate(margin)
        return {"ok": True, "code": "plate_found", "params": {"count": detection.count}, "detection": described,
                "preview": preview}

    def preview_plate(self, margin: float) -> dict[str, Any]:
        """The flattened crop of the pending board picture for a given margin."""
        margin = self._check_margin(margin)
        with self._lock:
            if self._pending is None:
                raise CalibrationError("no_pending_plate")
            frame, record = self._pending.frame, self._pending.record
            plan = self._plan(record, margin, frame.orientation_deg)
            record["margin_squares"] = margin
            record["rms_px"] = round(plan.rms_px, 4)
        image = cv2.remap(frame.image, plan.maps[0], plan.maps[1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
        factor = min(1.0, 900 / max(image.shape[:2]))
        if factor < 1:
            image = cv2.resize(image, None, fx=factor, fy=factor, interpolation=cv2.INTER_AREA)
        ok, jpeg = cv2.imencode(".jpg", image, [int(cv2.IMWRITE_JPEG_QUALITY), 85])
        if not ok:
            raise RuntimeError("Failed to encode the plate preview")
        w, h = oriented_size(frame.size, frame.orientation_deg)
        outline = orient_points(plan.outline, frame.size, frame.orientation_deg)
        return {
            "jpeg_base64": base64.b64encode(jpeg.tobytes()).decode("ascii"),
            "width": plan.size[0],
            "height": plan.size[1],
            "outline": [[round((x + 0.5) / w, 5), round((y + 0.5) / h, 5)] for x, y in outline],
            "rms_px": round(plan.rms_px, 3),
            "warnings": ["board_not_flat"] if plan.rms_px > PLATE_MAX_RMS_PX else [],
        }

    def save_plate(self) -> None:
        with self._lock:
            if self._pending is None:
                raise CalibrationError("no_pending_plate")
            self._write("plate.json", self._pending.record, keep_previous=True)
            self._plate = self._pending.record
            self._pending = None

    def set_enabled(self, enabled: bool) -> None:
        with self._lock:
            if self._plate is None:
                raise CalibrationError("plate_missing")
            updated = {**self._plate, "enabled": enabled}
            self._write("plate.json", updated, keep_previous=False)
            self._plate = updated

    # -- status --
    @staticmethod
    def _summary(record: dict[str, Any] | None, keys: tuple[str, ...]) -> dict[str, Any] | None:
        return None if record is None else {key: record.get(key) for key in keys}

    def status(self, orientation_deg: int) -> dict[str, Any]:
        lens_keys = ("id", "created_at", "source", "camera_name", "image_size", "rms_px", "n_views", "coverage", "warnings")
        with self._lock:
            session = self._session
            # Shown over the preview, so it is turned like the preview.
            coverage = np.rot90(self._coverage(session.views), -(orientation_deg // 90))
            return {
                "board": describe_board(),
                "lens": self._summary(self._lens, lens_keys),
                "plate": self._summary(self._plate, (
                    "id", "created_at", "source", "camera_name", "lens_id", "n_corners", "rms_px", "margin_squares", "enabled")),
                "scale": self._summary(self._scale, ("id", "created_at", "source", "camera_name", "mm_per_px", "side_px", "size_mm")),
                "session": {
                    "views": len(session.views),
                    "min_views": MIN_VIEWS,
                    "coverage": coverage.tolist(),
                    "solved": self._summary(session.solved, lens_keys),
                },
                "margin_range": list(MARGIN_RANGE),
                "load_error": self.load_error,
            }
