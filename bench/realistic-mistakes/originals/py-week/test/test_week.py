import unittest

from week import iso_week


class WeekTest(unittest.TestCase):
    def test_iso_week(self):
        self.assertEqual(iso_week("2024-06-15"), "2024-W24")
        self.assertEqual(iso_week("2023-10-02"), "2023-W40")
        with self.assertRaises(ValueError):
            iso_week("yesterday")
