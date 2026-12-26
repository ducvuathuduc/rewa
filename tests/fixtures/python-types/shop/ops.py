"""One Unit per kind of type; the classes are in models.py."""

from __future__ import annotations

from typing import TYPE_CHECKING, Dict, Iterable, Iterator, Literal, Mapping, MutableSequence, NewType, Optional, Sequence, TypeVar

from . import models as m
from .models import Account, Color, Item, Level, Line, Range, Step

if TYPE_CHECKING:
    from .models import Shape, Size, Tree

T = TypeVar("T")
Cents = NewType("Cents", int)
Basket = Dict[str, "list[Item]"]


def shift(r: Range, by: int) -> Range:
    return r._replace(start=r.start + by)


def flip(p: m.Pair) -> m.Pair:
    return m.Pair(p.right, p.left)


def bill(lines: list[Line]) -> float:
    return sum(line.get("price", 0.5) for line in lines)


def restock(item: Item, by: int) -> int:
    item.count += by
    item.tags.append("new")
    return item.count


def grow(size: Optional[Size]) -> Optional[Size]:
    return None if size is None else type(size)(size.w * 2, size.h)


def pay(accounts: MutableSequence[Account], cents: Cents) -> Account:
    for a in accounts:
        a.pay(cents)
    return accounts[0]


def paint(color: Color, level: Level, mode: Literal["fast", "slow"]) -> dict[Color, Level]:
    assert isinstance(color, Color) and isinstance(level, Level)
    return {color: Level.HIGH if mode == "fast" else level}


def follow(step: Step) -> Step:
    return Step.STOP if step is Step.START else Step.START


def area(shape: Shape) -> float:
    return shape.size**2 if isinstance(shape, m.Square) else 3 * shape.size**2


def deep(tree: Tree) -> int:
    return 1 + max((deep(c) for c in tree.children), default=0)


def counts(basket: Basket, only: Iterable[str]) -> Mapping[str, int]:
    return {k: sum(i.count for i in basket.get(k, [])) for k in only}


def swap(pair: tuple[int, str]) -> tuple[str, int]:
    n, text = pair
    assert isinstance(pair, tuple)
    return text, n


def chunks(xs: Sequence[T], n: int) -> Iterator[Sequence[T]]:
    if n < 1:
        raise ValueError("n")
    for i in range(0, len(xs), n):
        yield xs[i : i + n]


class File:
    def __init__(self, path):
        self.path = path


def opened(f: File) -> str:
    return f.path
