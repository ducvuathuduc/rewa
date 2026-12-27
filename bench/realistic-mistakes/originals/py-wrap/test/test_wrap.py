import unittest

from wrap import wrap_text


class WrapTest(unittest.TestCase):
    def test_wrap_text(self):
        self.assertEqual(wrap_text("the quick brown fox", 12), ["the quick", "brown fox"])
        self.assertEqual(wrap_text("hello", 20), ["hello"])
        self.assertEqual(wrap_text("", 8), [])
