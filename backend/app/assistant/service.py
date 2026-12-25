"""The assistant of this program: the commands, the はい / いいえ question, the log, the local AI and the MCP server.

The rules are enforced here, whatever an AI says or believes:

* a command that is switched off for this caller is not listed, and refused;
* an operating command waits for a はい on the screen for CONFIRM_S seconds, one question at a time, and is then done
  by the page itself. Without an open window that answers there is no question and nothing is done;
* every request is logged, done or not. An operating command is refused when the log cannot be written.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
import logging
import threading
import time
from typing import Any
from uuid import uuid4

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from app import config
from app.assistant.core import COMMANDS, Caller, Command, CommandError, Question
from app.assistant.gpu import GB, Gpu
from app.assistant.log import CommandLog
from app.services.settings_service import AppSettings

log = logging.getLogger(__name__)

CONFIRM_S = 30.0  # she reads the question aloud first, and a spoken はい takes a few seconds to be understood
WORK_S = 180.0  # longest wait for the page after はい: a capture with a slow outline
SCREEN_S = 15.0  # the page reports every few seconds; after this it does not count as open
WHERE = "a person can switch it on in 設定 → あい-ちゃん"


class ScreenSample(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: str = Field(max_length=100)
    page: int = 1
    shown: bool = True
    selected: bool = False
    x: float = 0
    y: float = 0
    rotation_degrees: float = 0
    mirrored: bool = False


class Screen(BaseModel):
    """What the page shows now. It tells this by itself: the open inspection exists only there until it is saved."""

    model_config = ConfigDict(extra="ignore")
    language: str = Field("ja", pattern="^(ja|en)$")
    drawing: str = Field("", max_length=300)
    project_id: str = Field("", max_length=200)
    page: int = 1
    unsaved_changes: bool = False
    captured: bool = False
    outline_waits_for_a_person: bool = False
    outline_id: str = Field("", max_length=200)  # of the outline a person sees now; another one has another id
    # What a question about an action would be about now (which inspection, which capture): another value, another situation.
    about: dict[str, str] = Field(default_factory=dict, max_length=20)
    samples: list[ScreenSample] = Field(default_factory=list, max_length=500)

    def subject(self, action: str) -> str:
        return self.outline_id if action == "accept_outline" else self.about.get(action, "")

    message: str = Field("", max_length=500)


@dataclass
class Card:
    command: str
    agent: str
    own: bool
    question: Question
    deadline: float
    subject: str = ""  # what the question is about, see Screen.subject
    how: str = ""  # pressed, spoken or typed
    id: str = field(default_factory=lambda: uuid4().hex)
    answer: str = ""  # yes / no / off / stopped / changed
    answered: threading.Event = field(default_factory=threading.Event)
    result: dict[str, Any] | None = None
    finished: threading.Event = field(default_factory=threading.Event)

    def to_json(self) -> dict[str, Any]:
        q = self.question
        return {"id": self.id, "command": self.command, "agent": self.agent, "own": self.own, "text": {"ja": q.ja, "en": q.en},
                "action": q.action, "args": q.args, "left_s": round(max(0.0, self.deadline - time.monotonic()), 1), "total_s": CONFIRM_S}


class Assistant:
    def __init__(self, settings: Callable[[], AppSettings], gpu: Gpu | None = None) -> None:
        from app.assistant import commands  # noqa: F401  (registers every command)
        from app.assistant.local_ai import LocalAi
        from app.assistant.mcp_server import McpEndpoint

        self.settings = settings
        self.gpu = gpu or Gpu()
        self.log = CommandLog(config.LOG_DIR / "assistant")
        self.screen: Screen | None = None
        self._screen_at = 0.0
        self._card: Card | None = None
        self._lock = threading.Lock()
        self.local = LocalAi(self)
        self.mcp = McpEndpoint(self)

    # -- life cycle --
    def start(self) -> None:
        self.local.start()

    def close(self) -> None:
        self._withdraw("stopped", lambda _card: True)
        self.local.close()

    def apply(self, new: AppSettings, old: AppSettings) -> None:
        """New settings were saved."""
        if old.mcp_operate and not new.mcp_operate or old.mcp_enabled and not new.mcp_enabled:
            self._withdraw("off", lambda card: not card.own)
        if old.assistant_operate and not new.assistant_operate:
            self._withdraw("off", lambda card: card.own)
        self.local.apply(new, old)

    # -- the graphics card --
    def graphics(self) -> dict[str, Any] | None:
        """Memory in GB. Windows does not tell which program uses how much: the assistant's share was measured at its
        start, and SAM's is what this program itself has reserved."""
        memory = self.gpu.memory()
        if memory is None:
            return None
        return {
            "name": self.gpu.name(), "driver": ".".join(map(str, self.gpu.driver() or ())),
            "total_gb": round(memory.total / GB, 2), "used_gb": round(memory.used / GB, 2), "free_gb": round(memory.free / GB, 2),
            "assistant_gb": self.local.memory_gb, "sam_gb": round(sam_bytes() / GB, 2),
        }

    # -- the page --
    def report(self, screen: Screen) -> None:
        self.screen, self._screen_at = screen, time.monotonic()
        # はい is for what was on the screen when it was asked: another outline, capture or inspection ends the question.
        # The page reports just before it answers, so a late はい cannot slip through between two reports.
        self._withdraw("changed", lambda card: card.subject != screen.subject(card.question.action))

    def screen_age_text(self) -> str:
        if self.screen is None:
            return "the program window is not open"
        age = time.monotonic() - self._screen_at
        return "open" if age < SCREEN_S else f"the window has not answered for {age:.0f} s (closed or minimized)"

    def _screen_open(self) -> bool:
        return self.screen is not None and time.monotonic() - self._screen_at < SCREEN_S

    # -- switches --
    def why_off(self, cmd: Command, caller: Caller) -> str | None:
        s = self.settings()
        if caller.own:
            allowed = cmd.kind in caller.kinds and (cmd.kind == "R" or s.assistant_operate)
            return None if allowed else f"'{cmd.name}' is switched off for the assistant"
        if not s.mcp_enabled:
            return "commands for agents are switched off on this PC"
        if cmd.kind not in caller.kinds:
            return f"'{cmd.name}' exists, but this connection may only read"
        if cmd.kind == "O" and not s.mcp_operate:
            return f"'{cmd.name}' exists, but operating is switched off on this PC; {WHERE}"
        return None

    def available(self, caller: Caller) -> list[Command]:
        return [cmd for cmd in COMMANDS.values() if self.why_off(cmd, caller) is None]

    # -- running a command --
    def run(self, name: str, args: dict[str, Any] | None, caller: Caller, stop: threading.Event | None = None) -> dict[str, Any]:
        """Blocks until it is done (an operating command waits for the person). Raises CommandError when it was not done."""
        started = time.monotonic()
        cmd = COMMANDS.get(name)
        result, message = "failed", None
        note: dict[str, Any] = {}
        try:
            if cmd is None:
                raise CommandError("unknown", f"there is no command '{name}'")
            if why := self.why_off(cmd, caller):
                raise CommandError("off", why)
            try:
                inputs = cmd.inputs.model_validate(args or {})
            except ValidationError as exc:
                raise CommandError("bad_value", "; ".join(f"{'.'.join(map(str, e['loc'])) or 'input'}: {e['msg']}" for e in exc.errors())) from None
            try:
                data = self._operate(cmd, inputs, caller, stop, note) if cmd.kind == "O" else cmd.fn(self, inputs)
            except CommandError:
                raise
            except Exception as exc:
                log.exception("command %s failed", name)
                raise CommandError("failed", f"it could not be done ({type(exc).__name__})") from None
            result = "done"
            return data
        except CommandError as exc:
            result, message = exc.code, exc.message
            raise
        finally:
            shown = {str(k)[:40]: str(v)[:200] for k, v in list(args.items())[:12]} if isinstance(args, dict) else {}
            try:
                self.log.add(agent=caller.name, command=name[:60], kind=cmd.kind if cmd else "-", args=shown, result=result, message=message, **note,
                             ms=round((time.monotonic() - started) * 1000))
            except OSError as exc:  # an operating command was refused before, see _operate
                log.error("command log not written: %s", exc)

    def _operate(self, cmd: Command, inputs: Any, caller: Caller, stop: threading.Event | None, note: dict[str, Any]) -> dict[str, Any]:
        try:
            self.log.check()
        except OSError as exc:
            raise CommandError("log_failed", f"not done: the command log cannot be written ({exc.strerror})") from None
        if not self._screen_open():
            raise CommandError("no_screen", "not done: the program window is closed or minimized, so nobody can confirm it")
        question = cmd.fn(self, inputs)
        subject = self.screen.subject(question.action) if self.screen else ""
        card = Card(cmd.name, caller.name, caller.own, question, time.monotonic() + CONFIRM_S, subject)
        with self._lock:
            if self._card is not None:
                raise CommandError("pending", "another question is open on the screen; ask again after it")
            self._card = card
        try:
            self._wait_for_answer(card, stop)
            if card.how:
                note["answered"] = card.how
            if card.answer != "yes":
                raise CommandError(*{
                    "": ("expired", f"not done: nobody answered within {CONFIRM_S:g} s"),
                    "off": ("off", "not done: operating was switched off"),
                    "stopped": ("stopped", "not done: the question was withdrawn"),
                    "changed": ("changed", "not done: the screen has changed since the question was asked. The person has to look at it first"),
                }.get(card.answer, ("declined", "not done: the person at the screen answered いいえ (no)")))
            if not card.finished.wait(WORK_S):
                raise CommandError("no_answer", "the person agreed, but the screen has not said how it ended. Look at the screen")
        finally:
            with self._lock:
                self._card = None
        done = card.result or {}
        if not done.get("ok"):
            raise CommandError("failed", f"not done: {done.get('message') or 'the program could not do it'}")
        return {"done": True, "message": done.get("message") or None,
                "an_outline_waits_for_マスクを確定": bool(self.screen and self.screen.outline_waits_for_a_person)}

    def _wait_for_answer(self, card: Card, stop: threading.Event | None) -> None:
        while not card.answered.wait(0.1):
            if stop is not None and stop.is_set():
                self._answer(card, "stopped")
            elif time.monotonic() >= card.deadline:
                self._answer(card, "")

    def _answer(self, card: Card, answer: str, how: str = "") -> bool:
        """The first answer counts."""
        with self._lock:
            if card.answered.is_set():
                return False
            card.answer, card.how = answer, how
            card.answered.set()
            return True

    def _withdraw(self, answer: str, which: Callable[[Card], bool]) -> None:
        card = self._card
        if card is not None and which(card):
            self._answer(card, answer)

    # -- the question on the page --
    def card(self) -> dict[str, Any] | None:
        card = self._card
        return card.to_json() if card and not card.answered.is_set() else None

    def answer(self, card_id: str, yes: bool, how: str = "pressed") -> bool:
        """はい / いいえ. False: the question is no longer open, and the page must do nothing."""
        card = self._card
        if card is None or card.id != card_id or time.monotonic() >= card.deadline:
            return False
        return self._answer(card, "yes" if yes else "no", how)

    def finish(self, card_id: str, ok: bool, message: str) -> None:
        """The page did it, or could not."""
        card = self._card
        if card is not None and card.id == card_id and card.answer == "yes":
            card.result = {"ok": ok, "message": message}
            card.finished.set()


def sam_bytes() -> int:
    """Graphics memory this program holds for SAM."""
    import torch

    try:
        return torch.cuda.memory_reserved() if torch.cuda.is_initialized() else 0
    except Exception:
        return 0
