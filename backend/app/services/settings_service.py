from __future__ import annotations

from dataclasses import asdict, dataclass, field, fields, replace
import json
import math
import os
from pathlib import Path
import tempfile
import threading
from typing import Any
from uuid import uuid4

from app import config
from app.services.sam_models import DEFAULT_SAM_MODEL

DRAWING_SELECTION_MODES = ("both", "folder", "upload")
DRAWING_SOURCES = ("local", "google")
SAM_DEVICES = ("auto", "cpu", "cuda")
ASSISTANT_STYLES = ("noda", "polite")
ASSISTANT_SPEAKERS = ("zundamon", "tsumugi")
ASSISTANT_EARS = ("large-v3-turbo", "small")  # sizes of Whisper
CHOICES = {"assistant_style": ASSISTANT_STYLES, "assistant_speaker": ASSISTANT_SPEAKERS, "assistant_ears": ASSISTANT_EARS}


def _env_sam_device() -> str:
    value = os.getenv("SAM_DEVICE", "auto").strip().lower()
    return value if value in SAM_DEVICES else "auto"


@dataclass(frozen=True)
class AppSettings:
    """Workstation settings, kept in data/settings.json.

    `drawings_dir` and `export_dir` are plain folders on this PC. A folder
    synced by Google Drive for desktop works there, but the application cannot
    confirm that such a sync has finished. The `google_*` values are Drive folder
    IDs reached with the signed-in account; the paths are only for display.
    """

    drawings_dir: str = ""
    export_dir: str = ""
    export_result_pdf: bool = True
    export_archive: bool = True
    drawing_selection: str = "both"
    sam_model: str = DEFAULT_SAM_MODEL
    sam_device: str = "auto"
    # Outline the part in the middle of the picture right after a capture.
    auto_outline: bool = True
    # Look for updates on GitHub at every start (read by scripts/update.ps1).
    auto_update: bool = True
    # AI-chan on this PC, and whether she may propose operations (each one is confirmed on the screen).
    assistant_enabled: bool = False
    assistant_operate: bool = False
    # How she talks in Japanese: noda = like ずんだもん (〜のだ), polite = です・ます.
    assistant_style: str = "noda"
    # Her voice, and the microphone in the chat. It works only with the files downloaded in Settings.
    assistant_voice: bool = True
    assistant_speaker: str = "zundamon"
    assistant_ears: str = "large-v3-turbo"
    assistant_volume: float = 100.0  # percent
    # The same commands for agents on this PC, at /mcp.
    mcp_enabled: bool = False
    mcp_operate: bool = False
    # How many times larger than the part the projection drawings are. Every new inspection starts with it.
    drawing_scale: float = 10.0
    # 日常点検: the reference piece in front of the camera, a rectangle of 9 x 10 mm. Its 10 mm side is measured; the other
    # one tells the sides apart.
    daily_size_mm: float = 10.0
    daily_other_mm: float = 9.0
    daily_tolerance_mm: float = 0.1
    # Where the piece lies: x, y, width, height as shares of the whole picture. Empty = around the middle.
    daily_area: list[float] = field(default_factory=list)
    drawing_source: str = "local"
    google_drawings_folder: str = ""
    google_drawings_path: str = ""
    google_export_folder: str = ""
    google_export_path: str = ""


class SettingsValidationError(ValueError):
    def __init__(self, errors: list[dict[str, str]]) -> None:
        super().__init__("Invalid settings")
        self.errors = errors


# Smallest and largest value; the size of the measured side bounds the tolerance too.
NUMBER_LIMITS = {"drawing_scale": (0.01, 1000.0), "daily_size_mm": (0.5, 500.0), "daily_other_mm": (0.5, 500.0), "daily_tolerance_mm": (0.01, 10.0),
                 "assistant_volume": (25.0, 250.0)}


def clean_area(value: Any) -> list[float]:
    """The frame of the daily check inside the picture, or [] when it is not a usable one."""
    try:
        x, y, w, h = (float(number) for number in value)
    except (TypeError, ValueError):
        return []
    usable = all(map(math.isfinite, (x, y, w, h))) and min(x, y) >= -1e-6 and min(w, h) >= 0.02 and x + w <= 1.000001 and y + h <= 1.000001
    return [round(max(0.0, number), 6) for number in (x, y, w, h)] if usable else []


def _same_kind(value: Any, default: Any) -> bool:
    if isinstance(default, float):  # JSON writes 10.0 as 10
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    return isinstance(value, type(default))


def clean_folder_text(value: str) -> str:
    """Trim whitespace and the quotes Windows adds with "Copy as path"."""
    text = value.strip()
    if len(text) >= 2 and text[0] == text[-1] and text[0] in {'"', "'"}:
        text = text[1:-1].strip()
    return text


def folder_problem(value: str, *, must_be_writable: bool = False) -> str:
    """Return "" when the folder is usable, otherwise a short error code."""
    path = Path(value)
    if not path.is_absolute():
        return "not_absolute"
    try:
        if not path.is_dir():
            return "not_found"
    except OSError:
        return "not_found"
    if must_be_writable:
        probe = path / f".hkai-write-test-{uuid4().hex}.tmp"
        try:
            probe.write_bytes(b"")
        except OSError:
            return "not_writable"
        finally:
            try:
                probe.unlink(missing_ok=True)
            except OSError:
                pass
    return ""


def _inside(path: Path, parent: Path) -> bool:
    try:
        resolved = path.resolve()
        root = parent.resolve()
    except OSError:
        return False
    return resolved == root or root in resolved.parents


class SettingsService:
    def __init__(self, path: Path | None = None) -> None:
        self._path = path if path is not None else config.SETTINGS_FILE
        self._lock = threading.RLock()
        self.load_error = ""
        self._settings = self._load()

    def _defaults(self) -> AppSettings:
        return AppSettings(sam_device=_env_sam_device())

    def _load(self) -> AppSettings:
        defaults = self._defaults()
        if not self._path.is_file():
            return defaults
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            # Keep the unreadable file for manual recovery; run on defaults.
            self.load_error = "settings.json could not be read; defaults are in use"
            return defaults
        if not isinstance(raw, dict):
            self.load_error = "settings.json is not a settings object; defaults are in use"
            return defaults
        values: dict[str, Any] = {}
        for item in fields(AppSettings):
            value = raw.get(item.name)
            default = getattr(defaults, item.name)
            # Unknown or wrongly typed values fall back to the default so a hand
            # edit can never stop the server from starting.
            values[item.name] = value if _same_kind(value, default) else default
        if values["drawing_selection"] not in DRAWING_SELECTION_MODES:
            values["drawing_selection"] = defaults.drawing_selection
        if values["sam_device"] not in SAM_DEVICES:
            values["sam_device"] = defaults.sam_device
        if values["drawing_source"] not in DRAWING_SOURCES:
            values["drawing_source"] = defaults.drawing_source
        for name, choices in CHOICES.items():
            if values[name] not in choices:
                values[name] = getattr(defaults, name)
        for name, (low, high) in NUMBER_LIMITS.items():
            values[name] = float(values[name]) if low <= values[name] <= high else getattr(defaults, name)
        values["daily_area"] = clean_area(values["daily_area"])
        return AppSettings(**values)

    def get(self) -> AppSettings:
        with self._lock:
            return self._settings

    def validate(self, patch: dict[str, Any]) -> AppSettings:
        """Return the settings that `patch` would produce, or raise with every problem."""
        current = self.get()
        errors: list[dict[str, str]] = []
        values = asdict(current)
        for key, value in patch.items():
            if key not in values or value is None:
                continue
            if not _same_kind(value, values[key]):
                errors.append({"field": key, "code": "invalid_choice"})
                continue
            values[key] = value

        values["drawings_dir"] = clean_folder_text(values["drawings_dir"])
        values["export_dir"] = clean_folder_text(values["export_dir"])
        if values["drawings_dir"]:
            code = folder_problem(values["drawings_dir"])
            if code:
                errors.append({"field": "drawings_dir", "code": code})
        if values["export_dir"]:
            code = folder_problem(values["export_dir"], must_be_writable=True)
            if not code and _inside(Path(values["export_dir"]), config.PROJECTS_DIR):
                # data/projects is the authoritative store; copies must go elsewhere.
                code = "inside_projects"
            if code:
                errors.append({"field": "export_dir", "code": code})
        if values["drawing_selection"] not in DRAWING_SELECTION_MODES:
            errors.append({"field": "drawing_selection", "code": "invalid_choice"})
        if values["drawing_source"] not in DRAWING_SOURCES:
            errors.append({"field": "drawing_source", "code": "invalid_choice"})
        for name, (low, high) in NUMBER_LIMITS.items():
            if not low <= values[name] <= high or (name == "daily_tolerance_mm" and values[name] >= values["daily_size_mm"]):
                errors.append({"field": name, "code": "out_of_range"})
            values[name] = float(values[name])
        if values["daily_area"]:
            values["daily_area"] = clean_area(values["daily_area"])
            if not values["daily_area"]:
                errors.append({"field": "daily_area", "code": "invalid_choice"})
        if values["sam_device"] not in SAM_DEVICES:
            errors.append({"field": "sam_device", "code": "invalid_choice"})
        for name, choices in CHOICES.items():
            if values[name] not in choices:
                errors.append({"field": name, "code": "invalid_choice"})
        if errors:
            raise SettingsValidationError(errors)
        return replace(current, **values)

    def save(self, settings: AppSettings) -> AppSettings:
        with self._lock:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            data = json.dumps(asdict(settings), indent=2, ensure_ascii=False)
            with tempfile.NamedTemporaryFile(
                "w", delete=False, dir=str(self._path.parent), suffix=".tmp", encoding="utf-8"
            ) as tmp:
                tmp.write(data)
                tmp_path = Path(tmp.name)
            try:
                os.replace(tmp_path, self._path)
            finally:
                tmp_path.unlink(missing_ok=True)
            self._settings = settings
            self.load_error = ""
            return settings
