import unittest

from customers import top_customers


class CustomersTest(unittest.TestCase):
    def test_top_customers(self):
        orders = [{"customer": "ann", "amount": 5}, {"customer": "bob", "amount": 9}, {"customer": "cid", "amount": 7}]
        self.assertEqual(top_customers(orders, 2), ["bob", "cid"])
        self.assertEqual(top_customers([], 3), [])
