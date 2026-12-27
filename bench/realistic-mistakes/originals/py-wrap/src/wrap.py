"""Text for a narrow screen."""


def wrap_text(text: str, width: int = 20) -> list[str]:
    """Break a text into lines of at most `width` characters, between words."""
    if width < 1:
        raise ValueError("width must be at least 1")
    lines: list[str] = []
    line = ""
    for word in text.split():
        if line and len(line) + 1 + len(word) > width:
            lines.append(line)
            line = word
        elif line:
            line = line + " " + word
        else:
            line = word
    if line:
        lines.append(line)
    return lines
