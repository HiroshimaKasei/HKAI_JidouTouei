"""The commands of this program. Answers never contain folders of this PC, accounts, pictures or keys.

An outline is accepted only by a person who sees it and says はい. Nothing here moves a sample, deletes, changes a setting, or
says whether a part is good.
"""
from __future__ import annotations

from datetime import datetime
import json
from typing import TYPE_CHECKING, Any

from fastapi import HTTPException
from pydantic import Field

from app import state as app_state
from app.assistant import texts
from app.assistant.core import CommandError, Inputs, Question, command, fold

if TYPE_CHECKING:
    from app.assistant.service import Assistant

MAX_ROWS = 30


class Search(Inputs):
    text: str = Field("", max_length=200, description="Part number or part of the name; empty = all")
    limit: int = Field(10, ge=1, le=MAX_ROWS)


class DrawingChoice(Inputs):
    drawing: str = Field(min_length=1, max_length=200, description="Part number or file name, as the person said it")


class ProjectChoice(Inputs):
    project: str = Field(min_length=1, max_length=200, description="Id or name (part number) of a saved inspection")


class ManualChoice(Inputs):
    language: str = Field("ja", pattern="^(ja|en)$")


def _daily_check() -> dict[str, Any] | str:
    check = app_state.daily_check.status()
    if not check["ready"]:
        return "cannot be done yet: the size of a pixel has to be calibrated (設定 > カメラ・校正, step 5)"
    last = check["today"]
    if last is None:
        return "not done yet today"
    return {"result": last["result"].upper(), "at": last["at"], "measured_mm": last["side_mm"], "should_be_mm": last["size_mm"], "tolerance_mm": last["tolerance_mm"]}


# -- looking ---------------------------------------------------------------------------------------
@command("get_status", "R", "Is everything in order now: camera, today's daily check (日常点検), SAM model, graphics card, results waiting for Google Drive, "
         "program version, the assistant.")
def get_status(assistant: Assistant, _inputs: Inputs) -> dict[str, Any]:
    from app.routers.settings import program_version

    camera, sam = app_state.camera_service.status(), app_state.sam_service.gpu_status()
    uploads = app_state.google.uploads.status()
    return {
        "camera": {
            "connected": camera["camera_connected"],
            "picture_from": "a picture file" if camera["mode"] == "test" else "the camera",
            "name": camera["camera_name"],
            "problem": camera["last_error"] or None,
            "rotation_degrees": camera["orientation_deg"],
        },
        "outlining": {
            "model": sam["model_label"],
            "runs_on": "graphics card" if sam["active_device"] == "cuda" else "processor",
            "problem": sam["error"] or None,
        },
        "graphics_card": assistant.graphics(),
        "daily_check_today": _daily_check(),
        "google_drive": {"used": uploads["enabled"], "not_sent_yet": sum(uploads["counts"].values())},
        "program_version": program_version() or None,
        "assistant": {"state": assistant.local.state, "may_operate": app_state.settings_service.get().assistant_operate},
        "screen": assistant.screen_age_text(),
    }


@command("get_inspection", "R", "The inspection open on the screen now: drawing, samples with position and style, what is not saved yet.")
def get_inspection(assistant: Assistant, _inputs: Inputs) -> dict[str, Any]:
    screen = assistant.screen
    if screen is None:
        raise CommandError("no_screen", "the program window has not reported anything yet")
    data = screen.model_dump(exclude={"language"})
    for sample in data["samples"]:
        sample["position_unit"] = "display pixels on the drawing, not mm"
    return data | {"screen": assistant.screen_age_text()}


@command("get_gpu_memory", "R", "Memory of the graphics card in GB: total, used, free, and how much of it the assistant and SAM use.")
def get_gpu_memory(assistant: Assistant, _inputs: Inputs) -> dict[str, Any]:
    return assistant.graphics() or {"graphics_card": "no NVIDIA graphics card was found"}


@command("get_settings", "R", "The settings that matter for the work: where drawings come from, where results go, automatic outline, "
         "SAM model, automatic update. Without folder names and accounts.")
def get_settings(_assistant: Assistant, _inputs: Inputs) -> dict[str, Any]:
    s = app_state.settings_service.get()
    drive = s.drawing_source == "google"
    return {
        "drawings_from": "Google Drive" if drive else "a folder of this PC",
        "drawing_folder_is_set": bool(s.google_drawings_folder if drive else s.drawings_dir),
        "drawings_can_be_opened_by": {"both": "part number or PDF file", "folder": "part number", "upload": "PDF file"}[s.drawing_selection],
        "projection_drawings_are_times_larger_than_the_part": s.drawing_scale,
        "results_always_on_this_pc": True,
        "results_also_to_google_drive": bool(s.google_export_folder),
        "results_also_copied_to_a_folder": bool(s.export_dir),
        "automatic_outline": s.auto_outline,
        "sam_model": app_state.sam_service.gpu_status()["model_label"],
        "automatic_update": s.auto_update,
    }


@command("search_drawings", "R", "Drawing PDFs that can be opened, by part number or file name.", Search)
def search_drawings(_assistant: Assistant, inputs: Search) -> dict[str, Any]:
    found = _drawings(inputs.text)
    return {
        "found": len(found["drawings"]), "more_than_shown": found["truncated"] or len(found["drawings"]) > inputs.limit,
        "drawings": [{"name": d["name"], "folder": d.get("folder") or None} for d in found["drawings"][:inputs.limit]],
    }


@command("search_projects", "R", "Saved inspections (projects) on this PC, newest first, by part number, name or id.", Search)
def search_projects(_assistant: Assistant, inputs: Search) -> dict[str, Any]:
    rows = _projects(inputs.text)
    return {"found": len(rows), "inspections": rows[:inputs.limit]}


@command("get_project", "R", "One saved inspection: drawing, samples, whether a result PDF exists.", ProjectChoice)
def get_project(_assistant: Assistant, inputs: ProjectChoice) -> dict[str, Any]:
    row = _one_project(inputs.project)
    folder = app_state.project_service.project_dir(row["id"])
    saved = app_state.project_service.load_json(row["id"])
    return row | {
        "page": saved.get("selected_page"),
        "has_result_pdf": (folder / "result.pdf").is_file(),
        "samples": [{
            "id": s.get("sample_id"), "page": s.get("page_number", 1), "shown": (s.get("transform") or {}).get("visible", True),
            "rotation_degrees": (s.get("transform") or {}).get("rotation_deg"), "mirrored": (s.get("transform") or {}).get("mirrored", False),
        } for s in saved.get("samples", [])],
    }


@command("get_manual", "R", "The manual for workers.", ManualChoice)
def get_manual(_assistant: Assistant, inputs: ManualChoice) -> dict[str, Any]:
    return {"manual": texts.manual(inputs.language)}


# -- operating: every one of these is asked on the screen first ---------------------------------------
@command("take_picture", "O", "Press the capture button: takes a picture, and the outline of the part is proposed if that is switched on. "
         "Whether an outline waits for a person stands in the answer.")
def take_picture(_assistant: Assistant, _inputs: Inputs) -> Question:
    return Question("撮影しますか？", "Capture a picture now?", "capture")


@command("accept_outline", "O", "Accept the outline that is proposed on the screen (マスクを確定); it becomes a sample of the inspection. Only when a person told "
         "you to: they compare it with the part on the screen, you cannot see it.")
def accept_outline(assistant: Assistant, _inputs: Inputs) -> Question:
    screen = assistant.screen
    if screen is None or not screen.outline_waits_for_a_person:
        raise CommandError("refused", "no outline waits on the screen. Capture a picture first")
    if not screen.outline_id:
        raise CommandError("refused", "the outline cannot be seen now, another page is open. The person has to open the inspection page first")
    return Question("画面の輪郭は、部品の形と合っていますか？ この輪郭で確定しますか？", "Does the outline on the screen follow the part? Accept it?",
                    "accept_outline", {"outline": screen.outline_id})


@command("open_drawing", "O", "Open a drawing and start a new inspection with it.", DrawingChoice)
def open_drawing(_assistant: Assistant, inputs: DrawingChoice) -> Question:
    found = _drawings(inputs.drawing)["drawings"]
    exact = [d for d in found if fold(d["name"]) == fold(inputs.drawing)]
    rows = exact or found
    if not rows:
        raise CommandError("not_found", "there is no drawing with this number or name")
    if len(rows) > 1:
        raise CommandError("several", "several drawings fit. Ask which one", drawings=[d["name"] for d in rows[:8]], found=len(rows))
    drawing = rows[0]
    return Question(f"図面「{drawing['name']}」を開いて、新しい検査を始めますか？", f"Open the drawing \"{drawing['name']}\" and start a new inspection?",
                    "open_drawing", {"drawing": drawing})


@command("open_project", "O", "Open a saved inspection.", ProjectChoice)
def open_project(_assistant: Assistant, inputs: ProjectChoice) -> Question:
    row = _one_project(inputs.project)
    title = f"{row['name'] or row['id']}（{row['saved_at']}）"
    return Question(f"保存した検査「{title}」を開きますか？", f"Open the saved inspection \"{title}\"?", "open_project", {"project_id": row["id"]})


@command("save_project", "O", "Save the inspection that is open on the screen.")
def save_project(assistant: Assistant, _inputs: Inputs) -> Question:
    screen = assistant.screen
    if screen is None or not (screen.drawing or screen.samples):
        raise CommandError("refused", "there is no inspection to save")
    return Question(f"検査「{screen.drawing or screen.project_id}」を保存しますか？", f"Save the inspection \"{screen.drawing or screen.project_id}\"?",
                    "save")


# -- helpers -----------------------------------------------------------------------------------------
def _drawings(text: str) -> dict[str, Any]:
    from app.routers.drawings import search_drawings as search

    try:
        return search(text)
    except HTTPException as exc:
        raise CommandError("refused", str(exc.detail)) from None


_known: dict[str, tuple[int, dict[str, Any]]] = {}  # project file -> (its time, its row): reading them all takes a while


def _projects(text: str) -> list[dict[str, Any]]:
    needle, rows = fold(text), []
    for project_id in app_state.project_service.list_projects():
        try:
            path = app_state.project_service.project_dir(project_id) / "project.json"
            changed = path.stat().st_mtime_ns
            hit = _known.get(str(path))
            if hit is None or hit[0] != changed:
                saved = json.loads(path.read_text(encoding="utf-8"))
                row = {"id": project_id, "name": saved.get("project_name") or "",
                       "saved_at": datetime.fromtimestamp(changed / 1e9).strftime("%Y-%m-%d %H:%M"), "sample_count": len(saved.get("samples", []))}
                hit = _known[str(path)] = (changed, row)
        except (OSError, ValueError, AttributeError):
            continue
        if not needle or needle in fold(hit[1]["name"]) or needle in fold(project_id):
            rows.append(hit)
    return [dict(row) for _changed, row in sorted(rows, key=lambda hit: hit[0], reverse=True)]


def _one_project(text: str) -> dict[str, Any]:
    rows = _projects(text)
    exact = [r for r in rows if r["id"] == text] or [r for r in rows if fold(r["name"]) == fold(text)]
    rows = exact or rows
    if not rows:
        raise CommandError("not_found", "there is no saved inspection with this name")
    if len(rows) > 1:
        raise CommandError("several", "several saved inspections fit. Ask which one (by its date)", inspections=rows[:8], found=len(rows))
    return rows[0]
