"""Customers of a shop."""
from typing import TypedDict


class Order(TypedDict):
    customer: str
    amount: int


def top_customers(orders: list[Order], limit: int = 3) -> list[str]:
    """The customers who bought most. With equal sums, who bought first comes first."""
    totals: dict[str, int] = {}
    for order in orders:
        totals[order["customer"]] = totals.get(order["customer"], 0) + order["amount"]
    ranked = sorted(totals, key=lambda name: totals[name], reverse=True)
    return ranked[:limit]
