from shop.models import Color, Item, Level, Range, Size
from shop.ops import bill, paint, restock, shift


def test_ops():
    assert shift(Range(2), 1) == Range(3, 9)
    assert bill([{"name": "pen", "price": 1.5}, {"name": "cap"}]) == 2.0
    assert restock(Item("a", size=Size(w=1.0, h=2.0)), 2) == 3
    assert paint(Color.RED, Level.LOW, "slow") == {Color.RED: Level.LOW}
