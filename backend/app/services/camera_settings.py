from __future__ import annotations

from dataclasses import asdict, dataclass, field, replace
import json
import math
import os
from pathlib import Path
import threading
from typing import Any

from app import config
from app.services.ic4_camera import AUTO_NAMES, CONTROL_NAMES

ORIENTATIONS = (0, 90, 180, 270)
MIN_CROP = 64


def clean_controls(values: Any) -> dict[str, float | bool]:
    """Known names with usable values; everything else is left out."""
    if not isinstance(values, dict):
        return {}
    cleaned: dict[str, float | bool] = {}
    for name, value in values.items():
        if name in AUTO_NAMES:
            if isinstance(value, bool):
                cleaned[name] = value
        elif name in CONTROL_NAMES and isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            cleaned[name] = value
    return cleaned


@dataclass(frozen=True)
class Crop:
    """The part of the picture that is used, in pixels of the upright (and straightened) picture."""

    x: int
    y: int
    width: int
    height: int
    picture: tuple[int, int]  # size of the whole picture it was chosen in
    plate: str = ""  # the plate reference that had straightened that picture
    enabled: bool = True

    @property
    def usable(self) -> bool:
        return (min(self.x, self.y) >= 0 and min(self.width, self.height) >= MIN_CROP
                and self.x + self.width <= self.picture[0] and self.y + self.height <= self.picture[1])

    def turned(self, degrees: int) -> Crop:
        """The same part after the picture was turned clockwise."""
        crop = self
        for _ in range(degrees % 360 // 90):
            width, height = crop.picture
            crop = replace(crop, x=height - crop.y - crop.height, y=crop.x, width=crop.height, height=crop.width, picture=(height, width))
        return crop


def _read_crop(raw: Any) -> Crop | None:
    try:
        numbers = [raw[name] for name in ("x", "y", "width", "height")] + list(raw["picture"])
        if len(numbers) != 6 or any(type(number) is not int for number in numbers):
            return None
        crop = Crop(*numbers[:4], picture=(numbers[4], numbers[5]), plate=str(raw.get("plate", "")), enabled=raw.get("enabled") is True)
    except (KeyError, TypeError, AttributeError):
        return None
    return crop if crop.usable else None


@dataclass(frozen=True)
class CameraSettings:
    serial: str = ""  # empty: the DFK 33UX178 that is connected
    orientation_deg: int = 90
    # By serial number: another camera needs other values.
    controls: dict[str, dict[str, float | bool]] = field(default_factory=dict)
    # By source, "camera" or "test": trying it with an opened image leaves the camera's alone.
    crops: dict[str, Crop] = field(default_factory=dict)


class CameraSettingsStore:
    """data/camera.json: which camera, how it is turned, its picture values and the crop. Applied at every start."""

    def __init__(self, path: Path | None = None) -> None:
        self._path = path or config.CAMERA_FILE
        self._lock = threading.Lock()
        self._settings = self._load()

    def _load(self) -> CameraSettings:
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return CameraSettings()
        if not isinstance(raw, dict):
            return CameraSettings()
        serial, turn, controls = raw.get("serial"), raw.get("orientation_deg"), raw.get("controls")
        crops = raw.get("crops") if isinstance(raw.get("crops"), dict) else {}
        return CameraSettings(
            serial=serial if isinstance(serial, str) else "",
            orientation_deg=turn if turn in ORIENTATIONS else 90,
            controls={str(key): clean_controls(value) for key, value in controls.items()} if isinstance(controls, dict) else {},
            crops={source: crop for source in ("camera", "test") if (crop := _read_crop(crops.get(source)))},
        )

    def get(self) -> CameraSettings:
        with self._lock:
            return self._settings

    def update(self, **changes: Any) -> CameraSettings:
        with self._lock:
            settings = replace(self._settings, **changes)
            self._path.parent.mkdir(parents=True, exist_ok=True)
            temporary = self._path.with_name(f"{self._path.name}.{os.getpid()}.tmp")
            temporary.write_text(json.dumps(asdict(settings), ensure_ascii=False, indent=2), encoding="utf-8")
            os.replace(temporary, self._path)
            self._settings = settings
            return settings
