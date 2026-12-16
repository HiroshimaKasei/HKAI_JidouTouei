from __future__ import annotations

from dataclasses import dataclass
import importlib.util
from pathlib import Path
from typing import Any

from app import config

DEFAULT_SAM_MODEL = "sam_vit_b"


@dataclass(frozen=True)
class SamModelSpec:
    id: str
    family: str  # "sam1" | "sam2" | "sam3"
    label: str
    checkpoint: str  # file name expected in the models folder
    package: str  # importable Python package that provides the model
    params_m: float  # parameter count in millions (larger = slower, more memory)
    arch: str = ""  # segment_anything registry key
    config: str = ""  # SAM 2 Hydra config name


# Checkpoint file names and config names are the ones published by Meta. The
# models themselves are provisioned separately and never committed.
MODELS: tuple[SamModelSpec, ...] = (
    SamModelSpec("sam_vit_b", "sam1", "SAM ViT-B", "sam_vit_b_01ec64.pth", "segment_anything", 91, arch="vit_b"),
    SamModelSpec("sam_vit_l", "sam1", "SAM ViT-L", "sam_vit_l_0b3195.pth", "segment_anything", 308, arch="vit_l"),
    SamModelSpec("sam_vit_h", "sam1", "SAM ViT-H", "sam_vit_h_4b8939.pth", "segment_anything", 636, arch="vit_h"),
    SamModelSpec("sam2.1_hiera_tiny", "sam2", "SAM 2.1 Tiny", "sam2.1_hiera_tiny.pt", "sam2", 38.9,
                 config="configs/sam2.1/sam2.1_hiera_t.yaml"),
    SamModelSpec("sam2.1_hiera_small", "sam2", "SAM 2.1 Small", "sam2.1_hiera_small.pt", "sam2", 46,
                 config="configs/sam2.1/sam2.1_hiera_s.yaml"),
    SamModelSpec("sam2.1_hiera_base_plus", "sam2", "SAM 2.1 Base+", "sam2.1_hiera_base_plus.pt", "sam2", 80.8,
                 config="configs/sam2.1/sam2.1_hiera_b+.yaml"),
    SamModelSpec("sam2.1_hiera_large", "sam2", "SAM 2.1 Large", "sam2.1_hiera_large.pt", "sam2", 224.4,
                 config="configs/sam2.1/sam2.1_hiera_l.yaml"),
    # Listed so operators can see why it cannot be chosen. No SAM 3 adapter exists
    # in this application: it needs Python 3.12+, a CUDA GPU and gated checkpoints.
    SamModelSpec("sam3", "sam3", "SAM 3", "", "sam3", 848),
)

_BY_ID = {spec.id: spec for spec in MODELS}


def get_model_spec(model_id: str) -> SamModelSpec | None:
    return _BY_ID.get(model_id)


def checkpoint_path(spec: SamModelSpec) -> Path:
    return config.MODELS_DIR / spec.checkpoint


def _package_installed(package: str) -> bool:
    try:
        return importlib.util.find_spec(package) is not None
    except (ImportError, ValueError):
        return False


def model_status(spec: SamModelSpec) -> str:
    """Return "ready", "missing_package", "missing_checkpoint" or "unsupported"."""
    if spec.family == "sam3":
        return "unsupported"
    if not _package_installed(spec.package):
        return "missing_package"
    if not checkpoint_path(spec).is_file():
        return "missing_checkpoint"
    return "ready"


def describe_models() -> list[dict[str, Any]]:
    return [
        {
            "id": spec.id,
            "family": spec.family,
            "label": spec.label,
            "checkpoint": spec.checkpoint,
            "package": spec.package,
            "params_m": spec.params_m,
            "status": model_status(spec),
        }
        for spec in MODELS
    ]
