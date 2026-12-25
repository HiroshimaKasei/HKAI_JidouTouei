from __future__ import annotations

from dataclasses import replace
import hashlib
import shutil
import threading
import time

from fastapi.testclient import TestClient
import httpx
import numpy as np
import pytest

from app import config
import app.state
from app.main import app as application
from app.services import model_download, sam_models
from app.services.model_download import ModelDownloads
from app.services.sam_service import SamService

DATA = np.random.default_rng(5).integers(0, 255, 3_000_000, np.uint8).tobytes()
MODEL = "sam_vit_b"


class Meta(httpx.SyncByteStream):
    """The download server: gives ranges, and can break off, stall or send something else."""

    def __init__(self) -> None:
        self.data, self.ranges_supported, self.break_at, self.offline, self.status = DATA, True, [], 0, 0
        self.asked: list[str] = []
        self.gate = threading.Event()
        self.gate.set()

    def client(self) -> httpx.Client:
        return httpx.Client(transport=httpx.MockTransport(self.answer))

    def answer(self, request: httpx.Request) -> httpx.Response:
        assert str(request.url) == "https://dl.fbaipublicfiles.com/segment_anything/sam_vit_b_01ec64.pth"
        self.asked.append(request.headers.get("range", ""))
        if self.offline:
            self.offline -= 1
            raise httpx.ConnectError("no network")
        if self.status:
            return httpx.Response(self.status)
        start = int(self.asked[-1][6:-1]) if self.asked[-1] and self.ranges_supported else 0
        headers = {"content-range": f"bytes {start}-{len(self.data) - 1}/{len(self.data)}"} if start else {}
        return httpx.Response(206 if start else 200, headers=headers, stream=_Body(self, start))


class _Body(httpx.SyncByteStream):
    def __init__(self, meta: Meta, start: int) -> None:
        self.meta, self.start = meta, start

    def __iter__(self):
        stop = self.meta.break_at.pop(0) if self.meta.break_at else None
        for at in range(self.start, len(self.meta.data), 100_000):
            if stop is not None and at >= stop:
                raise httpx.ReadError("connection lost")
            if at:
                self.meta.gate.wait(10)
            yield self.meta.data[at:at + 100_000]


@pytest.fixture
def meta(tmp_path, monkeypatch) -> Meta:
    monkeypatch.setattr(config, "MODELS_DIR", tmp_path / "models")
    spec = replace(sam_models.get_model_spec(MODEL), size=len(DATA), sha256=hashlib.sha256(DATA).hexdigest())
    monkeypatch.setitem(sam_models._BY_ID, MODEL, spec)
    monkeypatch.setattr(sam_models, "MODELS", tuple(spec if each.id == MODEL else each for each in sam_models.MODELS))
    monkeypatch.setattr(sam_models, "_package_installed", lambda package: package == "segment_anything")
    monkeypatch.setattr(model_download, "CHUNK", 100_000)
    server = Meta()
    monkeypatch.setattr(app.state, "model_downloads", ModelDownloads(http=server.client, waits=(0, 0)))
    return server


def _run(meta: Meta) -> dict:
    downloads = app.state.model_downloads
    assert downloads.start(sam_models.get_model_spec(MODEL))
    downloads.wait(20)
    return downloads.status()


def _files(tmp_path) -> list[str]:
    return sorted(path.name for path in (tmp_path / "models").iterdir())


def test_download_from_the_settings_page(meta, tmp_path) -> None:
    client = TestClient(application)
    assert client.post(f"/api/settings/sam-models/{MODEL}/download").status_code == 423
    client.headers["X-Operator-Token"] = client.post("/api/session/claim", json={}).json()["token"]
    for other in ("sam3", "sam2.1_hiera_tiny", "nonsense"):  # unsupported, package missing, unknown
        assert client.post(f"/api/settings/sam-models/{other}/download").status_code == 400, other

    meta.gate.clear()
    view = client.post(f"/api/settings/sam-models/{MODEL}/download").json()
    assert view["download"]["model"] == MODEL and view["download"]["state"] == "running" and view["download"]["total"] == len(DATA)
    assert client.post(f"/api/settings/sam-models/{MODEL}/download").status_code == 200, "asking twice is no error"
    assert client.post("/api/settings/sam-models/sam_vit_l/download").status_code == 409
    listed = next(model for model in client.get("/api/settings/sam-models").json()["models"] if model["id"] == MODEL)
    assert listed["status"] == "missing_checkpoint", "an unfinished file does not count"
    meta.gate.set()
    app.state.model_downloads.wait(20)

    view = client.get("/api/settings").json()["sam"]
    assert view["download"] == {"model": MODEL, "state": "done", "received": len(DATA), "total": len(DATA), "code": ""}
    assert next(model for model in view["models"] if model["id"] == MODEL)["status"] == "ready"
    assert _files(tmp_path) == ["sam_vit_b_01ec64.pth"]
    assert (tmp_path / "models" / "sam_vit_b_01ec64.pth").read_bytes() == DATA
    assert len(meta.asked) == 1


def test_an_interrupted_download_continues(meta, tmp_path) -> None:
    meta.break_at = [1_000_000, 2_000_000]
    assert _run(meta)["state"] == "done"
    assert meta.asked == ["", "bytes=1000000-", "bytes=2000000-"]

    # Also after a restart of the program, and from a server that only gives whole files.
    (tmp_path / "models" / "sam_vit_b_01ec64.pth").rename(tmp_path / "models" / "sam_vit_b_01ec64.pth.part")
    with (tmp_path / "models" / "sam_vit_b_01ec64.pth.part").open("r+b") as part:
        part.truncate(500_000)
    assert next(m for m in sam_models.describe_models() if m["id"] == MODEL)["partial"] == 500_000
    meta.asked, meta.ranges_supported = [], False
    assert _run(meta)["state"] == "done"
    assert meta.asked == ["bytes=500000-"] and (tmp_path / "models" / "sam_vit_b_01ec64.pth").read_bytes() == DATA


def test_problems_have_a_reason_and_leave_no_usable_file(meta, tmp_path, monkeypatch) -> None:
    meta.offline = 99
    assert (_run(meta)["state"], _run(meta)["code"]) == ("failed", "offline")
    meta.offline, meta.status = 0, 403
    assert _run(meta)["code"] == "server"
    meta.status, meta.data = 0, DATA[:-1] + bytes([DATA[-1] ^ 1])
    assert _run(meta)["code"] == "damaged"
    meta.data = DATA + b"more"
    assert _run(meta)["code"] == "damaged"
    assert _files(tmp_path) == [], "a wrong file is not kept"
    meta.data = DATA
    usage = shutil.disk_usage(tmp_path)
    with monkeypatch.context() as patch:
        patch.setattr(shutil, "disk_usage", lambda _path: usage._replace(free=len(DATA)))
        asked = len(meta.asked)
        assert _run(meta)["code"] == "no_space" and len(meta.asked) == asked
    (tmp_path / "models").rmdir()
    (tmp_path / "models").write_bytes(b"a file where the folder should be")
    assert _run(meta)["code"] == "not_writable"


def test_cancel_removes_the_unfinished_file(meta, tmp_path) -> None:
    downloads = app.state.model_downloads
    meta.gate.clear()
    downloads.start(sam_models.get_model_spec(MODEL))
    until = time.monotonic() + 10
    while not downloads.status()["received"] and time.monotonic() < until:
        time.sleep(.01)
    downloads.cancel()
    meta.gate.set()
    downloads.wait(10)
    assert downloads.status()["state"] == "canceled" and _files(tmp_path) == []
    assert _run(meta)["state"] == "done"


def test_the_error_of_a_missing_model_goes_away(meta, monkeypatch) -> None:
    service = SamService(model_id=MODEL, device="cpu")
    with pytest.raises(FileNotFoundError, match="Download it in Settings"):
        service._load_model()
    assert service.gpu_status()["error"]
    monkeypatch.setattr(app.state, "model_downloads", ModelDownloads(service.checkpoint_arrived, http=meta.client, waits=()))
    assert _run(meta)["state"] == "done"
    assert service.gpu_status()["error"] == "" and service.gpu_status()["state"] == "idle"


def test_every_downloadable_model_has_address_size_and_checksum() -> None:
    for spec in sam_models.MODELS:
        if spec.family != "sam3":
            assert spec.url.startswith("https://dl.fbaipublicfiles.com/segment_anything") and spec.url.endswith(spec.checkpoint)
            assert spec.size > 100_000_000 and len(spec.sha256) == 64
