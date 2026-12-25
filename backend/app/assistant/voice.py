"""AI-chan's voice: what she hears and how she sounds. The process beside this program and when it runs. After HKAI_AIKENSA.

* It runs only while the assistant is ready and the voice is switched on, and only with the downloaded files.
* Whisper takes the graphics card only when enough of it is free beside SAM and the AI model; else it works on the
  processor and needs a few seconds for a sentence. What she says always comes from the processor.
* Nothing that is said is stored or logged, and what is said without her name does not leave :meth:`Voice.hear`.
"""
from __future__ import annotations

from collections.abc import Callable
import contextlib
import http.client
import json
import logging
from pathlib import Path
import sys
import sysconfig
import threading
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode

from app import config
from app.assistant import catalog, hearing, loudness, voice_files
from app.assistant.gpu import GB
from app.assistant.llama import LlamaError, LlamaServer, Stopped
from app.assistant.spoken import spoken
from app.services.settings_service import AppSettings

if TYPE_CHECKING:
    from app.assistant.local_ai import LocalAi

log = logging.getLogger(__name__)

PROGRAM = Path(__file__).with_name("voice_program.py")
MAX_SOUND = 16000 * 2 * 20  # 20 s of 16 kHz, 16 bit, mono


def card_usable() -> bool:
    """Whisper needs NVIDIA's files for CUDA 12; they come with the PyTorch for the graphics card."""
    return (Path(sysconfig.get_path("purelib")) / "torch" / "lib" / "cublas64_12.dll").is_file()


class VoiceServer(LlamaServer):
    """The voice process: started, frozen while SAM works, and ended like the one of the AI model."""

    def __init__(self, pack: Path, ears: Path, log_file: Path, device: str) -> None:
        # the interpreter itself: python.exe of a venv starts a second process, which would not be frozen
        super().__init__(Path(getattr(sys, "_base_executable", None) or sys.executable), pack, log_file, 0)
        self.ears = ears
        self.device = device  # of Whisper: cuda or cpu

    def command(self) -> list[str]:
        return [str(self.exe), "-I", "-X", "utf8", str(PROGRAM), str(self.port), str(self.model), sysconfig.get_path("purelib"),
                self.device, str(self.ears)]

    def _post(self, path: str, body: bytes) -> bytes:
        conn = http.client.HTTPConnection("127.0.0.1", self.port)  # no timeout: it may be frozen
        try:
            conn.request("POST", path, body, {"Authorization": f"Bearer {self._key}"})
            answer = conn.getresponse()
            data = answer.read()
        except (OSError, http.client.HTTPException) as exc:
            raise LlamaError(f"the voice program does not answer ({exc})") from None
        finally:
            conn.close()
        if answer.status != 200:
            raise LlamaError(json.loads(data or b"{}").get("error") or f"voice program: {answer.status}")
        return data

    def listen(self, pcm: bytes, language: str, answer: bool) -> str:
        query = urlencode({"lang": language, "hint": (hearing.ANSWER_HINTS if answer else hearing.HINTS)[language]})
        return str(json.loads(self._post(f"/listen?{query}", pcm))["text"])

    def speak(self, text: str, language: str, style: int) -> bytes:
        """A WAV file."""
        return self._post("/speak", json.dumps({"text": spoken(text, language), "lang": language, "style": style}).encode())


class Voice:
    def __init__(self, local: LocalAi) -> None:
        self.local = local
        self.server_class: Callable[..., VoiceServer] = VoiceServer  # tests: a program that neither hears nor speaks
        self.state = "off"  # off, missing (not downloaded), starting, ready, error
        self.error = ""  # python (no packages for this Python), failed
        self._server: VoiceServer | None = None
        self._lock = threading.RLock()
        self._cancel = threading.Event()

    @property
    def settings(self) -> AppSettings:
        return self.local.assistant.settings()

    @property
    def on_card(self) -> bool:
        return self._server is not None and self._server.device == "cuda"

    def status(self) -> dict[str, Any]:
        return {"state": self.state, "error": self.error, "credit": voice_files.speaker(self.settings.assistant_speaker).credit,
                "on_cpu": self.state == "ready" and not self.on_card}

    def describe(self) -> dict[str, Any]:
        """For the Settings page."""
        there = voice_files.is_complete(voice_files.pack_folder())
        return {
            "problem": "" if voice_files.pack_files() else "python", "installed": there,
            "speakers": [{"id": s.id, "label": {"ja": s.ja, "en": s.en}, "credit": s.credit} for s in voice_files.SPEAKERS],
            "ears": [{"id": e.id, "label": e.id, "installed": there and voice_files.is_complete(e.folder),
                      "download_bytes": voice_files.missing_bytes(e.id), "gpu_gb": e.gpu_gb} for e in voice_files.EARS],
        }

    def _set(self, state: str, error: str = "") -> None:
        self.state, self.error = state, error

    # -- life cycle --
    def apply(self, new: AppSettings, old: AppSettings) -> None:
        if not new.assistant_voice:
            self.shut()
        elif self.local.state == "ready" and (not old.assistant_voice or new.assistant_ears != old.assistant_ears or self.state == "error"):
            self.launch()

    def launch(self, device: str = "") -> None:
        """Start it in the background, when the assistant is ready. Without a device it looks how much memory is free."""
        with self._lock:
            self.shut()
            if not self.settings.assistant_voice or self.local.state != "ready":
                return
            ears = voice_files.usable_ears(self.settings.assistant_ears)
            if voice_files.pack_files() is None:
                self._set("error", "python")
                return
            if ears is None or not voice_files.is_complete(voice_files.pack_folder()):
                self._set("missing")
                return
            self._cancel = cancel = threading.Event()
            self._set("starting")
            threading.Thread(target=self._start, args=(cancel, ears, device), name="assistant-voice", daemon=True).start()

    def _start(self, cancel: threading.Event, ears: voice_files.Ears, device: str) -> None:
        try:
            device = device or ("cuda" if card_usable() and self.local.room_for(ears.gpu_gb) else "cpu")
            server = self.server_class(voice_files.pack_folder(), ears.folder, config.LOG_DIR / "assistant" / "voice.log", device)
            with self._lock:
                if cancel.is_set():
                    return
                self._server = server
            self.local.hold(server)
            server.start(cancel)
            with self._lock:
                if cancel.is_set():
                    return
                self._set("ready")
            log.info("voice of the assistant ready: Whisper %s on %s", ears.id, device)
        except Stopped:
            pass
        except (LlamaError, OSError) as exc:
            log.warning("voice of the assistant did not start: %s", exc)
            with self._lock:
                if cancel.is_set():
                    return
                if device == "cuda":
                    self.launch("cpu")
                    return
                self.shut()
                self._set("error", "failed")

    def shut(self) -> None:
        with self._lock:
            self._cancel.set()
            server, self._server = self._server, None
            self._set("off")
        if server is not None:
            server.stop()

    def look_after(self) -> None:
        """Every few seconds: did it end by itself?"""
        with self._lock:
            server = self._server
            if self.state != "ready" or server is None or server.alive():
                return
            log.warning("voice of the assistant ended: %s", server.last_error())
            self.shut()
            self._set("error", "failed")

    def freeze(self) -> None:
        if (server := self._server) is not None:
            with contextlib.suppress(OSError):
                server.freeze()

    def thaw(self) -> None:
        if (server := self._server) is not None:
            with contextlib.suppress(OSError):
                server.thaw()

    # -- hearing and speaking --
    def _ready(self) -> VoiceServer:
        from app.assistant.local_ai import Refused

        server = self._server
        if self.state != "ready" or server is None:
            raise Refused(self.state if self.state != "ready" else "starting")
        return server

    def hear(self, sound: bytes, language: str, expect: str) -> dict[str, Any]:
        """What was said to her. `expect` name: only what is said with her name; question: all of it; answer: はい / いいえ."""
        text = hearing.clean(self._ready().listen(sound, language, expect == "answer"), language)
        rest = hearing.called(text)
        if expect == "answer":
            return {"called": rest is not None, "text": "", "yes": hearing.yes_no(text)}
        if expect == "question":
            return {"called": rest is not None, "text": text if rest is None else rest, "yes": None}
        return {"called": rest is not None, "text": rest or "", "yes": None}

    def say(self, text: str, language: str) -> bytes:
        settings = self.settings
        sound = self._ready().speak(text, language, voice_files.speaker(settings.assistant_speaker).style)
        return loudness.adjust(sound, round(settings.assistant_volume))
