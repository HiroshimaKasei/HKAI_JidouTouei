from __future__ import annotations

from datetime import datetime, timedelta
import json

import cv2
from fastapi.testclient import TestClient
import numpy as np
import pytest

import app.state as app_state
from app.main import app
from app.services.calibration_service import NativeFrame
from app.services.daily_check import MIDDLE, DailyCheck, fit_rectangle
from app.services.settings_service import SettingsService, SettingsValidationError, clean_area

SIZE = (1200, 1600)  # width, height


def draw(side: tuple[float, float] = (200, 180), centre=(600, 800), angle: float = 0, ground: int = 210, piece: int = 40, shape: str = "rectangle") -> np.ndarray:
    """A picture of the gauge; edges are blurred by a lens and exact to a fraction of a pixel."""
    turn = np.radians(angle)
    ys, xs = np.mgrid[0:SIZE[1], 0:SIZE[0]].astype(np.float32)
    x, y = xs - centre[0] - 0.3, ys - centre[1] + 0.2
    along, down = np.abs(x * np.cos(turn) + y * np.sin(turn)), np.abs(-x * np.sin(turn) + y * np.cos(turn))
    if shape == "circle":
        along, down = np.hypot(x, y), np.zeros_like(x)
    # How much of each pixel is covered.
    cover = np.clip(side[0] / 2 - along + 0.5, 0, 1) * np.clip(side[1] / 2 - down + 0.5, 0, 1)
    picture = ground + (piece - ground) * cover
    picture = cv2.GaussianBlur(picture, (0, 0), 1.2) + np.random.default_rng(3).normal(0, 2, picture.shape)
    return cv2.merge([np.clip(picture, 0, 255).astype(np.uint8)] * 3)


class Camera:
    def __init__(self, picture: np.ndarray, source: str = "camera") -> None:
        self.picture, self.source = picture, source

    def whole_picture(self):
        if self.picture is None:
            raise RuntimeError("No camera frame available")
        return self.picture, NativeFrame(self.picture, self.source, "DFK:1", "DFK 33UX178", 0), False

    def source_info(self):
        size = None if self.picture is None else (self.picture.shape[1], self.picture.shape[0])
        return {"source": self.source, "camera_key": "DFK:1", "size": size, "orientation_deg": 0}


class Sam:
    """Outlines what is darker, two pixels too large, as a coarse mask may be."""

    def __init__(self) -> None:
        self.open: dict[str, np.ndarray] = {}
        self.seen: list[tuple[int, int]] = []

    def register_capture(self, capture, image):
        self.open[capture] = image
        self.seen.append(image.shape[:2])

    def prepare_embedding(self, capture):
        assert capture in self.open

    def auto_outline(self, _capture, _request):
        return {"best_index": 0}

    def get_candidate_mask(self, capture, _request, _index):
        return cv2.dilate((self.open[capture][..., 0] < 125).astype(np.uint8), np.ones((5, 5), np.uint8))

    def release_capture(self, capture):
        del self.open[capture]


@pytest.fixture
def gauge(tmp_path, isolated_settings, isolated_calibration):
    """(check, camera, sam) with a piece of 200 x 180 px for 10 x 9 mm, calibrated to 0.05 mm per pixel."""
    camera, sam = Camera(draw()), Sam()
    calibrate(isolated_calibration, camera, 200)
    return DailyCheck(isolated_settings.get, camera, sam, isolated_calibration, tmp_path / "daily"), camera, sam


def calibrate(calibration, camera, side_px) -> None:
    _picture, frame, flattened = camera.whole_picture()
    calibration.propose_scale(frame, flattened, side_px, side_px * 0.9, 10, 9)
    calibration.save_scale()


@pytest.mark.parametrize(("angle", "used"), [(0, "width"), (3.5, "width"), (-7, "width"), (44, "width"), (90, "height"), (83, "height")])
def test_measures_the_real_edges_and_finds_the_10_mm_side(gauge, angle, used) -> None:
    check, camera, sam = gauge
    camera.picture = draw((201.4, 180.8), angle=angle)
    result = check.measure()
    assert (result["side_px"], result["other_px"]) == (pytest.approx(201.4, abs=0.15), pytest.approx(180.8, abs=0.15))
    assert result["used"] == used and result["outcome"] == "ok"
    assert max(sam.seen[0]) < 700, "SAM sees the piece closely, not the whole picture"
    assert not sam.open, "the picture for SAM is released"


@pytest.mark.parametrize(("side", "outcome"), [
    ((200, 180), "ok"), ((201.8, 181.6), "ok"), ((198.2, 178.4), "ok"), ((203, 182.7), "ng"), ((197, 177.3), "ng"),
    ((180, 200), "ok"), ((182.7, 203), "ng"),  # upright
    ((200, 184), "ok"),  # the 9 mm side is only for reference
    ((203, 180), "ng"),
])
def test_the_10_mm_side_decides(gauge, side, outcome) -> None:
    check, camera, _sam = gauge
    camera.picture = draw(side)
    result = check.measure()
    assert result["outcome"] == result["result"] == outcome
    assert (result["side_mm"], result["other_mm"]) == (pytest.approx(max(side) * 0.05, abs=0.011), pytest.approx(min(side) * 0.05, abs=0.011))
    assert (result["size_mm"], result["other_size_mm"]) == (10, 9)
    assert check.status()["today"]["result"] == outcome


def test_a_small_piece_is_as_exact_as_a_large_one(gauge) -> None:
    """The mask is 2 px too large on every side, which is much for a small piece."""
    check, camera, _sam = gauge
    for side, angle in ((60, 10), (100.6, 0), (129.2, 20), (400, 33)):
        camera.picture = draw((side, side * 0.9), angle=angle)
        result = check.measure()
        assert (result.get("side_px"), result.get("other_px")) == (pytest.approx(side, abs=0.06), pytest.approx(side * 0.9, abs=0.06))


@pytest.mark.parametrize("answer", ["surroundings", "nothing"])
def test_measures_also_when_sam_outlines_the_surroundings(gauge, answer) -> None:
    """Seen with SAM 2.1 Tiny on a light piece on grey ground."""
    check, camera, sam = gauge
    if answer == "nothing":
        sam.auto_outline = lambda *_: {"best_index": -1}
    sam.get_candidate_mask = lambda capture, *_: (sam.open[capture][..., 0] < 147).astype(np.uint8)
    camera.picture = draw((203.4, 183), angle=2, ground=120, piece=175)
    result = check.measure()
    assert (result["outcome"], result["side_px"], result["other_px"]) == ("ng", pytest.approx(203.4, abs=0.1), pytest.approx(183, abs=0.1))
    camera.picture = draw(shape="circle", ground=120, piece=175)
    assert check.measure()["outcome"] == "wrong_shape"
    assert not sam.open


def test_light_piece_on_dark_ground_and_the_closeup(gauge) -> None:
    check, camera, _sam = gauge
    camera.picture = draw(ground=40, piece=210)
    _sam.get_candidate_mask = lambda capture, *_: (_sam.open[capture][..., 0] > 125).astype(np.uint8)
    result = check.measure()
    assert result["outcome"] == "ok"
    picture = cv2.imdecode(np.frombuffer(__import__("base64").b64decode(result["closeup"]["jpeg"]), np.uint8), cv2.IMREAD_GRAYSCALE)
    assert [picture.shape[1], picture.shape[0]] == result["closeup"]["size"]
    inside = np.zeros_like(picture)
    cv2.fillConvexPoly(inside, np.round(result["closeup"]["corners"]).astype(np.int32), 1)
    core, around = cv2.erode(inside, np.ones((25, 25))) > 0, cv2.dilate(inside, np.ones((25, 25))) == 0
    assert picture[core].min() > 150 and picture[around].max() < 100, "the lines lie on the sides of the piece"


@pytest.mark.parametrize(("picture", "outcome"), [
    (np.full((1600, 1200, 3), 200, np.uint8), "not_found"),
    (draw(centre=(320, 800)), "cut_off"),  # the left side lies outside the frame
    (draw(shape="circle"), "wrong_shape"),
    (draw((200, 200)), "wrong_shape"),  # another piece: a square of 10 mm
    (draw((260, 180)), "wrong_shape"),
])
def test_says_why_nothing_was_measured_and_keeps_no_result(gauge, picture, outcome) -> None:
    check, camera, sam = gauge
    camera.picture = picture
    assert check.measure() == {"outcome": outcome, "recorded": False}
    assert check.status()["today"] is None and not sam.open


def test_the_frame_chosen_in_settings_is_used(gauge, isolated_settings) -> None:
    check, camera, _sam = gauge
    camera.picture = draw(centre=(180, 250))
    assert check.measure()["outcome"] == "not_found"
    corner = [0.0, 0.0, 0.5, 0.4]
    assert check.measure_scale(corner)["ok"]
    isolated_settings.save(isolated_settings.validate({"daily_area": corner}))
    assert check.measure()["outcome"] == "ok"


def test_another_piece_can_be_set(gauge, isolated_settings) -> None:
    """Also one whose shorter side is measured."""
    check, camera, _sam = gauge
    isolated_settings.save(isolated_settings.validate({"daily_size_mm": 5, "daily_other_mm": 10}))
    assert check.measure()["outcome"] == "wrong_shape"
    camera.picture = draw((200, 100.6))
    result = check.measure()
    assert (result["outcome"], result["used"], result["side_mm"], result["other_mm"]) == ("ok", "height", pytest.approx(5.03, abs=0.011), pytest.approx(10, abs=0.011))


def test_only_judged_pictures_of_the_camera_count(gauge, isolated_calibration, tmp_path) -> None:
    check, camera, _sam = gauge
    assert check.measure_scale()["scale"]["mm_per_px"] == pytest.approx(0.05, abs=0.0001)
    camera.source = "test"
    result = check.measure()
    assert (result["outcome"], result["recorded"], result["test_picture"]) == ("ok", False, True)
    assert check.history() == []
    camera.source = "camera"
    isolated_calibration._scale = None
    assert (check.measure()["outcome"], check.status()["ready"], check.status()["scale_problem"]) == ("measured", False, "scale_missing")
    assert check.history() == []


def test_the_piece_calibrates_the_size_of_a_pixel(gauge, isolated_calibration) -> None:
    check, camera, _sam = gauge
    camera.picture = draw((250, 225), angle=90)
    found = check.measure_scale()
    assert (found["code"], found["scale"]["used"], found["scale"]["warnings"]) == ("scale_found", "height", [])
    assert (found["scale"]["mm_per_px"], found["scale"]["other_mm"]) == (pytest.approx(0.04, abs=0.00002), pytest.approx(9, abs=0.011))
    assert check.measure()["mm_per_px"] == 0.05, "not used before it is saved"
    isolated_calibration.save_scale()
    assert (check.measure()["outcome"], check.measure()["side_mm"]) == ("ok", pytest.approx(10, abs=0.011))
    camera.picture = draw((250, 232))
    assert check.measure_scale()["scale"]["warnings"] == ["scale_uneven"], "seen at an angle or lifted on one side"
    camera.picture = draw(shape="circle")
    assert check.measure_scale() == {"ok": False, "code": "wrong_shape", "params": {}}


def test_today_ends_at_midnight_and_with_other_settings(gauge, isolated_settings, isolated_calibration) -> None:
    check, camera, _sam = gauge
    check.measure()
    first = check.status()
    assert first["today"]["result"] == "ok" and first["today"]["camera"] == "DFK 33UX178"
    file = check._file
    entry = json.loads(file.read_text(encoding="utf-8"))
    entry["at"] = (datetime.now().astimezone() - timedelta(days=1)).isoformat()
    file.write_text(json.dumps(entry) + "\nnot json\n{\"at\": 5}\n", encoding="utf-8")
    assert check.status()["today"] is None and len(check.history()) == 1
    check.measure()
    assert check.status()["today"] is not None
    isolated_settings.save(isolated_settings.validate({"daily_tolerance_mm": 0.2}))
    assert check.status()["today"] is None, "it has to be done again with the new tolerance"
    check.measure()
    isolated_settings.save(isolated_settings.validate({"daily_other_mm": 9.05}))
    assert check.status()["today"] is None, "and with another piece"
    check.measure()
    calibrate(isolated_calibration, camera, 200.2)
    assert check.status()["today"] is None, "and after another calibration"


def test_settings_limits_and_old_files(tmp_path) -> None:
    file = tmp_path / "settings.json"
    file.write_text(json.dumps({"daily_size_mm": 10, "daily_other_mm": "x", "daily_tolerance_mm": 900, "daily_area": [0.9, 0, 0.5, 0.5]}), encoding="utf-8")
    service = SettingsService(file)
    loaded = service.get()
    assert (loaded.daily_size_mm, loaded.daily_other_mm, loaded.daily_tolerance_mm, loaded.daily_area) == (10.0, 9.0, 0.1, [])
    for patch, field in (({"daily_size_mm": 0}, "daily_size_mm"), ({"daily_other_mm": 0}, "daily_other_mm"), ({"daily_tolerance_mm": -1}, "daily_tolerance_mm"),
                         ({"daily_size_mm": 5, "daily_tolerance_mm": 6}, "daily_tolerance_mm"), ({"daily_area": [0, 0, 2, 2]}, "daily_area"), ({"daily_size_mm": True}, "daily_size_mm")):
        with pytest.raises(SettingsValidationError) as caught:
            service.validate(patch)
        assert field in {error["field"] for error in caught.value.errors}
    assert clean_area(MIDDLE) and clean_area([0, 0, float("nan"), 1]) == []


def test_api_needs_the_window_and_reports_a_missing_camera(gauge, monkeypatch) -> None:
    check, camera, _sam = gauge
    monkeypatch.setattr(app_state, "daily_check", check)
    client = TestClient(app)
    assert client.get("/api/daily-check").json()["today"] is None
    assert client.post("/api/daily-check/measure", json={}).status_code == 423
    token = {"X-Operator-Token": client.post("/api/session/claim", json={"client_id": "daily-test"}).json()["token"]}
    answer = client.post("/api/daily-check/measure", json={}, headers=token).json()
    assert answer["outcome"] == "ok" and answer["status"]["today"]["result"] == "ok"
    assert client.post("/api/calibration/scale/measure", json={}).status_code == 423
    assert client.post("/api/calibration/scale/save", headers=token).json()["code"] == "no_pending_scale"
    found = client.post("/api/calibration/scale/measure", json={"area": MIDDLE}, headers=token).json()
    assert found["scale"]["mm_per_px"] == pytest.approx(0.05, abs=0.0001) and found["scale"]["closeup"]["jpeg"]
    saved = client.post("/api/calibration/scale/save", headers=token).json()
    assert saved["ok"] and saved["status"]["scale"]["mm_per_px"] == found["scale"]["mm_per_px"]
    camera.picture = None
    for path in ("/api/daily-check/measure", "/api/calibration/scale/measure"):
        assert client.post(path, json={}, headers=token).status_code == 503


def test_a_shape_that_is_no_rectangle_is_refused() -> None:
    blank = np.zeros((400, 400), np.uint8)
    assert fit_rectangle(blank, blank) is None
    triangle = cv2.fillConvexPoly(blank.copy(), np.array([[100, 300], [300, 300], [200, 100]]), 1)
    assert fit_rectangle(triangle, triangle * 200) is None


def test_with_the_real_sam_model(isolated_settings, isolated_calibration, tmp_path) -> None:
    """Skipped without the checkpoint; a skip is not a pass."""
    from app.services.sam_models import get_model_spec, model_status
    from app.services.sam_service import SamService

    if model_status(get_model_spec("sam2.1_hiera_tiny")) != "ready":
        pytest.skip("SAM 2.1 Tiny is not installed")
    check = DailyCheck(isolated_settings.get, Camera(draw((201.3, 181.2), angle=4)), SamService("sam2.1_hiera_tiny", "cpu"), isolated_calibration, tmp_path)
    result = check.measure()
    assert (result["side_px"], result["other_px"]) == (pytest.approx(201.3, abs=0.2), pytest.approx(181.2, abs=0.2))
