"""The Imaging Source cameras (DFK 33UX178) through the IC4 SDK. Follows ic4_cam.py of HKAI_AIKENSA.

* `Library.init` is process-wide: done once and never undone while the program runs.
* One thread uses the open camera (see CameraService); only `devices` and `problem` may be called from others.
* The camera keeps its settings while it has power, also those another program made. What decides the geometry of
  the picture (size, offset, mirroring) is therefore set at every start.
"""

from __future__ import annotations

from collections.abc import Iterable
import logging
import threading
from typing import Any

import cv2
import numpy as np

try:
    import imagingcontrol4 as ic4
except Exception:  # not installed, or its files cannot be loaded on this PC
    ic4 = None

log = logging.getLogger(__name__)
PREFERRED_MODEL = "DFK 33UX178"
FRAME_TIMEOUT_MS = 2000

# name, kind, IC4 property (balance: channel), unit. The order is the order on the screen.
CONTROLS: list[tuple[str, str, str, str]] = [
    ("exposure_auto", "auto", "EXPOSURE_AUTO", ""),
    ("exposure_us", "number", "EXPOSURE_TIME", "us"),
    ("gain_auto", "auto", "GAIN_AUTO", ""),
    ("gain_db", "number", "GAIN", "dB"),
    ("wb_auto", "auto", "BALANCE_WHITE_AUTO", ""),
    ("wb_red", "balance", "Red", ""),
    ("wb_green", "balance", "Green", ""),
    ("wb_blue", "balance", "Blue", ""),
    ("hue", "number", "HUE", "deg"),
    ("saturation", "number", "SATURATION", "%"),
    ("gamma", "number", "GAMMA", ""),
    ("black_level", "number", "BLACK_LEVEL", ""),
    ("sharpness", "number", "SHARPNESS", ""),
    ("contrast", "number", "CONTRAST", ""),
    ("denoise", "number", "DENOISE", ""),
]
# A longer exposure than this would stop the live picture (FRAME_TIMEOUT_MS), and be restored at the next start.
MAXIMUM = {"exposure_us": 1_000_000.0}
AUTO_NAMES = {name for name, kind, _prop, _unit in CONTROLS if kind == "auto"}
CONTROL_NAMES = {name for name, _kind, _prop, _unit in CONTROLS}
# While an auto mode is on, the camera sets and locks these itself.
SET_BY_AUTO = {"exposure_auto": ("exposure_us",), "gain_auto": ("gain_db",), "wb_auto": ("wb_red", "wb_green", "wb_blue")}

# Only when the SDK cannot convert. GenICam names a Bayer pattern after its first row, OpenCV after the second.
_TO_BGR = {
    "BayerRG8": cv2.COLOR_BayerBG2BGR, "BayerBG8": cv2.COLOR_BayerRG2BGR,
    "BayerGR8": cv2.COLOR_BayerGB2BGR, "BayerGB8": cv2.COLOR_BayerGR2BGR,
    "RGB8": cv2.COLOR_RGB2BGR, "Mono8": cv2.COLOR_GRAY2BGR,
}


class CameraError(RuntimeError):
    """`code` picks the text on the screen: no_sdk, no_driver, none_connected, not_found, open_failed,
    transmission, lost."""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(detail)
        self.code = code


_library_lock = threading.Lock()
_library_ready = False


def _library() -> Any:
    global _library_ready
    if ic4 is None:
        raise CameraError("no_sdk", "The Python package imagingcontrol4 is not installed")
    with _library_lock:
        if not _library_ready:
            ic4.Library.init(api_log_level=ic4.LogLevel.WARNING, log_targets=ic4.LogTarget.STDERR)
            _library_ready = True
    return ic4


def effective(values: dict[str, float | bool]) -> dict[str, float | bool]:
    """Without the manual values that an auto mode in the same set takes over."""
    taken = {name for auto, names in SET_BY_AUTO.items() if values.get(auto) for name in names}
    return {name: value for name, value in values.items() if name not in taken}


class IC4Camera:
    def __init__(self) -> None:
        self._grabber: Any = None
        self._sink: Any = None
        self._convert: int | None = None

    # -- which cameras are there --
    def devices(self) -> list[dict[str, str]]:
        return [{"model": str(d.model_name), "serial": str(d.serial)} for d in _library().DeviceEnum.devices()]

    def problem(self) -> str:
        """Why no camera can be used on this PC: "no_sdk", "no_driver" or ""."""
        try:
            layers = {item.transport_layer_type for item in _library().DeviceEnum.interfaces()}
        except CameraError as exc:
            return exc.code
        except Exception:
            return ""
        return "" if ic4.TransportLayerType.USB3VISION in layers else "no_driver"

    def _choose(self, serial: str) -> Any:
        devices = list(_library().DeviceEnum.devices())
        if not devices:
            code = self.problem() or "none_connected"
            raise CameraError(code, "No camera is connected" if code == "none_connected" else "The camera driver is not installed")
        if serial:
            for device in devices:
                if str(device.serial) == serial:
                    return device
            raise CameraError("not_found", f"The chosen camera {serial} is not connected")
        return next((d for d in devices if PREFERRED_MODEL in str(d.model_name)), devices[0])

    # -- properties; not every camera model has all of them --
    def _find(self, name: str) -> Any:
        prop = getattr(ic4.PropId, name, None)
        if prop is None or self._grabber is None:
            return None
        try:
            return self._grabber.device_property_map.find(prop)
        except ic4.IC4Exception:
            return None

    def _set(self, names: Iterable[str], value: Any) -> bool:
        for name in names:
            prop = getattr(ic4.PropId, name, None)
            if prop is None:
                continue
            try:
                self._grabber.device_property_map.set_value(prop, value)
                return True
            except ic4.IC4Exception:
                continue
        return False

    # -- the open camera: one thread only --
    def open(self, serial: str) -> dict[str, str]:
        device = self._choose(serial)
        info = {"model": str(device.model_name), "serial": str(device.serial)}
        try:
            self._grabber = ic4.Grabber(device)
        except ic4.IC4Exception as exc:
            raise CameraError("open_failed", f"{info['model']} {info['serial']}: {exc}") from exc

        self._set(["TRIGGER_MODE"], "Off")  # otherwise the camera waits for a signal and never sends a picture
        self._set(["PIXEL_FORMAT"], ic4.PixelFormat.BayerRG8)
        self._set(["OFFSET_AUTO_CENTER"], "Off")
        self._set(["OFFSET_X"], 0)
        self._set(["OFFSET_Y"], 0)
        for name in ("WIDTH", "HEIGHT"):
            prop = self._find(name)
            if prop is not None:
                self._set([name], prop.maximum)
        # The program turns the picture itself (rotation setting); mirroring would break the calibration.
        self._set(["REVERSE_X"], False)
        self._set(["REVERSE_Y"], False)

        self._convert = None
        try:
            # The SDK knows the colour pattern of the sensor, so it does the conversion.
            self._sink = ic4.SnapSink(accepted_pixel_formats=[ic4.PixelFormat.BGR8])
            self._grabber.stream_setup(self._sink)
        except (TypeError, ic4.IC4Exception) as exc:
            log.warning("IC4 cannot convert to BGR8 (%s); converting here", exc)
            pixel_format = self._find("PIXEL_FORMAT")
            self._convert = _TO_BGR.get(str(getattr(pixel_format, "value", "")))
            self._sink = ic4.SnapSink()
            self._grabber.stream_setup(self._sink)
        return info

    def read(self) -> np.ndarray:
        try:
            buffer = self._sink.snap_single(FRAME_TIMEOUT_MS)
        except ic4.IC4Exception as exc:
            if self._data_was_lost():
                raise CameraError("transmission", "Picture data is lost on the way from the camera (USB cable, port or hub)") from exc
            raise CameraError("lost", str(exc)) from exc
        try:
            image = buffer.numpy_copy()
        finally:
            buffer.release()
        if self._convert is not None:
            image = cv2.cvtColor(image, self._convert)
        return image

    def _data_was_lost(self) -> bool:
        """Seen with a real DFK 33UX178: it opens and answers, but every full picture arrives incomplete."""
        try:
            return self._grabber.stream_statistics.device_transmission_error > 0
        except (AttributeError, ic4.IC4Exception):
            return False

    def close(self) -> None:
        grabber, self._grabber, self._sink = self._grabber, None, None
        if grabber is None:
            return
        for is_on, off in (("is_streaming", "stream_stop"), ("is_device_open", "device_close")):
            try:
                if getattr(grabber, is_on):
                    getattr(grabber, off)()
            except ic4.IC4Exception as exc:
                log.warning("camera: %s failed: %s", off, exc)

    def controls(self) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        for name, kind, prop_name, unit in CONTROLS:
            item: dict[str, Any] = {"name": name, "kind": "switch" if kind == "auto" else "number", "unit": unit}
            if kind == "balance":
                prop = self._find("BALANCE_RATIO") if self._set(["BALANCE_RATIO_SELECTOR"], prop_name) else None
            else:
                prop = self._find(prop_name)
            try:
                if prop is None or not prop.is_available:
                    continue
                item["locked"] = bool(prop.is_locked)
                if kind == "auto":
                    item["value"] = str(prop.value) != "Off"
                else:
                    whole = type(prop).__name__ == "PropInteger"
                    item.update(value=prop.value, min=prop.minimum, max=min(prop.maximum, MAXIMUM.get(name, prop.maximum)), integer=whole,
                                step=prop.increment if whole else None)
            except ic4.IC4Exception:
                continue
            found.append(item)
        return found

    def apply(self, values: dict[str, float | bool]) -> list[str]:
        """Set the values and return the names that the camera refused."""
        refused = []
        wanted = effective(values)
        # Auto modes first: switching one off unlocks its manual value.
        for name, kind, prop_name, _unit in sorted(CONTROLS, key=lambda control: control[1] != "auto"):
            if name not in wanted:
                continue
            value = min(wanted[name], MAXIMUM.get(name, wanted[name]))
            if kind == "auto":
                done = self._set([prop_name], "Continuous" if value else "Off")
            elif kind == "balance":
                done = self._set(["BALANCE_RATIO_SELECTOR"], prop_name) and self._set(["BALANCE_RATIO"], float(value))
            else:
                whole = type(self._find(prop_name)).__name__ == "PropInteger"
                done = self._set([prop_name], round(value) if whole else float(value))
            if not done:
                refused.append(name)
        return refused
