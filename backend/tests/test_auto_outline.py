from __future__ import annotations

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app import config
from app.main import app
from app.services import auto_outline
from app.services.sam_service import SamService

W, H = 480, 720
MAIN_PC = ("127.0.0.1", 50000)


def _shape(kind: str) -> np.ndarray:
    mask = np.zeros((H, W), np.uint8)
    if kind == "bar":
        cv2.rectangle(mask, (120, 330), (360, 390), 1, -1)
    if kind == "C":  # the middle of the picture is empty
        cv2.rectangle(mask, (130, 220), (350, 500), 1, -1)
        cv2.rectangle(mask, (200, 290), (351, 430), 0, -1)
    if kind == "holes":
        cv2.rectangle(mask, (120, 200), (360, 520), 1, -1)
        cv2.circle(mask, (240, 280), 40, 0, -1)
        cv2.circle(mask, (300, 450), 22, 0, -1)
    if kind == "ring":
        cv2.circle(mask, (240, 360), 170, 1, -1)
        cv2.circle(mask, (240, 360), 145, 0, -1)
    if kind == "pin":
        cv2.line(mask, (240, 180), (240, 560), 1, 14)
        cv2.circle(mask, (240, 180), 30, 1, -1)
    return mask


def _picture(mask: np.ndarray, ground: float, part: float, *, tilt: float = 0.1, noise: float = 2.0) -> np.ndarray:
    ys, xs = np.mgrid[0:H, 0:W].astype(np.float32)
    soft = cv2.GaussianBlur(mask.astype(np.float32), (0, 0), 0.7)
    light = 1 + tilt * (xs / W * 2 - 1) - tilt / 2 * (ys / H * 2 - 1) ** 2
    image = ground * light * (1 - soft) + part * soft + np.random.default_rng(1).normal(0, noise, (H, W))
    return cv2.cvtColor(np.clip(image, 0, 255).astype(np.uint8), cv2.COLOR_GRAY2BGR)


def _found(image: np.ndarray) -> auto_outline.RoughShape:
    shape = auto_outline.find_part(image)
    assert shape is not None
    return shape


KINDS = ["bar", "C", "holes", "ring", "pin"]


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("ground, part, tilt", [(230, 35, 0.05), (175, 45, 0.3), (45, 190, 0.15), (150, 112, 0.1)],
                         ids=["backlit", "uneven", "bright part", "dull"])
def test_finds_the_part_and_places_every_point_correctly(kind, ground, part, tilt):
    mask = _shape(kind)
    shape = _found(_picture(mask, ground, part, tilt=tilt))
    assert auto_outline.overlap(mask, shape) > 0.85
    assert not shape.ambiguous and not shape.touches_edge
    labels = [label for *_, label in shape.points]
    assert labels.count(1) >= 2
    if kind in {"C", "holes", "ring"}:
        assert 0 in labels, "an opening is marked as ground"
    for x, y, label in shape.points:
        assert mask[round(y), round(x)] == label


def test_a_round_light_field_is_not_the_part():
    mask = _shape("holes")
    image = _picture(mask, 230, 35)
    field = np.zeros((H, W, 1), np.float32)
    cv2.circle(field, (W // 2, H // 2), 290, 1, -1)
    shape = _found((image * cv2.GaussianBlur(field, (0, 0), 5)[..., None] + 8).clip(0, 255).astype(np.uint8))
    assert auto_outline.overlap(mask, shape) > 0.85


def test_clutter_at_the_edges_is_ignored():
    mask = _shape("C")
    image = _picture(mask, 210, 40)
    image[:30] = 60
    image[:, -22:] = 60
    cv2.circle(image, (50, H - 60), 32, (60, 60, 60), -1)
    cv2.putText(image, "HK-1001", (25, 80), cv2.FONT_HERSHEY_SIMPLEX, 1, (60, 60, 60), 3)
    assert auto_outline.overlap(mask, _found(image)) > 0.85


def test_nothing_to_find():
    empty = np.zeros((H, W), np.uint8)
    assert auto_outline.find_part(_picture(empty, 210, 0)) is None
    in_the_corner = empty.copy()
    cv2.rectangle(in_the_corner, (20, 20), (90, 90), 1, -1)
    assert auto_outline.find_part(_picture(in_the_corner, 210, 40)) is None


def test_a_reflection_makes_the_result_unsure():
    mask = _shape("bar")
    image = _picture(mask, 210, 40).astype(np.float32)
    ys, xs = np.mgrid[0:H, 0:W]
    glare = 170 * np.exp(-((xs - 335) ** 2 + (ys - 360) ** 2) / 30 ** 2) * mask
    assert _found((image + glare[..., None]).clip(0, 255).astype(np.uint8)).glare
    assert not _found(image.astype(np.uint8)).glare


def test_a_part_cut_off_by_the_picture_is_reported():
    mask = np.zeros((H, W), np.uint8)
    cv2.rectangle(mask, (160, 300), (320, H), 1, -1)
    assert _found(_picture(mask, 210, 40)).touches_edge


def test_one_part_drops_other_pieces_and_specks_but_keeps_holes():
    mask = _shape("holes").astype(bool)
    noisy = mask.copy()
    noisy[20:30, 20:30] = True
    noisy[400:402, 150:152] = False
    assert np.array_equal(auto_outline.one_part(noisy), mask)


def test_sam_only_ranks_masks_that_fit():
    part = _shape("ring").astype(bool)
    shape = _found(_picture(part.astype(np.uint8), 230, 35))
    background = ~part
    slightly_off = np.roll(part, 1, axis=1)
    best, fit = auto_outline.choose(np.stack([background, slightly_off, part]), np.array([0.99, 0.5, 0.8]), shape)
    assert best == 2 and fit > 0.85


def test_a_better_fit_beats_a_slightly_higher_sam_score():
    """Seen with a thin seal: SAM scored a mask with a missing end a little higher."""
    part = _shape("pin").astype(bool)
    shape = _found(_picture(part.astype(np.uint8), 230, 35))
    end_missing = part.copy()
    end_missing[540:] = False
    best, _fit = auto_outline.choose(np.stack([end_missing, part]), np.array([0.994, 0.991]), shape)
    assert best == 1


class _Predictor:
    """Answers with the true mask, a too large one and an unrelated one."""

    features = input_size = original_size = None

    def __init__(self, mask: np.ndarray) -> None:
        self.mask = mask.astype(bool)
        self.asked: list[np.ndarray] = []

    def predict(self, point_coords, point_labels, multimask_output):
        self.asked.append(np.column_stack([point_coords, point_labels]))
        return np.stack([np.ones_like(self.mask), self.mask, ~self.mask]), np.array([0.99, 0.9, 0.95]), None


@pytest.fixture
def prepared(monkeypatch):
    def make(image: np.ndarray, mask: np.ndarray) -> SamService:
        service = SamService(device="cpu")
        service.register_capture("c", image)
        service._predictor = _Predictor(mask)
        service._states["c"].embedding = object()
        monkeypatch.setattr(service, "_restore_embedding", lambda embedding: None)
        return service
    return make


def test_the_service_answers_like_a_prediction_and_can_be_accepted(prepared):
    mask = _shape("C")
    service = prepared(_picture(mask, 230, 35), mask)
    answer = service.auto_outline("c", 4)
    assert answer["outcome"] == "found" and answer["best_index"] == 1 and answer["request_id"] == 4
    assert len(answer["masks"]) == len(answer["scores"]) == 3
    assert np.allclose([[p["x"], p["y"], p["label"]] for p in answer["points"]], service._predictor.asked[0])
    assert np.array_equal(service.get_candidate_mask("c", 4, 1), mask)
    with pytest.raises(ValueError):
        service.auto_outline("c", 3)


def test_the_service_says_when_sam_does_not_agree(prepared):
    mask = _shape("bar")
    assert prepared(_picture(mask, 230, 35), _shape("ring")).auto_outline("c", 1)["outcome"] == "unsure"


def test_nothing_found_leaves_no_prediction_behind(prepared):
    service = prepared(_picture(np.zeros((H, W), np.uint8), 200, 0), _shape("bar"))
    answer = service.auto_outline("c", 1)
    assert answer["outcome"] == "not_found" and answer["points"] == answer["masks"] == []
    assert service._predictor.asked == []


def test_the_route_needs_the_operator_and_a_known_capture(monkeypatch):
    client = TestClient(app, client=MAIN_PC)
    assert client.post("/api/sam/auto-outline", json={"capture_id": "x"}).status_code == 423
    monkeypatch.setattr("app.routers._operator_guard.operator_session_service.assert_active", lambda token: True)
    assert client.post("/api/sam/auto-outline", json={"capture_id": "x"}, headers={"X-Operator-Token": "t"}).status_code == 400


def test_real_sam2_tiny_outlines_a_part_without_clicks():
    pytest.importorskip("sam2")
    if not (config.MODELS_DIR / "sam2.1_hiera_tiny.pt").is_file():
        pytest.skip("SAM 2.1 Tiny checkpoint not present")
    mask = _shape("holes")
    service = SamService("sam2.1_hiera_tiny", "cpu")
    service.register_capture("c", _picture(mask, 225, 40))
    service.prepare_embedding("c")
    answer = service.auto_outline("c", 1)
    assert answer["outcome"] == "found"
    outlined = service.get_candidate_mask("c", 1, answer["best_index"]) > 0
    assert (outlined & (mask > 0)).sum() / (outlined | (mask > 0)).sum() > 0.95
