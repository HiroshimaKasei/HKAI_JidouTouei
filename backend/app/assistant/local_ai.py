"""The local AI on this PC: on / off, the model process, its graphics memory, questions to it. After HKAI_AIKENSA.

* Off (default): no process, no graphics memory.
* On: it starts a little after the program. When memory is short it takes a smaller reading memory, or does not start
  and says why.
* SAM comes first: while SAM uses the graphics card the model process is frozen, and goes on afterwards. When SAM still
  runs out of memory, the assistant is closed and SAM tries once more.
* Her voice (:mod:`.voice`) starts after the model and takes only memory that is left over.
"""
from __future__ import annotations

from collections.abc import Callable, Iterator
import contextlib
import logging
import queue
import threading
from typing import TYPE_CHECKING, Any, Literal

from app import config
from app.assistant import catalog
from app.assistant.chat import Chat
from app.assistant.core import Caller
from app.assistant.download import VOICE, AssistantDownload
from app.assistant.gpu import GB
from app.assistant.llama import LlamaError, LlamaServer, Stopped
from app.assistant.voice import Voice
from app.services.settings_service import AppSettings

if TYPE_CHECKING:
    from app.assistant.service import Assistant

log = logging.getLogger(__name__)

State = Literal["off", "starting", "ready", "error"]
START_DELAY_S = 10.0  # after the start of the program: the window and the camera go first
WATCH_S = 2.0
NAME = "あい-ちゃん"


class Refused(RuntimeError):
    """code: no_gpu, old_driver, not_downloaded, memory, off, starting, error, busy."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class LocalAi:
    def __init__(self, assistant: Assistant) -> None:
        self.assistant = assistant
        self.server_class: Callable[..., LlamaServer] = LlamaServer  # tests: a program that is no AI
        self.download = AssistantDownload(self._arrived)
        self.state: State = "off"
        self.error = ""
        self.memory_gb: float | None = None
        self.context = 0
        self._server: LlamaServer | None = None
        self._chat: Chat | None = None
        self._lock = threading.RLock()
        self._cancel = threading.Event()  # ends the start, or the run, that is going on now
        self._closed = threading.Event()
        self._asking = threading.Lock()
        self._stop: threading.Event | None = None  # ends the answer that is being written
        self._sam = 0  # SAM uses the graphics card now
        self._sam_lock = threading.Lock()
        self.voice = Voice(self)

    # -- facts --
    def build(self) -> catalog.Build:
        driver = self.assistant.gpu.driver()
        if driver is None:
            raise Refused("no_gpu")
        build = catalog.build_for(driver)
        if build is None:
            raise Refused("old_driver")
        return build

    def describe(self) -> dict[str, Any]:
        """For the Settings page."""
        try:
            missing, problem = catalog.missing(self.build()), ""
        except Refused as exc:
            missing, problem = (), exc.code
        return {
            "model": catalog.MODEL_LABEL, "license": catalog.MODEL_LICENSE, "problem": problem, "oldest_driver": catalog.OLDEST_DRIVER,
            "installed": not problem and not missing, "download_bytes": sum(ref.size for ref in missing),
            "needs_gb": round(catalog.need_gb(catalog.CONTEXTS[0]), 1),
        }

    def _set(self, state: State, error: str = "") -> None:
        self.state, self.error = state, error
        if error:
            log.warning("local AI: %s", error)

    # -- life cycle --
    def start(self) -> None:
        self._closed.clear()
        if self.assistant.settings().assistant_enabled:
            self._set("starting")
            threading.Thread(target=self._start_later, name="assistant-start", daemon=True).start()

    def _start_later(self) -> None:
        if not self._closed.wait(START_DELAY_S) and self.assistant.settings().assistant_enabled and self._server is None:
            self.launch()

    def close(self) -> None:
        self._closed.set()
        self.download.cancel()
        self._shut()

    def apply(self, new: AppSettings, old: AppSettings) -> None:
        if old.assistant_operate and not new.assistant_operate and self._stop is not None:
            self._stop.set()  # an order that is being carried out
        if not new.assistant_enabled:
            if old.assistant_enabled:
                self._shut()
            self._set("off")
        elif not old.assistant_enabled or self.state == "error":
            self.launch()
        else:
            self.voice.apply(new, old)

    def _arrived(self, name: str) -> None:
        if name.startswith(VOICE):
            if self.state == "ready" and (self.voice.state != "ready" or name == f"{VOICE}{self.assistant.settings().assistant_ears}"):
                self.voice.launch()
        elif self.assistant.settings().assistant_enabled and self._server is None and not self._closed.is_set():
            self.launch()

    def launch(self) -> None:
        """Start the model in the background (also "try again" after an error)."""
        with self._lock:
            self._shut()
            self._cancel = cancel = threading.Event()
            self._set("starting")
            threading.Thread(target=self._run, args=(cancel,), name="assistant", daemon=True).start()

    def _run(self, cancel: threading.Event) -> None:
        try:
            build = self.build()
            if catalog.missing(build):
                raise Refused("not_downloaded")
            context = self._context()
            before = self.assistant.gpu.memory()
            server = self.server_class(build.exe, catalog.model_file(), config.LOG_DIR / "assistant" / "llama-server.log", context)
            with self._lock:
                if cancel.is_set():
                    return
                self._server = server
            with self._sam_lock:
                if self._sam:
                    server.freeze()
            server.start(cancel)
            chat = Chat(lambda: self.assistant.screen.model_dump() if self.assistant.screen else None)
            language = self.assistant.screen.language if self.assistant.screen else "ja"
            settings = self.assistant.settings()
            chat.read_instructions(server, language, settings.assistant_operate, settings.assistant_style, cancel)
            after = self.assistant.gpu.memory()
            with self._lock:
                if cancel.is_set():
                    return
                self._chat, self.context = chat, context
                self.memory_gb = round(max(0, after.used - before.used) / GB, 2) if before and after else None
                self._set("ready")
            log.info("local AI ready: %s, %d word-pieces, %s GB", catalog.MODEL_LABEL, context, self.memory_gb)
            self.voice.launch()
            if cancel.is_set():  # switched off in this moment
                self.voice.shut()
            self._watch(server, cancel)
        except Stopped:
            pass
        except Refused as exc:
            self._fail(cancel, exc.code)
        except (LlamaError, OSError, ValueError) as exc:
            log.warning("local AI did not start: %s", exc)
            self._fail(cancel, "failed")

    def _context(self) -> int:
        """The largest reading memory that fits beside Windows and SAM."""
        if self.assistant.gpu.memory() is None:
            raise Refused("no_gpu")
        for context in catalog.CONTEXTS:
            if self.room_for(catalog.need_gb(context)):
                return context
        raise Refused("memory")

    def room_for(self, need_gb: float) -> bool:
        """Is that much of the graphics card free beside Windows and SAM?"""
        from app import state as app_state
        from app.assistant.service import sam_bytes

        memory = self.assistant.gpu.memory()
        on_card = app_state.sam_service.gpu_status()["active_device"] == "cuda"
        keep = catalog.SPARE_GB + (max(0.0, catalog.SAM_GB - sam_bytes() / GB) if on_card else 0)
        return memory is not None and memory.free / GB - need_gb >= keep

    def _fail(self, cancel: threading.Event, code: str) -> None:
        with self._lock:
            if cancel.is_set():  # it was stopped or started again meanwhile
                return
            self._shut()
            self._set("error", code)

    def _shut(self) -> None:
        """End the processes; their graphics memory is free when this returns."""
        self.voice.shut()
        with self._lock:
            self._cancel.set()
            if self._stop is not None:
                self._stop.set()
            server, self._server = self._server, None
            self._chat, self.memory_gb = None, None
        if server is not None:
            server.stop()

    def _watch(self, server: LlamaServer, cancel: threading.Event) -> None:
        """While it runs: did it end by itself, is memory getting short?"""
        low = 0
        while not cancel.wait(WATCH_S):
            if not server.alive():
                log.warning("local AI ended: %s", server.last_error())
                self._fail(cancel, "failed")
                return
            self.voice.look_after()
            memory = self.assistant.gpu.memory()
            low = low + 1 if memory is not None and memory.free / GB < catalog.LOW_GB else 0
            if low >= 3:
                if self.voice.on_card:  # her ears go to the processor first
                    self.voice.launch("cpu")
                    low = 0
                    continue
                self._fail(cancel, "memory")
                return

    # -- SAM first --
    @contextlib.contextmanager
    def step_aside(self) -> Iterator[None]:
        """While SAM uses the graphics card."""
        with self._sam_lock:
            self._sam += 1
            if self._sam == 1 and self._server is not None:
                with contextlib.suppress(OSError):
                    self._server.freeze()
            if self._sam == 1:
                self.voice.freeze()
        try:
            yield
        finally:
            with self._sam_lock:
                self._sam -= 1
                if self._sam == 0 and self._server is not None:
                    with contextlib.suppress(OSError):
                        self._server.thaw()
                if self._sam == 0:
                    self.voice.thaw()

    def hold(self, server: LlamaServer) -> None:
        """A process that starts just while SAM works."""
        with self._sam_lock:
            if self._sam:
                server.freeze()

    def give_way(self) -> bool:
        """SAM ran out of graphics memory. True = something was freed, and it is worth another try."""
        if self._server is None:
            return False
        self._shut()
        self._set("error", "memory")
        return True

    # -- asking --
    def ask(self, conversation: str, question: str, language: str) -> tuple[queue.Queue[dict[str, Any]], threading.Event]:
        """The answer as a stream of events; the last one is done, stopped or error. Setting the event ends the answer."""
        chat, server = self._chat, self._server
        if self.state != "ready" or chat is None or server is None:
            raise Refused(self.state)
        if not self._asking.acquire(blocking=False):
            raise Refused("busy")
        events: queue.Queue[dict[str, Any]] = queue.Queue()
        stop = self._stop = threading.Event()
        settings = self.assistant.settings()
        operate, style = settings.assistant_operate, settings.assistant_style
        caller = Caller(NAME, frozenset({"R", "O"} if operate else {"R"}), own=True)

        def run(name: str, args: dict[str, Any]) -> dict[str, Any]:
            return self.assistant.run(name, args, caller, stop)

        def work() -> None:
            try:
                events.put({"type": "done", **chat.ask(server, conversation, question, language, operate, style, run, events.put, stop)})
            except Stopped:
                events.put({"type": "stopped"})
            except LlamaError as exc:
                log.warning("answer of the local AI failed: %s", exc)
                events.put({"type": "error"})
            except Exception:
                log.exception("answer of the local AI failed")
                events.put({"type": "error"})
            finally:
                self._asking.release()

        threading.Thread(target=work, name="assistant-answer", daemon=True).start()
        return events, stop

    def stop_answer(self) -> None:
        if self._stop is not None:
            self._stop.set()

    def forget(self, conversation: str) -> None:
        if self._chat is not None and not self._asking.locked():
            self._chat.forget(conversation)
