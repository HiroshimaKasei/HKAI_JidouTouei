from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.state import operator_session_service

router = APIRouter(prefix="/api/session", tags=["session"])


class ClaimRequest(BaseModel):
    client_id: str = ""


@router.post("/claim")
def claim_session(payload: ClaimRequest) -> dict[str, str]:
    return {"token": operator_session_service.claim(payload.client_id)}
