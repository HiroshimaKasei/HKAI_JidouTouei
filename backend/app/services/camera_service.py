from __future__ import annotations

from concurrent.futures import Future, TimeoutError
from dataclasses import dataclass
import logging
from pathlib import Path
import queue
import threading
import time
from typing import Any, Callable
import uuid

import cv2
import numpy as np

from app.services.calibration_service import NativeFrame
from app.services.camera_settings import ORIENTATIONS, CameraSettingsStore, Crop
from app.services.ic4_camera import CameraError, IC4Camera

log = logging.getLogger(__name__)
MAX_FPS = 10.0
_ROTATIONS = {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}


@dataclass
class CaptureFrame:
    capture_id: str
    image: np.ndarray
    mode: str
    # True when the plate reference flattened and cropped this picture.
    flattened: bool = False
    # 0 when the scale was not calibrated for pictures like this one.
    mm_per_px: float = 0.0


class CameraService:
    """Holds the newest picture of the chosen camera, or an opened test image instead.

    Only the capture thread touches the open camera; other threads hand it work with `_on_camera`.
    """

    def __init__(self, flatten: Callable[[NativeFrame], np.ndarray | None] | None = None, plate_id: Callable[[], str] = str,
                 store: CameraSettingsStore | None = None, camera: Any = None, start: bool = True,
                 mm_per_px: Callable[[NativeFrame, bool], float] = lambda _frame, _flattened: 0.0) -> None:
        self._lock = threading.RLock()
        self._flatten = flatten
        self._plate_id = plate_id
        self._mm_per_px = mm_per_px
        self._store = store or CameraSettingsStore()
        self._camera = camera or IC4Camera()
        self._info: dict[str, str] | None = None  # model and serial while connected
        self._latest: np.ndarray | None = None
        self._error = ""
        self._error_code = ""
        self._test_mode_image: np.ndarray | None = None
        self._test_name = ""
        self._last_capture: CaptureFrame | None = None
        self._stop = threading.Event()
        self._wake = threading.Event()  # something changed: do not wait any longer
        self._work: queue.SimpleQueue[tuple[Callable[[Any], Any], Future[Any]]] = queue.SimpleQueue()
        self._worker: threading.Thread | None = None
        if start:
            self._worker = threading.Thread(target=self._run, name="camera", daemon=True)
            self._worker.start()

    # -- capture thread --
    def _pause(self, seconds: float) -> None:
        self._wake.wait(max(seconds, 0))
        self._wake.clear()

    def _run(self) -> None:
        wait = 0.5
        while not self._stop.is_set():
            if self._test_mode_image is not None:
                self._pause(0.5)
                continue
            settings = self._store.get()
            try:
                info = self._camera.open(settings.serial)
                refused = self._camera.apply(settings.controls.get(info["serial"], {}))
                if refused:
                    log.warning("the camera refused the saved values of %s", ", ".join(refused))
                self._capture_from(info, settings.serial)
                wait = 0.5
            except Exception as exc:
                code = getattr(exc, "code", "open_failed")
                if code != self._error_code:  # it tries again every few seconds; once in the log is enough
                    log.warning("camera: %s", exc)
                with self._lock:
                    self._error, self._error_code = str(exc), code
            finally:
                with self._lock:
                    was_connected, self._info, self._latest = self._info is not None, None, None
                self._refuse_work()
                try:
                    self._camera.close()
                except Exception:
                    log.exception("camera: close failed")
            if self._error_code:
                wait = 0.5 if was_connected else wait
                self._pause(wait)
                wait = min(wait * 2, 5.0)

    def _capture_from(self, info: dict[str, str], serial: str) -> None:
        while not self._stop.is_set() and self._test_mode_image is None and self._store.get().serial == serial:
            started = time.monotonic()
            while not self._work.empty():
                action, answer = self._work.get()
                try:
                    answer.set_result(action(self._camera))
                except Exception as exc:
                    answer.set_exception(exc)
            frame = self._camera.read()
            if self._info is None:
                log.info("camera %s %s connected", info["model"], info["serial"])
            with self._lock:
                self._info, self._latest = info, frame
                self._error = self._error_code = ""
            self._pause(1 / MAX_FPS - (time.monotonic() - started))

    def _refuse_work(self) -> None:
        while not self._work.empty():
            self._work.get()[1].set_exception(CameraError("lost", "The camera is not connected"))

    def _on_camera(self, action: Callable[[Any], Any]) -> Any:
        with self._lock:
            if self._info is None:
                raise CameraError(self._error_code or "none_connected", self._error or "The camera is not connected")
            answer: Future[Any] = Future()
            self._work.put((action, answer))
        self._wake.set()
        try:
            return answer.result(timeout=8)
        except TimeoutError as exc:
            raise CameraError("lost", "The camera does not answer") from exc

    def shutdown(self) -> None:
        self._stop.set()
        self._wake.set()
        if self._worker is not None:
            self._worker.join(timeout=5)

    # -- which camera and how --
    def cameras(self) -> dict[str, Any]:
        """The connected cameras, for the choice in the settings."""
        try:
            devices = self._camera.devices()
            problem = "" if devices else self._camera.problem()
        except Exception as exc:
            devices, problem = [], getattr(exc, "code", "open_failed")
        return {"devices": devices, "chosen": self._store.get().serial, "problem": problem}

    def choose(self, serial: str) -> None:
        self._store.update(serial=serial.strip())
        self._wake.set()

    def set_orientation(self, orientation_deg: int) -> None:
        if orientation_deg not in ORIENTATIONS:
            raise ValueError("Unsupported orientation")
        settings = self._store.get()
        turn = orientation_deg - settings.orientation_deg
        self._store.update(orientation_deg=orientation_deg, crops={source: crop.turned(turn) for source, crop in settings.crops.items()})

    def controls(self) -> dict[str, Any]:
        found = self._on_camera(lambda camera: camera.controls())
        with self._lock:
            serial = (self._info or {}).get("serial", "")
        return {"serial": serial, "controls": found, "saved": serial in self._store.get().controls}

    def set_controls(self, values: dict[str, float | bool], save: bool) -> dict[str, Any]:
        refused = self._on_camera(lambda camera: camera.apply(values))
        answer = self.controls()
        if save:
            # What the camera really has now, so that a restart gives the same picture.
            real = {item["name"]: item["value"] for item in answer["controls"]}
            self._store.update(controls={**self._store.get().controls, answer["serial"]: real})
            answer["saved"] = True
        return {**answer, "refused": refused}

    # -- state --
    def status(self) -> dict[str, Any]:
        with self._lock:
            test = self._test_mode_image is not None
            info = self._info
            name = f"TEST MODE: {self._test_name}" if test else info["model"] if info else ""
            return {
                "camera_connected": info is not None,
                "camera_name": name,
                "camera_serial": info["serial"] if info else "",
                "mode": "test" if test else "camera",
                "last_error": "" if test else self._error,
                "error_code": "" if test else self._error_code,
                "orientation_deg": self._store.get().orientation_deg,
            }

    def _key(self) -> str:
        # Identifies the camera, so that a calibration is not used with another one.
        return f"{self._info['model']}:{self._info['serial']}" if self._info else ""

    def source_info(self) -> dict[str, Any]:
        """Where pictures come from now; `size` is None until one has arrived."""
        with self._lock:
            test = self._test_mode_image is not None
            image = self._test_mode_image if test else self._latest
            return {
                "source": "test" if test else "camera",
                "camera_key": "" if test else self._key(),
                "size": None if image is None else (image.shape[1], image.shape[0]),
                "orientation_deg": self._store.get().orientation_deg,
            }

    # -- test image --
    def set_test_image(self, image_path: Path, name: str = "") -> None:
        image = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
        if image is None:
            raise ValueError("Unable to read test image")
        with self._lock:
            self._test_mode_image = image
            self._test_name = name or image_path.name
        self._wake.set()

    def clear_test_mode(self) -> None:
        with self._lock:
            self._test_mode_image = None
        self._wake.set()

    # -- pictures --
    def native_frame(self) -> NativeFrame:
        """The current frame before rotation, as calibration needs it."""
        with self._lock:
            test = self._test_mode_image is not None
            image = self._test_mode_image if test else self._latest
            if image is None:
                raise RuntimeError("No camera frame available. Connect camera or load TEST MODE image.")
            return NativeFrame(
                image=image.copy(),
                source="test" if test else "camera",
                camera_key="" if test else self._key(),
                camera_name=self.status()["camera_name"],
                orientation_deg=self._store.get().orientation_deg,
            )

    def _whole_picture(self, raw: bool = False, native: NativeFrame | None = None) -> tuple[np.ndarray, str, bool]:
        """(picture in display orientation, mode, flattened), before the crop."""
        frame = native or self.native_frame()
        flat = None if raw or self._flatten is None else self._flatten(frame)
        if flat is not None:
            return flat, frame.source, True
        turn = _ROTATIONS.get(frame.orientation_deg)
        return frame.image if turn is None else cv2.rotate(frame.image, turn), frame.source, False

    def whole_picture(self) -> tuple[np.ndarray, NativeFrame, bool]:
        """(full picture without the crop, the frame it was made from, flattened) to measure the reference piece in."""
        native = self.native_frame()
        image, _source, flattened = self._whole_picture(native=native)
        return image, native, flattened

    def _fits(self, crop: Crop, image: np.ndarray, flattened: bool) -> bool:
        return crop.picture == (image.shape[1], image.shape[0]) and crop.plate == (self._plate_id() if flattened else "")

    def _current_frame(self, raw: bool = False, whole: bool = False, native: NativeFrame | None = None) -> tuple[np.ndarray, str, bool]:
        """What is worked with. Preview and capture share this."""
        image, source, flattened = self._whole_picture(raw, native)
        crop = self._store.get().crops.get(source)
        if raw or whole or crop is None or not crop.enabled or not self._fits(crop, image, flattened):
            return image, source, flattened
        return image[crop.y:crop.y + crop.height, crop.x:crop.x + crop.width].copy(), source, flattened

    # -- crop --
    def crop(self) -> dict[str, Any]:
        """The chosen part and whether it is in use: none, off, on, or problem when it belongs to another picture."""
        try:
            image, source, flattened = self._whole_picture()
        except RuntimeError:
            return {"state": "none", "picture": None, "crop": None}
        crop = self._store.get().crops.get(source)
        fits = crop is not None and self._fits(crop, image, flattened)
        return {
            "state": "none" if crop is None else "off" if not crop.enabled else "on" if fits else "problem",
            "picture": [image.shape[1], image.shape[0]],
            "crop": {"x": crop.x, "y": crop.y, "width": crop.width, "height": crop.height} if crop and fits else None,
        }

    def set_crop(self, x: int, y: int, width: int, height: int, enabled: bool) -> dict[str, Any]:
        image, source, flattened = self._whole_picture()
        crop = Crop(x, y, width, height, (image.shape[1], image.shape[0]), self._plate_id() if flattened else "", enabled)
        if not crop.usable:
            raise ValueError("The crop does not fit the picture")
        self._store.update(crops={**self._store.get().crops, source: crop})
        return self.crop()

    def get_live_preview_frame(self, max_width: int = 1280, raw: bool = False, whole: bool = False) -> np.ndarray:
        frame, _mode, _flattened = self._current_frame(raw=raw, whole=whole)
        h, w = frame.shape[:2]
        if w <= max_width:
            return frame
        scale = max_width / float(w)
        return cv2.resize(frame, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)

    def capture(self) -> CaptureFrame:
        native = self.native_frame()
        frame, mode, flattened = self._current_frame(native=native)
        capture = CaptureFrame(capture_id=uuid.uuid4().hex, image=frame, mode=mode, flattened=flattened, mm_per_px=self._mm_per_px(native, flattened))
        with self._lock:
            self._last_capture = capture
        return capture

    def get_capture(self, capture_id: str) -> CaptureFrame:
        with self._lock:
            if self._last_capture and self._last_capture.capture_id == capture_id:
                return self._last_capture
        raise KeyError("Unknown capture_id")
