from __future__ import annotations

import argparse
import sys

from app import config
from app.desktop.window import run


def main() -> int:
    parser = argparse.ArgumentParser(description="AI自動投影 program window")
    parser.add_argument("--port", type=int, default=config.PORT)
    return run(f"http://127.0.0.1:{parser.parse_args().port}")


if __name__ == "__main__":
    sys.exit(main())
