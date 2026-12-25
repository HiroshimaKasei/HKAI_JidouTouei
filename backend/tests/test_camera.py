"""The camera service with a simulated camera, and the IC4 driver with a simulated SDK. No real camera."""

from __future__ import annotations

import json
import threading
import time
from types import SimpleNamespace

import cv2
from fastapi.testclient import TestClient
import numpy as np
import pytest

from app.main import app
import app.routers.camera as camera_router
from app.services import ic4_camera
from app.services.camera_service import CameraService
from app.services.camera_settings import CameraSettingsStore
from app.services.ic4_camera import CameraError, IC4Camera


class SimCamera:
    """Two cameras; remembers which thread used it and what was set."""

    def __init__(self) -> None:
        self.connected = {"111": "DFK 33UX178", "222": "DFK 33UX250"}
        self.open_serial = ""
        self.threads: set[int] = set()
        self.values: dict[str, dict[str, float | bool]] = {
            serial: {"exposure_auto": True, "exposure_us": 5000.0, "gain_db": 0.0} for serial in self.connected}
        self.lost = False

    def devices(self):
        return [{"model": model, "serial": serial} for serial, model in self.connected.items()]

    def problem(self):
        return "no_driver"

    def open(self, serial):
        self.threads.add(threading.get_ident())
        if serial and serial not in self.connected:
            raise CameraError("not_found", serial)
        if not self.connected:
            raise CameraError("none_connected", "")
        self.open_serial = serial or next(iter(self.connected))
        return {"model": self.connected[self.open_serial], "serial": self.open_serial}

    def read(self):
        self.threads.add(threading.get_ident())
        if self.open_serial not in self.connected:
            raise CameraError("lost", "unplugged")
        image = np.zeros((40, 60, 3), np.uint8)
        image[:10, :10] = 255  # upper left of the unrotated picture
        return image

    def close(self):
        self.open_serial = ""

    def controls(self):
        self.threads.add(threading.get_ident())
        return [{"name": name, "value": value} for name, value in self.values[self.open_serial].items()]

    def apply(self, values):
        self.threads.add(threading.get_ident())
        refused = [name for name in values if name not in self.values[self.open_serial]]
        self.values[self.open_serial].update({k: v for k, v in ic4_camera.effective(values).items() if k not in refused})
        return refused


def _until(condition, seconds: float = 5.0):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = condition()
        if value:
            return value
        time.sleep(0.01)
    raise AssertionError("did not happen in time")


@pytest.fixture
def camera(tmp_path):
    sim = SimCamera()
    store = CameraSettingsStore(tmp_path / "camera.json")
    service = CameraService(store=store, camera=sim)
    yield SimpleNamespace(sim=sim, store=store, service=service, file=tmp_path / "camera.json")
    service.shutdown()


def _connected(camera, serial):
    return _until(lambda: camera.service.status()["camera_serial"] == serial)


def test_the_chosen_camera_is_used_and_remembered(camera) -> None:
    _connected(camera, "111")
    camera.service.choose("222")
    _connected(camera, "222")
    assert camera.service.source_info()["camera_key"] == "DFK 33UX250:222"
    assert CameraSettingsStore(camera.file).get().serial == "222"

    # Never another camera without saying so: the calibration belongs to the chosen one.
    del camera.sim.connected["222"]
    _until(lambda: camera.service.status()["error_code"] == "not_found")
    assert camera.service.status()["camera_connected"] is False
    camera.service.choose("")
    _connected(camera, "111")
    assert camera.service.status()["error_code"] == ""


def test_an_unplugged_camera_comes_back_by_itself(camera) -> None:
    _connected(camera, "111")
    model = camera.sim.connected.pop("111")
    camera.sim.connected.pop("222")
    _until(lambda: camera.service.status()["error_code"] == "none_connected")
    with pytest.raises(RuntimeError):
        camera.service.capture()
    with pytest.raises(CameraError) as caught:
        camera.service.controls()
    assert caught.value.code == "none_connected"
    camera.sim.connected["111"] = model
    _connected(camera, "111")


def test_controls_apply_at_once_and_are_restored_only_when_saved(camera) -> None:
    _connected(camera, "111")
    camera.service.set_controls({"exposure_auto": False, "exposure_us": 8000.0}, save=False)
    assert camera.sim.values["111"]["exposure_us"] == 8000.0 and camera.store.get().controls == {}

    answer = camera.service.set_controls({"gain_db": 6.0, "hue": 1.0}, save=True)
    assert answer["refused"] == ["hue"] and answer["saved"] is True
    assert camera.store.get().controls == {"111": {"exposure_auto": False, "exposure_us": 8000.0, "gain_db": 6.0}}

    # The camera forgets everything (power off) and another program changes it: the next start sets it again.
    camera.sim.values["111"].update(exposure_auto=True, exposure_us=20.0, gain_db=0.0)
    camera.service.choose("222")
    _connected(camera, "222")
    assert camera.sim.values["222"]["gain_db"] == 0.0, "the values belong to one camera"
    camera.service.choose("111")
    _connected(camera, "111")
    assert camera.sim.values["111"] == {"exposure_auto": False, "exposure_us": 8000.0, "gain_db": 6.0}
    assert len(camera.sim.threads) == 1 and threading.get_ident() not in camera.sim.threads, "one thread owns the camera"


@pytest.mark.parametrize("turn, corner", [(0, (0, 0)), (90, (0, -1)), (180, (-1, -1)), (270, (-1, 0))])
def test_rotation_is_remembered_and_turns_clockwise(camera, turn, corner) -> None:
    assert camera.service.status()["orientation_deg"] == 90, "as before, without a saved setting"
    _connected(camera, "111")
    camera.service.set_orientation(turn)
    image = camera.service.capture().image
    assert image.shape[:2] == ((60, 40) if turn in (90, 270) else (40, 60))
    assert image[corner].tolist() == [255, 255, 255]
    assert CameraSettingsStore(camera.file).get().orientation_deg == turn
    with pytest.raises(ValueError):
        camera.service.set_orientation(45)


def test_a_test_image_replaces_the_camera_and_gives_it_free(camera, tmp_path) -> None:
    _connected(camera, "111")
    path = tmp_path / "fixture.png"
    cv2.imwrite(str(path), np.full((4, 6, 3), 7, np.uint8))
    camera.service.set_test_image(path, "見本.png")
    _until(lambda: camera.sim.open_serial == "")
    status = camera.service.status()
    assert status["mode"] == "test" and status["camera_name"] == "TEST MODE: 見本.png" and status["last_error"] == ""
    assert camera.service.capture().mode == "test"
    camera.service.clear_test_mode()
    _connected(camera, "111")


@pytest.mark.parametrize("text", ["", "[]", "{", '{"serial": 5, "orientation_deg": 45, "controls": {"1": {"hue": "x", "exposure_auto": 1, "evil": 2}}}'])
def test_a_damaged_settings_file_never_stops_the_camera(tmp_path, text) -> None:
    path = tmp_path / "camera.json"
    path.write_text(text, encoding="utf-8")
    settings = CameraSettingsStore(path).get()
    assert settings.serial == "" and settings.orientation_deg == 90 and not settings.controls.get("1")


def test_camera_settings_through_the_api(camera, monkeypatch) -> None:
    monkeypatch.setattr(camera_router, "camera_service", camera.service)
    client = TestClient(app)
    _connected(camera, "111")
    assert client.get("/api/camera/devices").json() == {"devices": camera.sim.devices(), "chosen": "", "problem": ""}
    for path, body in (("device", {"serial": "222"}), ("controls", {"values": {}}), ("orientation", {"orientation_deg": 0})):
        assert client.post(f"/api/camera/{path}", json=body).status_code == 423, path
    client.headers["X-Operator-Token"] = client.post("/api/session/claim", json={}).json()["token"]
    # Switches stay switches, unknown names are ignored.
    answer = client.post("/api/camera/controls", json={"values": {"exposure_auto": False, "exposure_us": 900, "evil": 1}, "save": True}).json()
    assert answer["saved"] and json.loads(camera.file.read_text(encoding="utf-8"))["controls"]["111"]["exposure_auto"] is False
    assert client.get("/api/camera/controls").json()["controls"][1] == {"name": "exposure_us", "value": 900}
    assert client.post("/api/camera/orientation", json={"orientation_deg": 270}).json()["orientation_deg"] == 270
    assert client.post("/api/camera/device", json={"serial": "999"}).json()["chosen"] == "999"
    _until(lambda: camera.service.status()["error_code"] == "not_found")
    assert client.get("/api/camera/controls").json() == {"detail": "camera:not_found"}


def test_crop_takes_a_square_and_follows_the_rotation(camera, monkeypatch) -> None:
    monkeypatch.setattr(camera_router, "camera_service", camera.service)
    service = camera.service
    client = TestClient(app)
    _connected(camera, "111")
    big = np.random.default_rng(0).integers(0, 255, (200, 300, 3), np.uint8)
    camera.sim.read = lambda: big
    _until(lambda: service.crop()["picture"] == [200, 300])
    square = {"x": 10, "y": 30, "width": 150, "height": 150}
    assert client.post("/api/camera/crop", json=square).status_code == 423
    client.headers["X-Operator-Token"] = client.post("/api/session/claim", json={}).json()["token"]
    for wrong in ({"x": 60}, {"y": -1}, {"width": 20, "height": 20}):
        assert client.post("/api/camera/crop", json={**square, **wrong}).status_code == 400, wrong
    assert client.post("/api/camera/crop", json=square).json() == {"state": "on", "picture": [200, 300], "crop": square}

    upright = np.rot90(big, -1)
    before = service.capture().image
    assert np.array_equal(before, upright[30:180, 10:160]), "the capture is cut out, not scaled"
    assert service.get_live_preview_frame().shape == (150, 150, 3)
    assert service.get_live_preview_frame(whole=True).shape == service.get_live_preview_frame(raw=True).shape == (300, 200, 3)
    assert client.get("/api/camera/status").json()["crop"]["state"] == "on"

    for turn in (180, 270, 0, 90):
        service.set_orientation(turn)
        assert np.array_equal(service.capture().image, np.rot90(before, -(turn - 90) // 90)), turn
    assert CameraSettingsStore(camera.file).get().crops["camera"].picture == (200, 300)

    assert client.post("/api/camera/crop", json={**square, "enabled": False}).json()["state"] == "off"
    assert service.capture().image.shape == (300, 200, 3)


def test_crop_of_another_picture_is_not_used(camera, tmp_path) -> None:
    _connected(camera, "111")
    camera.sim.read = lambda: np.zeros((200, 300, 3), np.uint8)
    _until(lambda: camera.service.crop()["picture"] == [200, 300])
    camera.service.set_crop(0, 0, 100, 100, True)
    camera.sim.read = lambda: np.zeros((100, 150, 3), np.uint8)
    _until(lambda: camera.service.crop()["picture"] == [100, 150])
    assert camera.service.crop() == {"state": "problem", "picture": [100, 150], "crop": None}
    assert camera.service.capture().image.shape == (150, 100, 3)
    # An opened image has its own.
    path = tmp_path / "opened.png"
    cv2.imwrite(str(path), np.zeros((200, 300, 3), np.uint8))
    camera.service.set_test_image(path)
    assert camera.service.crop()["state"] == "none"
    camera.service.set_crop(0, 0, 80, 80, True)
    assert camera.service.capture().image.shape == (80, 80, 3)
    assert camera.store.get().crops["camera"].width == 100


@pytest.mark.parametrize("bad", [None, 5, {}, {"x": 0, "y": 0, "width": 100, "height": 100, "picture": [50, 50]}, {"x": 0.5, "y": 0, "width": 100, "height": 100, "picture": [200, 200]},
                                 {"x": 0, "y": 0, "width": 100, "height": 100, "picture": [200]}])
def test_a_damaged_crop_is_left_out(tmp_path, bad) -> None:
    path = tmp_path / "camera.json"
    path.write_text(json.dumps({"serial": "7", "crops": {"camera": bad}}), encoding="utf-8")
    settings = CameraSettingsStore(path).get()
    assert settings.crops == {} and settings.serial == "7"


# ---- the driver with a simulated SDK -------------------------------------

class _Property:
    def __init__(self, value, minimum=0, maximum=0) -> None:
        self.value, self.minimum, self.maximum = value, minimum, maximum
        self.is_available, self.is_locked, self.increment = True, False, 1


class PropInteger(_Property):
    pass


@pytest.fixture
def sdk(monkeypatch):
    """Property names stand for their ids; a value outside the limits or an unknown name is refused, as in IC4."""
    class IC4Exception(Exception):
        pass

    properties = {
        "EXPOSURE_AUTO": _Property("Continuous"), "EXPOSURE_TIME": _Property(100.0, 20.0, 1e6), "GAIN": _Property(0.0, 0.0, 48.0),
        "WIDTH": PropInteger(640, 16, 3072), "HEIGHT": PropInteger(480, 16, 2048), "OFFSET_X": PropInteger(200, 0, 3000),
        "TRIGGER_MODE": _Property("On"), "REVERSE_X": _Property(True), "REVERSE_Y": _Property(True), "PIXEL_FORMAT": _Property("Mono8"),
        "BLACK_LEVEL": PropInteger(8, 0, 100), "BALANCE_RATIO_SELECTOR": _Property("Red"),
    }
    balance = {"Red": _Property(1.0, 0.0, 4.0), "Green": _Property(1.0, 0.0, 4.0), "Blue": _Property(1.0, 0.0, 4.0)}

    class Map:
        def find(self, name):
            if name == "BALANCE_RATIO":
                return balance[properties["BALANCE_RATIO_SELECTOR"].value]
            if name not in properties:
                raise IC4Exception(name)
            return properties[name]

        def set_value(self, name, value):
            prop = self.find(name)
            if name == "EXPOSURE_TIME" and properties["EXPOSURE_AUTO"].value != "Off":
                raise IC4Exception("locked")
            if prop.maximum and not prop.minimum <= value <= prop.maximum:
                raise IC4Exception("out of range")
            prop.value = value

    class Grabber:
        is_streaming = is_device_open = True

        def __init__(self, device):
            self.device, self.device_property_map = device, Map()

        def stream_setup(self, sink):
            self.sink = sink

        def stream_stop(self):
            self.is_streaming = False

        def device_close(self):
            self.is_device_open = False

    devices = [SimpleNamespace(model_name="DMK 27", serial="1"), SimpleNamespace(model_name="DFK 33UX178", serial="2")]
    names = SimpleNamespace(**{prop: prop for _n, kind, prop, _u in ic4_camera.CONTROLS if kind != "balance"},
                            **{name: name for name in ("WIDTH", "HEIGHT", "OFFSET_X", "OFFSET_Y", "OFFSET_AUTO_CENTER", "REVERSE_X",
                                                       "REVERSE_Y", "TRIGGER_MODE", "PIXEL_FORMAT", "BALANCE_RATIO", "BALANCE_RATIO_SELECTOR")})
    buffer = SimpleNamespace(numpy_copy=lambda: np.full((2, 3, 3), 9, np.uint8), release=lambda: None)
    fake = SimpleNamespace(
        IC4Exception=IC4Exception, PropId=names, PixelFormat=SimpleNamespace(BayerRG8="BayerRG8", BGR8="BGR8"), Grabber=Grabber,
        SnapSink=lambda accepted_pixel_formats=None: SimpleNamespace(formats=accepted_pixel_formats, snap_single=lambda _ms: buffer),
        DeviceEnum=SimpleNamespace(devices=lambda: devices, interfaces=lambda: [SimpleNamespace(transport_layer_type="USB3")]),
        TransportLayerType=SimpleNamespace(USB3VISION="USB3"),
    )
    monkeypatch.setattr(ic4_camera, "ic4", fake)
    monkeypatch.setattr(ic4_camera, "_library_ready", True)
    return SimpleNamespace(properties=properties, balance=balance, devices=devices, fake=fake)


def test_driver_prefers_the_dfk_and_resets_what_another_program_left(sdk) -> None:
    driver = IC4Camera()
    assert driver.open("") == {"model": "DFK 33UX178", "serial": "2"}
    p = sdk.properties
    assert (p["WIDTH"].value, p["HEIGHT"].value, p["OFFSET_X"].value) == (3072, 2048, 0)
    assert p["REVERSE_X"].value is False and p["REVERSE_Y"].value is False and p["PIXEL_FORMAT"].value == "BayerRG8"
    assert p["TRIGGER_MODE"].value == "Off"
    assert driver._sink.formats == ["BGR8"], "the SDK converts the colours"
    assert driver.read().shape == (2, 3, 3)
    assert driver.open("1")["model"] == "DMK 27"
    with pytest.raises(CameraError) as caught:
        driver.open("3")
    assert caught.value.code == "not_found"
    sdk.devices.clear()
    with pytest.raises(CameraError) as caught:
        driver.open("")
    assert caught.value.code == "none_connected"
    sdk.fake.DeviceEnum.interfaces = lambda: []
    assert driver.problem() == "no_driver"
    driver.close()
    driver.close()


def test_driver_switches_auto_off_before_the_manual_value(sdk) -> None:
    driver = IC4Camera()
    driver.open("")
    shown = {item["name"]: item for item in driver.controls()}
    assert set(shown) == {"exposure_auto", "exposure_us", "gain_db", "wb_red", "wb_green", "wb_blue", "black_level"}, "only what it has"
    assert shown["exposure_auto"]["value"] is True and shown["exposure_us"]["max"] == 1e6 and shown["black_level"]["integer"] is True

    refused = driver.apply({"exposure_us": 5000.0, "exposure_auto": False, "wb_blue": 2.5, "black_level": 12.4, "hue": 3.0, "gain_db": 99.0})
    assert refused == ["gain_db", "hue"]
    assert sdk.properties["EXPOSURE_TIME"].value == 5000.0 and sdk.properties["BLACK_LEVEL"].value == 12
    assert [sdk.balance[c].value for c in ("Red", "Green", "Blue")] == [1.0, 1.0, 2.5]
    # An auto mode takes its value over, so the old number is not sent.
    assert driver.apply({"exposure_auto": True, "exposure_us": 77.0}) == [] and sdk.properties["EXPOSURE_TIME"].value == 5000.0


def test_driver_names_a_bad_usb_connection(sdk) -> None:
    driver = IC4Camera()
    driver.open("")

    def timeout(_ms):
        raise sdk.fake.IC4Exception("Timeout elapsed")

    driver._sink.snap_single = timeout
    for errors, code in ((0, "lost"), (3, "transmission")):
        driver._grabber.stream_statistics = SimpleNamespace(device_transmission_error=errors)
        with pytest.raises(CameraError) as caught:
            driver.read()
        assert caught.value.code == code
