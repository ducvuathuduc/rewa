"""The port of server.mjs in Python, with a server of its own on plain sockets. BUG names its mistakes; without it the port is right."""
import json
import os
import queue
import socket
import threading
import time
from functools import cmp_to_key
from urllib.parse import parse_qs, urlsplit

BUGS = set(os.environ.get("BUG", "").split())
notes = [{"id": 1, "title": "pear", "stars": 3}, {"id": 2, "title": "apple", "stars": 1}, {"id": 3, "title": "fig", "stars": 2}]
lock = threading.Lock()
broken = False
current = None


class Refused(Exception):
    pass


def number(v):
    """The number that the original takes a value for when it compares it."""
    if v is None:
        return 0
    if isinstance(v, (bool, int, float)):
        return float(v)
    if isinstance(v, list):
        v = ",".join(map(str, v))
    if not isinstance(v, str):
        return float("nan")
    try:
        return float(v.strip() or 0)
    except ValueError:
        return float("nan")


def whole(text):
    """A whole number of JSON as the original holds it: a double, and infinity when it is beyond that."""
    if len(text) > 15:
        return float(text)
    n = int(text)
    return n if abs(n) <= 2**53 else float(text)


def less(a, b):
    if isinstance(a, str) and isinstance(b, str):
        return a.encode("utf-16-be", "surrogatepass") < b.encode("utf-16-be", "surrogatepass")
    return number(a) < number(b)


def finite(v):
    """JSON has no number beyond the range of a double: the original writes null."""
    if isinstance(v, float) and (v != v or v in (float("inf"), float("-inf"))):
        return None
    if isinstance(v, list):
        return [finite(x) for x in v]
    return {k: finite(x) for k, x in v.items()} if isinstance(v, dict) else v


def js_number(v):
    """A number as the original writes it: the shortest form that reads back the same, in the notation of JavaScript."""
    if v != v:
        return "NaN"
    if v in (float("inf"), float("-inf")):
        return "Infinity" if v > 0 else "-Infinity"
    if v == 0:
        return "0"
    sign = "-" if v < 0 else ""
    mantissa, _, power = repr(abs(v)).partition("e")
    exp = int(power) if power else 0
    if "." in mantissa:
        before, after = mantissa.split(".")
        after = after.rstrip("0")
        digits = (before + after).lstrip("0")
        exp -= len(after)
    else:
        digits = mantissa
    digits = digits.rstrip("0")
    point = len(digits) + exp
    if exp >= 21 or exp < -6:
        return sign + digits[0] + ("." + digits[1:] if len(digits) > 1 else "") + f"e{'+' if exp >= 0 else '-'}{abs(exp)}"
    if point <= 0:
        return sign + "0." + "0" * (-point) + digits
    if point >= len(digits):
        return sign + digits + "0" * (point - len(digits))
    return sign + digits[:point] + "." + digits[point:]


def dumps(v):
    """JSON as the original writes it: the numbers of JavaScript, with the spaces of json.dumps."""
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return js_number(v)
    if isinstance(v, str):
        return json.dumps(v)
    if isinstance(v, list):
        return "[" + ", ".join(dumps(x) for x in v) + "]"
    return "{" + ", ".join(f"{json.dumps(k)}: {dumps(x)}" for k, x in v.items()) + "}"


def answer(method, target, body):
    url = urlsplit(target if target.startswith("http:") else "http://localhost" + target)
    if url.path == "/":
        return 200, {"ok": True}
    if url.path == "/slow":
        time.sleep(0.3)
        return 200, {"done": True}
    if url.path == "/notes" and method == "GET":
        sort = parse_qs(url.query, keep_blank_values=True).get("sort", [None])[0]
        if sort is None:
            return 200, notes
        if sort not in notes[0]:
            raise KeyError(sort)
        return 200, sorted(notes, key=(lambda n: n[sort]) if "types" in BUGS else cmp_to_key(lambda a, b: less(b[sort], a[sort]) - less(a[sort], b[sort])))
    if url.path == "/notes" and method == "POST":
        try:
            v = json.loads(body or "{}", parse_int=whole)
        except ValueError:
            return 400, {"error": "invalid JSON"}
        if not isinstance(v, dict) or not isinstance(v.get("title"), str):
            return 422, {"error": "title must be a text"}
        with lock:
            note = {"id": len(notes) + 1, "title": v["title"], "stars": v.get("stars", 0)}
            notes.append(note)
        return 201, note
    note = next((n for n in notes if url.path == f"/notes/{n['id']}"), None)
    return (404, {"error": "not found"}) if note is None or method != "GET" else (200, note)


def read_request(f):
    """One request of a connection: method, target, body and whether the connection stays; None at its end."""
    line = f.readline(65537)
    if line in (b"", b"\r\n"):
        return None
    words = line.decode("latin1").split()
    if len(words) != 3 or not words[2].startswith("HTTP/1."):
        raise Refused
    headers = []
    while (h := f.readline(65537)) not in (b"\r\n", b"\n", b""):
        name, _, value = h.decode("latin1").partition(":")
        headers.append((name.lower(), value.strip()))
    lengths = [v for n, v in headers if n == "content-length"]
    chunked = any(n == "transfer-encoding" for n, _ in headers)
    if "length" not in BUGS and ((chunked and lengths) or len(set(lengths)) > 1 or not all(v.isdigit() for v in lengths)):
        raise Refused
    if chunked and not ("length" in BUGS and lengths):
        body = b""
        while (size := int(f.readline().split(b";")[0], 16)) > 0:
            body += f.read(size)
            f.readline()
        f.readline()
    else:
        body = f.read(int(lengths[0])) if lengths and lengths[0].isdigit() else b""
    keep = words[2] == "HTTP/1.1" and dict(headers).get("connection", "").lower() != "close"
    return words[0], words[1], body.decode("utf-8", "replace"), keep


def write(s, status, value, keep, bare=False):
    data = (json.dumps(value) if "infinite" in BUGS else dumps(finite(value))).encode()
    head = f"HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {len(data)}\r\nConnection: {'keep-alive' if keep else 'close'}\r\n\r\n"
    s.sendall(head.encode() + (b"" if bare else data))


def serve(s):
    """Answers the requests of one connection. An error of the program ends the thread when BUG is "pool"."""
    global broken, current
    # A pool gives a thread to a connection, so these ports close it after each answer.
    alone = bool({"pool", "eight", "one"} & BUGS)
    with s, s.makefile("rb") as f:
        while True:
            try:
                request = read_request(f)
            except (Refused, ValueError):
                write(s, 400, {"error": "bad request"}, False)
                return
            if request is None:
                return
            method, target, body, keep = request
            keep = keep and not alone
            if "mixed" in BUGS:
                current = target
                time.sleep(0.002)
                target = current
            try:
                if broken:
                    raise RuntimeError("the lock is broken")
                status, value = answer(method, target, body)
            except Exception:
                broken = "lock" in BUGS
                write(s, 500, {"error": "internal error"}, keep, method == "HEAD")
                if "pool" in BUGS:
                    raise
                status = None
            if status is not None:
                write(s, status, value, keep, method == "HEAD")
            if not keep:
                return


listener = socket.create_server(("127.0.0.1", int(os.environ["PORT"])), backlog=128)
waiting = queue.Queue()


def work():
    while True:
        try:
            serve(waiting.get())
        except OSError:
            pass


if bool({"pool", "eight", "one"} & BUGS):
    for _ in range(1 if "one" in BUGS else 8):
        threading.Thread(target=work, daemon=True).start()
while True:
    connection, _ = listener.accept()
    if bool({"pool", "eight", "one"} & BUGS):
        waiting.put(connection)
    else:
        threading.Thread(target=lambda c=connection: serve(c), daemon=True).start()
