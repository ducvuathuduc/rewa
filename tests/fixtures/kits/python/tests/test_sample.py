import pytest

from sample import RangeError, chunk, digit_sum, initials, median, parse_range, slug, total, word_count


def test_sample():
    assert slug("Hello, World!") == "hello-world"
    assert slug("Port to Any Language", 9.0) == "port-to-a"
    assert median([3.0, 1.0, 2.0]) == 2.0
    assert word_count("to be or not to be") == {"to": 2, "be": 2, "or": 1, "not": 1}
    assert parse_range("10-20") == (10, 20)
    assert total([{"name": "pen", "quantity": 2.0, "price": 1.5}], 0.1) == 2.7
    assert chunk(["a", "b", "c"], 2.0) == [["a", "b"], ["c"]]
    assert initials("Ada Lovelace") == "AL"
    assert digit_sum(-1234) == 10


def test_errors():
    with pytest.raises(RangeError):
        parse_range("20-10")
    with pytest.raises(ValueError, match="invalid range: ten"):
        parse_range("ten")
