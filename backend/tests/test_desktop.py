"""The program window's loading page and the scripts that install, update and start the program."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import types
import venv

import pytest

from app import config
from app.desktop import launch, single_instance, startup_status, window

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
def test_a_window_that_cannot_open_says_so_and_leaves_no_server_behind(tmp_path: Path, monkeypatch) -> None:
    name = f"Local\\HKAI-test-window-{os.getpid()}"
    told, ended = [], []
    monkeypatch.setattr(window, "WINDOW", name)
    monkeypatch.setattr(config, "LOG_DIR", tmp_path / "logs")
    monkeypatch.setattr(window, "tell", told.append)
    monkeypatch.setattr(window, "quit_server", lambda url: ended.append((url, single_instance.is_held(name))))
    monkeypatch.setitem(sys.modules, "webview", None)  # as if the package were missing
    assert window.run("http://127.0.0.1:1") == 1
    assert len(told) == 1 and "setup.bat" in told[0] and ended == [("http://127.0.0.1:1", False)]
    assert "webview" in (tmp_path / "logs" / "window-error.log").read_text(encoding="utf-8")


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
def test_the_icon_starts_without_a_visible_console(tmp_path: Path) -> None:
    root = tmp_path / "AI (6GO) x"  # characters that are special for cmd.exe
    for folder in ("bat", "scripts", "backend/app"):
        (root / folder).mkdir(parents=True)
    shutil.copy(ROOT / "bat" / "start.bat", root / "bat")
    shutil.copytree(ROOT / "backend" / "app" / "desktop", root / "backend" / "app" / "desktop")
    for name in ("__init__.py", "config.py"):
        shutil.copy(ROOT / "backend" / "app" / name, root / "backend" / "app")
    venv.create(root / ".venv", with_pip=False)
    # Instead of the start: notes its options and whether a person sees its console, also that of a program it runs.
    (root / "scripts" / "run.ps1").write_text("""
$w = Add-Type -PassThru -Name W -Namespace T -MemberDefinition '[DllImport("kernel32")] public static extern IntPtr GetConsoleWindow(); [DllImport("user32")] public static extern bool IsWindowVisible(IntPtr w);'
cmd.exe /c exit 0
[IO.File]::WriteAllText("$PSScriptRoot\\..\\ran.txt", "options=$args visible=$($w::IsWindowVisible($w::GetConsoleWindow()))")
""", encoding="utf-8-sig")
    ran = root / "ran.txt"

    def start(*options: str) -> tuple[str, bool]:
        """What the start noted, and whether start.bat was still there when it did."""
        ran.unlink(missing_ok=True)
        batch = subprocess.Popen(["cmd.exe", "/c", str(root / "bat" / "start.bat"), *options], stdin=subprocess.DEVNULL, creationflags=subprocess.CREATE_NEW_CONSOLE,
                                 startupinfo=subprocess.STARTUPINFO(dwFlags=subprocess.STARTF_USESHOWWINDOW, wShowWindow=7))  # minimised, as the icon does
        for _ in range(600):
            if ran.is_file() and ran.read_text(encoding="utf-8"):
                break
            time.sleep(0.05)
        waited = batch.poll() is None
        batch.wait(30)
        return ran.read_text(encoding="utf-8"), waited

    assert start() == ("options= visible=False", False), "the black window is gone before the start has done anything"
    assert start("-NoUpdate")[0] == "options=-NoUpdate visible=True", "to see what happens"


def test_a_start_that_fails_before_the_window_is_there_says_so(monkeypatch) -> None:
    told = []
    monkeypatch.setattr(launch, "tell", told.append)
    monkeypatch.setattr(subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)
    for code, window_open, messages in ((0, False, 0), (1, True, 0), (1, False, 1)):
        told.clear()
        monkeypatch.setattr(launch.subprocess, "run", lambda *_a, **_k: types.SimpleNamespace(returncode=code))
        monkeypatch.setattr(launch, "is_held", lambda _name: window_open)
        assert launch.main() == code and len(told) == messages


@windows_only
def test_an_unexpected_error_of_the_start_is_shown_and_logged(tmp_path: Path) -> None:
    root = tmp_path / "program"
    shutil.copytree(SCRIPTS, root / "scripts")
    (root / ".venv" / "Scripts").mkdir(parents=True)
    (root / ".venv" / "Scripts" / "pythonw.exe").write_text("not a program", encoding="ascii")
    # Its window cannot be started: an error that run.ps1 does not expect. The other port keeps it away from a real one.
    done = _powershell("-File", str(root / "scripts" / "run.ps1"), "-NoUpdate", env={"HKAI_PORT": "18020"})
    status = startup_status.read(root / "data" / "startup.json")
    assert done.returncode == 1 and status and status["steps"]["server"]["state"] == "failed"
    assert "The start failed." in (root / "logs" / "update.log").read_text(encoding="utf-8-sig")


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


def test_the_sam2_package_never_stops_setup_or_a_start(tmp_path: Path) -> None:
    root = tmp_path / "program"
    shutil.copytree(SCRIPTS, root / "scripts")
    (root / ".venv").mkdir()
    (root / "backend").mkdir()
    wanted = root / "backend" / "requirements-sam2.txt"
    shutil.copyfile(SCRIPTS.parent / "backend" / "requirements-sam2.txt", wanted)

    def run(fails_at: str = "nothing") -> list[str]:
        """Is it due, the calls of pip and python, is it due again."""
        # Instead of the real programs: notes the call, and fails when it contains the given word.
        fake = ("function Invoke-Native($Dir, $Exe, $Arguments) { \"$Arguments\"; if (\"$Arguments\" -match '%s') { throw 'no internet' } }; "
                "function Test-Native($Exe, $Arguments) { if ($Arguments -contains 'uninstall') { Write-Host 'uninstalled' }; return '%s' -eq 'nothing' }; " % (fails_at, fails_at))
        done = _powershell("-Command", f". {_quote(root / 'scripts' / '_common.ps1')}; {fake} Test-Sam2Due; Install-Sam2; Test-Sam2Due")
        assert done.returncode == 0, done.stderr
        return done.stdout.splitlines()

    lines = run()
    assert (lines[0], lines[-1]) == ("True", "False")
    assert any("--no-build-isolation" in line for line in lines) and any("build_sam2" in line for line in lines)
    assert run()[0] == "False", "an installed one is not installed again by a start"

    wanted.write_text("SAM-2 @ https://example.invalid/newer.zip", encoding="utf-8")
    lines = run(fails_at="requirements-sam2")
    assert (lines[0], lines[-1]) == ("True", "False"), "tried once by a start, then left alone"
    assert "uninstalled" in lines, "a package that does not load is not offered in the program"
    assert run()[-1] == "False"
    assert not (root / ".venv" / ".sam2-made-from").read_text().startswith("tried"), "setup tries again"


def test_the_pytorch_for_the_graphics_card(tmp_path: Path) -> None:
    root = tmp_path / "program"
    shutil.copytree(SCRIPTS, root / "scripts")
    (root / "backend").mkdir()
    for name in ("requirements.txt", "backend/requirements.txt"):
        shutil.copyfile(SCRIPTS.parent / name, root / name)
    installed = root / ".venv" / "Lib" / "site-packages" / "torch" / "version.py"
    installed.parent.mkdir(parents=True)

    def run(have: str, driver: str, switch: str = "", fails: bool = False) -> list[str]:
        """The packages that pip is asked for, call by call."""
        installed.write_text(f"__version__ = '{have}'\n" if have else "", encoding="utf-8")
        fake = (f"function Get-NvidiaDriver {{ '{driver}' -as [version] }}; function Invoke-Native($Dir, $Exe, $Arguments) {{ \"CALL $Arguments\"; "
                f"if (${fails} -and \"$Arguments\" -match 'index-url') {{ throw 'no internet' }} }}; ")
        done = _powershell("-Command", f". {_quote(root / 'scripts' / '_common.ps1')}; {fake} Install-Packages {switch}")
        assert done.returncode == 0, done.stderr
        return [line for line in done.stdout.splitlines() if line.startswith("CALL -m pip install")]

    def build(calls: list[str]) -> str:
        assert calls[-1].endswith("-r requirements.txt"), "the other packages come after it"
        return calls[0].partition("/whl/")[2] if len(calls) == 2 else ""

    versions = dict(re.findall(r"^(torch|torchvision)==([\d.]+)$", (root / "backend" / "requirements.txt").read_text(encoding="utf-8"), re.M))
    cpu, cuda = f"{versions['torch']}+cpu", f"{versions['torch']}+cu128"
    both = "torch=={torch}+{0} torchvision=={torchvision}+{0}"
    assert build(run(cpu, "621.47", "-Gpu")) == "cu128 " + both.format("cu128", **versions)
    assert build(run("", "621.47", "-Gpu")).startswith("cu128 "), "before the others, so that the one without graphics card is never fetched"
    assert build(run(cpu, "565.90", "-Gpu")) == "cu126 " + both.format("cu126", **versions)
    assert build(run(cuda, "621.47", "-Gpu")) == "", "already there"
    assert build(run(cpu, "472.12", "-Gpu")) == build(run(cpu, "", "-Gpu")) == "", "driver too old, no card"
    assert build(run(cpu, "621.47")) == "", "a start does not wait for 3 GB"
    assert build(run("2.0.0+cu128", "621.47")).startswith("cu128 "), "an update keeps the graphics card"
    assert build(run(cpu, "621.47", "-Gpu", fails=True)).startswith("cu128 "), "without it the program still gets installed"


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
