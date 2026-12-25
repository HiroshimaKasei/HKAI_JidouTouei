"""What the assistant needs on the disk: the program that runs the AI model, and the model.

The same versions as in HKAI_AIKENSA (config/models/assistant.yaml), where they went through a test with questions of
factory workers. Every file has a fixed version and its SHA-256: a file that differs is never used. They are kept in
models/assistant/ and downloaded only when somebody presses the button in Settings.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app import config
from app.assistant.gpu import GB


@dataclass(frozen=True)
class FileRef:
    url: str
    size: int
    sha256: str

    @property
    def name(self) -> str:
        return self.url.rsplit("/", 1)[1]


@dataclass(frozen=True)
class Build:
    """llama.cpp `llama-server` (MIT licence) for one range of NVIDIA drivers."""

    id: str
    min_driver: tuple[int, int]
    files: tuple[FileRef, ...]

    @property
    def folder(self) -> Path:
        return root() / f"runtime-{RUNTIME_VERSION}-{self.id}"

    @property
    def exe(self) -> Path:
        return self.folder / "llama-server.exe"


RUNTIME_VERSION = "b13304"
_RELEASE = f"https://github.com/ggml-org/llama.cpp/releases/download/{RUNTIME_VERSION}"
BUILDS = (
    Build("cuda13", (580, 0), (
        FileRef(f"{_RELEASE}/llama-{RUNTIME_VERSION}-bin-win-cuda-13.5-x64.zip", 228709587,
                "c72eb7c5382333c29e8f8be118d7ccc849f989f53ef85a3ec32a0a2633a4f1dc"),
        FileRef(f"{_RELEASE}/cudart-llama-bin-win-cuda-13.5-x64.zip", 426314199,
                "c2bf4cc202bfbaaa7a0b75f5082457c3811326947bb216059b72839d844e9cba"),
    )),
    # Older drivers; not for RTX 50xx, which need driver 580 or newer anyway.
    Build("cuda12", (551, 61), (
        FileRef(f"{_RELEASE}/llama-{RUNTIME_VERSION}-bin-win-cuda-12.4-x64.zip", 387271575,
                "5d35bc5d631b88859768ae503b15653533b0c1d65236a76dd5cfe05e9b150ef0"),
        FileRef(f"{_RELEASE}/cudart-llama-bin-win-cuda-12.4-x64.zip", 391443627,
                "8c79a9b226de4b3cacfd1f83d24f962d0773be79f1e7b75c6af4ded7e32ae1d6"),
    )),
)
OLDEST_DRIVER = ".".join(map(str, BUILDS[-1].min_driver))

MODEL_ID = "qwen3.5-4b"
MODEL_LABEL = "Qwen3.5 4B"
MODEL_LICENSE = "Apache-2.0"
MODEL = FileRef(
    "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf",
    2740937888, "00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4")

# Reading memory in word-pieces; the smaller one when the graphics card is nearly full. The instructions and the
# manual need about 4,000.
CONTEXTS = (16384, 8192)
SPARE_GB = 0.3  # kept free for Windows and the program window
SAM_GB = 3.0  # what SAM ViT-B needs at most (2.9 GB measured), kept free while it is not loaded
LOW_GB = 0.2  # less than this free while it runs: the assistant closes itself


def root() -> Path:
    return config.MODELS_DIR / "assistant"


def model_file() -> Path:
    return root() / MODEL_ID / "model.gguf"


def need_gb(context: int) -> float:
    """Estimate of the GPU memory: the model, its reading memory, and the working memory of llama-server."""
    return MODEL.size / GB + 0.03 * context / 1024 + 0.35


def build_for(driver: tuple[int, ...] | None) -> Build | None:
    """The first build this NVIDIA driver can run; None without a graphics card or with a driver that is too old."""
    return next((build for build in BUILDS if driver and driver >= build.min_driver), None)


def missing(build: Build) -> tuple[FileRef, ...]:
    files = () if build.exe.is_file() else build.files
    return files if model_file().is_file() else (*files, MODEL)
