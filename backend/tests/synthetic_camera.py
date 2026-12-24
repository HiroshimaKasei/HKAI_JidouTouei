"""A simulated camera with known lens distortion looking at a flat sheet.

Used to check calibration against ground truth. It says nothing about the real
lens, lighting or print quality.
"""

from __future__ import annotations

import cv2
import numpy as np

from app.services.calibration_board import COLS, ROWS, render_board

SIZE = (1536, 1024)  # half of the DFK 33UX178 frame, same proportions
K = np.array([[2100.0, 0, 775.0], [0, 2100.0, 505.0], [0, 0, 1]])
DIST = np.array([-0.18, 0.09, 0.0008, -0.0006, 0.0])
TEXTURE_PX = 45  # texture pixels per board square
BORDER = 6  # squares of sheet around the board

_RAYS: np.ndarray | None = None


def _rays() -> np.ndarray:
    """Viewing direction of every raw pixel (x, y at depth 1), distortion included."""
    global _RAYS
    if _RAYS is None:
        xs, ys = np.meshgrid(np.arange(SIZE[0], dtype=np.float64), np.arange(SIZE[1], dtype=np.float64))
        criteria = (cv2.TERM_CRITERIA_COUNT | cv2.TERM_CRITERIA_EPS, 40, 1e-9)
        _RAYS = cv2.undistortPointsIter(
            np.c_[xs.ravel(), ys.ravel()].reshape(-1, 1, 2), K, DIST, None, None, criteria
        ).reshape(-1, 2)
    return _RAYS


def pose(distance: float, *, rx: float = 0, ry: float = 0, rz: float = 0, dx: float = 0, dy: float = 0):
    """Pose of the sheet; angles in degrees, lengths in squares, (dx, dy) moves the board centre."""
    turn = np.eye(3)
    for angle, axis in ((rx, 0), (ry, 1), (rz, 2)):
        vector = np.zeros(3)
        vector[axis] = np.radians(angle)
        turn = cv2.Rodrigues(vector)[0] @ turn
    centre = np.array([COLS / 2, ROWS / 2, 0.0])
    return turn, np.array([dx, dy, distance]) - turn @ centre


def board_sheet() -> np.ndarray:
    margin = BORDER * TEXTURE_PX
    return cv2.copyMakeBorder(render_board(TEXTURE_PX), margin, margin, margin, margin, cv2.BORDER_CONSTANT, value=255)


def dot_sheet(centres: list[tuple[float, float]], radius: float = 0.3) -> np.ndarray:
    """The empty plate with black dots at known positions (in board squares)."""
    sheet = np.full(((ROWS + 2 * BORDER) * TEXTURE_PX, (COLS + 2 * BORDER) * TEXTURE_PX), 230, np.uint8)
    for u, v in centres:
        centre = [int(round(((value + BORDER) * TEXTURE_PX - 0.5) * 16)) for value in (u, v)]
        cv2.circle(sheet, centre, int(radius * TEXTURE_PX * 16), 20, -1, cv2.LINE_AA, 4)
    return sheet


def photograph(sheet: np.ndarray, pose_: tuple[np.ndarray, np.ndarray]) -> np.ndarray:
    """Raw, unrotated BGR frame of the sheet."""
    turn, shift = pose_
    rays = np.c_[_rays(), np.ones(SIZE[0] * SIZE[1])]
    normal = turn[:, 2]
    points = rays * ((normal @ shift) / (rays @ normal))[:, None]
    on_sheet = (points - shift) @ turn
    maps = ((on_sheet[:, :2] + BORDER) * TEXTURE_PX - 0.5).astype(np.float32).reshape(SIZE[1], SIZE[0], 2)
    gray = cv2.remap(sheet, maps, None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=90)
    return cv2.cvtColor(cv2.GaussianBlur(gray, (3, 3), 0.6), cv2.COLOR_GRAY2BGR)


# Tilted views that together reach every part of the frame.
LENS_POSES = [
    pose(36, rx=0, ry=0), pose(38, rx=22, ry=0, dx=-3, dy=-2), pose(38, rx=-22, ry=4, dx=3, dy=2),
    pose(38, rx=3, ry=24, dx=4, dy=-3), pose(38, rx=-4, ry=-24, dx=-4, dy=3), pose(40, rx=15, ry=15, rz=20, dx=5, dy=3),
    pose(40, rx=-16, ry=14, rz=-25, dx=-5, dy=-3), pose(42, rx=12, ry=-18, rz=90), pose(38, rx=-12, ry=-14, dx=-6, dy=4),
    pose(38, rx=14, ry=10, dx=6, dy=-4),
]
# The camera looks at the plate at a slant, with the board turned a little.
PLATE_POSE = pose(39, rx=9, ry=-6, rz=4)
