from __future__ import annotations

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.routing import Route

from app.config import FRONTEND_DIST_DIR
from app.routers import assistant, calibration, camera, daily_check, drawings, google, health, project, sam, session, settings, system
from app import state as app_state
from app.state import camera_service

app = FastAPI(title="AI自動投影 API", version="0.2.0")

# This PC only. The server listens on the loopback address; checking the name that was asked for as well stops a
# web page that points its own name at this PC.
LOCAL_NAMES = {"127.0.0.1", "localhost", "::1"}


@app.middleware("http")
async def only_this_pc(request: Request, call_next):
    client = request.client.host if request.client else ""
    if client not in LOCAL_NAMES or request.url.hostname not in LOCAL_NAMES:
        return JSONResponse(status_code=403, content={"detail": "This program can only be used on its own PC"})
    return await call_next(request)


app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:5173", "http://localhost:5173"],
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "X-Operator-Token"],
)

app.include_router(health.router)
app.include_router(session.router)
app.include_router(camera.router)
app.include_router(sam.router)
app.include_router(project.router)
app.include_router(settings.router)
app.include_router(calibration.router)
app.include_router(daily_check.router)
app.include_router(drawings.router)
app.include_router(google.router)
app.include_router(system.router)
app.include_router(assistant.router)


class Mcp:
    """For agents on this PC; switched off unless somebody turns it on in Settings."""

    async def __call__(self, scope, receive, send) -> None:
        await app_state.assistant.mcp(scope, receive, send)


app.router.routes.append(Route("/mcp", Mcp(), methods=["GET", "POST", "DELETE"]))


if FRONTEND_DIST_DIR.exists():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")


# index.html and the other unhashed files in the build root must be revalidated
# on every load; otherwise a browser can keep showing the previous UI after the
# frontend is rebuilt. Hashed files under /assets stay cacheable.
_REVALIDATE_HEADERS = {"Cache-Control": "no-cache"}


def _serve_spa_path(path: str) -> FileResponse:
    if path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Not found")

    index_file = FRONTEND_DIST_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(status_code=404, detail="Frontend build not found")

    if path:
        target = (FRONTEND_DIST_DIR / path).resolve()
        root = FRONTEND_DIST_DIR.resolve()
        if target.exists() and target.is_file() and root in target.parents:
            return FileResponse(path=target, headers=_REVALIDATE_HEADERS)

    return FileResponse(path=index_file, headers=_REVALIDATE_HEADERS)


@app.get("/")
def root() -> FileResponse:
    return _serve_spa_path("")


@app.get("/{full_path:path}", include_in_schema=False)
def spa_fallback(full_path: str) -> FileResponse:
    return _serve_spa_path(full_path)


@app.on_event("startup")
def on_startup() -> None:
    # Uploads that were still waiting when the program was closed.
    app_state.google.uploads.start()
    app_state.assistant.start()


@app.on_event("shutdown")
async def on_shutdown() -> None:
    await app_state.assistant.mcp.stop()
    app_state.assistant.close()
    app_state.google.uploads.stop()
    camera_service.shutdown()
