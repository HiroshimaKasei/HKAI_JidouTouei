"""Stands in for llama-server in the tests: the same protocol, answers by rule. After HKAI_AIKENSA.
Every question it gets is written to ``<log>``. Usage: fake_llama.py <port> <log>"""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import time
from typing import Any

PORT, LOG = int(sys.argv[1]), Path(sys.argv[2])
KEY = os.environ["LLAMA_API_KEY"]

# question -> (pieces of text, commands, seconds between pieces)
RULES: list[tuple[str, tuple[list[str], list[tuple[str, dict[str, Any]]], float]]] = [
    ("Call the tool now", ([], [("save_project", {})], 0)),
    ("検査をさがして", (["調べますね。"], [("search_projects", {"text": "828387"})], 0)),
    ("うそ", (["検査は 91", "73 件です。", "一覧を見てください。"], [], 0)),
    ("したふり", (["保存しました。"], [], 0)),
    ("だれのため", (["おまえのためなのだ！", "あなた方と、お前らと、君の検査を手伝うのだ。", "あなたらしい輪郭なのだ。", "田中君のお名前は変えないのだ。"], [], 0)),
    ("のだふり", (["保存したのだ！"], [], 0)),
    ("こわれて", (["むかし、", *["カメラ、"] * 300], [], 0.01)),
    ("画面をひらく", (["設定の画面です。"], [("show_button", {"page": "settings"})], 0)),
    ("撮影のやり方", ([], [("take_picture", {})], 0)),
    ("撮影して保存して", ([], [("take_picture", {}), ("save_project", {})], 0)),
    ("撮影して確定して", ([], [("take_picture", {}), ("accept_outline", {})], 0)),
    ("撮影して", ([], [("take_picture", {})], 0)),
    ("確定して", ([], [("accept_outline", {})], 0)),
    ("図面を開いて", ([], [("open_drawing", {"drawing": "828387"})], 0)),
    ("保存して", (["保存します:\n"], [], 0)),  # announces it, and does it when told to
    ("ながく", ([f"{a}{b}のはなし。\n" for a in "あいうえおかきくけこ" for b in "さしすせそたちつてとなにぬねの"], [], 0.05)),
]


def answer(body: dict[str, Any]) -> tuple[list[str], list[tuple[str, dict[str, Any]]], float]:
    last = body["messages"][-1]
    if last["role"] == "tool":
        data = last["content"]
        if data.startswith("DONE"):
            return ["しました。"], [], 0
        if data.startswith(("error", "NOT DONE")):
            return ["それは", "できません。"], [], 0
        found = json.loads(data).get("found") if data.startswith("{") else None
        return ["どうぞ。" if found is None else f"{found} 件あります。"], [], 0
    question = last["content"].partition("<question>")[2].partition("</question>")[0] or last["content"]
    before = body["messages"][-3 if len(body["messages"]) > 3 else -1]["content"]
    if "したふり" in before or "のだふり" in before:
        return ["保存しました。" if "したふり" in before else "保存したのだ！"], [], 0
    return next((out for words, out in RULES if words in question), (["わかりました。"], [], 0))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args: Any) -> None: ...

    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.headers["Authorization"] != f"Bearer {KEY}":
            self.send_response(401)
            self.end_headers()
            return
        write(body)
        self.send_response(200)
        self.end_headers()
        pieces, calls, wait = answer(body)
        try:
            for piece in pieces:
                self.send({"choices": [{"delta": {"content": piece}}]})
                time.sleep(wait)
            for i, (name, args) in enumerate(calls):
                self.send({"choices": [{"delta": {"tool_calls": [{"index": i, "id": f"c{i}", "function": {"name": name, "arguments": json.dumps(args)}}]}}]})
            self.send({"choices": [], "usage": {"prompt_tokens": 100, "completion_tokens": 10}, "timings": {"prompt_n": 5}})
            self.wfile.write(b"data: [DONE]\n\n")
        except OSError:
            write({"stopped": True})

    def send(self, data: dict[str, Any]) -> None:
        self.wfile.write(b"data: " + json.dumps(data).encode() + b"\n\n")
        self.wfile.flush()


def write(row: dict[str, Any]) -> None:
    with LOG.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
