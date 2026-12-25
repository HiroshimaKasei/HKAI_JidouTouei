"""The manual for workers and the instructions for AI-chan, in both languages."""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

HERE = Path(__file__).parent


@lru_cache
def manual(language: str) -> str:
    return (HERE / f"manual.{language}.md").read_text(encoding="utf-8").strip()


@dataclass(frozen=True)
class Prompt:
    system: str
    reminder: str  # stands under every question: a small model follows what it read last


@lru_cache
def prompt(language: str, operate: bool) -> Prompt:
    # rules, reminder, then both texts about operating: cannot (rule, reminder), can (rule, reminder)
    parts = [part.strip() for part in (HERE / f"prompt.{language}.md").read_text(encoding="utf-8").split("\n---\n")]
    rules, reminder = parts[:2]
    rule, remind = parts[4:6] if operate else parts[2:4]
    return Prompt(rules.replace("{operating}", rule).replace("{manual}", manual(language)), reminder.replace("{operating}", remind))
