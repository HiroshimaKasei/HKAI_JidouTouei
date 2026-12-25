from __future__ import annotations

import os
from pathlib import Path


APP_ID = "hkai-jidoutouei"

ROOT_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = ROOT_DIR / "data"
PROJECTS_DIR = DATA_DIR / "projects"
SETTINGS_FILE = DATA_DIR / "settings.json"
CAMERA_FILE = DATA_DIR / "camera.json"
STARTUP_FILE = DATA_DIR / "startup.json"
CALIBRATION_DIR = DATA_DIR / "calibration"
DAILY_CHECK_DIR = DATA_DIR / "daily_check"
GOOGLE_DIR = DATA_DIR / "google"
MODELS_DIR = ROOT_DIR / "models"
LOG_DIR = ROOT_DIR / "logs"
FRONTEND_DIST_DIR = ROOT_DIR / "frontend" / "dist"

# This PC only. Not port 8000: HKAI_AIKENSA uses that one, also on the same PC.
HOST = "127.0.0.1"
PORT = int(os.getenv("HKAI_PORT", "8020"))
