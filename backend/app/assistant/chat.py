"""Conversations with the local AI: what it is given, the look-ups it asks for, and what may be shown. After HKAI_AIKENSA.

The manual stands in its instructions, so it stays in its memory and a question is read in a moment. The state of the
screen comes with each question; lists and the state of the PC have to be looked up. Every sentence goes through the
number check (:mod:`.numbers`) before anybody sees it.

When it may operate, it proposes a command; the program checks that the person asked for it (:func:`why_not`), shows the
はい / いいえ question and tells on the screen what became of it.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
import json
import logging
import re
import threading
import time
from typing import Any
import unicodedata

from app.assistant import texts
from app.assistant.core import COMMANDS, CommandError, fold
from app.assistant.llama import Answer, LlamaServer, Stopped
from app.assistant.numbers import Known, Sentences

log = logging.getLogger(__name__)

LANGUAGES = ("ja", "en")
MAX_QUESTION = 1000
MAX_CONVERSATIONS = 20
MAX_LOOKUP_CHARS = 5000
ANSWER_TOKENS = 600
LOOKUP_RESERVE = 2500  # word-pieces kept free for the answers of commands
ROUNDS, ROUNDS_OPERATE = 3, 5  # times it may ask for a command; then it has to answer

Emit = Callable[[dict[str, Any]], None]
Run = Callable[[str, dict[str, Any]], dict[str, Any]]  # runs one command; raises CommandError

# -- the commands as a small model reads them ----------------------------------------------------------
_ORDER = "Only when the person tells you to do it now, never for a question. "
LOOKUPS = {
    "get_status": "Is everything in order now: camera, SAM model, graphics card, Google Drive, version.",
    "get_inspection": "The inspection open on the screen: its samples with position, angle and whether they are shown.",
    "search_projects": "Saved inspections (projects) on this PC, newest first. text = part number or name, empty = all.",
    "get_project": "One saved inspection: its samples, whether it has a result PDF.",
    "search_drawings": "Which drawings can be opened, whether a drawing exists. text = part number or name, empty = all.",
    "get_gpu_memory": "Memory of the graphics card: total, used, free, used by the assistant.",
    "get_settings": "The present settings: where drawings come from, where results go, SAM model, automatic outline.",
}
OPERATIONS = {
    "take_picture": _ORDER + "Capture a picture (撮影して).",
    "accept_outline": _ORDER + "Accept the outline that waits on the screen (確定して, この輪郭でいい).",
    "open_drawing": _ORDER + "Open a drawing and start a new inspection (〜の図面を開いて). drawing = the number the person said.",
    "open_project": _ORDER + "Open a saved inspection (〜の検査を開いて). project = the name or id the person said.",
    "save_project": _ORDER + "Save the open inspection (保存して).",
}
SHOW_BUTTON = "show_button"
BUTTONS = ("settings", "daily_check", "drawings", "projects")


def definitions(operate: bool) -> list[dict[str, Any]]:
    out = [_tool(name, text, COMMANDS[name].schema()) for name, text in (LOOKUPS | (OPERATIONS if operate else {})).items()]
    page = {"type": "string", "enum": list(BUTTONS)}
    return [*out, _tool(SHOW_BUTTON, "Show a button that opens a page: settings (also camera and calibration), the daily check, "
                        "the list of drawings, or the saved inspections. When the person wants to open one.",
                        {"type": "object", "properties": {"page": page}, "required": ["page"]})]


def _tool(name: str, description: str, schema: dict[str, Any]) -> dict[str, Any]:
    return {"type": "function", "function": {"name": name, "description": description, "parameters": _small(schema)}}


def _small(value: Any) -> Any:
    """A schema without the parts that tell the model nothing (it reads every word of it)."""
    if isinstance(value, list):
        return [_small(item) for item in value]
    if not isinstance(value, dict):
        return value
    return {key: ({name: _small(part) for name, part in item.items()} if key == "properties" else _small(item))
            for key, item in value.items()
            if key not in ("title", "default", "additionalProperties", "pattern", "maxLength", "minLength", "maximum", "minimum")}


# -- orders ----------------------------------------------------------------------------------------------
# asking how, why or what is never an order: the model sometimes wants to act on such a question
_QUESTION = re.compile(
    r"やり方|方法|仕方|手順|どうやって|どうやる|どうすれば|どうしたら|どうすると|なぜ|なんで|どうして|とは|意味|何ですか|って何|どこ|いつ(?!も)|どうなる"
    r"|ても?(?:いい|良い|よい|大丈夫)|\bhow\b|\bwhy\b|\bwhat (?:is|are|does|do|happens)\b|\bwhere\b|\bwhen (?:do|should|must)\b"
    r"|\bmay i\b|\bcan i\b|\bshould i\b", re.I)
_PLAIN_ORDER = re.compile(
    r"(?:撮影|撮|写真|画像|図面|検査|プロジェクト|保存|セーブ|開|確定|マスク|輪郭).*?(?:[いしっ]?[てで]|お願い(?:します)?)(?:ください|下さい|ちょうだい|ね|よ)?[。.!！\s]*$"
    r"|^\W*(?:please |ok(?:ay)?,? )?(?:capture|take|open|load|save|start|accept|confirm)\b[^?]*$", re.I | re.S)
# asked for in the form of an order, but looking it up is all there is to do
_LOOK = re.compile(r"(?:探|さが|捜)して|調べて|しらべて|教えて|おしえて|見せて|みせて|確認して|確かめて", re.I)
# "it was done", as an answer to an order
_CLAIM = re.compile(r"(?:しました|ました|完了です|完了なのだ|(?<!なかっ)[ただ]のだ)|\b(?:has|have|was|were|is now|i've|i)\b.{0,30}\b(?:opened|saved|captured|taken|done|started|accepted|confirmed)\b", re.I | re.S)
# The person has to speak of the step itself: 「確定して」 without an outline is no reason to capture. An outline is accepted
# only by somebody who looked at it, so she never proposes that by herself.
_CAPTURE = re.compile(r"撮|写真|画像|測|検査を?(?:始|開始|スタート)|\b(?:capture|picture|photo|shot|take|start)\b", re.I)
_ACCEPT = re.compile(r"確定|決定|マスク|輪郭.{0,12}(?:いい|良い|よい|OK|オーケー|使)|\b(?:accept|confirm)\b|\boutline\b.{0,20}\b(?:fine|good|ok(?:ay)?|right)\b", re.I)
_NAMED = {"open_drawing": "drawing", "open_project": "project"}


def wide(text: str) -> str:
    return unicodedata.normalize("NFKC", text)


def is_order(question: str) -> bool:
    q = wide(question).strip()
    return not _QUESTION.search(q) and not _LOOK.search(q) and bool(_PLAIN_ORDER.search(q))


def why_not(name: str, args: dict[str, Any], question: str, said: str) -> str | None:
    """What speaks against proposing this operation: the model is told, and no question is shown. Nothing may be opened
    that the person did not name (``said``: everything the person wrote in this conversation)."""
    if _QUESTION.search(wide(question)):
        return "the person asked a question and gave no order. Answer the question in words"
    if name == "take_picture" and not _CAPTURE.search(wide(question)):
        return "the person has not said to capture a picture. Tell them what is missing"
    if name == "accept_outline" and not _ACCEPT.search(wide(question)):
        return "the person has not said to accept the outline. Ask them to compare it with the part first"
    if key := _NAMED.get(name):
        what, words = fold(str(args.get(key) or "")), fold(said)
        if not what or not any(what[i:i + 3] in words for i in range(max(1, len(what) - 2))):
            return "the person has not said which one. Ask for the part number or name"
    return None


# -- what the model must not show ----------------------------------------------------------------------------
# a small model sometimes goes on after its answer by copying what it was given: the answer ends there
ENDS = ("<manual", "<state", "<question")
ANSWER_NOW = "(Answer the question now, in words, from what was looked up and the manual. No more look-ups.)"
DO_IT = "(That was an order and you called no tool: nothing was done. Call the tool now, or ask for what is missing.)"
# a small model can get stuck: the same few words again and again
_STUCK = re.compile(r"(.{1,40}?)\1{7,}$", re.S)
# the offer of help it would put under every answer
_OFFER = re.compile(
    r"^\s*(?!.*(?:担当|責任))(?:また|他に|ほかに)?(?:も)?何か(?:他に|ほかに)?.{0,12}(?:お手伝い|お困り|困ったこと|ご質問|分からないこと|わからないこと)"
    r".{0,12}(?:あれば|あったら|ありましたら).{0,12}(?:おっしゃって|聞いて|お声|お尋ね|お知らせ|教えて).{0,10}[！!。]\s*$"
    r"|^\s*(?:(?:他に|ほかに)?(?:も)?何か(?:他に|ほかに)?.{0,12}(?:お手伝い|お困り|ご質問).{0,24}"
    r"|(?:is there )?any(?:thing| part)\b.{0,70}(?:help|know|like|check)\b.{0,60})[?？。]\s*$", re.I | re.S)
# a look-up the model wrote as text instead of asking for it
_MARKUP = re.compile(r"</?(?:tool_call|tool_response|function|parameter|think)\b[^>\n]*>?", re.I)

# She calls people 皆様 (wish of the owner). The model sometimes slips into おまえ or あなた, whatever it is told. A 君 behind
# a word stays: it belongs to a name.
_YOU = re.compile(
    r"(?:お前|おまえ|オマエ|おめえ|てめえ|貴様|あんた|アンタ|あなた|アナタ|貴方|(?<![ぁ-んァ-ヶー一-龥々])(?:きみ|キミ|君)|みなさん|みなさま|皆さん)"
    r"(?:たち|達|さま|様|さん|がた|方(?![法向])|ら(?!し))?")

# when nothing was done the program says so, not the model
_NOT_DONE = {
    "declined": {"noda": "分かったのだ。実行しないのだ。", "ja": "分かりました。実行しません。", "en": "All right, I will not do it."},
    "expired": {"noda": "返事がなかったから、実行していないのだ。", "ja": "返事がなかったので、実行していません。", "en": "Nobody answered, so nothing was done."},
    "pending": {"noda": "ほかの質問が画面に出ているのだ。それに答えてから、もう一度言ってほしいのだ。",
                "ja": "ほかの質問が画面に出ています。それに答えてから、もう一度言ってください。",
                "en": "Another question is open on the screen. Answer it first, then tell me again."},
    "claimed": {"noda": "ごめんなのだ、まだ実行していないのだ。もう一度はっきり言ってほしいのだ。",
                "ja": "すみません、まだ実行していません。もう一度はっきり言ってください。", "en": "Sorry, nothing was done yet. Please tell me once more."},
    "changed": {"noda": "画面の内容が変わったから、実行していないのだ。画面を見てから、もう一度言ってほしいのだ。",
                "ja": "画面の内容が変わったので、実行していません。画面を見てから、もう一度言ってください。",
                "en": "The screen has changed, so nothing was done. Please look at it, then tell me again."},
    "off": {"noda": "実行していないのだ。", "ja": "実行していません。", "en": "It was not done."},
}


def _own_words(code: str, language: str, style: str) -> str:
    words = _NOT_DONE.get(code, _NOT_DONE["off"])
    return words["noda" if (language, style) == ("ja", "noda") else language]


_OVER = ("declined", "expired", "stopped", "off", "pending", "no_screen", "changed")
_WEEKDAYS = {"ja": ("月曜日", "火曜日", "水曜日", "木曜日", "金曜日", "土曜日", "日曜日"),
             "en": ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")}


@dataclass
class Conversation:
    manner: tuple[str, str]  # language and way of talking
    # one list of messages per question: the last one with its look-ups, the older ones only question and answer
    turns: list[list[dict[str, Any]]] = field(default_factory=list)
    questions: list[str] = field(default_factory=list)
    known: list[str] = field(default_factory=list)  # what was given so far, per turn (for the number check)
    tokens: int = 0  # of the last prompt and answer
    used: float = field(default_factory=time.monotonic)

    def shorten(self) -> None:
        """Keep only question and answer of the last turn."""
        if self.turns:
            old = self.turns[-1]
            self.turns[-1] = [{"role": "user", "content": self.questions[-1]}, old[-1]]
            self.tokens -= _word_pieces([old]) - _word_pieces(self.turns[-1:])

    def forget(self, count: int) -> None:
        self.tokens -= _word_pieces(self.turns[:count])
        del self.turns[:count], self.known[:count], self.questions[:count]


def _word_pieces(turns: list[list[dict[str, Any]]]) -> int:
    """At least so many (the true number is higher: it never counts on room that is not there)."""
    return sum(len(str(message["content"])) for turn in turns for message in turn) // 3


class Chat:
    def __init__(self, screen: Callable[[], dict[str, Any] | None]) -> None:
        self._screen = screen
        self._talks: dict[str, Conversation] = {}

    def state(self, language: str) -> dict[str, Any]:
        """What the person sees now."""
        now, screen = datetime.now(), self._screen() or {}
        samples = screen.get("samples") or []
        return {
            "now": f"{now:%Y-%m-%d %H:%M} ({_WEEKDAYS[language][now.weekday()]})",
            "open_drawing": screen.get("drawing") or "none",
            "samples_in_this_inspection": len(samples),
            "a_picture_is_captured": bool(screen.get("captured")),
            "an_outline_waits_for_マスクを確定": bool(screen.get("outline_waits_for_a_person")),
            "unsaved_changes": bool(screen.get("unsaved_changes")),
            "message_at_the_bottom": screen.get("message") or None,
        }

    def _talk(self, key: str, manner: tuple[str, str]) -> Conversation:
        talk = self._talks.get(key)
        if talk is None or talk.manner != manner:  # other instructions: starts again, or it copies its old answers
            talk = self._talks[key] = Conversation(manner)
        talk.used = time.monotonic()
        while len(self._talks) > MAX_CONVERSATIONS:
            del self._talks[min(self._talks, key=lambda k: self._talks[k].used)]
        return talk

    def forget(self, key: str) -> None:
        self._talks.pop(key, None)

    def read_instructions(self, server: LlamaServer, language: str, operate: bool, style: str, stop: threading.Event) -> None:
        """Read the manual once, so the first question is as quick as the others."""
        body = [{"role": "system", "content": texts.prompt(language, operate, style).system}, {"role": "user", "content": "."}]
        for _ in server.ask(body, Answer(), stop, definitions(operate), max_tokens=1):
            pass

    def ask(self, server: LlamaServer, key: str, question: str, language: str, operate: bool, style: str, run: Run, emit: Emit,
            stop: threading.Event) -> dict[str, Any]:
        """Answers one question; everything to show goes through ``emit``."""
        started = time.monotonic()
        prompt, talk, tools = texts.prompt(language, operate, style), self._talk(key, (language, style)), definitions(operate)
        rounds = ROUNDS_OPERATE if operate else ROUNDS
        ops = _Operations(question, "\n".join([*talk.questions, question]), run, emit) if operate else None
        state = json.dumps(self.state(language), ensure_ascii=False)
        turn = [{"role": "user", "content": f"<state>{state}</state>\n<question>{question}</question>\n{prompt.reminder}"}]
        given = f"{state}\n{question}"
        self._make_room(talk, server.context, len(turn[0]["content"]))
        known = Known(texts.manual(language))
        for text in (*talk.known, given):
            known.add(text)
        show = _Shown(known, emit, started)
        order = ops is not None and is_order(question)
        looked, asked, out = 0, set(), Answer()
        try:
            count, last, told = 0, False, False
            while True:
                if last := last or count >= rounds:  # or nothing came out: now it has to say something
                    show.clear()
                    turn.append({"role": "user", "content": ANSWER_NOW})
                emit({"type": "state", "state": "reading"})
                out = Answer()
                # an order: what it says is shown only when it is known whether a tool was called
                show.hold = order and ops is not None and not ops.called
                messages = [{"role": "system", "content": prompt.system}, *(m for old in talk.turns for m in old), *turn]
                for piece in server.ask(messages, out, stop, tools, max_tokens=ANSWER_TOKENS, may_call=not last, ends=ENDS):
                    if not show.feed(piece):
                        log.info("answer ended: it repeats itself")
                        break
                show.flush()
                idle = ops is not None and not (out.calls or ops.called)
                if idle and not (last or told) and (order or show.text()[-1:] in (":", "：")):
                    told = True
                    turn += [_said(show.text()), {"role": "user", "content": DO_IT}]
                    show.clear()
                    continue
                if idle and order and _CLAIM.search(show.text()):
                    log.info("answer held back: it says that something was done")
                    show.say(_own_words("claimed", language, style))
                show.release()
                if last or (not out.calls and show.text()):
                    break
                if not out.calls:
                    last = True
                    continue
                count += 1
                show.clear()  # "let me look that up": the answer comes after it
                turn.append(_calls(out.text, out.calls))
                for call in out.calls:
                    if ops is not None and call["name"] in OPERATIONS:
                        text = ops.do(call)
                    elif (call["name"], call["arguments"]) in asked:
                        text = "error: this was looked up already, the result stands above. Answer the question now"
                    else:
                        asked.add((call["name"], call["arguments"]))
                        text = _look_up(call, run, emit)
                    looked += 1
                    known.add(text)
                    given += "\n" + text
                    turn.append({"role": "tool", "tool_call_id": call["id"], "content": text})
                if stop.is_set():
                    raise Stopped("stopped")
                if ops is not None and ops.over:  # いいえ: nothing more to say, and no second attempt
                    show.say(_own_words(ops.over, language, style))
                    break
        finally:
            shown = show.text()
            if shown:  # also a stopped answer stays part of the conversation
                turn.append(_said(shown))
                talk.tokens = out.prompt_tokens + out.answer_tokens
                talk.shorten()
                talk.turns.append(turn)
                talk.known.append(given)
                talk.questions.append(question)
        ms = round((time.monotonic() - started) * 1000)
        log.info("answer (%s): first words %s ms, all %d ms, %d look-up(s), read %d + wrote %d word-pieces, %d sentence(s) held back",
                 language, show.first_ms, ms, looked, out.read_tokens, out.answer_tokens, show.held_back)
        return {"empty": not shown, "held_back": show.held_back, "first_ms": show.first_ms, "ms": ms}

    @staticmethod
    def _make_room(talk: Conversation, context: int, chars: int) -> None:
        """Before the reading memory is full: first drop what was looked up for the last question, then forget the older
        half of the questions. The last question and its answer always stay: the next one may continue them."""
        need = chars + ANSWER_TOKENS + LOOKUP_RESERVE
        if talk.tokens + need > context:
            talk.shorten()
        if talk.tokens + need > context and (count := len(talk.turns) // 2):
            talk.forget(count)


def _said(text: str) -> dict[str, Any]:
    return {"role": "assistant", "content": text}


def _calls(text: str, calls: list[dict[str, Any]]) -> dict[str, Any]:
    return {"role": "assistant", "content": text, "tool_calls": [
        {"id": c["id"], "type": "function", "function": {"name": c["name"], "arguments": c["arguments"] or "{}"}} for c in calls]}


def _inputs(call: dict[str, Any]) -> dict[str, Any]:
    args = json.loads(call["arguments"] or "{}")
    if not isinstance(args, dict):
        raise ValueError("not an object")
    return {key: value for key, value in args.items() if value is not None}


def _to_text(data: Any) -> str:
    """The answer of a command as the model reads it, without empty values."""
    def brief(value: Any) -> Any:
        if isinstance(value, dict):
            return {key: brief(item) for key, item in value.items() if item is not None}
        return [brief(item) for item in value] if isinstance(value, list) else value

    text = json.dumps(brief(data), ensure_ascii=False, separators=(",", ":"))
    return text if len(text) <= MAX_LOOKUP_CHARS else text[:MAX_LOOKUP_CHARS] + " … (cut: ask for less)"


def _look_up(call: dict[str, Any], run: Run, emit: Emit) -> str:
    """Run one command the model asked for; also an error is an answer it can explain."""
    name = call["name"]
    try:
        args = _inputs(call)
    except ValueError as exc:
        return f"error: the inputs are not valid JSON ({exc})"
    if name == SHOW_BUTTON:
        if args.get("page") not in BUTTONS:
            return f"error: pages are {', '.join(BUTTONS)}"
        emit({"type": "button", "page": args["page"]})
        return "the person sees a button for this page now, it is not open yet. Answer the question in words"
    if name not in LOOKUPS:
        return f"error: there is no tool '{name}'"
    emit({"type": "state", "state": "looking"})
    try:
        data = run(name, args)
    except CommandError as exc:
        return f"error ({exc.code}): {exc.message}" + (f" {_to_text(exc.data)}" if exc.data else "")
    emit({"type": "looked_up", "command": name})
    return _to_text(data)


class _Operations:
    """The operations of one question. After a いいえ, or when nobody answered, no other one is proposed."""

    def __init__(self, question: str, said: str, run: Run, emit: Emit) -> None:
        self.question, self.said, self.run, self.emit = question, said, run, emit
        self.over = ""  # why nothing more is proposed
        self.called = False  # any operation asked for, also a refused one
        self.done: set[str] = set()

    def do(self, call: dict[str, Any]) -> str:
        name, self.called = call["name"], True
        try:
            args = _inputs(call)
        except ValueError as exc:
            return f"error: the inputs are not valid JSON ({exc})"
        if self.over:
            return "NOT DONE: the person did not agree to the operation before. Do not propose another one"
        if name in self.done:
            return "NOT DONE: this was already done once for this order. Say what came out"
        if why := why_not(name, args, self.question, self.said):
            log.info("operation %s not proposed: %s", name, why)
            return f"NOT DONE: {why}"
        self.emit({"type": "state", "state": "asking"})
        try:
            data = self.run(name, args)
        except CommandError as exc:
            if exc.code in _OVER:
                self.over = exc.code
            if exc.code not in ("several", "not_found", "bad_value"):  # those are only a question back to the person
                self.emit({"type": "operated", "command": name, "result": exc.code})
            return f"NOT DONE ({exc.code}): {exc.message}" + (f" {_to_text(exc.data)}" if exc.data else "")
        self.done.add(name)
        self.emit({"type": "operated", "command": name, "result": "done"})
        return f"DONE, the person agreed: {_to_text(data)}"


class _Shown:
    """Passes on whole sentences whose numbers are known; drops the others and repeated ones."""

    def __init__(self, known: Known, emit: Emit, started: float) -> None:
        self.known, self.emit, self.started = known, emit, started
        self.cut = Sentences()
        self.markup = False  # inside a look-up written as text: its inputs are no answer
        self.parts: list[str] = []
        self.repeated = 0
        self.hold = False  # keep the sentences until release()
        self.held_back = 0
        self.first_ms: int | None = None

    def feed(self, piece: str) -> bool:
        """False: it is stuck, nothing more is worth waiting for."""
        for sentence in self.cut.feed(piece):
            self._sentence(sentence)
        if self.repeated >= 3:
            return False
        if (stuck := _STUCK.search(self.cut.rest[-400:])) and stuck.group(1).strip():
            self.cut.rest = ""
            return False
        return True

    def flush(self) -> None:
        self._sentence(self.cut.flush())

    def _sentence(self, s: str) -> None:
        s = re.sub(r"\*\*|`|^#+ |^\s*(?:NOT )?DONE\b[.:,!]*\s*", "", s, flags=re.M)
        s = _YOU.sub("皆様", s)
        if self.markup or _MARKUP.search(s):
            if tag := re.search(r"<(/?)(?:tool_call|tool_response|function|think)\b", s):
                self.markup = not tag.group(1) and not re.search(r"</(?:tool_call|tool_response|think)", s)
            self.held_back += 1
            return
        if _OFFER.match(s):
            return
        if not self.parts:
            s = s.lstrip()
        if not s.strip():
            if self.parts and s:
                self._show(s)
            return
        if bad := self.known.unknown(s):
            log.info("sentence held back: not in the data: %s", ", ".join(bad))
            self.held_back += 1
            return
        if sum(p.strip() == s.strip() for p in self.parts) >= (1 if len(s) > 15 else 2):
            self.repeated += 1
            return
        self._show(s)

    def _show(self, s: str) -> None:
        if self.first_ms is None:
            self.first_ms = round((time.monotonic() - self.started) * 1000)
        self.parts.append(s)
        if not self.hold:
            self.emit({"type": "text", "text": s})

    def release(self) -> None:
        if self.hold:
            self.hold = False
            for s in self.parts:
                self.emit({"type": "text", "text": s})

    def say(self, text: str) -> None:
        """A sentence of the program itself."""
        self.clear()
        self._show(text)

    def clear(self) -> None:
        self.held_back, self.markup = 0, False
        if self.parts:
            self.parts.clear()
            self.first_ms = None
            if not self.hold:
                self.emit({"type": "clear"})

    def text(self) -> str:
        return "".join(self.parts).strip()
