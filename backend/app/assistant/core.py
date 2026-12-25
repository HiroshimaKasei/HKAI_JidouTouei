"""Commands: what an assistant (AI-chan, or an agent through MCP) may ask this program. After HKAI_AIKENSA.

R = looks only. O = something a worker does on the screen: the command only prepares a question. The page shows it,
a person answers はい / いいえ, and the page itself then does it, exactly as if the button had been pressed.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal
import unicodedata

from pydantic import BaseModel, ConfigDict

Kind = Literal["R", "O"]


def fold(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold() if c.isalnum())


class CommandError(Exception):
    """Not done; `code` is stable: off, unknown, bad_value, not_found, several, declined, expired, no_screen ..."""

    def __init__(self, code: str, message: str, **data: Any) -> None:
        super().__init__(message)
        self.code, self.message, self.data = code, message, data


@dataclass(frozen=True)
class Caller:
    name: str
    kinds: frozenset[Kind]
    own: bool = False  # AI-chan of this program, not an agent from outside


@dataclass(frozen=True)
class Question:
    """What the page asks, and what it does after はい (`action` with `args`, see App.tsx)."""

    ja: str
    en: str
    action: str
    args: dict[str, Any] = field(default_factory=dict)


class Inputs(BaseModel):
    model_config = ConfigDict(extra="forbid")


@dataclass(frozen=True)
class Command:
    name: str
    kind: Kind
    description: str
    inputs: type[Inputs]
    fn: Callable[..., Any]

    def schema(self) -> dict[str, Any]:
        return self.inputs.model_json_schema()


COMMANDS: dict[str, Command] = {}


def command(name: str, kind: Kind, description: str, inputs: type[Inputs] = Inputs) -> Callable[[Callable[..., Any]], Callable[..., Any]]:
    def register(fn: Callable[..., Any]) -> Callable[..., Any]:
        COMMANDS[name] = Command(name, kind, description, inputs, fn)
        return fn

    return register
