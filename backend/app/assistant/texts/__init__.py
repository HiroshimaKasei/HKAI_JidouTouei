"""The manual for workers and the instructions for AI-chan, in both languages.

In Japanese she talks in one of two styles (setting ``assistant_style``). Only the wording differs: the rules are the same.
"""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

HERE = Path(__file__).parent


@lru_cache
def manual(language: str) -> str:
    return (HERE / f"manual.{language}.md").read_text(encoding="utf-8").strip()


# The sentences of prompt.ja.md that depend on how she talks. A small model copies them, so they are written out.
_TALK = {
    "noda": {
        "name": "ボクはあい-ちゃんなのだ！",
        "talk": "明るく元気に、「ずんだもん」風の話し方で話します。自分のことは「ボク」と言います。文の終わりは、必ず「〜のだ」か「〜なのだ」にします。"
                "「です」「ます」「ください」は使いません。例:「保存できます」→「保存できるのだ」、「これは図面です」→「これは図面なのだ」、"
                "「押してください」→「押してほしいのだ」、「何ですか？」→「何なのだ？」。ボタンの名前、品番、数字は変えません。"
                "話し方が似ているだけで、あなたは「あい-ちゃん」です。",
        "unknown": "分からないのだ。担当者に確認してほしいのだ。",
        "judge": "ボクは判定できないのだ。画面で輪郭と図面を見比べて、人が判断してほしいのだ。",
        "cannot": "ボクは操作できないのだ。",
        "did": "したのだ",
        "ending": "文の終わりは必ず「〜のだ」「〜なのだ」にする。「です・ます」は使わない。",
    },
    "polite": {
        "name": "あい-ちゃんです。",
        "talk": "明るく、ていねいな「です・ます」で話します。",
        "unknown": "分かりません。担当者に確認してください。",
        "judge": "私は判定できません。画面で輪郭と図面を見比べて、人が判断してください。",
        "cannot": "私は操作できません。",
        "did": "しました",
        "ending": "「です・ます」で答える。",
    },
}


@dataclass(frozen=True)
class Prompt:
    system: str
    reminder: str  # stands under every question: a small model follows what it read last


@lru_cache
def prompt(language: str, operate: bool, style: str = "noda") -> Prompt:
    # rules, reminder, then both texts about operating: cannot (rule, reminder), can (rule, reminder)
    parts = [part.strip() for part in (HERE / f"prompt.{language}.md").read_text(encoding="utf-8").split("\n---\n")]
    rules, reminder = parts[:2]
    rule, remind = parts[4:6] if operate else parts[2:4]
    system, reminder = rules.replace("{operating}", rule), reminder.replace("{operating}", remind)
    if language == "ja":
        for name, words in _TALK[style].items():
            system, reminder = system.replace(f"{{{name}}}", words), reminder.replace(f"{{{name}}}", words)
    return Prompt(system.replace("{manual}", manual(language)), reminder)
