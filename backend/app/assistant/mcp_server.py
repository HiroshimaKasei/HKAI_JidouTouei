"""The MCP server at ``/mcp`` (Streamable HTTP), a thin layer over :class:`app.assistant.service.Assistant`. After HKAI_AIKENSA.

* Off by default: then ``/mcp`` answers 404 and the ``mcp`` package is not even imported.
* Only programs on this PC: other PCs are refused by ``app.main``, web pages in a browser (an ``Origin`` header) here.
* ``/mcp?access=read`` limits a connection to looking.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from typing import TYPE_CHECKING, Any

from starlette.concurrency import run_in_threadpool
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.types import Receive, Scope, Send

from app.assistant.core import Caller, CommandError

if TYPE_CHECKING:
    from app.assistant.service import Assistant

log = logging.getLogger(__name__)

NAME = "hkai-projection"
TITLE = "AI自動投影"
VERSION = "1.0"
MAX_SESSIONS = 32
_HOSTS = ["127.0.0.1:*", "localhost:*", "[::1]:*", "127.0.0.1", "localhost", "[::1]"]

INSTRUCTIONS = """\
AI自動投影 is the program of the AI自動投影機, an AI-assisted projection machine (get_manual tells more). It lays the outline of a product cross-section, taken with a camera, over its drawing PDF so that a person can
compare them. These commands read its state and, when switched on, operate it. Operating commands open a question on its
screen; a person there answers はい / いいえ within 30 seconds. If a command answers "not done", nothing happened: say so, and
do not repeat it unless the person asks. Never guess a drawing or an inspection: when several match, ask which one.
The program does not judge: never say from this data that a part passes, fails, or has a certain size. Positions are display
pixels, and an outline drawn at true size is not a measurement. A usual inspection: open_drawing, take_picture, a person
compares the proposed outline with the part on the screen, accept_outline, save_project. Never call accept_outline before the
person has told you that the outline is right: you cannot see it, and each step has its own はい.
Moving or deleting samples, changing settings and pictures are not available."""


def build_server(assistant: Assistant) -> Any:
    import mcp_types as types
    from mcp.server.lowlevel import Server

    def caller(ctx: Any) -> Caller:
        params = ctx.session.client_params
        name = "".join(c for c in (params.client_info.name if params else "") if c.isprintable()).strip()[:40] or "agent"
        request = ctx.request if isinstance(ctx.request, Request) else None
        read_only = request is not None and request.query_params.get("access") == "read"
        return Caller(name, frozenset({"R"} if read_only else {"R", "O"}))

    async def list_tools(ctx: Any, _params: Any) -> types.ListToolsResult:
        return types.ListToolsResult(tools=[types.Tool(
            name=cmd.name,
            description=cmd.description + (" A person must confirm it on the screen." if cmd.kind == "O" else ""),
            input_schema=cmd.schema(),
            annotations=types.ToolAnnotations(read_only_hint=cmd.kind == "R", destructive_hint=False, open_world_hint=False),
        ) for cmd in assistant.available(caller(ctx))])

    async def call_tool(ctx: Any, params: types.CallToolRequestParams) -> types.CallToolResult:
        failed = False
        try:
            data = await run_in_threadpool(assistant.run, params.name, params.arguments, caller(ctx))
        except CommandError as exc:
            data, failed = {"done": False, "code": exc.code, "message": exc.message, **exc.data}, True
        return types.CallToolResult(content=[types.TextContent(type="text", text=json.dumps(data, ensure_ascii=False, default=str))],
                                    is_error=failed)

    return Server(NAME, version=VERSION, title=TITLE, instructions=INSTRUCTIONS, on_list_tools=list_tools, on_call_tool=call_tool)


class McpEndpoint:
    """ASGI app of the route ``/mcp``. The session manager starts with the first request while the server is switched on,
    in a task of its own, and ends when the program stops."""

    def __init__(self, assistant: Assistant) -> None:
        self.assistant = assistant
        self._manager: Any = None
        self._task: asyncio.Task[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        refusal = self._refuse(Request(scope))
        if refusal is not None:
            await refusal(scope, receive, send)
            return
        manager = await self._start()
        await manager.handle_request(scope, receive, send)

    def _refuse(self, request: Request) -> JSONResponse | None:
        if not self.assistant.settings().mcp_enabled:
            return JSONResponse({"detail": "The MCP server is switched off on this PC"}, 404)
        if "origin" in request.headers:
            return JSONResponse({"detail": "The MCP server does not answer web pages"}, 403)
        if request.method == "GET":
            # No stream for messages from the server: there are none, and an open stream would delay closing the program.
            return JSONResponse({"detail": "POST only"}, 405, headers={"Allow": "POST, DELETE"})
        return None

    async def _start(self) -> Any:
        loop = asyncio.get_running_loop()
        if self._manager is None or self._loop is not loop:
            from mcp.server.streamable_http_manager import StreamableHTTPSessionManager
            from mcp.server.transport_security import TransportSecuritySettings

            manager = StreamableHTTPSessionManager(
                build_server(self.assistant), security_settings=TransportSecuritySettings(allowed_hosts=_HOSTS, allowed_origins=[]),
                max_sessions=MAX_SESSIONS)
            ready = asyncio.Event()

            async def serve() -> None:
                async with manager.run():
                    ready.set()
                    await asyncio.Event().wait()  # until cancelled by stop()

            self._loop, self._manager = loop, manager
            self._task = asyncio.create_task(serve(), name="mcp-server")
            self._ready = ready
            log.info("MCP server started at /mcp")
        await self._ready.wait()
        return self._manager

    async def stop(self) -> None:
        task, self._task, self._manager = self._task, None, None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
