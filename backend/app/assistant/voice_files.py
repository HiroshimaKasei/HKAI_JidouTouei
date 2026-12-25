"""What her voice needs on the disk: speech to text (Whisper) and text to speech (VOICEVOX, Supertonic).

The same versions as in HKAI_AIKENSA (config/models/assistant.yaml). Every file has a fixed version and its SHA-256: a file
that differs is never used. Nothing is installed into the Python of this program: the packages lie in a folder of their own
in models/assistant/, and only the voice process (:mod:`.voice_program`) uses them. Downloaded only with the button in Settings.
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import struct
import sys

from app.assistant.catalog import FileRef, root


@dataclass(frozen=True)
class PackFile(FileRef):
    to: str  # where it goes in its folder; for archives the folder they are unpacked into
    unpack: str = ""  # zip or tar


@dataclass(frozen=True)
class Ears:
    """One size of Whisper (MIT licence), in the format of faster-whisper."""

    id: str
    gpu_gb: float
    files: tuple[PackFile, ...]

    @property
    def folder(self) -> Path:
        return root() / f"whisper-{self.id}"


@dataclass(frozen=True)
class Speaker:
    """A voice of VOICEVOX. The credit has to stay on the screen while the voice is used, also inside the company."""

    id: str
    style: int
    ja: str
    en: str
    credit: str


SPEAKERS = (  # both in 0.vvm
    Speaker("zundamon", 3, "ずんだもん（社内用）", "Zundamon (inside our company)", "VOICEVOX:ずんだもん"),
    Speaker("tsumugi", 8, "春日部つむぎ", "Kasukabe Tsumugi", "VOICEVOX:春日部つむぎ"),
)

# Measured in HKAI_AIKENSA with computer voices: wrong characters in Japanese without / with noise, time per sentence on the
# graphics card / the processor. large-v3-turbo 0.8 / 1.4 %, 0.1 / 2.6 s; small 3.8 / 6.8 %, 0.1 / 1.0 s.
_TURBO = (
    PackFile("https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2/resolve/4df90f75321148c3a29a9e2351b7ddf8f5b115a8/config.json",
             2263, "b0253ea6c0d3bea6b1e19e91a02acfd3b53f4467362efcb5a3e6b16c9b3a9b7e", "config.json"),
    PackFile("https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2/resolve/4df90f75321148c3a29a9e2351b7ddf8f5b115a8/model.bin",
             1617884929, "e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da", "model.bin"),
    PackFile("https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2/resolve/4df90f75321148c3a29a9e2351b7ddf8f5b115a8/preprocessor_config.json",
             340, "7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711", "preprocessor_config.json"),
    PackFile("https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2/resolve/4df90f75321148c3a29a9e2351b7ddf8f5b115a8/tokenizer.json",
             2710337, "297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd", "tokenizer.json"),
    PackFile("https://huggingface.co/deepdml/faster-whisper-large-v3-turbo-ct2/resolve/4df90f75321148c3a29a9e2351b7ddf8f5b115a8/vocabulary.json",
             1068114, "c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1", "vocabulary.json"),
)
_SMALL = (
    PackFile("https://huggingface.co/Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120/config.json",
             2370, "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828", "config.json"),
    PackFile("https://huggingface.co/Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120/model.bin",
             483546902, "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671", "model.bin"),
    PackFile("https://huggingface.co/Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120/tokenizer.json",
             2203239, "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab", "tokenizer.json"),
    PackFile("https://huggingface.co/Systran/faster-whisper-small/resolve/536b0662742c02347bc0e980a01041f333bce120/vocabulary.txt",
             459861, "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913", "vocabulary.txt"),
)
EARS = (Ears("large-v3-turbo", 1.1, _TURBO), Ears("small", 0.7, _SMALL))

PACK_VERSION = "1"
_WHEELS = {  # the packages that are built for one version of Python; onnxruntime has no newer one for 3.10
    (3, 10): (
        PackFile("https://files.pythonhosted.org/packages/64/f4/c6ec1a3045572a111e3402eb9adbd8433283d12ad73e264ce3cae0b19483/ctranslate2-4.9.3-cp310-cp310-win_amd64.whl",
                 23108705, "efb618aa8692fe807d24fb2eef5aec2de0ac4a169c0201c57944ae8551ddc834", "lib", "zip"),
        PackFile("https://files.pythonhosted.org/packages/cd/6d/738e50c47c2fd285b1e6c8083f15dac1a5f6199213378a5f14092497296d/onnxruntime-1.23.2-cp310-cp310-win_amd64.whl",
                 13467651, "0be6a37a45e6719db5120e9986fcd30ea205ac8103fd1fb74b6c33348327a0cc", "lib", "zip"),
    ),
    (3, 11): (
        PackFile("https://files.pythonhosted.org/packages/3f/a8/02c35c7186864b29a846e9e3cdb020c51797388546dc5b4eed09055fa23f/ctranslate2-4.9.3-cp311-cp311-win_amd64.whl",
                 23109539, "cec393cff08f33a8cd2b382921f818e8caa2a7e9b8ba7a3d1a56e7dd75ec95da", "lib", "zip"),
        PackFile("https://files.pythonhosted.org/packages/07/ff/c797464da311c580ec477077a5c65d7841599a46c35392b5978c0a5ae9a4/onnxruntime-1.32.0-cp311-cp311-win_amd64.whl",
                 16695880, "d7e0c45cc5f456ad7805e6dd256a7662736cda9c2fd17becae194eb3c2f6df72", "lib", "zip"),
    ),
    (3, 12): (
        PackFile("https://files.pythonhosted.org/packages/59/2c/2079a18c96ab6dd3302da35255dfe396c2c9edd3f944fb313e3e79e773ac/ctranslate2-4.9.3-cp312-cp312-win_amd64.whl",
                 23111362, "0178e9b98744e2ee9e4cfe470b91dc28a83720e9f52fdb7c26bc5356cd341316", "lib", "zip"),
        PackFile("https://files.pythonhosted.org/packages/a9/3e/27039badc39a1b01628b6b40b1ff1bf4a886e6dfb2f311c483606b7c86f7/onnxruntime-1.32.0-cp312-cp312-win_amd64.whl",
                 16698767, "efe7456952c243a05a53d5b8732953625144642c2f3989094277f6217f0c0c40", "lib", "zip"),
    ),
    (3, 13): (
        PackFile("https://files.pythonhosted.org/packages/05/05/bb0ea7944121f9d5731958ba7ea882c0ae03c1d54e181dbeaf03b72dc7f1/ctranslate2-4.9.3-cp313-cp313-win_amd64.whl",
                 23111481, "09aa8b2d1f910c7653496a4e1ab4b4f7ffa9b882715b3d41497db241b6389e43", "lib", "zip"),
        PackFile("https://files.pythonhosted.org/packages/6f/ee/a776ccc71ba54de3739c20c7c815d9695c55db1d08e2b3c621452676c23f/onnxruntime-1.32.0-cp313-cp313-win_amd64.whl",
                 16697937, "c7f9aa98036ba2a47aa041a4a8c6d0a1f7bfe1bde44c131dcd15ce334f2f148d", "lib", "zip"),
    ),
}
_PACK = (
    PackFile("https://files.pythonhosted.org/packages/05/99/49ee85903dee060d9f08297b4a342e5e0bcfca2f027a07b4ee0a38ab13f9/faster_whisper-1.2.1-py3-none-any.whl",
             1118909, "79a66ad50688c0b794dd501dc340a736992a6342f7f95e5811be60b5224a26a7", "lib", "zip"),
    PackFile("https://files.pythonhosted.org/packages/d1/6c/24f074c9a0efb98e61b20aafe6b2641922d5db24e447d5d6daffd9e17555/tokenizers-0.23.3-cp310-abi3-win_amd64.whl",
             2872101, "1f0823bb00c5fdc98e487354d54dd55a03848d61a1a0bf29a68c77f24f3b26c3", "lib", "zip"),
    PackFile("https://files.pythonhosted.org/packages/8f/9f/d3c0367115b378d09a3866502609841c283fbd48c5b8f58902a03f81b752/supertonic-1.3.1-py3-none-any.whl",
             51871, "0079c9d4166008b8a6eeae95f20c092148786b7232192dd3dd9f358960c6c077", "lib", "zip"),
    PackFile("https://github.com/VOICEVOX/voicevox_core/releases/download/0.17.1/voicevox_core-0.17.1-cp310-abi3-win_amd64.whl",
             2022868, "faaac91e7b19c32d60fcbd4f38b91681e576ec3de01330aa3f37c33ae05db6d1", "lib", "zip"),
    PackFile("https://github.com/VOICEVOX/onnxruntime-builder/releases/download/voicevox_onnxruntime-1.23.2/voicevox_onnxruntime-win-x64-1.23.2.tgz",
             5414881, "1bf9635d1c0ffd4e7345e0f628cecbabde65782c73c5051d52a52e7edf7ce11c", "voicevox/ort", "tar"),
    PackFile("https://github.com/r9y9/open_jtalk/releases/download/v1.11.1/open_jtalk_dic_utf_8-1.11.tar.gz",
             23646843, "fe6ba0e43542cef98339abdffd903e062008ea170b04e7e2a35da805902f382a", "voicevox/dic", "tar"),
    PackFile("https://github.com/VOICEVOX/voicevox_vvm/releases/download/0.17.1/0.vvm",
             59308488, "ecd35374d4182cd883cba5040376f7f888cc6ba248b1c2f4cea07cdb34bb1318", "voicevox/0.vvm"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE",
             15007, "0d944a9110fed9a9602d60e0423a272903e7bd21ab060490774efc77c2275e9f", "supertonic/LICENSE"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/config.json",
             174, "4099082b107a9d4029849ac76b89eca65e03732660969c2babe5bf308c7357f2", "supertonic/config.json"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/duration_predictor.onnx",
             3700147, "c3eb91414d5ff8a7a239b7fe9e34e7e2bf8a8140d8375ffb14718b1c639325db", "supertonic/onnx/duration_predictor.onnx"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/text_encoder.onnx",
             36416150, "c7befd5ea8c3119769e8a6c1486c4edc6a3bc8365c67621c881bbb774b9902ff", "supertonic/onnx/text_encoder.onnx"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/tts.json",
             8253, "42078d3aef1cd43ab43021f3c54f47d2d75ceb4e75f627f118890128b06a0d09", "supertonic/onnx/tts.json"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/unicode_indexer.json",
             277676, "9bf7346e43883a81f8645c81224f786d43c5b57f3641f6e7671a7d6c493cb24f", "supertonic/onnx/unicode_indexer.json"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/vector_estimator.onnx",
             256534781, "883ac868ea0275ef0e991524dc64f16b3c0376efd7c320af6b53f5b780d7c61c", "supertonic/onnx/vector_estimator.onnx"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/onnx/vocoder.onnx",
             101424195, "085de76dd8e8d5836d6ca66826601f615939218f90e519f70ee8a36ed2a4c4ba", "supertonic/onnx/vocoder.onnx"),
    PackFile("https://huggingface.co/Supertone/supertonic-3/resolve/3cadd1ee6394adea1bd021217a0e650ede09a323/voice_styles/F1.json",
             292046, "bbdec6ee00231c2c742ad05483df5334cab3b52fda3ba38e6a07059c4563dbc2", "supertonic/voice_styles/F1.json"),
)


def pack_files() -> tuple[PackFile, ...] | None:
    """Her voices and the packages for this Python; None when there are none for it."""
    wheels = _WHEELS.get(sys.version_info[:2]) if sys.platform == "win32" and struct.calcsize("P") == 8 else None
    return (*wheels, *_PACK) if wheels else None


def pack_folder() -> Path:
    return root() / f"voice-{PACK_VERSION}-py{sys.version_info[0]}{sys.version_info[1]}"


def is_complete(folder: Path) -> bool:
    return (folder / "complete").is_file()


def ears(name: str) -> Ears:
    return next((item for item in EARS if item.id == name), EARS[0])


def speaker(name: str) -> Speaker:
    return next((item for item in SPEAKERS if item.id == name), SPEAKERS[0])


def usable_ears(name: str) -> Ears | None:
    """The chosen size of Whisper, or another one when only that is on this PC."""
    return next((item for item in (ears(name), *EARS) if is_complete(item.folder)), None)


def missing(name: str) -> tuple[tuple[Path, tuple[PackFile, ...]], ...]:
    """The folders that have to be downloaded for this size of Whisper, with their files."""
    chosen, parts = ears(name), ((pack_folder(), pack_files() or ()),)
    return tuple((folder, files) for folder, files in (*parts, (chosen.folder, chosen.files)) if not is_complete(folder))


def missing_bytes(name: str) -> int:
    return sum(ref.size for _folder, files in missing(name) for ref in files)
