from __future__ import annotations

from collections.abc import AsyncIterator
import json
import queue
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from app import state as app_state
from app.assistant import voice_files
from app.assistant.chat import MAX_QUESTION
from app.assistant.llama import LlamaError
from app.assistant.local_ai import Refused
from app.assistant.service import Screen
from app.assistant.voice import MAX_SOUND
from app.routers._operator_guard import require_operator_lock

router = APIRouter(prefix="/api/assistant", tags=["assistant"])


class AskBody(BaseModel):
    conversation: str = Field(min_length=1, max_length=80)
    question: str = Field(min_length=1, max_length=MAX_QUESTION)
    language: str = Field("ja", pattern="^(ja|en)$")


class SpeakBody(BaseModel):
    text: str = Field(min_length=1, max_length=600)
    language: str = Field("ja", pattern="^(ja|en)$")


class VoiceBody(BaseModel):
    ears: str = Field(max_length=40)


class AnswerBody(BaseModel):
    yes: bool
    how: Literal["pressed", "spoken", "typed"] = "pressed"  # for the log


class FinishBody(BaseModel):
    ok: bool
    message: str = Field("", max_length=500)


class ForgetBody(BaseModel):
    conversation: str = Field(max_length=80)


def _status() -> dict[str, Any]:
    assistant, settings = app_state.assistant, app_state.settings_service.get()
    return {
        "enabled": settings.assistant_enabled, "operate": settings.assistant_operate, "style": settings.assistant_style, "mcp": settings.mcp_enabled,
        "state": assistant.local.state, "error": assistant.local.error,
        "graphics": assistant.graphics(), "card": assistant.card(), "download": assistant.local.download.status(),
        "voice": assistant.local.voice.status(),
    }


@router.get("/status")
def status() -> dict[str, Any]:
    return _status()


@router.get("/setup")
def setup() -> dict[str, Any]:
    """What the Settings page shows about the AI model."""
    local = app_state.assistant.local
    return {**_status(), **local.describe(), "voice_pack": local.voice.describe()}


@router.post("/screen")
def report_screen(screen: Screen, _token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    """The page tells every few seconds what it shows, and learns whether a question is open."""
    app_state.assistant.report(screen)
    return _status()


@router.post("/ask")
def ask(body: AskBody, _token: str = Depends(require_operator_lock)) -> StreamingResponse:
    """One JSON object per line; the last one is done, stopped or error."""
    try:
        events, stop = app_state.assistant.local.ask(body.conversation, body.question.strip(), body.language)
    except Refused as exc:
        raise HTTPException(status_code=409, detail=exc.code) from exc

    async def lines() -> AsyncIterator[str]:
        try:
            while True:
                try:
                    event = await run_in_threadpool(events.get, True, 0.5)
                except queue.Empty:
                    yield "\n"  # tells a closed page from a slow answer
                    continue
                yield json.dumps(event, ensure_ascii=False) + "\n"
                if event["type"] in ("done", "stopped", "error"):
                    return
        finally:
            stop.set()

    return StreamingResponse(lines(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store"})


@router.post("/stop")
def stop_answer(_token: str = Depends(require_operator_lock)) -> dict[str, bool]:
    app_state.assistant.local.stop_answer()
    return {"ok": True}


@router.post("/forget")
def forget(body: ForgetBody, _token: str = Depends(require_operator_lock)) -> dict[str, bool]:
    app_state.assistant.local.forget(body.conversation)
    return {"ok": True}


# -- her voice; the sound is neither stored nor logged --
async def _voice(fn: Any, *args: Any) -> Any:
    try:
        return await run_in_threadpool(fn, *args)
    except Refused as exc:
        raise HTTPException(status_code=409, detail=exc.code) from exc
    except LlamaError as exc:
        raise HTTPException(status_code=503, detail="failed") from exc


@router.post("/listen")
async def listen(request: Request, language: Literal["ja", "en"] = "ja", expect: Literal["name", "question", "answer"] = "name",
                 _token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    """One spoken sentence (16 kHz, 16 bit, mono). expect=name: only what is said with her name comes back."""
    sound = bytearray()
    async for chunk in request.stream():
        sound += chunk
        if len(sound) > MAX_SOUND:
            raise HTTPException(status_code=413, detail="At most 20 seconds")
    if not sound or len(sound) % 2:
        raise HTTPException(status_code=422, detail="16 kHz, 16 bit, mono")
    return await _voice(app_state.assistant.local.voice.hear, bytes(sound), language, expect)


@router.post("/speak", response_class=Response)
async def speak(body: SpeakBody, _token: str = Depends(require_operator_lock)) -> Response:
    """One sentence as sound (WAV)."""
    sound = await _voice(app_state.assistant.local.voice.say, body.text, body.language)
    return Response(sound, media_type="audio/wav", headers={"Cache-Control": "no-store"})


@router.post("/cards/{card_id}/answer")
def answer_card(card_id: str, body: AnswerBody, _token: str = Depends(require_operator_lock)) -> dict[str, bool]:
    """`accepted` false: the question is no longer open, so the page must not do anything."""
    return {"accepted": app_state.assistant.answer(card_id, body.yes, body.how)}


@router.post("/cards/{card_id}/finish")
def finish_card(card_id: str, body: FinishBody, _token: str = Depends(require_operator_lock)) -> dict[str, bool]:
    app_state.assistant.finish(card_id, body.ok, body.message)
    return {"ok": True}


@router.post("/retry")
def retry(_token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    local = app_state.assistant.local
    if app_state.settings_service.get().assistant_enabled:
        if local.state == "ready":
            local.voice.launch()  # only her voice failed
        else:
            local.launch()
    return _status()


@router.post("/download")
def download(_token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    local = app_state.assistant.local
    try:
        local.download.fetch(local.build())
    except Refused as exc:
        raise HTTPException(status_code=409, detail=exc.code) from exc
    return setup()


@router.post("/voice/download")
def download_voice(body: VoiceBody, _token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    if body.ears not in [item.id for item in voice_files.EARS]:
        raise HTTPException(status_code=404, detail="Unknown size")
    if voice_files.pack_files() is None:
        raise HTTPException(status_code=409, detail="python")
    if not app_state.assistant.local.download.fetch_voice(body.ears):
        raise HTTPException(status_code=409, detail="busy")
    return setup()


@router.post("/download/cancel")
def cancel_download(_token: str = Depends(require_operator_lock)) -> dict[str, Any]:
    app_state.assistant.local.download.cancel()
    return setup()
