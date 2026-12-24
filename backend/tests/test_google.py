from __future__ import annotations

import io
import json
import logging
import os
import time
import zipfile

import httpx
import pytest
from fastapi.testclient import TestClient

from app import config as app_config
from app.main import app
from app.routers.google import _HideSignInAnswer
from app.services.drive_upload_service import DriveUploadService, UploadTarget
from app.services.google_account import DpapiVault, GoogleAccount, GoogleError, parse_client_file
from app.services.google_drive import CHUNK_BYTES, GoogleDrive, folder_id_from
from app.services.google_services import GoogleServices, upload_target
from app.services.project_service import ProjectService
from app.services.operator_session_service import OperatorSessionService
from tests.fake_google import CLIENT_FILE, CLIENT_ID, CLIENT_SECRET, FakeGoogle, PlainVault, _error

MAIN_PC = ("127.0.0.1", 50000)
LAN_PC = ("192.168.10.25", 50000)


@pytest.fixture
def google() -> FakeGoogle:
    return FakeGoogle()


@pytest.fixture
def root(tmp_path):
    return tmp_path / "google"


@pytest.fixture
def workstation(google, root, tmp_path, monkeypatch, isolated_settings):
    """The application with a signed-out simulated Google and its own project folder."""
    import app.services.project_service as project_module

    monkeypatch.setattr(project_module, "PROJECTS_DIR", tmp_path / "projects")
    projects = ProjectService()
    monkeypatch.setattr("app.state.project_service", projects)
    monkeypatch.setattr("app.routers.project.project_service", projects)
    account = GoogleAccount(root, google.client(), PlainVault())
    services = GoogleServices(lambda: upload_target(isolated_settings.get()), projects.project_dir, account, root, background=False)
    monkeypatch.setattr("app.state.google", services)
    sessions = OperatorSessionService()
    monkeypatch.setattr("app.state.operator_session_service", sessions)
    for module in ("app.routers.session", "app.routers._operator_guard"):
        monkeypatch.setattr(f"{module}.operator_session_service", sessions)
    return services


@pytest.fixture
def main_pc(workstation):
    client = TestClient(app, client=MAIN_PC)
    claim = client.post("/api/session/claim", json={"operator_name": "tester", "client_id": "main"})
    client.headers["X-Operator-Token"] = claim.json()["token"]
    return client


def sign_in(client: TestClient, google: FakeGoogle) -> httpx.Response:
    client.post("/api/google/client", files={"file": ("client.json", CLIENT_FILE, "application/json")}).raise_for_status()
    answer = client.post("/api/google/connect")
    answer.raise_for_status()
    return client.get("/api/google/callback", params=google.consent(answer.json()["auth_url"]))


# -- sign-in --
def test_sign_in_stores_only_protected_secrets(main_pc, google, root):
    page = sign_in(main_pc, google)
    assert page.status_code == 200 and "接続しました" in page.text and page.headers["cache-control"] == "no-store"
    status = main_pc.get("/api/google").json()
    assert status["state"] == "connected" and status["email"] == "operator@example.com" and status["signing_in"] is False

    refresh = next(iter(google.refresh_tokens))
    on_disk = (root / "account.json").read_text(encoding="utf-8")
    everything_sent = json.dumps([status, main_pc.get("/api/settings").json()]) + page.text
    for secret in (refresh, CLIENT_SECRET, *google.access_tokens):
        assert secret not in on_disk and secret not in everything_sent


def test_sign_in_survives_a_restart(main_pc, google, root):
    sign_in(main_pc, google)
    again = GoogleAccount(root, google.client(), PlainVault())
    assert again.state == "connected"
    assert again.access_token() in google.access_tokens


@pytest.mark.skipif(os.name != "nt", reason="Windows DPAPI")
def test_real_windows_protection_round_trip():
    vault = DpapiVault()
    protected = vault.protect("秘密 refresh-token".encode())
    assert b"refresh-token" not in protected
    assert vault.unprotect(protected).decode() == "秘密 refresh-token"
    with pytest.raises(GoogleError):
        vault.unprotect(protected[:-4] + b"\0\0\0\0")


def test_unreadable_secrets_ask_for_a_new_sign_in(main_pc, google, root):
    sign_in(main_pc, google)

    class OtherUser(PlainVault):
        def unprotect(self, data):
            raise GoogleError("storage")

    account = GoogleAccount(root, google.client(), OtherUser())
    assert account.state == "reconnect" and account.status()["error"] == "storage"


def test_answers_that_were_not_asked_for_are_refused(main_pc, google, workstation):
    main_pc.post("/api/google/client", files={"file": ("client.json", CLIENT_FILE)}).raise_for_status()
    url = main_pc.post("/api/google/connect").json()["auth_url"]
    good = google.consent(url)
    assert main_pc.get("/api/google/callback", params={**good, "state": "guessed"}).status_code == 400
    assert main_pc.get("/api/google/callback", params={"code": "x"}).status_code == 400
    assert workstation.account.state == "signed_out"
    assert main_pc.get("/api/google/callback", params=good).status_code == 200
    # The same answer cannot be used twice.
    assert main_pc.get("/api/google/callback", params=good).status_code == 400


def test_an_old_sign_in_expires(main_pc, google, workstation, monkeypatch):
    main_pc.post("/api/google/client", files={"file": ("client.json", CLIENT_FILE)}).raise_for_status()
    answer = google.consent(main_pc.post("/api/google/connect").json()["auth_url"])
    now = time.time()
    monkeypatch.setattr("app.services.google_account.time.time", lambda: now + 601)
    assert main_pc.get("/api/google/callback", params=answer).status_code == 400
    assert workstation.account.state == "signed_out"


def test_refused_and_partial_permission(main_pc, google, workstation):
    main_pc.post("/api/google/client", files={"file": ("client.json", CLIENT_FILE)}).raise_for_status()
    url = main_pc.post("/api/google/connect").json()["auth_url"]
    page = main_pc.get("/api/google/callback", params={"state": google.consent(url)["state"], "error": "access_denied<script>"})
    assert page.status_code == 400 and "script>" not in page.text
    google.granted_scope = "openid"
    assert sign_in(main_pc, google).status_code == 400
    status = main_pc.get("/api/google").json()
    assert status["state"] == "signed_out" and status["error"] == "scope_missing"
    assert not google.refresh_tokens, "a sign-in that cannot be used is revoked"


def test_drive_api_not_enabled_is_named(main_pc, google):
    google.trouble.append(("GET /drive/v3/about", _error(403, "accessNotConfigured")))
    assert sign_in(main_pc, google).status_code == 400
    assert main_pc.get("/api/google").json()["error"] == "api_disabled"


@pytest.mark.parametrize("raw, code", [
    (b"not json", "client_invalid"), (b"[]", "client_invalid"), (b'{"installed": {"client_id": "x"}}', "client_invalid"),
    (b'{"installed": "x"}', "client_invalid"), (b'{"web": {"client_id": "1-a.apps.googleusercontent.com"}}', "client_web"),
])
def test_wrong_client_files_are_explained(raw, code):
    with pytest.raises(GoogleError) as caught:
        parse_client_file(raw)
    assert caught.value.code == code


def test_withdrawn_access_asks_to_sign_in_again(main_pc, google, workstation):
    sign_in(main_pc, google)
    google.refresh_tokens.clear()
    google.access_tokens.clear()
    answer = main_pc.get("/api/google/folders")
    assert answer.status_code == 503 and answer.json()["detail"] == "google:reconnect"
    assert main_pc.get("/api/google").json()["state"] == "reconnect"


def test_an_expired_access_token_is_renewed_once(main_pc, google):
    sign_in(main_pc, google)
    google.access_tokens.clear()
    assert main_pc.get("/api/google/folders").status_code == 200


def test_disconnect_revokes_and_keeps_the_client(main_pc, google, root):
    sign_in(main_pc, google)
    status = main_pc.post("/api/google/disconnect").json()
    assert status["state"] == "signed_out" and status["client_id"] == CLIENT_ID and status["email"] == ""
    assert not google.refresh_tokens
    assert GoogleAccount(root, google.client(), PlainVault()).state == "signed_out"


def test_other_pcs_can_neither_change_nor_see_the_account(main_pc, google, workstation):
    sign_in(main_pc, google)
    lan = TestClient(main_pc.app, client=LAN_PC, headers=dict(main_pc.headers))
    assert lan.get("/api/google").json() == {"editable": False, "state": "connected", "email": "", "connected_at": "",
                                             "client_id": "", "signing_in": False, "error": ""}
    assert lan.post("/api/google/client", files={"file": ("c.json", CLIENT_FILE)}).status_code == 403
    for path in ("connect", "connect/cancel", "disconnect"):
        assert lan.post(f"/api/google/{path}").status_code == 403
    for path in ("callback?state=a&code=b", "folders", "folder?link=abcdefghijkl"):
        assert lan.get(f"/api/google/{path}").status_code == 403
    without_lock = TestClient(main_pc.app, client=MAIN_PC)
    assert without_lock.post("/api/google/disconnect").status_code == 423
    assert workstation.account.state == "connected"


def test_the_sign_in_code_stays_out_of_the_log():
    record = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                               ("127.0.0.1:5", "GET", "/api/google/callback?state=S&code=SECRET", "1.1", 200), None)
    assert _HideSignInAnswer().filter(record) and "SECRET" not in record.getMessage()


# -- folders and drawings --
def test_browse_my_drive_shared_drives_and_shared_items(main_pc, google):
    shared = google.shared_drive("製造部")
    drawings = google.folder("図面", shared)
    google.folder("2026", drawings)
    for number in range(4):
        google.folder(f"folder {number}", google.root)
    google.add("given to me", None, None, "application/vnd.google-apps.folder", shared=True)
    sign_in(main_pc, google)

    top = main_pc.get("/api/google/folders").json()["folders"]
    assert [(item["name"], item["kind"]) for item in top] == [
        ("My Drive", "mine"), ("製造部", "shared_drive"), ("", "shared_with_me")]
    mine = main_pc.get("/api/google/folders", params={"parent": google.root}).json()
    assert [item["name"] for item in mine["folders"]] == [f"folder {n}" for n in range(4)]
    inside = main_pc.get("/api/google/folders", params={"parent": drawings}).json()
    assert inside["folder"]["path"] == "製造部 / 図面" and inside["folder"]["parent"] == shared
    assert [item["name"] for item in inside["folders"]] == ["2026"]
    given = main_pc.get("/api/google/folders", params={"parent": "shared-with-me"}).json()
    assert [item["name"] for item in given["folders"]] == ["given to me"]


@pytest.mark.parametrize("text", [
    "https://drive.google.com/drive/folders/1AbC_d-EfGhIjKl?usp=sharing", "https://drive.google.com/drive/u/1/folders/1AbC_d-EfGhIjKl",
    "https://drive.google.com/open?id=1AbC_d-EfGhIjKl", " 1AbC_d-EfGhIjKl ",
])
def test_folder_links(text):
    assert folder_id_from(text) == "1AbC_d-EfGhIjKl"


@pytest.mark.parametrize("text", ["", "G:\\Shared drives\\x", "https://example.com/", "a' or 'b' in parents"])
def test_things_that_are_not_folder_links(text):
    with pytest.raises(GoogleError):
        folder_id_from(text)


def test_settings_check_the_folders_with_google(main_pc, google):
    drawings = google.folder("図面", google.root)
    locked = google.folder("read only", google.root, writable=False)
    pdf = google.add("a.pdf", drawings, b"%PDF")
    sign_in(main_pc, google)
    answer = main_pc.post("/api/settings", json={"google_drawings_folder": pdf, "google_export_folder": locked})
    assert answer.status_code == 400
    assert {(e["field"], e["code"]) for e in answer.json()["detail"]["errors"]} == {
        ("google_drawings_folder", "google_not_a_folder"), ("google_export_folder", "google_forbidden")}

    saved = main_pc.post("/api/settings", json={"google_drawings_folder": drawings, "drawing_source": "google"}).json()
    assert saved["settings"]["google_drawings_path"] == "My Drive / 図面"
    assert saved["folders"]["google_drawings"] == {"configured": True, "ok": True, "code": ""}
    lan = TestClient(main_pc.app, client=LAN_PC).get("/api/settings").json()
    assert lan["settings"]["google_drawings_folder"] == lan["settings"]["google_drawings_path"] == ""
    assert lan["folders"]["google_drawings"]["configured"] is True

    # An unrelated change saves while Google cannot be reached.
    google.trouble.append(("GET /drive", httpx.ConnectError("offline")))
    assert main_pc.post("/api/settings", json={"auto_outline": False, "google_drawings_folder": drawings}).status_code == 200


def test_find_and_open_a_drawing_only_below_the_approved_folder(main_pc, google, root):
    shared = google.shared_drive("製造部")
    drawings = google.folder("図面", shared)
    year = google.folder("2026", drawings)
    wanted = google.add("ＨＫ-1001.pdf", year, b"%PDF-1.4 wanted")
    for number in range(5):
        google.add(f"HK-2{number}.pdf", drawings, b"%PDF")
    google.add("notes.txt", drawings, b"text", "text/plain")
    private = google.add("private.pdf", google.root, b"%PDF private")
    sign_in(main_pc, google)
    main_pc.post("/api/settings", json={"google_drawings_folder": drawings, "drawing_source": "google"}).raise_for_status()

    everything = main_pc.get("/api/drawings").json()
    assert len(everything["drawings"]) == 6 and everything["truncated"] is False
    found = main_pc.get("/api/drawings", params={"query": "hk-1001"}).json()["drawings"]
    assert [(item["path"], item["folder"]) for item in found] == [(wanted, "2026")]
    opened = main_pc.get("/api/drawings/file", params={"path": wanted})
    assert opened.content == b"%PDF-1.4 wanted" and opened.headers["content-type"] == "application/pdf"
    assert list((app_config.GOOGLE_DIR / "opening").iterdir()) == [], "the temporary copy is removed"
    refused = main_pc.get("/api/drawings/file", params={"path": private})
    assert refused.status_code == 404 and b"private" not in refused.content


def test_a_new_drawing_can_be_opened_before_the_list_expires(main_pc, google):
    drawings = google.folder("図面", google.root)
    sign_in(main_pc, google)
    main_pc.post("/api/settings", json={"google_drawings_folder": drawings, "drawing_source": "google"}).raise_for_status()
    assert main_pc.get("/api/drawings").json()["drawings"] == []
    added = google.add("new.pdf", drawings, b"%PDF new")
    assert main_pc.get("/api/drawings/file", params={"path": added}).content == b"%PDF new"


def test_signed_out_google_drawings_say_so(main_pc, google):
    drawings = google.folder("図面", google.root)
    google.add("a.pdf", drawings, b"%PDF")
    sign_in(main_pc, google)
    main_pc.post("/api/settings", json={"google_drawings_folder": drawings, "drawing_source": "google"}).raise_for_status()
    assert len(main_pc.get("/api/drawings").json()["drawings"]) == 1
    main_pc.post("/api/google/disconnect")
    answer = main_pc.get("/api/drawings")
    assert answer.status_code == 503 and answer.json()["detail"] == "google:not_connected"


# -- uploads --
@pytest.fixture
def queue(google, root, tmp_path):
    """The upload queue alone: (queue, save(content) -> None, folder id)."""
    account = GoogleAccount(root, google.client(), PlainVault())
    account.set_client(CLIENT_FILE)
    account.finish_sign_in(**google.consent(account.start_sign_in("http://127.0.0.1:8000/api/google/callback")))
    folder = google.folder("results", google.root)
    target = {"now": UploadTarget(folder, ("result_pdf", "project"))}
    projects = tmp_path / "p"

    def make() -> DriveUploadService:
        return DriveUploadService(GoogleDrive(account), lambda: target["now"], lambda pid: projects / pid, root, background=False)

    def save(content: bytes, pid: str = "p1", name: str = "HK-1001") -> None:
        (projects / pid).mkdir(parents=True, exist_ok=True)
        (projects / pid / "project.json").write_text(json.dumps({"project_name": name}), encoding="utf-8")
        (projects / pid / "result.pdf").write_bytes(b"%PDF " + content)
        (projects / pid / f"{pid}.hkai").write_bytes(b"PK " + content)

    class Setup:
        pass

    setup = Setup()
    setup.make, setup.save, setup.folder, setup.target, setup.account, setup.projects = make, save, folder, target, account, projects
    setup.service = make()
    return setup


def state(service: DriveUploadService, pid: str = "p1") -> tuple[str, str]:
    item = service.status(pid)["items"][0]
    return item["state"], item["code"]


def upload(service: DriveUploadService, pid: str = "p1") -> tuple[str, str]:
    assert service.enqueue(pid) == "queued"
    service.process(pid)
    return state(service, pid)


def test_upload_then_update_the_same_files(queue, google):
    queue.save(b"one")
    assert upload(queue.service) == ("done", "")
    pdf, = google.named("HK-1001_p1.pdf")
    project, = google.named("HK-1001_p1.hkai")
    assert google.content[pdf["id"]] == b"%PDF one" and pdf["parents"] == [queue.folder]
    assert [link["kind"] for link in queue.service.status("p1")["items"][0]["links"]] == ["result_pdf", "project"]

    queue.save(b"two")
    assert upload(queue.service) == ("done", "")
    assert google.content[pdf["id"]] == b"%PDF two" and google.content[project["id"]] == b"PK two"
    assert len([f for f in google.files.values() if f["appProperties"]]) == 2

    google.log.clear()
    assert upload(queue.service) == ("done", "")
    assert not [entry for entry in google.log if entry[1].startswith("/upload/")], "unchanged files are not sent again"


def test_a_file_changed_in_drive_is_never_overwritten(queue, google):
    queue.save(b"one")
    upload(queue.service)
    project, = google.named("HK-1001_p1.hkai")
    google.set_content(project["id"], b"edited by a colleague")
    queue.save(b"two")
    assert upload(queue.service) == ("done", "")
    assert queue.service.status("p1")["items"][0]["conflict"] is True
    assert google.content[project["id"]] == b"edited by a colleague"
    ours, = [f for f in google.files.values() if f["name"].startswith("HK-1001_p1 (") and f["name"].endswith(").hkai")]
    assert google.content[ours["id"]] == b"PK two"
    # Later saves continue with our own file.
    queue.save(b"three")
    upload(queue.service)
    assert google.content[ours["id"]] == b"PK three" and queue.service.status("p1")["items"][0]["conflict"] is False


def test_network_failure_waits_and_survives_a_restart(queue, google):
    queue.save(b"one")
    google.trouble.append(("POST /upload", httpx.ConnectError("cable")))
    assert upload(queue.service) == ("waiting", "offline")
    restarted = queue.make()
    assert state(restarted)[0] == "waiting"
    restarted.process("p1")
    assert state(restarted) == ("done", "")
    assert len(google.named("HK-1001_p1.pdf")) == len(google.named("HK-1001_p1.hkai")) == 1


def test_a_lost_answer_never_creates_a_second_file(queue, google, monkeypatch):
    queue.save(b"one")
    original = google._upload
    lost = {"left": 1}

    def finish_but_lose_the_answer(request, path, query):
        answer = original(request, path, query)
        if request.method == "PUT" and answer.status_code == 200 and lost["left"]:
            lost["left"] -= 1
            google._sessions.clear()
            raise httpx.ReadTimeout("lost")
        return answer

    monkeypatch.setattr(google, "_upload", finish_but_lose_the_answer)
    monkeypatch.setattr("app.services.google_drive.time.sleep", lambda _: None)
    assert upload(queue.service) == ("waiting", "busy")
    queue.service.process("p1")
    assert state(queue.service) == ("done", "")
    assert len(google.named("HK-1001_p1.pdf")) == 1 and queue.service.status("p1")["items"][0]["conflict"] is False


def test_a_lost_answer_to_an_update_is_not_a_conflict(queue, google, monkeypatch):
    queue.save(b"one")
    upload(queue.service)
    original = google._upload

    def lose(request, path, query):
        answer = original(request, path, query)
        if request.method == "PUT" and answer.status_code == 200:
            google._sessions.clear()
            raise httpx.ReadTimeout("lost")
        return answer

    monkeypatch.setattr("app.services.google_drive.time.sleep", lambda _: None)
    monkeypatch.setattr(google, "_upload", lose)
    queue.save(b"two")
    assert upload(queue.service)[0] == "waiting"
    monkeypatch.setattr(google, "_upload", original)
    queue.save(b"three")
    assert upload(queue.service) == ("done", "")
    assert queue.service.status("p1")["items"][0]["conflict"] is False
    assert len(google.named("HK-1001_p1.pdf")) == 1


def test_large_files_go_in_parts_and_resume(queue, google, monkeypatch):
    monkeypatch.setattr("app.services.google_drive.time.sleep", lambda _: None)
    data = os.urandom(CHUNK_BYTES * 2 + 12345)
    queue.save(data)
    original = google._upload
    seen = {"puts": 0}

    def interrupt_once(request, path, query):
        if request.method == "PUT":
            seen["puts"] += 1
            if seen["puts"] == 2:
                return _error(503, "backendError")
        return original(request, path, query)

    monkeypatch.setattr(google, "_upload", interrupt_once)
    assert upload(queue.service) == ("done", "")
    assert google.content[google.named("HK-1001_p1.pdf")[0]["id"]] == b"%PDF " + data


@pytest.mark.parametrize("trouble, expected", [
    (_error(403, "storageQuotaExceeded"), ("failed", "full")),
    (_error(403, "insufficientFilePermissions"), ("failed", "forbidden")),
    (_error(403, "userRateLimitExceeded"), ("waiting", "busy")),
    (_error(429, "rateLimitExceeded"), ("waiting", "busy")),
    (_error(500, "backendError"), ("waiting", "busy")),
])
def test_which_problems_are_tried_again(queue, google, trouble, expected):
    queue.save(b"one")
    google.trouble.append(("POST /upload", trouble))
    assert upload(queue.service) == expected
    queue.service.kick(failed_too=True)
    queue.service.process("p1")
    assert state(queue.service) == ("done", "")


def test_uploads_wait_for_a_new_sign_in(queue, google):
    queue.save(b"one")
    google.refresh_tokens.clear()
    google.access_tokens.clear()
    assert upload(queue.service) == ("blocked", "reconnect")
    queue.account.finish_sign_in(**google.consent(queue.account.start_sign_in("http://127.0.0.1:8000/api/google/callback")))
    queue.service.kick()
    queue.service.process("p1")
    assert state(queue.service) == ("done", "")


def test_a_save_during_the_upload_is_uploaded_too(queue, google, monkeypatch):
    queue.save(b"one")
    original = queue.service._upload_project

    def save_meanwhile(pid, target):
        outcome = original(pid, target)
        monkeypatch.setattr(queue.service, "_upload_project", original)
        queue.save(b"two")
        queue.service.enqueue(pid)
        return outcome

    monkeypatch.setattr(queue.service, "_upload_project", save_meanwhile)
    assert upload(queue.service)[0] == "waiting"
    queue.service.process("p1")
    assert google.content[google.named("HK-1001_p1.pdf")[0]["id"]] == b"%PDF two"


def test_another_save_folder_and_back(queue, google):
    queue.save(b"one")
    upload(queue.service)
    first = queue.target["now"]
    second = google.folder("second", google.root)
    queue.target["now"] = UploadTarget(second, ("result_pdf",))
    upload(queue.service)
    queue.save(b"two")
    queue.target["now"] = first
    upload(queue.service)
    assert queue.service.status("p1")["items"][0]["conflict"] is False
    assert sorted(f["parents"][0] for f in google.named("HK-1001_p1.pdf")) == sorted([queue.folder, second])


def test_a_save_without_a_drive_folder_no_longer_says_saved_in_drive(queue, google):
    queue.save(b"one")
    assert upload(queue.service) == ("done", "")
    queue.target["now"] = None
    queue.save(b"two")
    assert queue.service.enqueue("p1") == "disabled"
    assert queue.service.status("p1")["items"] == [] and queue.make().status("p1")["items"] == []


def test_deleted_in_drive_is_uploaded_again(queue, google):
    queue.save(b"one")
    upload(queue.service)
    google.named("HK-1001_p1.pdf")[0]["trashed"] = True
    del google.files[google.named("HK-1001_p1.hkai")[0]["id"]]
    assert upload(queue.service) == ("done", "")
    assert [f["trashed"] for f in google.named("HK-1001_p1.pdf")] == [True, False] and len(google.named("HK-1001_p1.hkai")) == 1


def test_a_damaged_queue_file_is_kept_and_nothing_is_duplicated(queue, google, root):
    queue.save(b"one")
    upload(queue.service)
    (root / "uploads.json").write_text("{", encoding="utf-8")
    fresh = queue.make()
    assert fresh.status()["items"] == [] and list(root.glob("uploads-unreadable-*.json"))
    assert upload(fresh) == ("done", "")
    assert len(google.named("HK-1001_p1.pdf")) == 1


def test_the_background_worker_uploads_and_ends(queue, google, root):
    queue.save(b"one")
    queue.save(b"other", "p2", "")
    service = DriveUploadService(queue.service._drive, lambda: queue.target["now"], lambda pid: queue.projects / pid, root)
    service.enqueue("p1")
    service.enqueue("p2")
    deadline = time.time() + 10
    while time.time() < deadline and any(item["state"] != "done" for item in service.status()["items"]):
        time.sleep(0.02)
    service.stop()
    assert {item["state"] for item in service.status()["items"]} == {"done"}
    assert len(google.named("p2.hkai")) == 1, "without a drawing name the project ID is used"


def test_the_token_is_only_sent_to_google(queue, google):
    queue.save(b"one")
    google.trouble.append(("POST /upload", httpx.Response(200, headers={"Location": "https://evil.example/upload"})))
    assert upload(queue.service) == ("waiting", "busy")
    google.trouble.append(("POST /upload", httpx.Response(200, headers={"Location": "https://googleapis.com.evil.example/"})))
    queue.service.process("p1")
    assert state(queue.service) == ("waiting", "busy")


# -- the whole way: save, edit elsewhere, open again --
def _save(client: TestClient, project_id: str, scale: float = 1.0) -> dict:
    import fitz

    document = fitz.open()
    document.new_page(width=300, height=200)
    payload = {"project_id": project_id, "selected_page": 1, "overlay_scale": scale, "samples": [], "project_name": "HK-1001",
               "source_drive_file_id": "file0000000001"}
    answer = client.post("/api/project/save", data={"project_id": project_id, "payload_json": json.dumps(payload)},
                         files={"source_pdf": ("source.pdf", document.tobytes(), "application/pdf")})
    answer.raise_for_status()
    return answer.json()["artifacts"]


def test_save_uploads_and_the_project_opens_again_from_drive(main_pc, google, workstation, tmp_path):
    import shutil

    results = google.folder("results", google.root)
    sign_in(main_pc, google)
    assert _save(main_pc, "job1")["google_upload"] == {"status": "disabled"}
    main_pc.post("/api/settings", json={"google_export_folder": results}).raise_for_status()
    assert _save(main_pc, "job1", 1.5)["google_upload"] == {"status": "queued"}
    workstation.uploads.process("job1")
    assert main_pc.get("/api/google/uploads", params={"project_id": "job1"}).json()["items"][0]["state"] == "done"
    archive, = google.named("HK-1001_job1.hkai")
    assert zipfile.is_zipfile(io.BytesIO(google.content[archive["id"]]))

    listed = main_pc.get("/api/google/projects", params={"query": "hk-1001"}).json()["files"]
    assert [item["path"] for item in listed] == [archive["id"]]
    def opened() -> dict:
        answer = main_pc.post("/api/google/projects/open", json={"file_id": archive["id"]})
        assert answer.status_code == 200, answer.text
        return answer.json()

    assert opened() == {"project_id": "job1", "result": "same"}

    # Lost on this PC: it comes back, and later saves go to the same Drive files.
    shutil.rmtree(tmp_path / "projects" / "job1")
    assert opened() == {"project_id": "job1", "result": "imported"}
    assert opened() == {"project_id": "job1", "result": "same"}
    loaded = main_pc.get("/api/project/load/job1").json()
    assert (loaded["overlay_scale"], loaded["project_name"], loaded["source_drive_file_id"]) == (1.5, "HK-1001", "file0000000001")
    _save(main_pc, "job1", 2.0)
    # Not uploaded yet, so the local version is the newer one and is not replaced.
    assert opened() == {"project_id": "job1", "result": "local_newer"}
    workstation.uploads.process("job1")
    assert len([f for f in google.files.values() if f["appProperties"]]) == 2

    # Changed elsewhere while this PC has its own version: opened as a copy.
    other = google.content[archive["id"]]
    _save(main_pc, "job1", 3.0)
    workstation.uploads.process("job1")
    google.set_content(archive["id"], other)
    copy = opened()
    assert copy["result"] == "copy" and copy["project_id"].startswith("job1-drive-")
    assert main_pc.get(f"/api/project/load/{copy['project_id']}").json()["overlay_scale"] == 2.0
    assert main_pc.get("/api/project/load/job1").json()["overlay_scale"] == 3.0


def test_adopting_a_project_keeps_one_pdf_after_moving_to_a_new_pc(main_pc, google, workstation, root, tmp_path):
    import shutil

    results = google.folder("results", google.root)
    sign_in(main_pc, google)
    main_pc.post("/api/settings", json={"google_export_folder": results}).raise_for_status()
    _save(main_pc, "job1")
    workstation.uploads.process("job1")
    # A new PC knows neither the project nor the earlier uploads.
    shutil.rmtree(tmp_path / "projects" / "job1")
    workstation.uploads._files.clear()
    workstation.uploads._items.clear()
    archive, = google.named("HK-1001_job1.hkai")
    main_pc.post("/api/google/projects/open", json={"file_id": archive["id"]}).raise_for_status()
    _save(main_pc, "job1", 2.0)
    workstation.uploads.process("job1")
    assert main_pc.get("/api/google/uploads").json()["items"][0]["conflict"] is False
    assert len([f for f in google.files.values() if f["appProperties"]]) == 2


def test_only_real_projects_in_the_save_folder_can_be_opened(main_pc, google, workstation):
    results = google.folder("results", google.root)
    broken = google.add("broken.hkai", results, b"not a zip", "application/octet-stream")
    elsewhere = google.add("elsewhere.hkai", google.root, b"PK", "application/octet-stream")
    sign_in(main_pc, google)
    answer = main_pc.get("/api/google/projects")
    assert answer.status_code == 404 and answer.json()["detail"] == "google:no_folder"
    main_pc.post("/api/settings", json={"google_export_folder": results}).raise_for_status()
    answer = main_pc.post("/api/google/projects/open", json={"file_id": broken})
    assert answer.status_code == 400 and answer.json()["detail"] == "google:not_a_project"
    assert main_pc.post("/api/google/projects/open", json={"file_id": elsewhere}).status_code == 404
    assert TestClient(main_pc.app, client=MAIN_PC).post("/api/google/projects/open", json={"file_id": broken}).status_code == 423


def test_a_full_disk_for_the_queue_does_not_undo_a_save(main_pc, google, workstation, monkeypatch):
    sign_in(main_pc, google)
    main_pc.post("/api/settings", json={"google_export_folder": google.folder("results", google.root)}).raise_for_status()
    monkeypatch.setattr("app.services.drive_upload_service.write_json", lambda *_: (_ for _ in ()).throw(OSError("full")))
    artifacts = _save(main_pc, "job1")
    assert artifacts["google_upload"] == {"status": "failed"} and artifacts["project"]["status"] == "saved"
