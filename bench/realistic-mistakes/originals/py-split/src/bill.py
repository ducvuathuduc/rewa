"""Shares of a bill."""


def split_bill(total: int, people: int) -> list[int]:
    """Shares in cents. The first people pay one cent more when it does not divide."""
    if people < 1 or people > 50:
        raise ValueError("people must be between 1 and 50")
    share, rest = divmod(total, people)
    return [share + 1 if i < rest else share for i in range(people)]
