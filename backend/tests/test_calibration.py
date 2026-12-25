from __future__ import annotations

import base64
import json
from pathlib import Path

import cv2
import fitz
from fastapi.testclient import TestClient
import numpy as np
import pytest

import synthetic_camera as sim
from app.main import app
from app.services import calibration_board as board
from app.services.calibration_service import (
    CalibrationError,
    CalibrationService,
    Lens,
    NativeFrame,
    build_plate_plan,
    orient_points,
)
from app.state import camera_service

KEY = "DFK 33UX178:12345678"


def _frame(image: np.ndarray, *, source: str = "camera", key: str = KEY, orientation: int = 90) -> NativeFrame:
    return NativeFrame(image, source, key, "DFK 33UX178", orientation)


@pytest.fixture(scope="module")
def lens_frames() -> list[np.ndarray]:
    sheet = sim.board_sheet()
    return [sim.photograph(sheet, pose) for pose in sim.LENS_POSES]


@pytest.fixture(scope="module")
def plate_frame() -> np.ndarray:
    return sim.photograph(sim.board_sheet(), sim.PLATE_POSE)


@pytest.fixture(scope="module")
def calibrated_files(tmp_path_factory, lens_frames, plate_frame) -> dict[str, str]:
    """lens.json and plate.json made once by the real workflow."""
    root = tmp_path_factory.mktemp("calibration")
    service = CalibrationService(root)
    for image in lens_frames:
        assert service.add_view(_frame(image))["ok"]
    service.solve()
    service.save_lens()
    assert service.detect_plate(_frame(plate_frame), 0)["ok"]
    service.save_plate()
    return {name: (root / name).read_text(encoding="utf-8") for name in ("lens.json", "plate.json")}


@pytest.fixture
def calibrated(tmp_path, calibrated_files) -> CalibrationService:
    root = tmp_path / "calibrated"
    root.mkdir()
    for name, text in calibrated_files.items():
        (root / name).write_text(text, encoding="utf-8")
    return CalibrationService(root)


# ---- the board -----------------------------------------------------------

def test_board_is_the_hkai_aikensa_a3_board() -> None:
    # Values of LEGACY_INTRINSIC_BOARD in HKAI_AIKENSA. Changing one of them
    # makes boards that are already printed unusable.
    assert board.describe_board() == {
        "dictionary": "DICT_4X4_250", "squares": [24, 16], "square_length": 0.025, "marker_length": 0.020,
        "corners": 345, "printed_square_mm": 12.94,
    }
    assert board.make_board().getLegacyPattern() is False


def test_printable_board_is_a3_landscape_and_detectable_at_its_nominal_size() -> None:
    document = fitz.open(stream=board.board_pdf(), filetype="pdf")
    assert len(document) == 1
    page = document[0]
    assert (page.rect.width / 72 * 25.4, page.rect.height / 72 * 25.4) == pytest.approx((420, 297), abs=0.1)
    pixmap = page.get_pixmap(dpi=100, colorspace=fitz.csGRAY)
    found = board.detect(np.frombuffer(pixmap.samples, np.uint8).reshape(pixmap.height, pixmap.width))
    assert found.count == board.CORNER_COUNT
    width_px = np.ptp(found.corners[:, 0]) / (board.COLS - 2)
    assert width_px / 100 * 25.4 == pytest.approx(board.PRINTED_SQUARE_MM, abs=0.03)
    assert "100%" in page.get_text()


def test_one_misread_marker_does_not_hide_the_board(lens_frames) -> None:
    # Paste one real marker of the board where it does not belong. OpenCV alone
    # then reports no corners at all.
    picture = cv2.resize(lens_frames[0], None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    marker = cv2.aruco.generateImageMarker(board.make_board().getDictionary(), 190, 90, borderBits=1)
    stray = cv2.cvtColor(cv2.copyMakeBorder(marker, 20, 20, 20, 20, cv2.BORDER_CONSTANT, value=255), cv2.COLOR_GRAY2BGR)
    picture[10:140, 10:140] = stray
    alone = cv2.aruco.CharucoDetector(board.make_board()).detectBoard(cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY))[1]
    assert alone is None or len(alone) == 0
    found, clean = board.detect(picture), board.detect(cv2.resize(lens_frames[0], None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC))
    assert found.count >= clean.count - 4 and clean.count > 300
    shared, a, b = np.intersect1d(found.ids, clean.ids, return_indices=True)
    assert np.abs(found.corners[a] - clean.corners[b]).max() < 1


# ---- lens step -----------------------------------------------------------

def test_lens_calibration_recovers_the_simulated_lens(calibrated: CalibrationService) -> None:
    status = calibrated.status(90)
    assert status["lens"]["n_views"] == len(sim.LENS_POSES)
    assert status["lens"]["rms_px"] < 0.3
    assert status["lens"]["warnings"] == []
    lens = calibrated._lens_model(calibrated._lens)
    # What matters is where the lens model puts pixels, over the whole frame.
    truth = Lens(sim.K, sim.DIST, sim.SIZE)
    xs, ys = np.meshgrid(np.linspace(20, sim.SIZE[0] - 20, 9), np.linspace(20, sim.SIZE[1] - 20, 7))
    points = np.c_[xs.ravel(), ys.ravel()]
    rays = lambda model: (model.undistort(points) - model.camera_matrix[:2, 2]) / np.diag(model.camera_matrix)[:2]
    assert np.abs(rays(lens) - rays(truth)).max() * sim.K[0, 0] < 4
    assert np.linalg.norm(truth.undistort(points) - points, axis=1).max() > 15  # the lens really distorts
    assert np.allclose(lens.distort(lens.undistort(points)), points, atol=0.05)


def test_views_are_refused_with_a_reason(tmp_path, lens_frames) -> None:
    service = CalibrationService(tmp_path)
    empty = np.full_like(lens_frames[0], 200)
    refused = service.add_view(_frame(empty))
    assert (refused["ok"], refused["code"], refused["params"]) == (False, "few_corners", {"count": 0, "need": 12})
    assert service.add_view(_frame(lens_frames[0]))["ok"]
    assert service.add_view(_frame(lens_frames[0]))["code"] == "not_moved"
    assert service.add_view(_frame(lens_frames[1], source="test", key=""))["code"] == "source_changed"
    assert service.add_view(_frame(lens_frames[1], key="DFK 33UX178:999"))["code"] == "source_changed"
    assert service.status(90)["session"]["views"] == 1
    with pytest.raises(CalibrationError) as error:
        service.solve()
    assert error.value.code == "not_enough_views" and error.value.params == {"count": 1, "need": 8}
    with pytest.raises(CalibrationError, match="not_solved"):
        service.save_lens()
    service.remove_last_view()
    assert service.status(90)["session"]["views"] == 0


def test_coverage_is_turned_like_the_preview(tmp_path, lens_frames) -> None:
    # Board only in the upper left of the unrotated frame = upper right after 90 degrees clockwise.
    picture = np.full_like(lens_frames[0], 90)
    width, height = sim.SIZE[0] // 2, sim.SIZE[1] // 2
    picture[:height, :width] = cv2.resize(lens_frames[0], (width, height), interpolation=cv2.INTER_AREA)
    service = CalibrationService(tmp_path)
    assert service.add_view(_frame(picture))["ok"]
    rows, cols = np.nonzero(np.array(service.status(90)["session"]["coverage"]))
    assert rows.max() <= 2 and cols.min() >= 2
    rows, cols = np.nonzero(np.array(service.status(0)["session"]["coverage"]))
    assert rows.max() <= 1 and cols.max() <= 2


def test_automatic_views_wait_until_the_board_is_still(tmp_path, lens_frames) -> None:
    service = CalibrationService(tmp_path)
    assert service.add_view(_frame(lens_frames[0]), auto=True)["code"] == "moving"
    assert service.add_view(_frame(lens_frames[1]), auto=True)["code"] == "moving"
    assert service.add_view(_frame(lens_frames[1]), auto=True)["ok"]
    assert service.add_view(_frame(lens_frames[1]), auto=True)["code"] == "not_moved"


def test_flat_views_without_tilt_are_reported(tmp_path) -> None:
    sheet = sim.board_sheet()
    service = CalibrationService(tmp_path)
    for index in range(8):
        flat = sim.pose(38, dx=(index % 4 - 1.5) * 1.5, dy=(index // 4 - 0.5) * 2)
        assert service.add_view(_frame(sim.photograph(sheet, flat)))["ok"]
    service.solve()
    assert "tilt_low" in service.status(90)["session"]["solved"]["warnings"]
    assert service.status(90)["lens"] is None  # solving alone changes nothing


# ---- plate step ----------------------------------------------------------

def test_plate_needs_the_lens_first_and_most_of_the_board(tmp_path, calibrated, plate_frame) -> None:
    with pytest.raises(CalibrationError, match="lens_missing"):
        CalibrationService(tmp_path / "new").detect_plate(_frame(plate_frame), 0)
    hidden = plate_frame.copy()
    hidden[:, : sim.SIZE[0] // 2] = 90
    result = calibrated.detect_plate(_frame(hidden), 0)
    assert result["code"] == "board_partly_hidden" and result["params"]["need"] == 207
    with pytest.raises(CalibrationError, match="no_pending_plate"):
        calibrated.save_plate()
    with pytest.raises(CalibrationError, match="margin_range"):
        calibrated.detect_plate(_frame(plate_frame), 50)


@pytest.mark.parametrize("orientation", [0, 90, 180, 270])
def test_flattened_plate_is_square_cropped_and_keeps_the_preview_orientation(calibrated, orientation) -> None:
    """The board is gone; dots at known plate positions must land on an even grid."""
    centres = [(u, v) for u in (2.0, 7.0, 12.0, 17.0, 22.0) for v in (2.0, 8.0, 14.0)]
    raw = sim.photograph(sim.dot_sheet(centres), sim.PLATE_POSE)
    flat = calibrated.flatten(_frame(raw, orientation=orientation))
    assert flat is not None
    landscape = orientation in (0, 180)
    long_side, short_side = (flat.shape[1], flat.shape[0]) if landscape else flat.shape[:2]
    scale = long_side / board.COLS
    assert short_side / scale == pytest.approx(board.ROWS, abs=0.02)

    dots = _dots(flat)
    assert len(dots) == len(centres)

    expected = {
        0: lambda u, v: (u, v), 90: lambda u, v: (board.ROWS - v, u),
        180: lambda u, v: (board.COLS - u, board.ROWS - v), 270: lambda u, v: (v, board.COLS - u),
    }[orientation]
    target = np.array([expected(u, v) for u, v in centres]) * scale - 0.5
    offsets = dots[np.linalg.norm(dots[:, None] - target[None], axis=2).argmin(axis=0)] - target
    # OpenCV's ChArUco detector places every corner about 0.4 px down-right, even
    # on a perfect board. That shifts the crop by a constant and bends nothing.
    assert np.abs(offsets.mean(axis=0)).max() < 0.8
    assert np.linalg.norm(offsets - offsets.mean(axis=0), axis=1).max() < 0.5

    # The same dots in the raw picture are visibly uneven, so the test means something.
    raw_dots = _dots(np.rot90(raw, -orientation // 90))
    assert len(raw_dots) == len(centres)
    assert np.linalg.norm(_similarity_residual(raw_dots, target), axis=1).max() > 5


def _dots(picture: np.ndarray) -> np.ndarray:
    _threshold, binary = cv2.threshold(cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY), 125, 255, cv2.THRESH_BINARY_INV)
    count, _labels, stats, centres = cv2.connectedComponentsWithStats(binary)
    return np.array([centres[i] for i in range(1, count) if 300 < stats[i][cv2.CC_STAT_AREA] < 5000])


def _similarity_residual(points: np.ndarray, target: np.ndarray) -> np.ndarray:
    """Residual after the best shift, turn and scale: what flattening has to remove."""
    centred, wanted = points - points.mean(0), target - target.mean(0)
    order = np.linalg.norm(centred[:, None] * np.linalg.norm(wanted) / np.linalg.norm(centred) - wanted[None], axis=2).argmin(axis=0)
    a, b = centred[order] @ [1, 1j], wanted @ [1, 1j]
    rest = b - a * (np.vdot(a, b) / np.vdot(a, a))
    return np.c_[rest.real, rest.imag]


@pytest.mark.parametrize("turn", [0, 90, 180, 270])
def test_board_may_lie_on_the_plate_in_any_direction(calibrated, turn) -> None:
    """Turning the board changes the crop's shape, never which way the picture faces."""
    lens = calibrated._lens_model(calibrated._lens)
    found = board.detect(sim.photograph(sim.board_sheet(), sim.pose(48, rx=6, rz=turn + 3)))
    plan = build_plate_plan(lens, found.corners, found.ids, 0, 90)
    assert (plan.size[0] > plan.size[1]) == (turn in (90, 270))
    # First outline point = top-left of the flattened picture; it has to be top-left in the preview too.
    corners = orient_points(plan.outline, sim.SIZE, 90)[[0, 32, 65, 98]]
    centre = corners.mean(0)
    assert np.all(np.sign(corners - centre) == [[-1, -1], [1, -1], [1, 1], [-1, 1]])


def test_margin_widens_the_crop_but_never_past_the_camera_view(calibrated, plate_frame) -> None:
    first = calibrated.detect_plate(_frame(plate_frame), 0)["preview"]
    wider = calibrated.preview_plate(1)
    assert wider["height"] / first["height"] == pytest.approx(26 / 24, abs=0.01)
    assert first["warnings"] == [] and first["rms_px"] < 0.5
    widest = calibrated.preview_plate(12)
    scale = first["height"] / 24
    assert widest["height"] / scale < 24 + 24
    assert widest["height"] < 1.3 * max(sim.SIZE)
    picture = cv2.imdecode(np.frombuffer(base64.b64decode(first["jpeg_base64"]), np.uint8), cv2.IMREAD_COLOR)
    assert max(picture.shape[:2]) <= 900


def test_a_bent_board_is_reported(calibrated, plate_frame) -> None:
    good = board.detect(plate_frame)
    bent = good.corners.copy()
    bent[:, 1] += 5.0 * np.sin(board.corner_grid(good.ids)[:, 0] / 24 * np.pi * 2)
    plan = build_plate_plan(calibrated._lens_model(calibrated._lens), bent, good.ids, 0, 90)
    assert plan.rms_px > 1.5


# ---- when the reference may be used --------------------------------------

def test_flattening_is_only_used_for_the_picture_source_it_was_made_with(calibrated, plate_frame) -> None:
    def state(**kwargs) -> tuple[str, str]:
        frame = _frame(plate_frame, **kwargs)
        found = calibrated.flattening(frame.source, frame.camera_key, frame.size)
        assert (calibrated.flatten(frame) is not None) == (found["state"] == "on")
        return found["state"], found["code"]

    assert state() == ("on", "")
    assert state(source="test", key="") == ("on", "")  # a raw picture of the same camera
    assert state(key="DFK 33UX178:999") == ("problem", "other_camera")
    small = _frame(plate_frame[:500, :500])
    assert calibrated.flattening("camera", KEY, small.size) == {"state": "problem", "code": "image_size"}
    assert calibrated.flatten(small) is None
    calibrated.set_enabled(False)
    assert state() == ("off", "")
    calibrated.set_enabled(True)
    calibrated._plate["source"] = "test"
    assert state() == ("problem", "test_calibration")


def test_new_lens_calibration_asks_for_the_plate_again_and_keeps_the_old_file(calibrated, lens_frames, plate_frame) -> None:
    old_lens = calibrated.status(90)["lens"]["id"]
    for image in lens_frames[:8]:
        assert calibrated.add_view(_frame(image))["ok"]
    calibrated.solve()
    calibrated.save_lens()
    assert calibrated.flattening("camera", KEY, sim.SIZE) == {"state": "problem", "code": "lens_changed"}
    kept = [json.loads(path.read_text(encoding="utf-8"))["id"] for path in (calibrated._root / "history").glob("lens_*.json")]
    assert kept == [old_lens]
    assert calibrated.detect_plate(_frame(plate_frame), 0)["ok"]
    calibrated.save_plate()
    assert calibrated.flattening("camera", KEY, sim.SIZE)["state"] == "on"
    reloaded = CalibrationService(calibrated._root)
    assert reloaded.status(90) == calibrated.status(90)


@pytest.mark.parametrize("content", ["not json", "[]", '{"id": "x"}'])
def test_unreadable_files_are_kept_and_ignored(tmp_path, content) -> None:
    (tmp_path / "lens.json").write_text(content, encoding="utf-8")
    service = CalibrationService(tmp_path)
    assert service.load_error is True
    assert service.flattening("camera", KEY, sim.SIZE)["code"] == "lens_missing"
    assert (tmp_path / "lens.json").read_text(encoding="utf-8") == content


# ---- API -----------------------------------------------------------------

def _operator(client: TestClient) -> dict[str, str]:
    claim = client.post("/api/session/claim", json={"client_id": "calibration-test"})
    return {"X-Operator-Token": claim.json()["token"]}


@pytest.fixture
def shows(monkeypatch):
    """Choose what the shared camera sees (as a test image)."""
    def show(image: np.ndarray | None) -> None:
        monkeypatch.setattr(camera_service, "_test_mode_image", image)
    show(None)
    return show


def test_whole_workflow_through_the_api(shows, lens_frames, plate_frame) -> None:
    with TestClient(app) as client:
        assert client.post("/api/calibration/lens/views", json={}).status_code == 423
        headers = _operator(client)
        post = lambda path, body=None: client.post(f"/api/calibration/{path}", json=body or {}, headers=headers).json()

        shows(plate_frame)
        assert client.post("/api/camera/capture", headers=headers).json()["flattened"] is False
        assert post("plate/detect")["code"] == "lens_missing"
        for index, image in enumerate(lens_frames, start=1):
            shows(image)
            added = post("lens/views")
            assert added["ok"] and added["status"]["session"]["views"] == index
        assert np.shape(added["status"]["session"]["coverage"]) == (6, 4)  # portrait, like the preview
        assert post("lens/solve")["status"]["session"]["solved"]["rms_px"] < 0.3
        saved = post("lens/save")["status"]
        assert saved["lens"] and saved["flattening"] == {"state": "none", "code": "plate_missing"}

        shows(plate_frame)
        found = post("plate/detect", {"margin_squares": 0})
        assert found["ok"] and found["status"]["plate"] is None
        assert post("plate/save")["status"]["flattening"] == {"state": "on", "code": ""}

        # Preview and capture now show the same flattened picture; `raw` still shows the camera.
        assert client.get("/api/camera/status").json()["flattening"]["state"] == "on"
        captured = client.post("/api/camera/capture", headers=headers).json()
        assert captured["flattened"] is True and (captured["width"], captured["height"]) == (
            found["preview"]["width"], found["preview"]["height"])
        size = lambda url: cv2.imdecode(np.frombuffer(client.get(url).content, np.uint8), cv2.IMREAD_COLOR).shape[:2]
        assert size("/api/camera/frame") == (captured["height"], captured["width"])
        assert size("/api/camera/frame?raw=true") == (sim.SIZE[0], sim.SIZE[1])

        # A square of the straightened plate. It belongs to this plate reference and is not used without it.
        side = min(captured["width"], captured["height"]) - 40
        square = {"x": 5, "y": 7, "width": side, "height": side}
        assert client.post("/api/camera/crop", json=square, headers=headers).json()["state"] == "on"
        whole = cv2.imdecode(np.frombuffer(bytes.fromhex(captured["capture_png_hex"]), np.uint8), cv2.IMREAD_COLOR)
        cut = client.post("/api/camera/capture", headers=headers).json()
        cut = cv2.imdecode(np.frombuffer(bytes.fromhex(cut["capture_png_hex"]), np.uint8), cv2.IMREAD_COLOR)
        assert np.array_equal(cut, whole[7:7 + side, 5:5 + side])

        assert post("plate/enabled", {"enabled": False})["status"]["flattening"]["state"] == "off"
        assert client.get("/api/camera/crop").json()["state"] == "problem"
        assert client.post("/api/camera/capture", headers=headers).json()["flattened"] is False


def test_no_picture_is_a_normal_answer(shows, monkeypatch) -> None:
    monkeypatch.setattr(camera_service, "_latest", None)
    with TestClient(app) as client:
        answer = client.post("/api/calibration/detect", headers=_operator(client))
        assert answer.status_code == 200 and answer.json()["code"] == "no_frame"


def test_size_of_a_pixel_is_only_used_for_pictures_like_the_measured_one(tmp_path, calibrated, plate_frame) -> None:
    """Measured in flattened pictures of one camera; anything else would give a wrong size without anybody noticing."""
    def use(service=calibrated, flattened=True, **kwargs) -> tuple[str, str, float]:
        frame = _frame(plate_frame, **kwargs)
        found = service.scale(frame.source, frame.camera_key, frame.size, flattened)
        assert service.mm_per_px(frame, flattened) == found["mm_per_px"]
        return found["state"], found["code"], found["mm_per_px"]

    assert use() == ("none", "scale_missing", 0)
    with pytest.raises(CalibrationError, match="no_pending_scale"):
        calibrated.save_scale()
    assert calibrated.propose_scale(_frame(plate_frame), True, 160.0, 144.0, 10, 9)["warnings"] == []
    assert use() == ("none", "scale_missing", 0), "not before it is registered"
    calibrated.save_scale()
    assert use() == use(orientation=0) == ("on", "", 0.0625)
    assert use(source="test", key="") == ("on", "", 0.0625), "a saved picture of this camera"
    assert use(flattened=False) == ("problem", "plate_changed", 0)
    assert use(key="other:1") == ("problem", "other_camera", 0)
    small = _frame(cv2.resize(plate_frame, None, fx=0.5, fy=0.5))
    assert calibrated.scale(small.source, small.camera_key, small.size, True)["code"] == "image_size"
    # It survives a restart, and a new plate reference ends it.
    again = CalibrationService(calibrated._root)
    assert use(again) == ("on", "", 0.0625)
    assert again.detect_plate(_frame(plate_frame), 1.0)["ok"]
    again.save_plate()
    assert use(again) == ("problem", "plate_changed", 0)
    # One made from an opened picture is not used for the camera.
    again.propose_scale(_frame(plate_frame, source="test", key=""), True, 160.0, 144.0, 10, 9)
    again.save_scale()
    assert use(again) == ("problem", "test_calibration", 0)
    assert len(list((calibrated._root / "history").glob("scale_until_*.json"))) == 1


@pytest.mark.parametrize("broken", ["{", '{"mm_per_px": 0.05}', "null"])
def test_a_damaged_scale_file_is_kept_and_not_used(tmp_path, broken) -> None:
    (tmp_path / "scale.json").write_text(broken, encoding="utf-8")
    service = CalibrationService(tmp_path)
    assert service.load_error and service.scale("camera", KEY, None, False)["state"] == "none"
    assert (tmp_path / "scale.json").read_text(encoding="utf-8") == broken


def test_a_capture_carries_the_size_of_its_pixels(shows, isolated_calibration) -> None:
    picture = np.full((400, 600, 3), 90, np.uint8)
    client = TestClient(app)
    headers = _operator(client)
    shows(picture)
    assert client.post("/api/camera/capture", headers=headers).json()["mm_per_px"] == 0
    native = camera_service.native_frame()
    isolated_calibration.propose_scale(native, False, 200.0, 180.0, 10, 9)
    isolated_calibration.save_scale()
    assert client.post("/api/camera/capture", headers=headers).json()["mm_per_px"] == 0.05
    # A crop cuts pixels off, it does not change their size.
    camera_service.set_crop(0, 0, 200, 200, True)
    cropped = client.post("/api/camera/capture", headers=headers).json()
    assert (cropped["width"], cropped["mm_per_px"]) == (200, 0.05)
    shows(picture[:300])
    assert client.post("/api/camera/capture", headers=headers).json()["mm_per_px"] == 0
