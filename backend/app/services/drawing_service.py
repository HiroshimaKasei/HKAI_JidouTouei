from __future__ import annotations

from datetime import datetime, timezone
import os
from pathlib import Path
import shutil
from typing import Any
import unicodedata
from uuid import uuid4

# A Drive or network folder can hold many files; stop walking after this many
# PDFs and tell the operator to narrow the search.
MAX_SCANNED_PDFS = 20000
MAX_RESULTS = 200
MAX_DRAWING_BYTES = 256 * 1024 * 1024
MAX_BROWSE_ENTRIES = 500


def _fold(text: str) -> str:
    # NFKC makes full-width input (ＡＢ１２) match half-width file names.
    return unicodedata.normalize("NFKC", text).casefold()


def list_drawings(root: Path, query: str = "") -> dict[str, Any]:
    """List PDF drawings under `root`, matched against the relative path."""
    needle = _fold(query.strip())
    matches: list[dict[str, Any]] = []
    scanned = 0
    truncated = False
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(name for name in dirnames if not name.startswith((".", "$")))
        for name in sorted(filenames):
            if not name.lower().endswith(".pdf") or name.startswith((".", "~$")):
                continue
            scanned += 1
            if scanned > MAX_SCANNED_PDFS:
                truncated = True
                break
            path = Path(dirpath) / name
            relative = path.relative_to(root).as_posix()
            if needle and needle not in _fold(relative):
                continue
            if len(matches) >= MAX_RESULTS:
                truncated = True
                continue
            try:
                stat = path.stat()
            except OSError:
                continue
            folder = Path(relative).parent.as_posix()
            matches.append({
                "path": relative,
                "name": Path(name).stem,
                "file_name": name,
                "folder": "" if folder == "." else folder,
                "size": stat.st_size,
                "modified": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(timespec="seconds"),
            })
        if scanned > MAX_SCANNED_PDFS:
            break
    matches.sort(key=lambda item: (_fold(item["name"]), item["path"]))
    return {"drawings": matches, "truncated": truncated}


def resolve_drawing(root: Path, relative: str) -> Path:
    """Return the PDF for a listed relative path; never leave `root`."""
    candidate = Path(relative)
    if (not relative or "\\" in relative or candidate.is_absolute() or candidate.drive
            or any(part in {"", ".", ".."} for part in candidate.parts)):
        raise ValueError("Invalid drawing path")
    if candidate.suffix.lower() != ".pdf":
        raise ValueError("Only PDF drawings can be opened")
    base = root.resolve()
    target = (base / candidate).resolve()
    if base not in target.parents:
        raise ValueError("Invalid drawing path")
    if not target.is_file():
        raise FileNotFoundError("Drawing not found")
    if target.stat().st_size > MAX_DRAWING_BYTES:
        raise ValueError("Drawing exceeds size limit")
    return target


def copy_artifacts(export_dir: Path, project_id: str, sources: dict[str, Path]) -> dict[str, Any]:
    """Copy finished local artifacts into the export folder.

    The local project folder stays authoritative. A copy that lands in a folder
    synced by Google Drive for desktop is uploaded by that program, not by this
    application, so the result only ever says "copied", never "uploaded".
    """
    copied: list[str] = []
    failed: list[str] = []
    error = ""
    for suffix, source in sources.items():
        name = f"{project_id}{suffix}"
        temporary = export_dir / f".{name}.{uuid4().hex}.tmp"
        try:
            shutil.copyfile(source, temporary)
            os.replace(temporary, export_dir / name)
            copied.append(name)
        except OSError as exc:
            failed.append(name)
            error = error or (exc.strerror or exc.__class__.__name__)
        finally:
            try:
                temporary.unlink(missing_ok=True)
            except OSError:
                pass
    status = "copied" if not failed else ("partial" if copied else "failed")
    return {"status": status, "files": copied, "failed": failed, "error": error}


def _drive_roots() -> list[dict[str, str]]:
    if os.name != "nt":
        return [{"name": "/", "path": "/"}]
    roots = []
    for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
        root = f"{letter}:\\"
        if os.path.isdir(root):
            roots.append({"name": root, "path": root})
    return roots


def browse_folders(path: str) -> dict[str, Any]:
    """List sub-folders for the main-PC folder chooser. Empty path lists drives."""
    if not path:
        return {"path": "", "parent": None, "folders": _drive_roots(), "truncated": False}
    current = Path(path)
    if not current.is_absolute() or not current.is_dir():
        raise FileNotFoundError("Folder not found")
    folders: list[dict[str, str]] = []
    truncated = False
    try:
        with os.scandir(current) as entries:
            for entry in entries:
                if entry.name.startswith((".", "$")):
                    continue
                try:
                    if not entry.is_dir():
                        continue
                except OSError:
                    continue
                if len(folders) >= MAX_BROWSE_ENTRIES:
                    truncated = True
                    break
                folders.append({"name": entry.name, "path": str(Path(entry.path))})
    except OSError as exc:
        raise PermissionError("Folder cannot be read") from exc
    folders.sort(key=lambda item: _fold(item["name"]))
    parent = "" if current.parent == current else str(current.parent)
    return {"path": str(current), "parent": parent, "folders": folders, "truncated": truncated}
