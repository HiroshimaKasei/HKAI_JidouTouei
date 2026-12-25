"""日常点検: is the reference piece in front of the camera still as large as it should be?

The piece is a rectangle of 9 x 10 mm. It is looked for inside the frame chosen in Settings. SAM outlines it and four
straight lines are fitted to the sides of that outline. The 10 mm side in pixels times the mm per pixel of the camera
calibration is compared with its size; the 9 mm side only tells which side is which and that it is this piece at all.
This checks that the camera has not moved. The calibration itself measures the piece in the same way (`measure_scale`).
"""
from __future__ import annotations

import base64
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
import json
import math
from pathlib import Path
import threading
from typing import Any
from uuid import uuid4

import cv2
import numpy as np

from app import config
from app.services import auto_outline
from app.services.calibration_service import CalibrationService, NativeFrame
from app.services.settings_service import AppSettings, clean_area

AROUND = 0.5  # picture kept on every side of the piece for SAM, share of its size
CLOSEUP_SIDE = 900  # px, the picture shown with the result
SIDE_PART = 0.35  # a side is measured this far from its middle to both ends: corners look rounded in a mask
MAX_LEAN = 3.0  # degrees between sides that should be parallel or square to each other
MAX_LONG = 5.0  # the longer side compared with the shorter one: anything longer is no reference piece
OTHER_SHAPE = 0.05  # how far the relation of the two sides may be off. 9 x 10 mm is 0.11 away from a square.
MIN_FILLED = 0.93  # share of its rectangle that the outline covers
MIN_SIDE_PX = 20
EDGE_REACH = 0.03  # how far beside SAM's outline the edge is looked for, share of the side
HISTORY = 30
MIDDLE = [0.25, 0.25, 0.5, 0.5]  # the frame until another one is chosen


@dataclass
class Piece:
    corners: np.ndarray  # 4x2 in picture pixels, clockwise from the upper left
    width: float
    height: float


def _crossings(sides: list[tuple[np.ndarray, float]]) -> np.ndarray:
    return np.array([np.linalg.solve(np.array([sides[i][0], sides[j][0]]), [sides[i][1], sides[j][1]])
                     for i, j in ((0, 3), (0, 1), (2, 1), (2, 3))])


def _on_the_edge(grey: np.ndarray, normal: np.ndarray, start: np.ndarray, end: np.ndarray, reach: float) -> tuple[np.ndarray, float] | None:
    """The straight line through the sharpest change of brightness beside a side of SAM's outline."""
    along = np.linspace(0.5 - SIDE_PART, 0.5 + SIDE_PART, 160)[:, None]
    middles = start + (end - start) * along
    steps = np.arange(-reach, reach + 0.01, 0.25)
    points = (middles[:, None] + steps[None, :, None] * normal).astype(np.float32)
    values = cv2.remap(grey, points[..., 0], points[..., 1], cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    change = np.gradient(cv2.GaussianBlur(values, (0, 0), sigmaX=3, sigmaY=2), axis=1)
    change *= np.sign(np.median(change[np.arange(len(change)), np.abs(change).argmax(axis=1)])) or 1  # the same way on the whole side
    peak = change.max(axis=1)
    clear = peak > 0.5 * np.median(peak)
    if clear.sum() < 0.6 * len(peak) or np.median(peak) <= 0:
        return None
    weight = np.clip(change - 0.5 * peak[:, None], 0, None)  # the middle of the change, finer than a pixel
    found = middles + ((weight @ steps) / np.maximum(weight.sum(axis=1), 1e-6))[:, None] * normal
    dx, dy, x, y = cv2.fitLine(found[clear].astype(np.float32), cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
    line = np.array([-dy, dx])
    line *= np.sign(line @ normal)
    return line, float(line @ (x, y))


def fit_rectangle(mask: np.ndarray, picture: np.ndarray) -> Piece | None:
    """Four straight sides through the outline of the mask, or None when it is not a rectangle."""
    outlines, _ = cv2.findContours(mask.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not outlines:
        return None
    outline = max(outlines, key=cv2.contourArea)[:, 0].astype(np.float32)
    middle, size, degrees = cv2.minAreaRect(outline)
    if min(size) < MIN_SIDE_PX or max(size) > MAX_LONG * min(size):
        return None
    turns = round(degrees / 90)  # the position closest to upright, so that width stays width
    angle, size = math.radians(degrees - 90 * turns), size[::-1] if turns % 2 else size
    across, down = np.array([math.cos(angle), math.sin(angle)]), np.array([-math.sin(angle), math.cos(angle)])
    local = np.c_[(outline - middle) @ across, (outline - middle) @ down] / size  # the box is -0.5 to 0.5
    sides = []
    for axis, sign in ((1, -1), (0, 1), (1, 1), (0, -1)):  # top, right, bottom, left
        near = (np.abs(local[:, 1 - axis]) < SIDE_PART) & (np.abs(local[:, axis] - sign * 0.5) < 0.12)
        if near.sum() < 10:
            return None
        dx, dy, x, y = cv2.fitLine(outline[near], cv2.DIST_HUBER, 0, 0.01, 0.01).ravel()
        outward = (across if axis == 0 else down) * sign
        normal = np.array([-dy, dx])
        normal *= np.sign(normal @ outward) or 1
        if normal @ outward < math.cos(math.radians(MAX_LEAN)):
            return None
        # The outline runs through the middle of the outermost pixels, half a pixel inside the edge.
        sides.append((normal, float(normal @ (x, y)) + 0.5))
    corners = _crossings(sides)
    # Against the rectangle of the outline itself: the exact one is smaller when the outline is coarse.
    if not MIN_FILLED < mask.sum() / cv2.contourArea(corners.astype(np.float32)) < 2 - MIN_FILLED:
        return None
    grey = cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY).astype(np.float32) if picture.ndim == 3 else picture.astype(np.float32)
    reach = max(4.0, EDGE_REACH * min(size))
    for _ in range(2):  # the second time from close by: then the whole edge lies in the part that is looked at
        exact = [_on_the_edge(grey, sides[i][0], corners[a], corners[b], reach) for i, (a, b) in enumerate(((0, 1), (1, 2), (3, 2), (0, 3)))]
        if any(side is None or side[0] @ old[0] < math.cos(math.radians(MAX_LEAN)) for side, old in zip(exact, sides)):
            return None
        sides, corners = exact, _crossings(exact)
    top, right, bottom, left = corners[1] - corners[0], corners[2] - corners[1], corners[2] - corners[3], corners[3] - corners[0]
    width, height = ((np.linalg.norm(a) + np.linalg.norm(b)) / 2 for a, b in ((top, bottom), (left, right)))
    return Piece(corners, float(width), float(height))


def tell_sides(piece: Piece, settings: AppSettings) -> str:
    """Which side is the measured one, "width" or "height"; "" when the sides do not belong to the reference piece."""
    size, other = settings.daily_size_mm, settings.daily_other_mm
    expected = max(size, other) / min(size, other)
    if abs(max(piece.width, piece.height) / min(piece.width, piece.height) / expected - 1) > OTHER_SHAPE:
        return ""
    return "width" if (piece.width >= piece.height) == (size >= other) else "height"


def judge(side_px: float, other_px: float, mm_per_px: float, settings: AppSettings) -> dict[str, Any]:
    # Judged as it is shown, so that nobody reads 10.10 and gets NG for 10.104.
    side, other = (round(pixels * mm_per_px, 2) for pixels in (side_px, other_px))
    ok = abs(side - settings.daily_size_mm) <= settings.daily_tolerance_mm + 1e-9
    return {"result": "ok" if ok else "ng", "side_mm": side, "other_mm": other}


class DailyCheck:
    def __init__(self, settings: Callable[[], AppSettings], camera: Any, sam: Any, calibration: CalibrationService, folder: Path | None = None) -> None:
        self._settings = settings
        self._camera = camera
        self._sam = sam
        self._calibration = calibration
        self._file = (folder or config.DAILY_CHECK_DIR) / "history.jsonl"
        self._lock = threading.Lock()

    # -- results --
    def history(self) -> list[dict[str, Any]]:
        """The newest first. A damaged line does not hide the others."""
        try:
            lines = self._file.read_text(encoding="utf-8").splitlines()
        except OSError:
            return []
        entries = []
        for line in reversed(lines):
            try:
                entry = json.loads(line)
                entries.append({**entry, "at": datetime.fromisoformat(entry["at"]).isoformat(), "result": entry["result"]})
            except (ValueError, KeyError, TypeError):
                continue
            if len(entries) == HISTORY:
                break
        return entries

    def status(self) -> dict[str, Any]:
        settings, history = self._settings(), self.history()
        picture = self._camera.source_info()
        picture = picture["source"], picture["camera_key"], picture["size"]
        scale = self._calibration.scale(*picture, self._calibration.flattening(*picture)["state"] == "on")
        now = {"size_mm": settings.daily_size_mm, "other_size_mm": settings.daily_other_mm, "mm_per_px": scale["mm_per_px"], "tolerance_mm": settings.daily_tolerance_mm}
        last = history[0] if history else None
        # With another calibration or tolerance it was another check.
        today = last if last and datetime.fromisoformat(last["at"]).date() == datetime.now().date() and all(last.get(k) == v for k, v in now.items()) else None
        return {**now, "ready": scale["state"] == "on", "scale_problem": scale["code"], "area": settings.daily_area or MIDDLE, "today": today, "history": history}

    # -- measuring --
    def measure(self) -> dict[str, Any]:
        """Take a picture, measure the piece in it, judge it and keep the result.

        RuntimeError: no picture, or SAM cannot work. FileNotFoundError: the model is missing.
        """
        with self._lock:
            settings = self._settings()
            answer, frame, flattened = self._look(settings, settings.daily_area)
            mm_per_px = self._calibration.mm_per_px(frame, flattened)
            if "side_px" not in answer or mm_per_px <= 0:
                return {**answer, "recorded": False}
            entry = {
                "at": datetime.now().astimezone().isoformat(timespec="seconds"), **judge(answer["side_px"], answer["other_px"], mm_per_px, settings),
                **{key: answer[key] for key in ("side_px", "other_px", "used")},
                "size_mm": settings.daily_size_mm, "other_size_mm": settings.daily_other_mm, "mm_per_px": mm_per_px, "tolerance_mm": settings.daily_tolerance_mm,
            }
            # A loaded picture says nothing about the camera.
            recorded = frame.source == "camera"
            if recorded:
                self._file.parent.mkdir(parents=True, exist_ok=True)
                with self._file.open("a", encoding="utf-8") as file:
                    file.write(json.dumps({**entry, "camera": frame.camera_name}, ensure_ascii=False) + "\n")
            return {**answer, **entry, "outcome": entry["result"], "recorded": recorded}

    def measure_scale(self, area: list[float] | None = None) -> dict[str, Any]:
        """For the calibration: how many mm one pixel is, from the side with the known size."""
        with self._lock:
            settings = self._settings()
            answer, frame, flattened = self._look(settings, clean_area(area) or settings.daily_area)
            if "side_px" not in answer:
                return {"ok": False, "code": answer["outcome"], "params": {}}
            scale = self._calibration.propose_scale(frame, flattened, answer["side_px"], answer["other_px"], settings.daily_size_mm, settings.daily_other_mm)
            return {"ok": True, "code": "scale_found", "params": {}, "scale": {**answer, **scale}}

    def _look(self, settings: AppSettings, area: list[float]) -> tuple[dict[str, Any], NativeFrame, bool]:
        """({"outcome": why not} or the measured sides, the frame, whether it was flattened)"""
        picture, frame, flattened = self._camera.whole_picture()
        height, width = picture.shape[:2]
        x, y, w, h = area or MIDDLE
        piece, problem = self._find(picture, (round(x * width), round(y * height), round((x + w) * width), round((y + h) * height)))
        used = tell_sides(piece, settings) if piece else ""
        if piece is None or not used:
            return {"outcome": problem or "wrong_shape"}, frame, flattened
        side, other = (piece.width, piece.height) if used == "width" else (piece.height, piece.width)
        return {
            "outcome": "measured", "side_px": round(side, 2), "other_px": round(other, 2), "used": used,
            "closeup": self._closeup(picture, piece), "test_picture": frame.source == "test",
        }, frame, flattened

    def _find(self, picture: np.ndarray, area: tuple[int, int, int, int]) -> tuple[Piece | None, str]:
        left, top, right, bottom = area
        inside = picture[top:bottom, left:right]
        rough = auto_outline.find_part(inside) if min(inside.shape[:2], default=0) >= 2 * MIN_SIDE_PX else None
        if rough is None:
            return None, "not_found"
        if rough.touches_edge or any(line.any() for line in (rough.mask[0], rough.mask[-1], rough.mask[:, 0], rough.mask[:, -1])):
            return None, "cut_off"
        ys, xs = np.nonzero(rough.mask)
        x0, x1, y0, y1 = (value / rough.scale for value in (xs.min(), xs.max() + 1, ys.min(), ys.max() + 1))
        # Closely around the piece, so that one pixel of SAM's coarse mask is small. Not beyond the frame: only in there
        # the piece is known to be alone.
        around = AROUND * max(x1 - x0, y1 - y0)
        cut_x, cut_y = max(0, int(x0 - around)), max(0, int(y0 - around))
        cut = inside[cut_y:int(y1 + around) + 1, cut_x:int(x1 + around) + 1].copy()
        capture = f"daily-{uuid4().hex}"
        self._sam.register_capture(capture, cut)
        try:
            self._sam.prepare_embedding(capture)
            found = self._sam.auto_outline(capture, 1)
            mask = self._sam.get_candidate_mask(capture, 1, found["best_index"]) if found["best_index"] >= 0 else None
        except ValueError:  # an empty mask
            mask = None
        finally:
            self._sam.release_capture(capture)
        piece = fit_rectangle(mask, cut) if mask is not None else None
        if piece is None:
            # With little contrast SAM may outline the surroundings. The first look at the whole frame then serves as the
            # start for the same search for the edges and the same conditions for the shape.
            around_it = cv2.resize(rough.mask.astype(np.uint8), (inside.shape[1], inside.shape[0]), interpolation=cv2.INTER_LINEAR)
            piece = fit_rectangle(around_it[cut_y:cut_y + cut.shape[0], cut_x:cut_x + cut.shape[1]], cut)
        if piece is None:
            return None, "wrong_shape"
        piece.corners += (left + cut_x, top + cut_y)
        return piece, ""

    @staticmethod
    def _closeup(picture: np.ndarray, piece: Piece) -> dict[str, Any]:
        """The piece with some surroundings, to see whether the lines lie on its sides."""
        low, high = piece.corners.min(axis=0), piece.corners.max(axis=0)
        margin = 0.3 * float((high - low).max())
        height, width = picture.shape[:2]
        x0, y0 = (max(0, int(value - margin)) for value in low)
        x1, y1 = min(width, int(high[0] + margin) + 1), min(height, int(high[1] + margin) + 1)
        scale = CLOSEUP_SIDE / max(x1 - x0, y1 - y0)
        image = cv2.resize(picture[y0:y1, x0:x1], None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
        done, data = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 90])
        if not done:
            raise RuntimeError("The picture of the piece could not be made")
        corners = (piece.corners - (x0, y0) + 0.5) * scale
        return {"jpeg": base64.b64encode(data.tobytes()).decode("ascii"), "size": [image.shape[1], image.shape[0]], "corners": corners.round(1).tolist()}
