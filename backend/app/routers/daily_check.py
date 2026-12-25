from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any

from fastapi import APIRouter, Depends, HTTPException

from app import state as app_state
from app.routers._operator_guard import require_operator_lock

router = APIRouter(prefix="/api/daily-check", tags=["daily-check"])


@contextmanager
def measuring_errors() -> Iterator[None]:
    try:
        yield
    except FileNotFoundError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


@router.get("")
def status() -> dict[str, Any]:
    return app_state.daily_check.status()


@router.post("/measure")
def measure(_token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    """`outcome`: ok, ng, measured (the scale is not calibrated, so no judgement), not_found, cut_off, wrong_shape."""
    with measuring_errors():
        result = app_state.daily_check.measure()
    return {**result, "status": app_state.daily_check.status()}
