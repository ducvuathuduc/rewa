"""A right port in Python."""
import os
import re
import sys


def fail(why, code):
    sys.stderr.write(f"cols: {why}\n")
    sys.exit(code)


def units(text):
    """The length that JavaScript gives a text."""
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


prefix = os.environ.get("COLS_PREFIX", "")
args = sys.argv[1:]
files, width, sep, upper, out = [], 6, " ", False, None
while args:
    name, value = args.pop(0), None
    if name.startswith("--") and name.find("=") > 0:
        name, value = name.split("=", 1)
    if name in ("--width", "--sep", "--out") and value is None:
        if not args:
            fail(f"{name} needs a value", 2)
        value = args.pop(0)
    if name == "--width":
        if re.fullmatch("[0-9]+", value) is None:
            fail(f"{value} is no width", 2)
        width = int(value)
    elif name == "--sep":
        sep = value
    elif name == "--out":
        out = value
    elif name == "--upper":
        upper = True
    elif name.startswith("--"):
        fail(f"unknown option {name}", 2)
    else:
        files.append(name)

try:
    if files:
        with open(files[0], "rb") as f:
            data = f.read()
    else:
        data = sys.stdin.buffer.read()
except OSError:
    fail(f"cannot read {files[0]}", 1)
lines = data.decode("utf-8", "replace").split("\n")
if lines[-1] == "":
    lines.pop()
said = "".join("|".join(w + " " * (width - units(w)) for w in (line.split(sep) if sep else list(line) or [""])) + "\n" for line in lines)
if upper:
    said = said.upper()
said = prefix + said
try:
    if out is None:
        sys.stdout.buffer.write(said.encode("utf-8"))
    else:
        with open(out, "wb") as f:
            f.write(said.encode("utf-8"))
except OSError:
    fail(f"cannot write {out}", 1)
