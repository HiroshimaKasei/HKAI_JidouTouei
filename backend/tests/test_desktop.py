"""The program window's loading page and the scripts that install, update and start the program."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys

import pytest

from app import config
from app.desktop import single_instance, startup_status, window

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"
windows_only = pytest.mark.skipif(sys.platform != "win32", reason="Windows scripts")


# ---- the loading page ----------------------------------------------------

def _status(updated: float = 100.0, **steps):
    return {"session": 100.0, "updated": updated, "steps": {name: {"state": s, "code": c, "args": {}} for name, (s, c) in steps.items()}}


def _rows(view):
    return {row["id"]: (row["state"], row["code"]) for row in view["steps"]}


def test_loading_page_follows_the_start() -> None:
    view = window.loading_view(None, 101, 100, False)
    assert _rows(view) == {"server": ("running", "waiting"), "screen": ("pending", "loading")} and view["error"] is None

    view = window.loading_view(_status(update=("done", "up_to_date"), install=("running", "packages")), 1000, 100, False)
    assert _rows(view)["server"][0] == "pending" and view["error"] is None, "an installation may take long"

    view = window.loading_view(_status(update=("done", "updated"), server=("running", "starting")), 110, 100, True)
    assert _rows(view)["server"] == ("done", "ready") and _rows(view)["screen"][0] == "running"


def test_loading_page_reports_failure_silence_and_ignores_an_earlier_start() -> None:
    assert window.loading_view(_status(server=("failed", "port")), 110, 100, False)["error"]["code"] == "failed"
    assert window.loading_view(_status(server=("running", "starting")), 221, 100, False)["error"]["code"] == "timeout"
    old = window.loading_view(_status(server=("failed", "port")), 5001, 5000, False)
    assert old["error"] is None and _rows(old)["server"] == ("running", "waiting")


def test_every_status_code_has_a_text() -> None:
    page = window.loading_html("http://127.0.0.1:8020")
    assert "__" not in page and "<svg" in page and "AI自動投影" in page
    known = set(re.findall(r"^'(\w+\.\w+)':\[", page, re.M))
    used = {f"server.{code}" for code in ("waiting", "starting", "ready")} | {"screen.loading"}
    for name in ("run.ps1", "update.ps1"):
        text = (SCRIPTS / name).read_text(encoding="utf-8-sig")
        used |= {f"{step}.{code}" for step, code in re.findall(r"Set-Status '(\w+)' '\w+' '(\w+)'", text)}
        used |= {f"update.{code}" for code in re.findall(r"Stop-Update '\w+' '(\w+)'", text)}
        used |= {f"install.{code}" for code in re.findall(r"\$trouble = '(\w+)'", text)}
    assert used <= known, used - known
    assert {"update.local_changes", "install.screens_failed", "server.port"} <= used


def test_window_asks_only_when_something_is_unsaved(monkeypatch) -> None:
    api = window.WindowApi()
    assert api._may_close() is True
    opened = []
    monkeypatch.setattr(window.webbrowser, "open", lambda url: opened.append(url) or True)
    assert api.open_external("https://accounts.google.com/x") is True
    assert not api.open_external("file:///C:/Windows/System32/cmd.exe") and opened == ["https://accounts.google.com/x"]


def test_closing_early_still_ends_the_server(monkeypatch) -> None:
    ready = iter([False, False, True])
    sent = []
    held = {window.LAUNCHER: True, window.WINDOW: False}
    monkeypatch.setattr(window, "server_ready", lambda _url: next(ready))
    monkeypatch.setattr(window, "is_held", held.__getitem__)
    monkeypatch.setattr(window.time, "sleep", lambda _s: None)
    monkeypatch.setattr(window.urllib.request, "urlopen", lambda request, timeout: sent.append(request) or type("A", (), {"close": lambda self: None})())
    window.quit_server("http://127.0.0.1:1")
    assert [(r.full_url, r.get_method(), r.get_header("X-hkai-window")) for r in sent] == [("http://127.0.0.1:1/api/system/quit", "POST", "1")]
    # A new window needs the server; a start that has given up leaves nothing to end.
    for name, value in ((window.WINDOW, True), (window.LAUNCHER, False)):
        monkeypatch.setattr(window, "server_ready", lambda _url: False)
        monkeypatch.setattr(window, "is_held", {**held, name: value}.__getitem__)
        window.quit_server("http://127.0.0.1:1")
    assert len(sent) == 1


@windows_only
def test_only_one_instance() -> None:
    name = f"Local\\HKAI-test-{os.getpid()}"
    first = single_instance.InstanceLock(name)
    assert first.acquired and single_instance.is_held(name) and not single_instance.InstanceLock(name).acquired
    first.release()
    assert not single_instance.is_held(name)


# ---- the scripts ---------------------------------------------------------

def _powershell(*arguments: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", *arguments], capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=120, env={**os.environ, **(env or {})})


def _quote(path: object) -> str:
    return "'" + str(path).replace("'", "''") + "'"


def test_scripts_are_readable_for_windows() -> None:
    # Windows PowerShell 5.1 reads a script without a BOM, and cmd.exe any batch file, in the code page of the PC.
    for script in SCRIPTS.glob("*.ps1"):
        assert script.read_bytes().startswith(b"\xef\xbb\xbf"), script.name
    batches = sorted((ROOT / "bat").glob("*.bat"))
    assert [path.name for path in batches] == ["create-desktop-shortcut.bat", "setup.bat", "start.bat"]
    for batch in batches:
        text = batch.read_bytes().decode("ascii")
        target = re.search(r"%~dp0\.\.\\scripts\\([\w-]+\.ps1)", text)
        assert target and (SCRIPTS / target.group(1)).is_file(), batch.name
    assert not list(ROOT.glob("*.bat")), "all of them are in bat"


@windows_only
def test_scripts_parse() -> None:
    names = ",".join(_quote(path) for path in SCRIPTS.glob("*.ps1"))
    check = f"foreach ($f in {names}) {{ $e = $null; [void][Management.Automation.Language.Parser]::ParseFile($f, [ref]$null, [ref]$e); $e }}"
    done = _powershell("-Command", check)
    assert done.returncode == 0 and not done.stdout.strip(), done.stdout


@windows_only
def test_setup_does_not_accept_an_old_visual_c_runtime() -> None:
    common = Path(__file__).resolve().parents[2] / "scripts" / "_common.ps1"
    # Installed / Minor as the registry would give them; nothing at all when it was never installed.
    found = ["@{Installed=1; Major=14; Minor=%d}" % minor for minor in (25, 34, 38, 44)] + ["@{Installed=0; Major=14; Minor=44}", "$null"]
    check = f". {_quote(common)}; " + "; ".join(
        f"function Get-ItemProperty {{ $v = {value}; if ($v) {{ [pscustomobject]$v }} }}; Test-VCRuntime" for value in found)
    done = _powershell("-Command", check)
    assert done.stdout.split() == ["False", "False", "True", "True", "False", "False"], done.stdout + done.stderr


def test_shortcut_with_characters_the_pc_language_does_not_have(tmp_path: Path) -> None:
    """The factory PC is not set to Japanese: saving "AI自動投影.lnk" failed there with "AI????.lnk"."""
    # At least one of these scripts is missing in every Windows code page.
    name = "AI自動投影 한글 עברית"
    script = SCRIPTS / "create-shortcut.ps1"
    done = _powershell("-File", str(script), "-Folder", str(tmp_path), "-Name", name)
    assert done.returncode == 0, done.stdout + done.stderr
    assert [path.name for path in tmp_path.iterdir()] == [f"{name}.lnk"]
    # The path itself is stored in the language of the PC when that has all its characters. The script reads it back.
    target = str(ROOT / "bat" / "start.bat")
    link = (tmp_path / f"{name}.lnk").read_bytes()
    assert target.encode("utf-16-le") in link or target.encode("mbcs") in link


def _git(folder: Path, *arguments: str) -> str:
    environment = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_SYSTEM": os.devnull}
    done = subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@localhost", "-C", str(folder), *arguments],
                          capture_output=True, text=True, env=environment, check=True)
    return done.stdout.strip()


@pytest.fixture
def factory(tmp_path: Path):
    """A small "GitHub", a developer's folder and a PC that follows it. The path has a space, as on the factory PC."""
    if sys.platform != "win32" or not shutil.which("git"):
        pytest.skip("Windows scripts")
    base = tmp_path / "AIKENSA 6GO"
    base.mkdir()
    developer, github, pc = base / "developer", base / "github.git", base / "pc"
    developer.mkdir()
    shutil.copytree(SCRIPTS, developer / "scripts")
    shutil.copy(ROOT / ".gitattributes", developer)
    (developer / ".gitignore").write_text("data/\nlogs/\nmodels/\n.venv/\n", encoding="utf-8")
    (developer / "program.txt").write_text("1", encoding="utf-8")
    _git(developer, "init", "-q", "-b", "main")
    _git(developer, "add", "-A")
    _git(developer, "commit", "-qm", "1")
    _git(base, "clone", "-q", "--bare", str(developer), str(github))
    _git(developer, "remote", "add", "origin", str(github))
    _git(base, "clone", "-q", str(github), str(pc))
    (pc / "data").mkdir()
    (pc / "data" / "inspection.json").write_text("mine", encoding="utf-8")

    class Factory:
        folder = pc

        @staticmethod
        def publish(text: str) -> None:
            (developer / "program.txt").write_text(text, encoding="utf-8")
            _git(developer, "commit", "-qam", text)
            _git(developer, "push", "-q", "origin", "main")

        @staticmethod
        def start() -> str:
            done = _powershell("-File", str(pc / "scripts" / "update.ps1"), "-ConnectSec", "5")
            assert done.returncode == 0, "an update must never stop the start"
            step = startup_status.read(pc / "data" / "startup.json")["steps"]["update"]
            return step["code"]

        @staticmethod
        def program() -> str:
            return (pc / "program.txt").read_text(encoding="utf-8")

    return Factory


def test_update_from_github(factory) -> None:
    assert factory.start() == "up_to_date"
    factory.publish("2")
    assert factory.start() == "updated" and factory.program() == "2"
    assert (factory.folder / "data" / "inspection.json").read_text(encoding="utf-8") == "mine"
    factory.publish("3")
    (factory.folder / "data" / "settings.json").write_text('{"auto_update": false}', encoding="utf-8")
    assert factory.start() == "disabled" and factory.program() == "2"


def test_update_never_throws_work_on_this_pc_away(factory) -> None:
    factory.publish("2")
    (factory.folder / "program.txt").write_text("changed here", encoding="utf-8")
    assert factory.start() == "local_changes" and factory.program() == "changed here"
    _git(factory.folder, "commit", "-qam", "here")
    assert factory.start() == "diverged" and factory.program() == "changed here"


def test_without_github_the_present_version_starts(factory) -> None:
    factory.publish("2")
    _git(factory.folder, "remote", "set-url", "origin", str(factory.folder.parent / "gone.git"))
    assert factory.start() == "offline" and factory.program() == "1"
    shutil.move(factory.folder / ".git", factory.folder.parent / "taken away")
    assert factory.start() == "not_git"


@windows_only
def test_screens_are_replaced_only_by_finished_ones(tmp_path: Path) -> None:
    root = tmp_path / "program"
    shutil.copytree(SCRIPTS, root / "scripts")
    for folder in ("src", "public", "node_modules"):
        (root / "frontend" / folder).mkdir(parents=True)
    for name in ("package.json", "package-lock.json", "src/App.tsx"):
        (root / "frontend" / name).write_text("1", encoding="utf-8")
    tools = tmp_path / "tools"
    tools.mkdir()
    # Instead of npm: notes its call and "builds" what App.tsx holds, unless that is "broken".
    (tools / "npm.cmd").write_text("@echo off\r\necho %3>>\"%~dp0calls.txt\"\r\nif \"%3\"==\"ci\" exit /b 0\r\n"
                                   "findstr broken frontend\\src\\App.tsx >nul && exit /b 3\r\nmkdir frontend\\dist.new\r\n"
                                   "copy frontend\\src\\App.tsx frontend\\dist.new\\index.html >nul\r\n", encoding="ascii")
    build = f". {_quote(root / 'scripts' / '_common.ps1')}; Build-Screens; (Read-Stamp $ScreensStamp) -eq (Get-ScreensHash)"

    def run() -> tuple[int, str, str]:
        done = _powershell("-Command", build, env={"Path": f"{tools};{os.environ['PATH']}", "PATH": f"{tools};{os.environ['PATH']}"})
        return done.returncode, done.stdout.strip()[-5:].strip(), (root / "frontend" / "dist" / "index.html").read_text(encoding="utf-8")

    assert run() == (0, "True", "1")
    (root / "frontend" / "src" / "App.tsx").write_text("broken", encoding="utf-8")
    assert run()[0] != 0 and run()[2] == "1", "the earlier screens stay"
    (root / "frontend" / "src" / "App.tsx").write_text("2", encoding="utf-8")
    assert run() == (0, "True", "2")
    assert (tools / "calls.txt").read_text().split() == ["ci", "run", "run", "run", "run"], "modules are installed once"


def test_status_file_is_shared_with_powershell(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setattr(config, "STARTUP_FILE", tmp_path / "data" / "startup.json")
    startup_status.write("server", "running", "starting", port=8020)
    assert startup_status.read()["steps"] == {"server": {"state": "running", "code": "starting", "args": {"port": "8020"}}}
    if sys.platform == "win32":
        shutil.copytree(SCRIPTS, tmp_path / "scripts")
        _powershell("-Command", f". {_quote(tmp_path / 'scripts' / '_common.ps1')}; Set-Status 'update' 'done' 'updated' @{{ to = 'abc' }}")
        steps = startup_status.read()["steps"]
        assert steps["server"]["code"] == "starting" and steps["update"] == {"state": "done", "code": "updated", "args": {"to": "abc"}}
    (tmp_path / "data" / "startup.json").write_text("{", encoding="utf-8")
    assert startup_status.read() is None
    startup_status.write("server", "failed", "port")
    assert json.loads((tmp_path / "data" / "startup.json").read_text(encoding="utf-8"))["steps"]["server"]["state"] == "failed"
