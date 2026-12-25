"""Stands in for the voice process in the tests: the "sound" it gets is text (UTF-16), and what it says is text too.
After HKAI_AIKENSA. Usage: fake_voice.py <port> <cuda | cpu> <"no-cuda" to fail on the graphics card>"""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import sys
from typing import Any

KEY = os.environ["LLAMA_API_KEY"]
if sys.argv[2:4] == ["cuda", "no-cuda"]:
    sys.exit("Library cublas64_12.dll is not found")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args: Any) -> None: ...

    def _send(self, data: bytes) -> None:
        self.send_response(200 if self.headers["Authorization"] == f"Bearer {KEY}" else 401)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()

    def do_POST(self) -> None:
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path.startswith("/listen"):
            self._send(json.dumps({"text": body.decode("utf-16-le")}).encode())
        else:
            said = json.loads(body)
            self._send(f"{said['lang']} {said['style']} {said['text']}".encode())


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
