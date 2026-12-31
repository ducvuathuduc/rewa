"""Labels for a small printer: options by name, functions that belong to a class, and a salt that nobody sees."""

import random
import re
from abc import ABC as Base
from hashlib import sha256
from os import urandom
from typing import Any, Generic, TypeVar

T = TypeVar("T")
text_type = type("")
SALT = urandom(16)


class Label(text_type):
    """A text that is ready to be printed."""


class Titled:
    def title(self) -> str:
        return self.words[0].upper() if self.words else "-"


class Words:
    def __init__(self, words: list[str]):
        self.words = words


class Shelf(Titled, Words):
    def size(self) -> int:
        return len(self.words)

    def longest(self) -> str:
        return max(self.words, key=len, default="")


class Heap(Base, Generic[T]):
    def __init__(self, words: list[str]):
        self.words = words


class Pile(Heap[str]):
    def top(self) -> str:
        return self.words[-1] if self.words else "-"


class Page:
    @staticmethod
    def height(rows: int) -> int:
        return rows * 12 if 0 < rows < 1000 else 0


class Font:
    @classmethod
    def info(cls, name: str, short: bool = False) -> str:
        return name.upper()[:3] if short else name.upper()

    @staticmethod
    def height(name: str) -> int:
        return len(name) + 1


def _checked(settings):
    case = settings.get("case")
    if case not in [None, "upper", "lower"]:
        raise ValueError("case: " + str(case))
    settings["mark"] = "!" if settings.get("loud", False) else ""
    return settings


def framed(text: str, width: int = 5, fill: str = "*") -> Label:
    return Label((text + fill)[:width])


def draw(text: str, **options: Any) -> Label:
    """Hands its options on to `framed`."""
    return framed(text, **options)


def label(text: str, **options) -> str:
    """Reads its options itself and in `_checked`."""
    limit = options.pop("limit", 8)
    options = _checked(options)
    out = text[:limit] + options["mark"]
    if options.get("case") == "upper":
        return out.upper()
    return out.lower() if options.get("case") == "lower" else out


def quoted(text: str) -> str:
    """Keeps what stands between quotes as it is, behind a hash with a salt."""
    parts = {}

    def hide(m):
        key = sha256(SALT + m[0].encode()).hexdigest()
        parts[key] = m[0]
        return key

    out = re.sub('"[^"]*"', hide, text).replace(" ", "_")
    for key, part in parts.items():
        out = out.replace(key, part)
    return out


def ticket(text: str) -> str:
    return text + sha256(SALT).hexdigest()[:8]


def coupon(text: str) -> str:
    return text + "".join(random.choice("ABCDEF") for _ in range(6))


def marked(text: str) -> str:
    """Puts a random mark in and takes it out again."""
    mark = f"@@{random.randrange(10**9)}@@"
    return text.replace(" ", mark).replace(mark, "+")


def merged(text: str, **options) -> str:
    return text + str(sorted({**options}))
