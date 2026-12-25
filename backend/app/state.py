from __future__ import annotations

from app.assistant.service import Assistant
from app.services.calibration_service import CalibrationService
from app.services.camera_service import CameraService
from app.services.contour_service import ContourService
from app.services.daily_check import DailyCheck
from app.services.google_services import GoogleServices, upload_target
from app.services.model_download import ModelDownloads
from app.services.operator_session_service import OperatorSessionService
from app.services.project_service import ProjectService
from app.services.sam_service import SamService
from app.services.settings_service import SettingsService


calibration_service = CalibrationService()
camera_service = CameraService(flatten=calibration_service.flatten, plate_id=calibration_service.plate_id, mm_per_px=calibration_service.mm_per_px)
contour_service = ContourService()
project_service = ProjectService()
settings_service = SettingsService()
sam_service = SamService(
    model_id=settings_service.get().sam_model,
    device=settings_service.get().sam_device,
)
daily_check = DailyCheck(lambda: settings_service.get(), camera_service, sam_service, calibration_service)
model_downloads = ModelDownloads(sam_service.checkpoint_arrived)
google = GoogleServices(lambda: upload_target(settings_service.get()), project_service.project_dir)
operator_session_service = OperatorSessionService()
assistant = Assistant(lambda: settings_service.get())
# SAM comes first on the graphics card.
sam_service.graphics_turn = assistant.local.step_aside
sam_service.make_room = assistant.local.give_way
