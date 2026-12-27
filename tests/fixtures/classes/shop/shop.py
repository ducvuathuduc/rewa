from __future__ import annotations

from dataclasses import dataclass, field


class LruCache:
    """Keeps the `most` keys that were used last."""

    def __init__(self, most: int = 2) -> None:
        if most < 1:
            raise ValueError("most must be at least 1")
        self.most = most
        self._items: dict[str, float] = {}

    def get(self, key: str) -> float | None:
        if key not in self._items:
            return None
        value = self._items.pop(key)
        self._items[key] = value
        return value

    def put(self, key: str, value: float) -> LruCache:
        self._items.pop(key, None)
        self._items[key] = value
        if len(self._items) > self.most:
            del self._items[next(iter(self._items))]
        return self

    @property
    def size(self) -> int:
        return len(self._items)

    def keys(self, *, last_first: bool = False) -> list[str]:
        names = list(self._items)
        return names[::-1] if last_first else names


@dataclass
class Stock:
    name: str
    count: int = 0
    tags: list[str] = field(default_factory=list)

    def take(self, n: int) -> int:
        if n > self.count:
            raise ValueError(f"only {self.count} left")
        self.count -= n
        return self.count

    def each(self, f) -> None:
        f(self)
