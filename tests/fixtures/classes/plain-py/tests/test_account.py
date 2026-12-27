import unittest

import pytest

from account import Money


@pytest.fixture
def purse():
    return Money("20.50")


def test_take(purse):
    assert purse.take("0.50").label == "20.00 EUR"
    purse.take("5")
    assert purse.history(newest_first=True) == ["5", "0.50"]


@pytest.mark.parametrize("text, currency, label", [("3", "USD", "3.00 USD"), ("0.07", "EUR", "0.07 EUR")])
def test_label(text, currency, label):
    assert Money(text, currency).label == label


class TestMoney(unittest.TestCase):
    def setUp(self):
        self.money = Money("7.25")

    def test_same(self):
        self.assertTrue(self.money.same(Money("7.25")))
        self.assertRaises(ValueError, self.money.take, "8")
