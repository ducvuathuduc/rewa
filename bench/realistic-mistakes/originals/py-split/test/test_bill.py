import unittest

from bill import split_bill


class BillTest(unittest.TestCase):
    def test_split_bill(self):
        self.assertEqual(split_bill(900, 3), [300, 300, 300])
        self.assertEqual(split_bill(1200, 4), [300, 300, 300, 300])
        self.assertEqual(split_bill(50, 1), [50])
