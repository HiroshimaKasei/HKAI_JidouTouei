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
    size: int = 0  # bytes of the published checkpoint
    sha256: str = ""

    @property
    def url(self) -> str:
        return f"https://dl.fbaipublicfiles.com/{'segment_anything' if self.family == 'sam1' else 'segment_anything_2/092824'}/{self.checkpoint}"


# Checkpoint file names, addresses and config names are the ones published by Meta;
# sizes and SHA-256 as listed on Hugging Face for the same files (December 2026).
# The files are downloaded from Settings or copied into models/, and never committed.
MODELS: tuple[SamModelSpec, ...] = (
    SamModelSpec("sam_vit_b", "sam1", "SAM ViT-B", "sam_vit_b_01ec64.pth", "segment_anything", 91, arch="vit_b",
                 size=375_042_383, sha256="ec2df62732614e57411cdcf32a23ffdf28910380d03139ee0f4fcbe91eb8c912"),
    SamModelSpec("sam_vit_l", "sam1", "SAM ViT-L", "sam_vit_l_0b3195.pth", "segment_anything", 308, arch="vit_l",
                 size=1_249_524_607, sha256="3adcc4315b642a4d2101128f611684e8734c41232a17c648ed1693702a49a622"),
    SamModelSpec("sam_vit_h", "sam1", "SAM ViT-H", "sam_vit_h_4b8939.pth", "segment_anything", 636, arch="vit_h",
                 size=2_564_550_879, sha256="a7bf3b02f3ebf1267aba913ff637d9a2d5c33d3173bb679e46d9f338c26f262e"),
    SamModelSpec("sam2.1_hiera_tiny", "sam2", "SAM 2.1 Tiny", "sam2.1_hiera_tiny.pt", "sam2", 38.9,
                 config="configs/sam2.1/sam2.1_hiera_t.yaml",
                 size=156_008_466, sha256="7402e0d864fa82708a20fbd15bc84245c2f26dff0eb43a4b5b93452deb34be69"),
    SamModelSpec("sam2.1_hiera_small", "sam2", "SAM 2.1 Small", "sam2.1_hiera_small.pt", "sam2", 46,
                 config="configs/sam2.1/sam2.1_hiera_s.yaml",
                 size=184_416_285, sha256="6d1aa6f30de5c92224f8172114de081d104bbd23dd9dc5c58996f0cad5dc4d38"),
    SamModelSpec("sam2.1_hiera_base_plus", "sam2", "SAM 2.1 Base+", "sam2.1_hiera_base_plus.pt", "sam2", 80.8,
                 config="configs/sam2.1/sam2.1_hiera_b+.yaml",
                 size=323_606_802, sha256="a2345aede8715ab1d5d31b4a509fb160c5a4af1970f199d9054ccfb746c004c5"),
    SamModelSpec("sam2.1_hiera_large", "sam2", "SAM 2.1 Large", "sam2.1_hiera_large.pt", "sam2", 224.4,
                 config="configs/sam2.1/sam2.1_hiera_l.yaml",
                 size=898_083_611, sha256="2647878d5dfa5098f2f8649825738a9345572bae2d4350a2468587ece47dd318"),
    # Listed so operators can see why it cannot be chosen. No SAM 3 adapter exists
    # in this application: it needs Python 3.12+, a CUDA GPU and gated checkpoints.
    SamModelSpec("sam3", "sam3", "SAM 3", "", "sam3", 848),
)

_BY_ID = {spec.id: spec for spec in MODELS}


def get_model_spec(model_id: str) -> SamModelSpec | None:
    return _BY_ID.get(model_id)


def checkpoint_path(spec: SamModelSpec) -> Path:
    return config.MODELS_DIR / spec.checkpoint


def part_path(spec: SamModelSpec) -> Path:
    """Where an unfinished download waits."""
    return config.MODELS_DIR / f"{spec.checkpoint}.part"


def _partly_there(spec: SamModelSpec) -> int:
    try:
        return part_path(spec).stat().st_size if spec.checkpoint else 0
    except OSError:
        return 0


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
            "size": spec.size,
            "partial": _partly_there(spec),
        }
        for spec in MODELS
    ]
