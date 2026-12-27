"""Names of calendar weeks."""
import re
from datetime import date


def iso_week(day: str) -> str:
    """The week of a day: "2024-06-15" gives "2024-W24"."""
    match = re.fullmatch(r"([0-9]{4})-([0-9]{2})-([0-9]{2})", day)
    if match is None:
        raise ValueError("not a date: " + day)
    try:
        parsed = date(int(match[1]), int(match[2]), int(match[3]))
    except ValueError:
        raise ValueError("not a date: " + day) from None
    year, week, _ = parsed.isocalendar()
    return f"{year}-W{week:02d}"
