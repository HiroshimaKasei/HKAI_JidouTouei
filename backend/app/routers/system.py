from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException

from app.services import lifecycle

router = APIRouter(prefix="/api/system", tags=["system"])


@router.post("/quit")
def quit_program(x_hkai_window: str | None = Header(None)) -> dict[str, bool]:
    """Sent by the program window when it closes. The header keeps other web pages from doing it."""
    if not x_hkai_window:
        raise HTTPException(status_code=403, detail="Only the program window can stop the server")
    return {"ok": lifecycle.request_quit()}
