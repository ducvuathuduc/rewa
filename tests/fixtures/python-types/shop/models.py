"""Record types in the forms Python code declares them; ops.py uses them."""

from __future__ import annotations

from collections import namedtuple
from dataclasses import dataclass, field
from enum import Enum, IntEnum, auto
from typing import ClassVar, Literal, NamedTuple, Optional, TypedDict, Union


class Range(NamedTuple):
    start: int
    end: int = 9


Pair = namedtuple("Pair", "left right")


class Named(TypedDict):
    name: str


class Line(Named, total=False):
    price: float


@dataclass
class Base:
    sku: str


@dataclass
class Item(Base):
    kind: ClassVar[str] = "item"
    count: int = 1
    tags: list[str] = field(default_factory=list)
    size: Optional[Size] = None


@dataclass(frozen=True, slots=True)
class Size:
    w: float
    h: float


class Account:
    def __init__(self, owner: str, cents: int = 0) -> None:
        self.owner = owner
        self.cents = cents
        self._log: list = []

    def pay(self, cents: int) -> None:
        self.cents += cents
        self._log.append(cents)


class Color(Enum):
    RED = "red"
    GREEN = "green"


class Level(IntEnum):
    LOW = 1
    HIGH = 5


class Step(Enum):
    START = auto()
    STOP = auto()


@dataclass
class Circle:
    kind: Literal["circle"]
    size: float


@dataclass
class Square:
    kind: Literal["square"]
    size: float


Shape = Union[Circle, Square]


@dataclass
class Tree:
    value: int
    children: list[Tree] = field(default_factory=list)
