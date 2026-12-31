import printer
from printer import Font, Shelf, label


def test_all():
    assert label("Ada Lovelace", limit=3, case="upper", loud=True) == "ADA!"
    assert label("Ada") == "Ada"
    assert Font.info("slant", short=True) == "SLA"
    assert printer.Font.height("big") == 4
    assert Shelf(["a", "bcd"]).longest() == "bcd"
    assert printer.quoted('a "b c" d') == 'a_"b c"_d'
