"""Classes without type hints, as most older packages write them."""

import re

AMOUNT = re.compile(r"([0-9]{1,9})(?:\.([0-9]{2}))?")


class Money:
    def __init__(self, text, currency="EUR"):
        m = AMOUNT.fullmatch(text)
        if m is None:
            raise ValueError("not an amount: %s" % text)
        self.cents = int(m.group(1)) * 100 + int(m.group(2) or 0)
        self.currency = currency
        self._log = []

    @property
    def label(self):
        return "%d.%02d %s" % (self.cents // 100, self.cents % 100, self.currency)

    def take(self, text):
        other = Money(text, self.currency)
        if other.cents > self.cents:
            raise ValueError("only %s left" % self.label)
        self.cents -= other.cents
        self._log.append(text)
        return self

    def history(self, newest_first=False):
        return self._log[::-1] if newest_first else list(self._log)

    def same(self, other):
        return isinstance(other, Money) and other.cents == self.cents

    def copy(self):
        return Money(str(self.cents // 100), self.currency)


class Queue:
    """Nobody tests it: what it takes shows in what it does."""

    def __init__(self, size):
        self.size = size
        self._names = []

    def push(self, name):
        if len(self._names) >= self.size:
            self._names.pop(0)
        self._names.append(name.strip())

    def pull(self):
        return self._names.pop(0) if self._names else None

    def find(self, name):
        return self._names.index(name) if name in self._names else -1
