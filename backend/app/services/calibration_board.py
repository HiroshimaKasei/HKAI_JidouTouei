"""The A3 ChArUco calibration board, shared with HKAI_AIKENSA.

The layout must stay identical to `LEGACY_INTRINSIC_BOARD` in HKAI_AIKENSA
(`backend/src/aikensa/domain/calibration.py`), so one printed board serves both
systems: 24x16 squares, DICT_4X4_250, marker 20/25 of a square, new OpenCV
pattern (`legacy_pattern` False).
"""

from __future__ import annotations

from dataclasses import dataclass
import functools

import cv2
import fitz
import numpy as np

DICTIONARY = "DICT_4X4_250"
COLS, ROWS = 24, 16
SQUARE_LENGTH = 0.025
MARKER_LENGTH = 0.020
CORNER_COUNT = (COLS - 1) * (ROWS - 1)
# The HKAI_AIKENSA print: A3 landscape with 45 mm margins, 207 mm / 16 rows.
PRINTED_SQUARE_MM = 207.0 / ROWS
A3_MM = (420.0, 297.0)


@functools.lru_cache(maxsize=1)
def make_board() -> cv2.aruco.CharucoBoard:
    dictionary = cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, DICTIONARY))
    board = cv2.aruco.CharucoBoard((COLS, ROWS), SQUARE_LENGTH, MARKER_LENGTH, dictionary)
    board.setLegacyPattern(False)
    return board


def describe_board() -> dict[str, object]:
    return {
        "dictionary": DICTIONARY,
        "squares": [COLS, ROWS],
        "square_length": SQUARE_LENGTH,
        "marker_length": MARKER_LENGTH,
        "corners": CORNER_COUNT,
        "printed_square_mm": round(PRINTED_SQUARE_MM, 2),
    }


@dataclass(frozen=True)
class BoardDetection:
    """ChArUco corners in one unrotated camera frame (pixel-centre coordinates)."""

    corners: np.ndarray  # (N, 2) float64
    ids: np.ndarray  # (N,) int32
    image_size: tuple[int, int]  # (width, height)

    @property
    def count(self) -> int:
        return len(self.ids)


def _markers_on_board(corners: tuple[np.ndarray, ...], ids: np.ndarray) -> np.ndarray:
    """Which detected markers lie where the board's plane says they should.

    OpenCV drops the whole board when a single marker is misread somewhere else
    in the picture, so strays are removed first. The tolerance is one marker
    width: far more than lens distortion moves a marker, far less than a stray.
    """
    layout = np.array(make_board().getObjPoints(), np.float64)[:, :, :2] / SQUARE_LENGTH
    ids = ids.reshape(-1)
    known = ids < len(layout)
    if known.sum() < 4:
        return known
    seen = np.array([corner.reshape(4, 2) for corner in corners], np.float64)
    width = float(np.median(np.linalg.norm(seen[known] - np.roll(seen[known], 1, axis=1), axis=2)))
    plane, _ = cv2.findHomography(
        layout[ids[known]].reshape(-1, 2), seen[known].reshape(-1, 2), cv2.RANSAC, max(width, 1.0)
    )
    if plane is None:
        return known
    expected = cv2.perspectiveTransform(layout[ids[known]].reshape(-1, 1, 2), plane).reshape(-1, 4, 2)
    keep = known.copy()
    keep[known] = np.linalg.norm(seen[known] - expected, axis=2).max(axis=1) <= width
    return keep


def detect(image: np.ndarray) -> BoardDetection:
    gray = image if image.ndim == 2 else cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    size = (gray.shape[1], gray.shape[0])
    # Detectors are not shared between threads; the board object is only read.
    board = make_board()
    marker_corners, marker_ids, _rejected = cv2.aruco.ArucoDetector(board.getDictionary()).detectMarkers(gray)
    corners = ids = None
    if marker_ids is not None:
        keep = _markers_on_board(marker_corners, marker_ids)
        if keep.any():
            corners, ids, _mc, _mi = cv2.aruco.CharucoDetector(board).detectBoard(
                gray, markerCorners=[c for c, k in zip(marker_corners, keep) if k], markerIds=marker_ids[keep]
            )
    if ids is None or len(ids) == 0:
        return BoardDetection(np.zeros((0, 2)), np.zeros(0, np.int32), size)
    return BoardDetection(
        corners.reshape(-1, 2).astype(np.float64), ids.reshape(-1).astype(np.int32), size
    )


def corner_grid(ids: np.ndarray) -> np.ndarray:
    """Board position of each corner id in squares; (0, 0) is the board's outer top-left corner."""
    ids = np.asarray(ids, np.int64)
    return np.stack([ids % (COLS - 1) + 1, ids // (COLS - 1) + 1], axis=1).astype(np.float64)


def is_well_spread(detection: BoardDetection) -> bool:
    """Corners on a single row or column cannot fix a plane."""
    if detection.count < 4:
        return False
    grid = corner_grid(detection.ids)
    return len(np.unique(grid[:, 0])) >= 2 and len(np.unique(grid[:, 1])) >= 2


def render_board(px_per_square: int) -> np.ndarray:
    """Gray board image. Multiples of 15 keep every marker cell on whole pixels."""
    return make_board().generateImage((COLS * px_per_square, ROWS * px_per_square), marginSize=0, borderBits=1)


def _mm(value: float) -> float:
    return value * 72.0 / 25.4


@functools.lru_cache(maxsize=1)
def board_pdf() -> bytes:
    """Printable A3 landscape page with the board centred at the HKAI_AIKENSA size."""
    ok, png = cv2.imencode(".png", render_board(150))
    if not ok:
        raise RuntimeError("Failed to encode the calibration board")
    page_w, page_h = A3_MM
    board_w, board_h = COLS * PRINTED_SQUARE_MM, ROWS * PRINTED_SQUARE_MM
    left, top = (page_w - board_w) / 2, (page_h - board_h) / 2

    document = fitz.open()
    try:
        page = document.new_page(width=_mm(page_w), height=_mm(page_h))
        page.insert_image(fitz.Rect(_mm(left), _mm(top), _mm(left + board_w), _mm(top + board_h)), stream=png.tobytes())
        # Text stays well outside the white border the markers need.
        page.insert_text(
            (_mm(left), _mm(18)),
            "AI自動投影 / HKAI_AIKENSA 共通 校正ボード  A3",
            fontname="japan", fontsize=14,
        )
        page.insert_text(
            (_mm(left), _mm(26)),
            "A3・横向き・倍率100%（実際のサイズ）で印刷し、反らない平らな板に貼ってください。",
            fontname="japan", fontsize=11,
        )
        page.insert_text(
            (_mm(left), _mm(page_h - 14)),
            f"ChArUco {COLS}x{ROWS}  {DICTIONARY}  marker/square 20/25  square {PRINTED_SQUARE_MM:.2f} mm at 100%",
            fontname="helv", fontsize=10,
        )
        document.set_metadata({"title": "ChArUco A3 24x16 DICT_4X4_250"})
        return document.tobytes(deflate=True)
    finally:
        document.close()
