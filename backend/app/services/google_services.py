from __future__ import annotations

from pathlib import Path
from typing import Callable

from app.services.drive_upload_service import DriveUploadService, UploadTarget
from app.services.google_account import GoogleAccount
from app.services.google_drive import GoogleDrive, drawing_library, project_library
from app.services.settings_service import AppSettings


def upload_target(settings: AppSettings) -> UploadTarget | None:
    kinds = tuple(kind for kind, wanted in (("result_pdf", settings.export_result_pdf), ("project", settings.export_archive))
                  if wanted)
    return UploadTarget(settings.google_export_folder, kinds) if settings.google_export_folder and kinds else None


class GoogleServices:
    """Everything that talks to Google, built together so tests can replace it as one."""

    def __init__(self, target: Callable[[], UploadTarget | None], project_dir: Callable[[str], Path],
                 account: GoogleAccount | None = None, root: Path | None = None, background: bool = True) -> None:
        self.account = account or GoogleAccount(root)
        self.drive = GoogleDrive(self.account)
        self.drawings = drawing_library(self.drive)
        self.projects = project_library(self.drive)
        self.uploads = DriveUploadService(self.drive, target, project_dir, root, background)

    def forget_listings(self) -> None:
        self.drawings.forget()
        self.projects.forget()
