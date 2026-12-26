"""The sample library in Python; see tests/fixtures/kits/typescript/src/sample.ts."""

import math
import re
from collections import Counter
from typing import NamedTuple, Optional, TypedDict


class Line(TypedDict):
    name: str
    quantity: float
    price: float


class Range(NamedTuple):
    start: int
    end: int


class RangeError(Exception):
    pass


def slug(title: str, max: Optional[float] = None) -> str:
    out = ""
    for ch in title:
        c = ch.lower() if "A" <= ch <= "Z" else ch
        if "a" <= c <= "z" or "0" <= c <= "9":
            out += c
        elif out and not out.endswith("-"):
            out += "-"
    if max is not None and len(out) > max:
        out = out[: int(math.floor(max)) if max > 0 else 0]
    return out.removesuffix("-")


def median(values: list[float]) -> Optional[float]:
    ordered = sorted(v for v in values if math.isfinite(v))
    if not ordered:
        return None
    mid = len(ordered) // 2
    return ordered[mid] if len(ordered) % 2 == 1 else (ordered[mid - 1] + ordered[mid]) / 2


def word_count(text: str) -> dict[str, int]:
    return dict(Counter(w for w in text.split(" ") if w != ""))


def parse_range(spec: str) -> Range:
    m = re.fullmatch(r"([0-9]{1,9})-([0-9]{1,9})", spec)
    if m is None:
        raise ValueError(f"invalid range: {spec}")
    start, end = int(m[1]), int(m[2])
    if start > end:
        raise RangeError(f"range ends before it starts: {start} > {end}")
    return Range(start, end)


def total(lines: list[Line], discount: float = 0.0) -> float:
    amount = 0.0
    for line in lines:
        amount += line["quantity"] * line["price"]
    return amount - amount * discount


def chunk(items: list[str], size: float) -> list[list[str]]:
    if not size >= 1:
        raise RangeError("size must be at least 1")
    step = int(min(size, max(len(items), 1)))
    return [items[i : i + step] for i in range(0, len(items), step)]


def rotate(items: list[float]) -> None:
    if items:
        items.append(items.pop(0))


def initials(name: Optional[str]) -> Optional[str]:
    if name is None:
        return None
    return "".join(w[0] for w in name.split(" ") if w != "")


def digit_sum(n: int) -> int:
    return sum(int(c) for c in str(n) if c != "-")
