"""AI-chan's voice, with stand-ins: no test downloads the voice files, opens a microphone or starts Whisper."""
from __future__ import annotations

import hashlib
import io
from pathlib import Path
import sys
import tarfile
import time
import wave

import httpx
import numpy as np
import pytest

from app import config
from app.assistant import catalog, download, hearing, loudness, voice, voice_files
from app.assistant.spoken import spoken
from app.assistant.voice import VoiceServer
from app.services.model_download import DownloadProblem
from test_assistant import Card, client, internet, packed, pc, ready, screen, switch, until  # noqa: F401  (fixtures)


class StandIn(VoiceServer):
    made: list[StandIn] = []
    broken = ""

    def command(self):
        StandIn.made.append(self)
        return [getattr(sys, "_base_executable", sys.executable), str(Path(__file__).with_name("fake_voice.py")), str(self.port), self.device, self.broken]


@pytest.fixture
def files(pc, monkeypatch):  # noqa: F811
    """The voice is downloaded, with the large Whisper; the PyTorch is the one for the graphics card."""
    monkeypatch.setattr(voice, "card_usable", lambda: True)
    monkeypatch.setattr(StandIn, "broken", "")
    StandIn.made.clear()
    pc.local.voice.server_class = StandIn
    pc.gpu.used = 1.0
    for folder in (voice_files.pack_folder(), voice_files.EARS[0].folder):
        folder.mkdir(parents=True)
        (folder / "complete").touch()
    return pc


@pytest.fixture
def talking(files, ready):  # noqa: F811
    until(lambda: files.local.voice.state == "ready")
    return files


def listen(client, words, expect="name"):  # noqa: F811
    answer = client.post(f"/api/assistant/listen?expect={expect}", content=words.encode("utf-16-le"), headers={"Content-Type": "application/octet-stream"})
    assert answer.status_code == 200, answer.text
    return answer.json()


def status(client):  # noqa: F811
    return client.get("/api/assistant/status").json()["voice"]


# -- when it runs ----------------------------------------------------------------------------------------------------
def test_without_the_files_she_is_silent_and_says_why(client, ready):  # noqa: F811
    assert until(lambda: status(client)["state"] != "off" and status(client))["state"] == "missing"
    for path, body in (("listen", {"content": b"xx"}), ("speak", {"json": {"text": "はい"}})):
        refused = client.post(f"/api/assistant/{path}", **body)
        assert (refused.status_code, refused.json()["detail"]) == (409, "missing")
    pack = client.get("/api/assistant/setup").json()["voice_pack"]
    assert [(ears["id"], ears["installed"]) for ears in pack["ears"]] == [("large-v3-turbo", False), ("small", False)]
    assert pack["ears"][0]["download_bytes"] > 2.1e9 > 1.1e9 > pack["ears"][1]["download_bytes"]
    assert [speaker["credit"] for speaker in pack["speakers"]] == ["VOICEVOX:ずんだもん", "VOICEVOX:春日部つむぎ"]


def test_whisper_large_is_the_default_and_nothing_runs_while_she_is_off(client, files):  # noqa: F811
    settings = client.get("/api/settings").json()["settings"]
    assert (settings["assistant_voice"], settings["assistant_ears"], settings["assistant_speaker"], settings["assistant_volume"]) == (True, "large-v3-turbo", "zundamon", 100)
    assert status(client)["state"] == "off" and not StandIn.made
    for wrong in ({"assistant_ears": "tiny"}, {"assistant_speaker": "x"}, {"assistant_volume": 900}):
        assert client.post("/api/settings", json=wrong).status_code == 400


def test_she_hears_and_speaks_and_ends_with_the_switch(client, talking):  # noqa: F811
    assert status(client) == {"state": "ready", "error": "", "credit": "VOICEVOX:ずんだもん", "on_cpu": False}
    assert client.post("/api/assistant/speak", json={"text": "OKです。"}).content.decode() == "ja 3 オーケーです。"
    switch(client, assistant_speaker="tsumugi")
    assert client.post("/api/assistant/speak", json={"text": "OK", "language": "ja"}).content.decode() == "ja 8 オーケー"
    assert status(client)["credit"] == "VOICEVOX:春日部つむぎ" and len(StandIn.made) == 1, "another voice needs no new start"
    process = StandIn.made[0].p
    switch(client, assistant_voice=False)
    assert status(client)["state"] == "off" and process.poll() is not None and talking.local.state == "ready"
    switch(client, assistant_voice=True)
    until(lambda: status(client)["state"] == "ready")
    process = StandIn.made[-1].p
    switch(client, assistant_enabled=False)
    assert status(client)["state"] == "off" and process.poll() is not None


def test_only_what_is_said_to_her_comes_back(client, talking):  # noqa: F811
    assert listen(client, "あいちゃん、撮影して。") == {"called": True, "text": "撮影して", "yes": None}
    assert listen(client, "今日は暑いですね。") == {"called": False, "text": "", "yes": None}
    assert listen(client, "あいーちゃん！") == {"called": True, "text": "", "yes": None}
    assert listen(client, "この輪郭で確定して", "question")["text"] == "この輪郭で確定して"
    assert not [path for path in config.LOG_DIR.rglob("*") if path.is_file() and "暑い" in path.read_text(encoding="utf-8", errors="replace")]


def test_a_spoken_yes_is_only_a_clear_one(client, talking):  # noqa: F811
    for words, yes in (("はい。", True), ("はい、お願いします", True), ("あいちゃん、はい", True), ("Yes.", True), ("いいえ", False), ("やめて", False),
                       ("はい、もしもし", None), ("はいはい、今行きます", None), ("いいえ、はい", None), ("確定して", None), ("", None)):
        answer = listen(client, words or " ", "answer")
        assert (answer["yes"], answer["text"]) == (yes, ""), words


def test_wrong_sounds_and_other_windows_are_refused(client, talking):  # noqa: F811
    assert client.post("/api/assistant/listen", content=b"x").status_code == 422
    assert client.post("/api/assistant/listen", content=b"").status_code == 422
    assert client.post("/api/assistant/listen", content=b"xx" * voice.MAX_SOUND).status_code == 413
    assert client.post("/api/assistant/speak", json={"text": "x" * 601}).status_code == 422
    for path in ("listen", "speak", "voice/download"):
        assert client.post(f"/api/assistant/{path}", headers={"X-Operator-Token": "other"}).status_code == 423


# -- the graphics card -----------------------------------------------------------------------------------------------
def test_whisper_takes_only_memory_that_is_left_over(client, files):  # noqa: F811
    files.gpu.used = 6.9
    screen(client)
    files.local.state = "ready"
    files.local.voice.launch()
    until(lambda: status(client)["state"] == "ready")
    assert StandIn.made[-1].device == "cpu" and status(client)["on_cpu"]


def test_without_the_files_of_nvidia_it_works_on_the_processor(client, files, monkeypatch):  # noqa: F811
    monkeypatch.setattr(voice, "card_usable", lambda: False)
    files.local.state = "ready"
    files.local.voice.launch()
    until(lambda: status(client)["state"] == "ready")
    assert [server.device for server in StandIn.made] == ["cpu"]


def test_when_the_graphics_card_does_not_work_it_tries_the_processor(client, files, monkeypatch):  # noqa: F811
    monkeypatch.setattr(StandIn, "broken", "no-cuda")
    files.local.state = "ready"
    files.local.voice.launch()
    until(lambda: status(client)["state"] == "ready")
    assert [server.device for server in StandIn.made] == ["cuda", "cpu"]


def test_when_memory_gets_short_her_ears_go_first(client, talking, monkeypatch):  # noqa: F811
    monkeypatch.setattr("app.assistant.local_ai.WATCH_S", 0.05)
    switch(client, assistant_enabled=False)
    switch(client, assistant_enabled=True)
    until(lambda: status(client)["state"] == "ready")
    count = len(StandIn.made)
    talking.gpu.used = 7.95
    until(lambda: len(StandIn.made) > count)
    talking.gpu.used = 6.0
    until(lambda: status(client)["state"] == "ready")
    assert StandIn.made[-1].device == "cpu" and talking.local.state == "ready"
    StandIn.made[-1].p.kill()
    until(lambda: status(client)["state"] == "error")
    assert talking.local.state == "ready", "typing goes on"
    client.post("/api/assistant/retry")
    until(lambda: status(client)["state"] == "ready")


@pytest.mark.skipif(sys.platform != "win32", reason="Windows processes")
def test_sam_has_the_card_alone(client, talking):  # noqa: F811
    import threading

    said = []
    with talking.local.step_aside():
        threading.Thread(target=lambda: said.append(talking.local.voice.say("はい", "ja")), daemon=True).start()
        time.sleep(0.5)
        assert said == []
    until(lambda: said)
    assert talking.local.give_way() and status(client)["state"] == "off"


# -- download ----------------------------------------------------------------------------------------------------------
def tar(files):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w:gz") as archive:
        for name, content in files.items():
            item = tarfile.TarInfo(name)
            item.size = len(content)
            archive.addfile(item, io.BytesIO(content))
        link = tarfile.TarInfo("dic/link")
        link.type, link.linkname = tarfile.SYMTYPE, "C:/Windows"
        archive.addfile(link)
    return data.getvalue()


@pytest.fixture
def voices(internet, monkeypatch):  # noqa: F811
    contents, asked = internet
    contents |= {"lib.whl": packed({"faster_whisper/a.py": "x", "ctranslate2/b.dll": "y"}), "dic.tgz": tar({"dic/sys.dic": b"z"}), "0.vvm": b"voice" * 500,
                 "turbo.bin": b"turbo" * 900, "small.bin": b"small" * 300}

    def ref(name, to, unpack=""):
        return voice_files.PackFile(f"https://download.test/{name}", len(contents[name]), hashlib.sha256(contents[name]).hexdigest(), to, unpack)

    monkeypatch.setattr(voice_files, "_WHEELS", {sys.version_info[:2]: (ref("lib.whl", "lib", "zip"),)})
    monkeypatch.setattr(voice_files, "_PACK", (ref("dic.tgz", "voicevox/dic", "tar"), ref("0.vvm", "voicevox/0.vvm")))
    monkeypatch.setattr(voice_files, "EARS", (voice_files.Ears("large-v3-turbo", 1.1, (ref("turbo.bin", "model.bin"),)),
                                              voice_files.Ears("small", 0.7, (ref("small.bin", "model.bin"),))))
    return contents, asked


def test_each_size_of_whisper_can_be_downloaded(client, isolated_assistant, voices):  # noqa: F811
    contents, asked = voices
    isolated_assistant.local.voice.server_class = StandIn
    StandIn.made.clear()

    def get(ears):
        before = len(asked)
        assert client.post("/api/assistant/voice/download", json={"ears": ears}).status_code == 200
        done = until(lambda: (s := client.get("/api/assistant/status").json()["download"])["state"] in ("done", "failed") and s)
        assert (done["model"], done["state"], done["received"]) == (f"voice:{ears}", "done", done["total"]), done
        return [url.rsplit("/", 1)[1] for url in asked[before:] if "download.test" in url]

    client.post("/api/assistant/download")
    until(lambda: isolated_assistant.local.download.status()["state"] == "done")
    switch(client, assistant_enabled=True)
    until(lambda: status(client)["state"] == "missing")
    assert get("small") == ["lib.whl", "dic.tgz", "0.vvm", "small.bin"]
    until(lambda: status(client)["state"] == "ready")
    assert StandIn.made[-1].ears.name == "whisper-small", "the only one there is used, also when the large one is chosen"
    assert get("large-v3-turbo") == ["turbo.bin"]
    until(lambda: StandIn.made[-1].ears.name == "whisper-large-v3-turbo" and status(client)["state"] == "ready")
    folder = voice_files.pack_folder()
    assert sorted(path.relative_to(folder).as_posix() for path in folder.rglob("*") if path.is_file()) == [
        "complete", "lib/ctranslate2/b.dll", "lib/faster_whisper/a.py", "voicevox/0.vvm", "voicevox/dic/dic/sys.dic"]
    assert not (catalog.root() / "voice-downloads").exists()
    switch(client, assistant_ears="small")
    until(lambda: StandIn.made[-1].ears.name == "whisper-small" and status(client)["state"] == "ready")
    assert client.post("/api/assistant/voice/download", json={"ears": "medium"}).status_code == 404


def test_a_voice_file_that_differs_is_never_used(client, voices):  # noqa: F811
    voices[0]["0.vvm"] = b"other" * 500
    client.post("/api/assistant/voice/download", json={"ears": "small"})
    failed = until(lambda: (s := client.get("/api/assistant/status").json()["download"])["state"] == "failed" and s)
    assert failed["code"] == "damaged" and not voice_files.pack_folder().exists()


def test_an_archive_never_writes_outside_its_folder(tmp_path):
    for number, data in enumerate((packed({"../out.txt": "x"}), tar({"../out.txt": b"x"}), packed({"C:/out.txt": "x"}))):
        archive = tmp_path / f"{number}.bin"
        archive.write_bytes(data)
        with pytest.raises(DownloadProblem):
            download.unpack_tree(archive, tmp_path / "in" / str(number))
    assert not list(tmp_path.rglob("out.txt"))


def test_the_list_of_files_is_complete():
    assert {*voice_files._WHEELS} == {(3, 10), (3, 11), (3, 12), (3, 13)}, "as in scripts/setup.ps1"
    for wheels in voice_files._WHEELS.values():
        refs = (*wheels, *voice_files._PACK, *(ref for ears in voice_files.EARS for ref in ears.files))
        assert all(ref.url.startswith("https://") and len(ref.sha256) == 64 and ref.size > 0 for ref in refs)
        assert len({ref.sha256 for ref in refs}) == len(refs)
        assert all(bool(ref.unpack) is ref.name.endswith((".whl", ".tgz", ".tar.gz")) for ref in refs)


def test_the_large_models_share_one_download_at_a_time(client, isolated_assistant, voices, monkeypatch):  # noqa: F811
    wait = [True]
    monkeypatch.setattr(isolated_assistant.local.download, "_get_all", lambda *_a: until(lambda: not wait[0]))
    client.post("/api/assistant/download")
    refused = client.post("/api/assistant/voice/download", json={"ears": "small"})
    assert (refused.status_code, refused.json()["detail"]) == (409, "busy")
    wait[0] = False


# -- what is heard, and how it is read aloud ---------------------------------------------------------------------------
def test_her_name():
    for words, rest in {
        "あいーちゃん": "", "アイちゃん、撮影して。": "撮影して", "ねえ、愛ちゃん!": "", "AIちゃん、倍率は?": "倍率は?", "撮影して、あいちゃん": "撮影して",
        "Hey, Ai-chan. Capture a picture.": "Capture a picture", "お母ちゃんが来た": None, "たいちゃん、こっち": None, "愛知県から来ました": None,
        "会いに行きます": None, "挨拶して": None,
    }.items():
        assert hearing.called(words) == rest, words
    assert hearing.clean("ご視聴ありがとうございました", "ja") == hearing.clean("Thank you for watching!", "en") == ""
    assert hearing.clean("確定して。確定して。", "ja") == "確定して。" and hearing.clean("Save it. Save it.", "en") == "Save it."
    assert hearing.clean("金盤を828 387 YA6Aに", "ja") == "品番を828387YA6Aに"


def test_texts_are_read_as_people_say_them():
    assert spoken("828387YA6A の図面", "ja") == "ハチニーハチ サンハチナナ ワイエー ロク エー の図面"
    assert spoken("9 × 10 mm、±0.1 mm。AI自動投影機のPDF", "ja") == "9かける10ミリ、プラスマイナス0.1ミリ。エーアイじどうとうえいきのピーディーエフ"
    assert spoken("The piece is 9 × 10 mm. Open 828387YA6A.", "en") == "The piece is 9 by 10 millimetres. Open 8 2 8 3 8 7 Y A 6 A."
    assert spoken("Press 「撮影」", "en") == "Press"


def test_her_voice_is_evened_out_and_as_loud_as_set():
    def wav(x):
        out = io.BytesIO()
        with wave.open(out, "wb") as w:
            w.setparams((1, 2, 24000, 0, "NONE", ""))
            w.writeframes((x * 32767).astype("<i2").tobytes())
        return out.getvalue()

    def samples(data):
        with wave.open(io.BytesIO(data)) as w:
            return np.frombuffer(w.readframes(w.getnframes()), "<i2") / 32768

    quiet = 0.045 * np.sin(2 * np.pi * 220 * np.arange(24000) / 24000)
    quiet[:6000] = 0  # a pause is not counted
    for volume, more in ((100, 0.0), (50, -6.02)):
        assert abs(loudness.speech_db(samples(loudness.adjust(wav(quiet), volume)), 24000) - loudness.TARGET_DB - more) < 0.5
    assert np.abs(samples(loudness.adjust(wav(quiet), 250))).max() < 1.0
    assert loudness.adjust(b"not a wav", 100) == b"not a wav"
