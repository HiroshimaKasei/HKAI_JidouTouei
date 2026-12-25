"""Bridge for programs that can only start an MCP server themselves, such as Claude Desktop.

    .venv\\Scripts\\python.exe backend\\mcp_connect.py            reading, and operating when it is switched on
    .venv\\Scripts\\python.exe backend\\mcp_connect.py --read     reading only

It speaks MCP over stdin and stdout and passes everything on to the running AI自動投影 of this PC. After HKAI_AIKENSA.
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable
from pathlib import Path
import sys
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))

import anyio
from mcp import Client
from mcp.server.lowlevel import Server
from mcp.server.stdio import stdio_server
import mcp_types as types

from app.assistant.mcp_server import INSTRUCTIONS, NAME, TITLE, VERSION
from app.config import HOST, PORT

OFF = ("AI自動投影 does not answer: it is not running, or its MCP server is switched off (設定 → あい-ちゃん). / "
       "AI自動投影 が起動していないか、MCP サーバーがオフです。")


def bridge(url: str) -> Server[Any]:
    async def forward(ctx: Any, request: Callable[[Client], Awaitable[Any]]) -> Any:
        """One short connection per request: the program may restart in between. The agent's own name goes along, so the
        question on the screen and the log name it."""
        params = ctx.session.client_params
        who = types.Implementation(name=params.client_info.name if params else "agent", version=VERSION)
        async with Client(url, client_info=who) as client:
            return await request(client)

    async def on_list(ctx: Any, _params: Any) -> types.ListToolsResult:
        return await forward(ctx, lambda client: client.list_tools())

    async def on_call(ctx: Any, params: types.CallToolRequestParams) -> types.CallToolResult:
        try:
            return await forward(ctx, lambda client: client.call_tool(params.name, params.arguments or {}))
        except Exception:  # connection refused, or 404 while it is switched off (also inside an exception group)
            return types.CallToolResult(content=[types.TextContent(type="text", text=OFF)], is_error=True)

    return Server(NAME, version=VERSION, title=TITLE, instructions=INSTRUCTIONS, on_list_tools=on_list, on_call_tool=on_call)


async def main() -> None:
    server = bridge(f"http://{HOST}:{PORT}/mcp" + ("?access=read" if "--read" in sys.argv[1:] else ""))
    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())


if __name__ == "__main__":
    anyio.run(main)
