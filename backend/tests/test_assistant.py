"""AI-chan: commands, the question on the screen, the local AI (a stand-in program), graphics memory, MCP, download."""
from __future__ import annotations

from dataclasses import replace
import hashlib
import io
import json
from pathlib import Path
import re
import socket
import sys
import threading
import time
import zipfile

import anyio
from fastapi.testclient import TestClient
import httpx
import pytest
import torch
import uvicorn

from app import config
import app.state
from app.assistant import catalog, download, local_ai, service, texts
from app.assistant.chat import is_order, why_not
from app.assistant.core import COMMANDS, Caller, CommandError
from app.assistant.gpu import GB, GpuMemory
from app.assistant.llama import LlamaServer
from app.assistant.numbers import Known
from app.main import app as application
from app.services.sam_service import SamService
from app.services.settings_service import ASSISTANT_STYLES

AGENT = Caller("agent", frozenset({"R", "O"}))


class Card:
    """A graphics card of 8 GB, as in the factory."""

    def __init__(self, used: float = 1.5, driver=(581, 57)) -> None:
        self.used, self._driver = used, driver

    def memory(self):
        return GpuMemory(8 * GB, int((8 - self.used) * GB))

    def name(self):
        return "NVIDIA GeForce RTX 4060"

    def driver(self):
        return self._driver


class StandIn(LlamaServer):
    def command(self):
        # Not sys.executable: in a venv that only starts another process, which would not be frozen or ended.
        return [getattr(sys, "_base_executable", sys.executable), str(Path(__file__).with_name("fake_llama.py")), str(self.port), str(config.LOG_DIR / "asked.jsonl")]


@pytest.fixture
def client():
    client = TestClient(application)
    client.headers["X-Operator-Token"] = client.post("/api/session/claim", json={"client_id": "test"}).json()["token"]
    return client


@pytest.fixture
def pc(tmp_path, monkeypatch, isolated_assistant):
    """A PC with a graphics card and the files of the AI model."""
    monkeypatch.setattr(config, "MODELS_DIR", tmp_path / "models")
    isolated_assistant.gpu = Card()
    isolated_assistant.local.server_class = StandIn
    build = catalog.BUILDS[0]
    for path in (build.exe, catalog.model_file()):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"x")
    return isolated_assistant


def switch(client, **values):
    answer = client.post("/api/settings", json=values)
    assert answer.status_code == 200, answer.text
    return answer.json()


def until(what, seconds=15.0):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if value := what():
            return value
        time.sleep(0.02)
    raise AssertionError("it did not happen in time")


def screen(client, **values):
    return client.post("/api/assistant/screen", json={"language": "ja", "drawing": "TP1", "samples": [{"id": "S1", "x": 12.5}], **values}).json()


@pytest.fixture
def ready(pc, client):
    screen(client)
    switch(client, assistant_enabled=True)
    until(lambda: pc.local.state == "ready")
    return pc


def ask(client, question, language="ja", conversation="c1"):
    answer = client.post("/api/assistant/ask", json={"conversation": conversation, "question": question, "language": language})
    assert answer.status_code == 200, answer.text
    return [json.loads(line) for line in answer.text.splitlines() if line]


def shown(events):
    text = ""
    for event in events:
        text = text + event["text"] if event["type"] == "text" else "" if event["type"] == "clear" else text
    return text


def asked():
    return [json.loads(line) for line in (config.LOG_DIR / "asked.jsonl").read_text(encoding="utf-8").splitlines()]


def logged():
    return [json.loads(line) for path in (config.LOG_DIR / "assistant").glob("*.jsonl") for line in path.read_text(encoding="utf-8").splitlines()]


class Person(threading.Thread):
    """The page with somebody in front of it: answers every question, and says how it ended."""

    def __init__(self, client, *answers, ok=True, message=""):
        super().__init__(daemon=True)
        self.client, self.answers, self.ok, self.message, self.seen = client, list(answers), ok, message, []
        self.start()

    def run(self):
        while self.answers:
            card = client_card(self.client)
            if card is None or card["id"] in [c["id"] for c in self.seen]:
                time.sleep(0.02)
                continue
            self.seen.append(card)
            yes = self.answers.pop(0)
            assert self.client.post(f"/api/assistant/cards/{card['id']}/answer", json={"yes": yes}).json() == {"accepted": True}
            if yes:
                self.client.post(f"/api/assistant/cards/{card['id']}/finish", json={"ok": self.ok, "message": self.message})


def client_card(client):
    return client.get("/api/assistant/status").json()["card"]


# -- off, and the graphics card -----------------------------------------------------------------------
def test_everything_is_off_until_somebody_switches_it_on(client, isolated_assistant):
    status = client.get("/api/assistant/status").json()
    assert (status["enabled"], status["operate"], status["state"], status["graphics"]) == (False, False, "off", None)
    assert client.get("/api/settings").json()["settings"]["mcp_enabled"] is False
    assert client.post("/mcp", json={}).status_code == 404
    assert client.post("/api/assistant/ask", json={"conversation": "c", "question": "?"}).json() == {"detail": "off"}
    with pytest.raises(CommandError) as refused:
        isolated_assistant.run("get_status", {}, AGENT)
    assert refused.value.code == "off"


def test_only_the_window_may_use_it(isolated_assistant):
    stranger = TestClient(application)
    for path, body in [("ask", {"conversation": "c", "question": "?"}), ("screen", {}), ("cards/x/answer", {"yes": True}), ("cards/x/finish", {"ok": True}),
                       ("download", {}), ("download/cancel", {}), ("retry", {}), ("stop", {}), ("forget", {"conversation": "c"})]:
        assert stranger.post(f"/api/assistant/{path}", json=body).status_code == 423, path


def test_shows_the_memory_of_the_graphics_card(client, isolated_assistant):
    isolated_assistant.gpu = Card(used=5)
    graphics = client.get("/api/assistant/status").json()["graphics"]
    assert (graphics["name"], graphics["total_gb"], graphics["used_gb"], graphics["free_gb"]) == ("NVIDIA GeForce RTX 4060", 8.0, 5.0, 3.0)
    assert graphics["assistant_gb"] is None


@pytest.mark.parametrize(("card", "problem"), [(Card(driver=None), "no_gpu"), (Card(driver=(546, 1)), "old_driver")])
def test_says_why_a_pc_cannot_run_it(client, pc, card, problem):
    pc.gpu = card
    assert client.get("/api/assistant/setup").json()["problem"] == problem
    assert client.post("/api/assistant/download").json() == {"detail": problem}
    switch(client, assistant_enabled=True)
    assert until(lambda: pc.local.error) == problem


def test_takes_the_reading_memory_that_fits_beside_windows_and_sam(pc, monkeypatch):
    assert pc.local._context() == 16384
    pc.gpu = Card(used=8 - catalog.need_gb(8192) - catalog.SPARE_GB - 0.01)
    assert pc.local._context() == 8192
    pc.gpu = Card(used=5)
    with pytest.raises(local_ai.Refused, match="memory"):
        pc.local._context()
    monkeypatch.setattr(app.state.sam_service, "gpu_status", lambda: {"active_device": "cuda"})
    pc.gpu = Card(used=0.8)  # the factory PC at rest
    assert pc.local._context() == 16384  # 8 GB is enough for both
    pc.gpu = Card(used=1.5)
    assert pc.local._context() == 8192
    pc.gpu = Card(used=3)
    with pytest.raises(local_ai.Refused, match="memory"):
        pc.local._context()


def test_the_real_reader_never_raises():
    from app.assistant.gpu import Gpu

    gpu = Gpu()
    memory = gpu.memory()
    assert memory is None or 0 < memory.free <= memory.total
    assert (gpu.driver() is None) == (gpu.name() is None)


# -- the local AI ------------------------------------------------------------------------------------------
def test_starts_answers_and_leaves_no_process_behind(client, ready):
    process = ready.local._server.p
    assert shown(ask(client, "こんにちは")) == "わかりました。"
    assert asked()[0]["messages"][0]["content"].startswith("あなたは")
    assert "TP1" in asked()[-1]["messages"][-1]["content"]
    switch(client, assistant_enabled=False)
    assert process.poll() is not None and ready.local.state == "off"
    assert client.post("/api/assistant/ask", json={"conversation": "c", "question": "?"}).status_code == 409


def test_looks_things_up_and_keeps_the_conversation(client, ready, monkeypatch):
    monkeypatch.setattr("app.assistant.commands._projects", lambda text: [{"id": "p1", "name": f"{text}YA", "saved_at": "2026-12-01 10:00", "sample_count": 1}] * 3)
    events = ask(client, "828387 の検査をさがして")
    assert {"type": "looked_up", "command": "search_projects"} in events
    assert shown(events) == "3 件あります。" and events[-1]["type"] == "done"
    ask(client, "ありがとう")
    assert [m["role"] for m in asked()[-1]["messages"]] == ["system", "user", "assistant", "tool", "assistant", "user"]
    ask(client, "こんにちは")
    messages = asked()[-1]["messages"]
    assert [m["role"] for m in messages] == ["system", "user", "assistant", "user", "assistant", "user"]
    assert messages[1]["content"] == "828387 の検査をさがして"  # without what was looked up
    client.post("/api/assistant/forget", json={"conversation": "c1"})
    ask(client, "こんにちは")
    assert len(asked()[-1]["messages"]) == 2


def test_an_invented_number_is_never_shown(client, ready):
    events = ask(client, "うそ")
    assert shown(events) == "一覧を見てください。" and events[-1]["held_back"] == 1
    known = Known(texts.manual("ja"))
    assert not known.unknown("ボードを8枚以上撮ります。") and known.unknown("9173 件です。") == ["9173"]


def test_stops_when_it_repeats_itself_or_is_told_to(client, ready):
    assert len(shown(ask(client, "こわれて"))) < 400
    threading.Timer(0.5, lambda: client.post("/api/assistant/stop")).start()
    started = time.monotonic()
    events = ask(client, "ながく")
    assert events[-1]["type"] == "stopped" and time.monotonic() - started < 5
    assert shown(ask(client, "こんにちは")) == "わかりました。"


def test_answers_one_question_at_a_time(client, ready):
    events, stop = ready.local.ask("c1", "ながく", "ja")
    assert client.post("/api/assistant/ask", json={"conversation": "c2", "question": "?"}).json() == {"detail": "busy"}
    stop.set()
    until(lambda: not ready.local._asking.locked())


def test_a_button_opens_a_page_but_only_a_known_one(client, ready):
    assert {"type": "button", "page": "settings"} in ask(client, "画面をひらく")


def test_when_the_program_ends_by_itself_it_says_so(client, ready, monkeypatch):
    ready.local._server.p.kill()
    assert until(lambda: ready.local.error) == "failed"
    client.post("/api/assistant/retry")
    until(lambda: ready.local.state == "ready")


def test_sam_comes_first_on_the_graphics_card(client, ready, monkeypatch):
    calls = []
    monkeypatch.setattr("app.assistant.winproc.freeze", lambda p: calls.append("freeze"))
    monkeypatch.setattr("app.assistant.winproc.thaw", lambda p: calls.append("thaw"))
    sam = SamService(device="cpu")
    sam.graphics_turn, sam.make_room = ready.local.step_aside, ready.local.give_way
    assert sam._on_graphics(lambda: "done") == "done" and calls == []  # on the processor nobody has to wait
    sam._device = "cuda"
    assert sam._on_graphics(lambda: sam._on_graphics(lambda: list(calls))) == ["freeze"]
    assert calls == ["freeze", "thaw"]

    tries = []

    def too_large():
        tries.append(1)
        if len(tries) == 1:
            raise torch.cuda.OutOfMemoryError("full")
        return "second try"

    monkeypatch.setattr(torch.cuda, "empty_cache", lambda: None)
    assert sam._on_graphics(too_large) == "second try"
    assert (ready.local.state, ready.local.error) == ("error", "memory")
    tries.clear()
    with pytest.raises(torch.cuda.OutOfMemoryError):  # nothing left to free
        sam._on_graphics(too_large)


@pytest.mark.skipif(sys.platform != "win32", reason="Windows processes")
def test_a_frozen_model_really_stands_still(client, ready):
    with ready.local.step_aside():
        events, _stop = ready.local.ask("c1", "こんにちは", "ja")
        time.sleep(0.6)
        assert [e["type"] for e in list(events.queue)] == ["state"]
    assert until(lambda: [e for e in list(events.queue) if e["type"] == "done"])


# -- operating ---------------------------------------------------------------------------------------------
@pytest.fixture
def operating(client, ready):
    switch(client, assistant_operate=True)
    return ready


def test_it_operates_only_when_allowed(client, ready):
    ask(client, "撮影して")
    names = [tool["function"]["name"] for tool in asked()[-1]["tools"]]
    assert "search_projects" in names and "take_picture" not in names
    with pytest.raises(CommandError):
        ready.run("take_picture", {}, Caller("あい-ちゃん", frozenset({"R", "O"}), own=True))


def test_yes_on_the_screen_does_it(client, operating):
    person = Person(client, True)
    events = ask(client, "撮影して")
    assert {"type": "operated", "command": "take_picture", "result": "done"} in events and shown(events) == "しました。"
    card = person.seen[0]
    assert (card["action"], card["text"]["ja"], card["own"]) == ("capture", "撮影しますか？", True)
    assert [(row["command"], row["result"]) for row in logged()] == [("take_picture", "done")]


def test_no_means_no_and_nothing_more_is_proposed(client, operating):
    person = Person(client, False)
    events = ask(client, "撮影して保存して")
    assert shown(events) == "分かったのだ。実行しないのだ。" and len(person.seen) == 1 and client_card(client) is None
    assert [row["command"] for row in logged()] == ["take_picture"]
    assert logged()[-1]["result"] == "declined"


def test_without_an_answer_nothing_is_done(client, operating, monkeypatch):
    monkeypatch.setattr(service, "CONFIRM_S", 0.3)
    seen = []
    threading.Thread(target=lambda: seen.append(until(lambda: client_card(client))), daemon=True).start()
    assert shown(ask(client, "撮影して")) == "返事がなかったから、実行していないのだ。"
    late = client.post(f"/api/assistant/cards/{seen[0]['id']}/answer", json={"yes": True}).json()
    assert late == {"accepted": False}


OUTLINE = {"captured": True, "outline_waits_for_a_person": True}


def test_an_outline_is_accepted_only_by_a_person_who_sees_it(client, operating):
    owner = Caller("あい-ちゃん", frozenset({"R", "O"}), own=True)
    for values, words in (({}, "no outline waits"), (OUTLINE, "another page is open")):  # nothing there; not to be seen
        screen(client, **values)
        with pytest.raises(CommandError, match=words) as refused:
            operating.run("accept_outline", {}, owner)
        assert refused.value.code == "refused"
    screen(client, **OUTLINE, outline_id="cap-1/2/0")
    person = Person(client, True)
    events = ask(client, "確定して")
    assert {"type": "operated", "command": "accept_outline", "result": "done"} in events
    assert (person.seen[0]["action"], person.seen[0]["args"]) == ("accept_outline", {"outline": "cap-1/2/0"})
    assert "合っていますか" in person.seen[0]["text"]["ja"]


def test_every_step_has_its_own_yes(client, operating):
    screen(client, **OUTLINE, outline_id="cap-1/1/0")
    person = Person(client, True, False)
    events = ask(client, "撮影して確定して")
    assert [card["action"] for card in person.seen] == ["capture", "accept_outline"], "the yes for the picture is none for its outline"
    assert {"type": "operated", "command": "accept_outline", "result": "declined"} in events


def test_a_yes_is_only_for_the_outline_that_was_asked_about(client, operating):
    screen(client, **OUTLINE, outline_id="cap-1/1/0")
    late = []

    def somebody_clicks():
        card = until(lambda: client_card(client))
        screen(client, **OUTLINE, outline_id="cap-1/1/0")
        assert client_card(client), "the same outline: the question stays"
        screen(client, **OUTLINE, outline_id="cap-1/2/0")
        late.append(client.post(f"/api/assistant/cards/{card['id']}/answer", json={"yes": True}).json())

    thread = threading.Thread(target=somebody_clicks, daemon=True)
    thread.start()
    assert shown(ask(client, "確定して")).startswith("画面の内容が変わったから、実行していないのだ。")
    thread.join()
    assert late == [{"accepted": False}] and logged()[-1]["result"] == "changed"


@pytest.mark.parametrize(("words", "command", "action"), [("撮影して", "take_picture", "capture"), ("保存して", "save_project", "save")])
def test_a_late_yes_does_nothing_when_somebody_was_faster(client, operating, words, command, action):
    """She asks whether to capture, somebody presses 撮影, and then comes the はい."""
    screen(client, about={"capture": "p1/1", "save": "p1"})
    late = []

    def somebody_presses_the_button():
        card = until(lambda: client_card(client))
        screen(client, about={"capture": "p1/1", "save": "p1", "open_drawing": "other"})
        assert client_card(client), "something else changed: the question stays"
        screen(client, about={"capture": "p1/2", "save": "p2"})
        late.append(client.post(f"/api/assistant/cards/{card['id']}/answer", json={"yes": True}).json())

    thread = threading.Thread(target=somebody_presses_the_button, daemon=True)
    thread.start()
    events = ask(client, words)
    thread.join()
    assert {"type": "operated", "command": command, "result": "changed"} in events and late == [{"accepted": False}]
    assert "answered" not in logged()[-1]


def test_the_log_tells_how_it_was_answered(client, operating):
    for how in ("pressed", "spoken", "typed"):
        person = threading.Thread(target=lambda: client.post(f"/api/assistant/cards/{until(lambda: client_card(client))['id']}/answer", json={"yes": False, "how": how}), daemon=True)
        person.start()
        ask(client, "撮影して")
        person.join()
        assert (logged()[-1]["result"], logged()[-1]["answered"]) == ("declined", how)


def test_she_never_proposes_to_accept_an_outline_by_herself():
    for words, wanted in (("撮影して", False), ("保存して", False), ("確定して", True), ("この輪郭でいいよ", True), ("マスクを確定", True),
                          ("Accept it", True), ("The outline is fine", True), ("Capture a picture", False), ("確定していい？", False), ("確定って何？", False)):
        assert (why_not("accept_outline", {}, words, words) is None) is wanted, words
    for words, wanted in (("撮影して", True), ("写真を撮ってください", True), ("Take a picture", True), ("確定して", False), ("Accept it", False)):
        assert (why_not("take_picture", {}, words, words) is None) is wanted, words
    assert is_order("確定して") and is_order("Accept the outline") and not is_order("確定のやり方は？")


def test_an_answer_that_only_claims_it_is_held_back(client, operating):
    noda, polite = "ごめんなのだ、まだ実行していないのだ。もう一度はっきり言ってほしいのだ。", "すみません、まだ実行していません。もう一度はっきり言ってください。"
    assert shown(ask(client, "したふりで保存して")) == shown(ask(client, "のだふりで保存して")) == noda
    switch(client, assistant_style="polite")
    assert shown(ask(client, "のだふりで保存して")) == polite


def test_an_announcement_becomes_the_operation(client, operating):
    person = Person(client, True)
    assert shown(ask(client, "保存して")) == "しました。" and person.seen[0]["action"] == "save"


def test_a_question_is_never_an_order(client, operating):
    ask(client, "撮影のやり方は？")
    assert client_card(client) is None and "take_picture" not in [row["command"] for row in logged()]
    assert why_not("open_drawing", {"drawing": "828387"}, "図面を開いて", "図面を開いて")
    assert why_not("open_drawing", {"drawing": "828387YA6A"}, "828387の図面を開いて", "828387の図面を開いて") is None
    for words, order in [("撮影して", True), ("保存してください", True), ("828387の図面を開いて", True), ("撮影のやり方は？", False),
                         ("保存してもいい？", False), ("Save it", True), ("How do I save?", False), ("こんにちは", False),
                         ("検査をさがして", False), ("保存した検査を教えて", False), ("図面を調べてください", False)]:
        assert is_order(words) is order, words


def test_looking_something_up_is_no_order_to_operate(client, operating):
    events = ask(client, "検査をさがして")
    assert shown(events) == "0 件あります。" and not [event for event in events if event["type"] == "operated"]
    assert [entry["command"] for entry in logged()] == ["search_projects"] and client_card(client) is None


def test_an_unnamed_drawing_is_never_opened(client, operating):
    ask(client, "図面を開いて")
    assert logged() == [] and client_card(client) is None


def test_the_page_says_when_it_could_not_do_it(client, operating):
    Person(client, True, ok=False, message="Camera is not connected")
    with pytest.raises(CommandError, match="Camera is not connected") as failed:
        operating.run("take_picture", {}, Caller("あい-ちゃん", frozenset({"R", "O"}), own=True))
    assert failed.value.code == "failed"


def test_no_question_without_a_window_or_a_log(client, pc, monkeypatch):
    switch(client, mcp_enabled=True, mcp_operate=True)
    with pytest.raises(CommandError) as refused:
        pc.run("take_picture", {}, AGENT)
    assert refused.value.code == "no_screen"
    screen(client)
    monkeypatch.setattr(pc.log, "check", lambda: (_ for _ in ()).throw(OSError(13, "denied")))
    with pytest.raises(CommandError) as refused:
        pc.run("take_picture", {}, AGENT)
    assert refused.value.code == "log_failed"


def test_one_question_at_a_time_and_switching_off_withdraws_it(client, pc):
    switch(client, mcp_enabled=True, mcp_operate=True)
    screen(client)
    ended = []

    def first():
        with pytest.raises(CommandError) as refused:
            pc.run("take_picture", {}, AGENT)
        ended.append(refused.value.code)

    thread = threading.Thread(target=first, daemon=True)
    thread.start()
    until(lambda: client_card(client))
    with pytest.raises(CommandError) as refused:
        pc.run("save_project", {}, AGENT)
    assert refused.value.code == "pending"
    switch(client, mcp_operate=False)
    thread.join(5)
    assert ended == ["off"] and client_card(client) is None


# -- commands ------------------------------------------------------------------------------------------------
@pytest.fixture
def agent(client, pc):
    switch(client, mcp_enabled=True)
    return lambda name, **args: pc.run(name, args, AGENT)


def saved(name, project_id):
    folder = app.state.project_service.project_dir(project_id)
    folder.mkdir(parents=True)
    (folder / "project.json").write_text(json.dumps({"project_id": project_id, "project_name": name, "selected_page": 1, "overlay_scale": 1,
                                                     "samples": [{"sample_id": "S1", "transform": {"visible": True, "rotation_deg": 3}}]}), encoding="utf-8")


@pytest.fixture
def projects(tmp_path, monkeypatch):
    monkeypatch.setattr("app.services.project_service.PROJECTS_DIR", tmp_path / "projects")
    (tmp_path / "projects").mkdir()
    saved("828387YA6A", "project_a")
    saved("828387YA7A", "project_b")


def test_finds_saved_inspections_and_never_guesses(client, agent, pc, projects):
    assert agent("search_projects", text="８２８３８７")["found"] == 2
    assert agent("get_project", project="828387ya6a")["samples"] == [{"id": "S1", "page": 1, "shown": True, "rotation_degrees": 3, "mirrored": False}]
    with pytest.raises(CommandError) as several:
        agent("get_project", project="828387")
    assert several.value.code == "several" and len(several.value.data["inspections"]) == 2
    with pytest.raises(CommandError) as missing:
        agent("get_project", project="999")
    assert missing.value.code == "not_found"


def test_opens_exactly_one_drawing(client, pc, agent, tmp_path):
    folder = tmp_path / "drawings"
    folder.mkdir()
    for name in ("TP1.pdf", "TP1-B.pdf"):
        (folder / name).write_bytes(b"%PDF-1.4")
    switch(client, drawings_dir=str(folder), mcp_operate=True)
    assert [d["name"] for d in agent("search_drawings")["drawings"]] == ["TP1", "TP1-B"]
    screen(client)
    person = Person(client, True)
    assert agent("open_drawing", drawing="ＴＰ１")["done"] is True
    assert (person.seen[0]["action"], person.seen[0]["args"]["drawing"]["path"]) == ("open_drawing", "TP1.pdf")


def test_answers_name_no_folder_and_no_account(client, pc, agent, tmp_path):
    switch(client, drawings_dir=str(tmp_path), export_dir=str(tmp_path))
    screen(client)
    for name, command in COMMANDS.items():
        if command.kind == "R" and not command.inputs.model_json_schema().get("required"):
            answer = json.dumps(agent(name), ensure_ascii=False)
            assert not re.search(r"[A-Za-z]:\\\\|Users|@", answer), (name, answer)
    assert agent("get_inspection")["samples"][0]["x"] == 12.5
    assert agent("get_gpu_memory")["total_gb"] == 8.0
    assert "撮影" in agent("get_manual")["manual"]


def test_wrong_inputs_and_unknown_commands_are_refused_and_logged(client, pc, agent):
    for name, args, code in [("search_projects", {"limit": 900}, "bad_value"), ("get_status", {"x": 1}, "bad_value"), ("delete_project", {}, "unknown")]:
        with pytest.raises(CommandError) as refused:
            pc.run(name, args, AGENT)
        assert refused.value.code == code
    assert [row["result"] for row in logged()] == ["bad_value", "bad_value", "unknown"]
    assert not [name for name in COMMANDS if re.search("delete|remove|setting(?!s$)|judge", name)]
    assert [(name, cmd.kind) for name, cmd in COMMANDS.items() if "accept" in name] == [("accept_outline", "O")], "never without a person"


def test_the_texts_are_complete_in_both_languages():
    for language in ("ja", "en"):
        for operate in (False, True):
            for style in ASSISTANT_STYLES:
                prompt = texts.prompt(language, operate, style)
                assert "{" not in prompt.system + prompt.reminder and texts.manual(language) in prompt.system
                assert ("take_picture" in prompt.system) is operate
                assert ("ボク" in prompt.system) is ("のだ" in prompt.reminder) is ((language, style) == ("ja", "noda"))


def test_she_knows_what_this_machine_is_and_what_she_likes():
    for language, facts in {
        "ja": ("AI自動投影機", "広島化成の設計・技術課", "2026年12月25日のクリスマスに稼働", "上に付いているカメラ", "セグメンテーション AI", "影の形", "投影図"),
        "en": ("AI自動投影機", "AI-assisted projection machine", "設計・技術課", "広島化成", "Christmas, 25 December 2026", "camera attached on top", "segmentation AI", "shadow", "projection drawing"),
    }.items():
        about = texts.manual(language).split("\n# ")[0]
        assert not [fact for fact in facts if fact not in about]
        assert "人が画面を見て判断" in about or "decided by a person" in about
        assert not Known(texts.manual(language)).unknown({"ja": "2026年12月25日に稼働を始めたのだ。", "en": "It started on 25 December 2026."}[language])
    for language, likes in {"ja": ("広島風お好み焼き", "画面の中を飛び回ること", "検査のお手伝い"), "en": ("Hiroshima-style okonomiyaki", "flying around the screen", "helping with the inspection")}.items():
        assert not [like for like in likes if like not in texts.prompt(language, False).system]


def test_she_calls_people_minasama_whatever_the_model_says(client, ready):
    for style in ASSISTANT_STYLES:
        switch(client, assistant_style=style)
        assert shown(ask(client, "だれのため？")) == (
            "皆様のためなのだ！皆様と、皆様と、皆様の検査を手伝うのだ。皆様らしい輪郭なのだ。田中君のお名前は変えないのだ。")
        prompt = texts.prompt("ja", False, style)
        assert "「皆様」" in prompt.system and "「皆様」" in prompt.reminder
    ask(client, "こんにちは")
    assert "おまえ" not in json.dumps(asked()[-1]["messages"], ensure_ascii=False), "she does not learn it from her own answers"


def test_she_talks_in_the_chosen_style_and_starts_again_with_another_one(client, ready):
    ask(client, "こんにちは")
    ask(client, "こんにちは")
    assert "ボク" in asked()[-1]["messages"][0]["content"] and len(asked()[-1]["messages"]) == 4
    assert client.get("/api/assistant/status").json()["style"] == "noda"
    switch(client, assistant_style="polite")
    ask(client, "こんにちは")
    messages = asked()[-1]["messages"]
    assert "ボク" not in messages[0]["content"] and "です・ます" in messages[-1]["content"] and len(messages) == 2
    assert client.post("/api/settings", json={"assistant_style": "robot"}).status_code == 400


def test_noda_answers_go_through_the_same_checks():
    from app.assistant.chat import _CLAIM, _OFFER

    assert all(map(_CLAIM.search, ("保存したのだ！", "図面を開いたのだ。", "撮影が完了なのだ。")))
    assert not any(map(_CLAIM.search, ("保存できなかったのだ。", "「保存」を押すのだ。", "まだ保存していないのだ。")))
    assert _OFFER.match("何か困ったことがあれば、いつでも聞いてほしいのだ！")
    assert not _OFFER.match("何か困ったことがあれば、担当者に聞いてほしいのだ。")


# -- MCP ---------------------------------------------------------------------------------------------------------
@pytest.fixture
def mcp_url(client, pc):
    """The real server on a real port, asked by the real client of the MCP package."""
    switch(client, mcp_enabled=True)
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    server = uvicorn.Server(uvicorn.Config(application, port=port, log_level="error", lifespan="off"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    until(lambda: server.started)
    yield f"http://127.0.0.1:{port}/mcp"
    server.should_exit = True
    thread.join(10)


def talk(url, *calls):
    from mcp import Client
    import mcp_types as types

    async def run():
        async with Client(url, client_info=types.Implementation(name="claude-test", version="1")) as mcp:
            names = [tool.name for tool in (await mcp.list_tools()).tools]
            return names, [await mcp.call_tool(name, args) for name, args in calls]

    return anyio.run(run)


def test_agents_get_the_same_commands_over_mcp(client, pc, mcp_url):
    names, (status, refused) = talk(mcp_url, ("get_gpu_memory", {}), ("take_picture", {}))
    assert "get_status" in names and "take_picture" not in names
    assert json.loads(status.content[0].text)["name"] == "NVIDIA GeForce RTX 4060"
    assert refused.is_error and json.loads(refused.content[0].text)["code"] == "off"

    switch(client, mcp_operate=True)
    screen(client)
    person = Person(client, True)
    names, (done,) = talk(mcp_url, ("take_picture", {}))
    assert {"take_picture", "accept_outline"} <= set(names) and not done.is_error
    assert (person.seen[0]["agent"], person.seen[0]["own"]) == ("claude-test", False)
    assert "take_picture" not in talk(f"{mcp_url}?access=read")[0]


def test_mcp_answers_no_web_page_and_no_other_pc(client, pc, mcp_url):
    hello = {"jsonrpc": "2.0", "id": 1, "method": "tools/list"}
    assert httpx.post(mcp_url, json=hello, headers={"Origin": "http://evil.example"}).status_code == 403
    assert httpx.post(mcp_url, json=hello, headers={"Host": "evil.example"}).status_code == 403
    assert httpx.get(mcp_url).status_code == 405
    switch(client, mcp_enabled=False)
    assert httpx.post(mcp_url, json=hello).status_code == 404


def test_the_bridge_for_claude_desktop_passes_everything_on(client, pc, mcp_url):
    from mcp import Client, StdioServerParameters
    from mcp.client.stdio import stdio_client

    script = str(Path(__file__).resolve().parents[1] / "mcp_connect.py")
    bridge = StdioServerParameters(command=sys.executable, args=[script], env={"HKAI_PORT": mcp_url.split(":")[2].split("/")[0]})

    async def run():
        async with Client(stdio_client(bridge)) as mcp:
            names = [tool.name for tool in (await mcp.list_tools()).tools]
            ok = await mcp.call_tool("get_gpu_memory", {})
            pc.settings = lambda: replace(app.state.settings_service.get(), mcp_enabled=False)
            return names, ok, await mcp.call_tool("get_gpu_memory", {})

    names, ok, off = anyio.run(run)
    assert "get_status" in names and "RTX 4060" in ok.content[0].text
    assert off.is_error and "オフ" in off.content[0].text


# -- download ------------------------------------------------------------------------------------------------------
def packed(files):
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return data.getvalue()


@pytest.fixture
def internet(tmp_path, monkeypatch, isolated_assistant):
    """GitHub and Hugging Face with small files; both answer with another address first."""
    monkeypatch.setattr(config, "MODELS_DIR", tmp_path / "models")
    isolated_assistant.gpu, isolated_assistant.local.server_class = Card(), StandIn
    contents = {"program.zip": packed({"build/llama-server.exe": "exe", "../../evil.txt": "x"}), "cuda.zip": packed({"cublas.dll": "dll"}),
                "model.gguf": b"model" * 1000}
    refs = {name: catalog.FileRef(f"https://download.test/{name}", len(data), hashlib.sha256(data).hexdigest()) for name, data in contents.items()}
    monkeypatch.setattr(catalog, "BUILDS", (catalog.Build("cuda13", (580, 0), (refs["program.zip"], refs["cuda.zip"])),))
    monkeypatch.setattr(catalog, "MODEL", refs["model.gguf"])
    asked = []

    def answer(request):
        asked.append(str(request.url))
        name = request.url.path.rsplit("/", 1)[1]
        if request.url.host == "download.test":
            return httpx.Response(302, headers={"location": f"https://files.test/{name}"})
        return httpx.Response(200, stream=httpx.ByteStream(contents[name]))

    def http():
        return httpx.Client(transport=httpx.MockTransport(answer), follow_redirects=True, event_hooks={"request": [download._only_https]})

    isolated_assistant.local.download = download.AssistantDownload(isolated_assistant.local._arrived, http, waits=())
    return contents, asked


def test_downloads_the_program_and_the_model_and_starts(client, isolated_assistant, internet):
    contents, _asked = internet
    assert client.get("/api/assistant/setup").json()["installed"] is False
    switch(client, assistant_enabled=True)
    assert until(lambda: isolated_assistant.local.error) == "not_downloaded"
    assert client.post("/api/assistant/download").status_code == 200
    until(lambda: isolated_assistant.local.state == "ready")
    folder = catalog.BUILDS[0].folder
    assert sorted(path.name for path in folder.iterdir()) == ["cublas.dll", "evil.txt", "llama-server.exe"]  # flat, never outside
    assert catalog.model_file().read_bytes() == contents["model.gguf"]
    setup = client.get("/api/assistant/setup").json()
    assert (setup["installed"], setup["download"]["state"], setup["download_bytes"]) == (True, "done", 0)
    assert not (catalog.root() / "downloads").exists()


def test_a_file_that_differs_is_never_used(client, isolated_assistant, internet):
    internet[0]["model.gguf"] = b"other" * 1000
    client.post("/api/assistant/download")
    status = until(lambda: (s := isolated_assistant.local.download.status()) and s["state"] == "failed" and s)
    assert status["code"] == "damaged" and not catalog.model_file().exists()
    asked = len(internet[1])
    internet[0]["model.gguf"] = b"model" * 1000
    client.post("/api/assistant/download")
    until(lambda: isolated_assistant.local.download.status()["state"] == "done")
    assert len(internet[1]) - asked == 2  # only the model again


def test_never_follows_to_an_unprotected_address():
    with pytest.raises(download.DownloadProblem):
        download._only_https(httpx.Request("GET", "http://files.test/model.gguf"))


def test_the_files_are_fixed_versions():
    for ref in (catalog.MODEL, *(ref for build in catalog.BUILDS for ref in build.files)):
        assert ref.url.startswith(("https://github.com/ggml-org/", "https://huggingface.co/unsloth/")) and re.fullmatch(r"[0-9a-f]{64}", ref.sha256)
    assert catalog.build_for((581, 57)).id == "cuda13" and catalog.build_for((560, 94)).id == "cuda12" and catalog.build_for((537, 0)) is None
