from __future__ import annotations

import json
from pathlib import Path

import fitz
import numpy as np
import pytest
import torch
from fastapi.testclient import TestClient

from app.main import app
import app.routers.project as project_router
import app.routers.settings as settings_router
from app.services import sam_models
from app.services.drawing_service import copy_artifacts, list_drawings, resolve_drawing
from app.services.project_service import ProjectService
from app.services.sam_service import SamService
from app.services.settings_service import AppSettings, SettingsService, SettingsValidationError



class _FakeSam:
    def __init__(self) -> None:
        self.configured: list[tuple[str, str]] = []

    def configure(self, model_id: str, device: str) -> bool:
        self.configured.append((model_id, device))
        return True

    def gpu_status(self) -> dict[str, object]:
        return {"active_device": "cpu", "error": ""}


def _operator(client: TestClient) -> dict[str, str]:
    claim = client.post("/api/session/claim", json={"client_id": "settings-test"})
    assert claim.status_code == 200
    return {"X-Operator-Token": claim.json()["token"]}


def _pdf_bytes(text: str = "drawing") -> bytes:
    document = fitz.open()
    page = document.new_page(width=200, height=200)
    page.insert_text((20, 40), text)
    data = document.tobytes()
    document.close()
    return data


@pytest.fixture
def fake_sam(monkeypatch) -> _FakeSam:
    fake = _FakeSam()
    monkeypatch.setattr(settings_router, "sam_service", fake)
    return fake


# ---- settings store -------------------------------------------------------

def test_defaults_follow_sam_device_env_and_persist_roundtrip(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("SAM_DEVICE", "cpu")
    path = tmp_path / "data" / "settings.json"
    service = SettingsService(path)
    assert service.get() == AppSettings(sam_device="cpu")
    assert not path.exists()

    drawings = tmp_path / "図面"
    drawings.mkdir()
    saved = service.save(service.validate({"drawings_dir": f'  "{drawings}"  ', "drawing_selection": "folder"}))

    assert saved.drawings_dir == str(drawings)
    reloaded = SettingsService(path).get()
    assert reloaded.drawings_dir == str(drawings)
    assert reloaded.drawing_selection == "folder"
    assert json.loads(path.read_text(encoding="utf-8"))["drawings_dir"] == str(drawings)


def test_corrupt_or_hand_edited_file_falls_back_without_being_overwritten(tmp_path: Path) -> None:
    path = tmp_path / "settings.json"
    path.write_text("{not json", encoding="utf-8")
    service = SettingsService(path)
    assert service.get().drawing_selection == "both"
    assert service.load_error
    assert path.read_text(encoding="utf-8") == "{not json"

    path.write_text(json.dumps({"drawing_selection": "nonsense", "export_archive": "yes", "sam_model": 3}), encoding="utf-8")
    loaded = SettingsService(path).get()
    assert loaded.drawing_selection == "both"
    assert loaded.export_archive is True
    assert loaded.sam_model == "sam_vit_b"


def test_validation_reports_every_folder_problem(tmp_path: Path, monkeypatch) -> None:
    projects = tmp_path / "projects"
    (projects / "abc").mkdir(parents=True)
    monkeypatch.setattr("app.config.PROJECTS_DIR", projects)
    service = SettingsService(tmp_path / "settings.json")

    with pytest.raises(SettingsValidationError) as caught:
        service.validate({
            "drawings_dir": "relative/folder",
            "export_dir": str(tmp_path / "missing"),
            "drawing_selection": "sometimes",
        })
    assert {(error["field"], error["code"]) for error in caught.value.errors} == {
        ("drawings_dir", "not_absolute"), ("export_dir", "not_found"), ("drawing_selection", "invalid_choice"),
    }

    with pytest.raises(SettingsValidationError) as caught:
        service.validate({"export_dir": str(projects / "abc")})
    assert caught.value.errors == [{"field": "export_dir", "code": "inside_projects"}]
    assert service.get().export_dir == ""


# ---- settings API ---------------------------------------------------------

def test_saving_needs_the_window_token_and_applies_sam(tmp_path: Path, isolated_settings, fake_sam, monkeypatch) -> None:
    export = tmp_path / "export"
    export.mkdir()
    local = TestClient(app)

    view = local.get("/api/settings").json()
    assert set(view["program"]) == {"version", "update"} and view["settings"]["auto_update"] is True
    assert view["storage"]["projects_dir"]
    assert [model["id"] for model in view["sam"]["models"]][0] == "sam_vit_b"
    assert next(model for model in view["sam"]["models"] if model["id"] == "sam3")["status"] == "unsupported"

    assert local.post("/api/settings", json={"export_dir": str(export)}).status_code == 423

    headers = _operator(local)
    saved = local.post("/api/settings", json={"export_dir": str(export), "export_archive": False}, headers=headers)
    assert saved.status_code == 200
    assert saved.json()["settings"]["export_dir"] == str(export)
    assert saved.json()["folders"]["export"]["ok"] is True
    assert isolated_settings.get().export_archive is False
    assert fake_sam.configured == [(isolated_settings.get().sam_model, isolated_settings.get().sam_device)]

    monkeypatch.setattr(torch.cuda, "is_available", lambda: False)
    rejected = local.post(
        "/api/settings",
        json={"sam_model": "sam3", "sam_device": "cuda", "drawings_dir": str(tmp_path / "nowhere")},
        headers=headers,
    )
    assert rejected.status_code == 400
    assert {(e["field"], e["code"]) for e in rejected.json()["detail"]["errors"]} == {
        ("drawings_dir", "not_found"), ("sam_model", "model_unavailable"), ("sam_device", "cuda_unavailable"),
    }
    assert isolated_settings.get().sam_model == "sam_vit_b"


def test_folder_chooser_lists_subfolders(tmp_path: Path) -> None:
    (tmp_path / "b-folder").mkdir()
    (tmp_path / "A-folder").mkdir()
    (tmp_path / ".hidden").mkdir()
    (tmp_path / "file.pdf").write_bytes(b"x")
    local = TestClient(app)

    listing = local.get("/api/settings/folders", params={"path": str(tmp_path)}).json()
    assert [folder["name"] for folder in listing["folders"]] == ["A-folder", "b-folder"]
    assert listing["parent"] == str(tmp_path.parent)
    assert local.get("/api/settings/folders").json()["folders"]
    assert local.get("/api/settings/folders", params={"path": str(tmp_path / "missing")}).status_code == 404


# ---- drawings -------------------------------------------------------------

def test_drawings_are_found_by_part_number_and_cannot_escape_the_folder(tmp_path: Path, isolated_settings) -> None:
    root = tmp_path / "drawings"
    (root / "2026" / "lot").mkdir(parents=True)
    (root / "HK-1001.pdf").write_bytes(_pdf_bytes("HK-1001"))
    (root / "2026" / "lot" / "hk-2040 改.PDF").write_bytes(_pdf_bytes("HK-2040"))
    (root / "notes.txt").write_text("not a drawing", encoding="utf-8")
    secret = tmp_path / "secret.pdf"
    secret.write_bytes(_pdf_bytes("secret"))

    client = TestClient(app)
    assert client.get("/api/drawings").status_code == 404

    isolated_settings.save(isolated_settings.validate({"drawings_dir": str(root)}))
    everything = client.get("/api/drawings").json()
    assert [item["path"] for item in everything["drawings"]] == ["HK-1001.pdf", "2026/lot/hk-2040 改.PDF"]
    assert everything["truncated"] is False
    assert str(root) not in json.dumps(everything)

    # Full-width input matches half-width file names, in any letter case.
    found = client.get("/api/drawings", params={"query": "ｈｋ-２０４０"}).json()["drawings"]
    assert [(item["name"], item["folder"]) for item in found] == [("hk-2040 改", "2026/lot")]

    opened = client.get("/api/drawings/file", params={"path": "2026/lot/hk-2040 改.PDF"})
    assert opened.status_code == 200
    assert opened.headers["content-type"] == "application/pdf"
    assert opened.content.startswith(b"%PDF")

    for bad in ["../secret.pdf", "2026/../../secret.pdf", str(secret), "2026\\lot\\hk-2040 改.PDF", "notes.txt", ""]:
        assert client.get("/api/drawings/file", params={"path": bad}).status_code in {400, 422}, bad
    assert client.get("/api/drawings/file", params={"path": "missing.pdf"}).status_code == 404

    isolated_settings.save(isolated_settings.validate({"drawing_selection": "upload"}))
    assert client.get("/api/drawings").status_code == 404


def test_drawing_listing_is_capped_and_resolver_rejects_links_outside(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "many"
    root.mkdir()
    for index in range(5):
        (root / f"part-{index}.pdf").write_bytes(b"%PDF-1.4")
    monkeypatch.setattr("app.services.drawing_service.MAX_RESULTS", 3)
    listing = list_drawings(root, "part")
    assert len(listing["drawings"]) == 3 and listing["truncated"] is True

    with pytest.raises(ValueError):
        resolve_drawing(root, "sub/../part-0.pdf")
    assert resolve_drawing(root, "part-0.pdf") == (root / "part-0.pdf").resolve()


def test_unavailable_drawing_folder_is_reported_not_crashed(tmp_path: Path, isolated_settings) -> None:
    root = tmp_path / "drive"
    root.mkdir()
    isolated_settings.save(isolated_settings.validate({"drawings_dir": str(root)}))
    root.rmdir()  # e.g. Google Drive for desktop is not running

    client = TestClient(app)
    assert client.get("/api/drawings").status_code == 503
    assert client.get("/api/settings").json()["folders"]["drawings"] == {"configured": True, "ok": False, "code": "not_found"}


# ---- export folder copy on save ------------------------------------------

def _save(client: TestClient, headers: dict[str, str], project_id: str = "copyA"):
    payload = {"project_id": project_id, "selected_page": 1, "overlay_scale": 1.0, "samples": []}
    return client.post(
        "/api/project/save",
        headers=headers,
        data={"project_id": project_id, "payload_json": json.dumps(payload)},
        files={"source_pdf": ("source.pdf", _pdf_bytes(), "application/pdf")},
    )


@pytest.fixture
def project_store(tmp_path: Path, monkeypatch) -> Path:
    projects = tmp_path / "projects"
    monkeypatch.setattr("app.services.project_service.PROJECTS_DIR", projects)
    monkeypatch.setattr("app.config.PROJECTS_DIR", projects)
    service = ProjectService()
    monkeypatch.setattr(project_router, "project_service", service)
    monkeypatch.setattr("app.state.project_service", service)
    return projects


def test_save_copies_selected_artifacts_to_the_export_folder(tmp_path: Path, project_store: Path, isolated_settings) -> None:
    client = TestClient(app)
    headers = _operator(client)

    first = _save(client, headers).json()
    assert first["artifacts"]["export_copy"]["status"] == "disabled"

    export = tmp_path / "export"
    export.mkdir()
    isolated_settings.save(isolated_settings.validate({"export_dir": str(export)}))
    second = _save(client, headers).json()
    assert second["artifacts"]["export_copy"] == {
        "status": "copied", "files": ["copyA.pdf", "copyA.hkai"], "failed": [], "error": "",
    }
    assert (export / "copyA.pdf").read_bytes() == (project_store / "copyA" / "result.pdf").read_bytes()
    assert (export / "copyA.hkai").read_bytes() == (project_store / "copyA" / "copyA.hkai").read_bytes()
    assert sorted(path.name for path in export.iterdir()) == ["copyA.hkai", "copyA.pdf"]

    isolated_settings.save(isolated_settings.validate({"export_archive": False}))
    (export / "copyA.hkai").unlink()
    third = _save(client, headers).json()
    assert third["artifacts"]["export_copy"]["files"] == ["copyA.pdf"]
    assert not (export / "copyA.hkai").exists()


def test_export_folder_failure_keeps_the_local_save_and_is_reported(tmp_path: Path, project_store: Path, isolated_settings) -> None:
    export = tmp_path / "export"
    export.mkdir()
    isolated_settings.save(isolated_settings.validate({"export_dir": str(export)}))
    export.rmdir()

    client = TestClient(app)
    response = _save(client, _operator(client))

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["artifacts"]["project"]["status"] == "saved"
    assert body["artifacts"]["export_copy"]["status"] == "failed"
    assert body["artifacts"]["export_copy"]["failed"] == ["copyA.pdf", "copyA.hkai"]
    assert (project_store / "copyA" / "result.pdf").is_file()


def test_partial_copy_is_reported_per_file(tmp_path: Path) -> None:
    export = tmp_path / "export"
    export.mkdir()
    present = tmp_path / "result.pdf"
    present.write_bytes(b"%PDF")
    outcome = copy_artifacts(export, "p1", {".pdf": present, ".hkai": tmp_path / "missing.hkai"})
    assert outcome["status"] == "partial"
    assert outcome["files"] == ["p1.pdf"] and outcome["failed"] == ["p1.hkai"]
    assert [path.name for path in export.iterdir()] == ["p1.pdf"]


# ---- SAM model selection --------------------------------------------------

def test_model_status_reflects_package_and_checkpoint(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr("app.config.MODELS_DIR", tmp_path)
    monkeypatch.setattr(sam_models, "_package_installed", lambda package: package == "segment_anything")
    (tmp_path / "sam_vit_b_01ec64.pth").write_bytes(b"x")

    statuses = {model["id"]: model["status"] for model in sam_models.describe_models()}
    assert statuses["sam_vit_b"] == "ready"
    assert statuses["sam_vit_l"] == "missing_checkpoint"
    assert statuses["sam2.1_hiera_tiny"] == "missing_package"
    assert statuses["sam3"] == "unsupported"

    monkeypatch.setattr(sam_models, "_package_installed", lambda package: True)
    (tmp_path / "sam2.1_hiera_tiny.pt").write_bytes(b"x")
    statuses = {model["id"]: model["status"] for model in sam_models.describe_models()}
    assert statuses["sam2.1_hiera_tiny"] == "ready"
    assert statuses["sam3"] == "unsupported"


class _FakeSam2Predictor:
    """Mimics the SAM2ImagePredictor attributes the service snapshots and restores."""

    def __init__(self) -> None:
        self._features = None
        self._orig_hw = None
        self._is_image_set = False
        self._is_batch = True
        self.set_image_calls = 0
        self.seen_embeds: list[float] = []

    def set_image(self, image) -> None:
        self.set_image_calls += 1
        value = float(image.mean())
        self._features = {
            "image_embed": torch.full((1, 4, 2, 2), value),
            "high_res_feats": [torch.full((1, 2, 8, 8), value), torch.full((1, 2, 4, 4), value)],
        }
        self._orig_hw = [image.shape[:2]]
        self._is_image_set = True
        self._is_batch = False

    def predict(self, point_coords, point_labels, multimask_output=True):
        assert self._is_image_set and not self._is_batch and multimask_output
        self.seen_embeds.append(float(self._features["image_embed"].mean()))
        height, width = self._orig_hw[0]
        masks = np.zeros((3, height, width), dtype=np.float32)  # SAM 2 returns 0.0/1.0 floats
        masks[0, 1:4, 1:4] = 1.0
        masks[1, 2:6, 2:6] = 1.0
        return masks, np.array([0.4, 0.9, 0.1], dtype=np.float32), np.zeros((3, 256, 256), dtype=np.float32)


def test_sam2_embeddings_are_cached_per_capture_and_dropped_on_model_change(monkeypatch) -> None:
    service = SamService(model_id="sam2.1_hiera_tiny", device="cpu")
    assert service.gpu_status()["model_id"] == "sam2.1_hiera_tiny"
    assert service.gpu_status()["model_label"] == "SAM 2.1 Tiny"
    predictor = _FakeSam2Predictor()
    loads = []

    def fake_load() -> None:
        loads.append(service._model_spec.id)
        service._predictor = predictor
        service._model_loaded = True

    monkeypatch.setattr(service, "_load_model", fake_load)
    dark = np.zeros((8, 8, 3), dtype=np.uint8)
    bright = np.full((8, 8, 3), 200, dtype=np.uint8)
    service.register_capture("dark", dark)
    service.register_capture("bright", bright)
    service.prepare_embedding("dark")
    service.prepare_embedding("bright")
    service.prepare_embedding("dark")
    assert predictor.set_image_calls == 2

    # Predicting on the first capture must restore *its* embedding, not the last one set.
    out = service.predict("dark", [(3.0, 3.0)], [1], request_id=1)
    assert predictor.seen_embeds == [0.0]
    assert out["best_index"] == 1 and len(out["masks"]) == 3
    mask = service.get_candidate_mask("dark", request_id=1, candidate_index=1)
    assert mask.dtype == np.uint8 and int(mask.sum()) == 16

    assert service.configure("sam2.1_hiera_tiny", "cpu") is False
    assert service.configure("sam_vit_b", "cpu") is True
    status = service.gpu_status()
    assert status["model_id"] == "sam_vit_b" and status["model_loaded"] is False
    assert service._predictor is None
    with pytest.raises(RuntimeError, match="Embedding not prepared"):
        service.predict("dark", [(3.0, 3.0)], [1], request_id=2)
    with pytest.raises(ValueError):
        service.configure("no-such-model", "cpu")


def test_missing_checkpoint_names_the_selected_model_file(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr("app.config.MODELS_DIR", tmp_path)
    service = SamService(model_id="sam2.1_hiera_small", device="cpu")
    service.register_capture("cap", np.zeros((8, 8, 3), dtype=np.uint8))
    with pytest.raises(FileNotFoundError, match="models/sam2.1_hiera_small.pt"):
        service.prepare_embedding("cap")
    assert service.gpu_status()["state"] == "error"

    unsupported = SamService(model_id="sam3", device="cpu")
    unsupported.register_capture("cap", np.zeros((8, 8, 3), dtype=np.uint8))
    with pytest.raises(RuntimeError, match="not supported"):
        unsupported.prepare_embedding("cap")


def _real_sam2_tiny_ready() -> bool:
    spec = sam_models.get_model_spec("sam2.1_hiera_tiny")
    return spec is not None and sam_models.model_status(spec) == "ready"


@pytest.mark.skipif(not _real_sam2_tiny_ready(), reason="sam2 package or models/sam2.1_hiera_tiny.pt not installed")
def test_real_sam2_tiny_segments_a_synthetic_shadow_on_cpu() -> None:
    """Runs the real SAM 2.1 Tiny model when it is installed; skipped otherwise.

    Synthetic shapes only: this shows the adapter works, not that real camera
    shadows segment well or that the GPU path works.
    """
    service = SamService(model_id="sam2.1_hiera_tiny", device="cpu")
    bar = np.full((600, 400, 3), 232, dtype=np.uint8)
    bar_truth = np.zeros((600, 400), dtype=bool)
    bar_truth[150:450, 120:280] = True
    bar[bar_truth] = 28
    disc = np.full((600, 400, 3), 232, dtype=np.uint8)
    yy, xx = np.mgrid[:600, :400]
    disc_truth = (yy - 300) ** 2 + (xx - 200) ** 2 < 110 ** 2
    disc[disc_truth] = 28

    service.register_capture("bar", bar)
    service.register_capture("disc", disc)
    service.prepare_embedding("bar")
    service.prepare_embedding("disc")

    # "bar" was embedded first; its cached embedding must be the one used here.
    out = service.predict("bar", [(200.0, 300.0)], [1], request_id=1)
    assert len(out["masks"]) == 3 and len(out["scores"]) == 3
    mask = service.get_candidate_mask("bar", 1, out["best_index"]).astype(bool)
    assert mask.shape == (600, 400)
    assert (mask & bar_truth).sum() / (mask | bar_truth).sum() > 0.9

    out = service.predict("disc", [(200.0, 300.0)], [1], request_id=1)
    mask = service.get_candidate_mask("disc", 1, out["best_index"]).astype(bool)
    assert (mask & disc_truth).sum() / (mask | disc_truth).sum() > 0.9


@pytest.mark.parametrize(("available", "driver", "build", "problem"), [
    (True, True, "12.8", ""), (False, True, None, "cpu_build"), (False, True, "12.8", "driver"), (False, False, None, "no_card"),
])
def test_tells_why_the_graphics_card_is_not_used(monkeypatch, tmp_path, available, driver, build, problem) -> None:
    from app.routers import settings as router

    monkeypatch.setattr(router.torch.cuda, "is_available", lambda: available)
    monkeypatch.setattr(router.torch.version, "cuda", build)
    monkeypatch.setattr(router, "NVIDIA_DRIVER", tmp_path if driver else tmp_path / "missing")
    assert TestClient(app).get("/api/settings").json()["sam"]["cuda_problem"] == problem


def test_projection_drawings_are_ten_times_larger_until_changed(isolated_settings, tmp_path) -> None:
    assert TestClient(app).get("/api/settings").json()["settings"]["drawing_scale"] == 10
    file = tmp_path / "old.json"
    for written, used in (({"sam_device": "cpu"}, 10), ({"drawing_scale": 5}, 5), ({"drawing_scale": 0}, 10), ({"drawing_scale": "x"}, 10)):
        file.write_text(json.dumps(written), encoding="utf-8")
        assert SettingsService(file).get().drawing_scale == used
    assert isolated_settings.validate({"drawing_scale": 0.5}).drawing_scale == 0.5
    for wrong in (0, -1, 5000):
        with pytest.raises(SettingsValidationError) as refused:
            isolated_settings.validate({"drawing_scale": wrong})
        assert refused.value.errors == [{"field": "drawing_scale", "code": "out_of_range"}]
