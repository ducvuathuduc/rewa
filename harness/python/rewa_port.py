"""REWA runner for a port written in Python: lists its public functions and calls them on Case lines.

    python rewa_port.py <root> <files.json> list|run

The protocol is described in src/adapters/lang/kit.ts and src/engine/harness-protocol.ts.
Callable: module functions, static and class methods, and public methods of a class
whose constructor needs no arguments. Annotations decide how an argument is built:
``float`` gets a float, ``int`` an int, a dataclass, NamedTuple, TypedDict or Enum
gets its own type. A number without an annotation is an int when it is whole.
"""

from __future__ import annotations

import sys

sys.dont_write_bytecode = True

import twinport_runner as _r  # noqa: E402  (pins stdout and the clock before the program is imported)

import base64 as _b64  # noqa: E402
import collections as _collections  # noqa: E402
import collections.abc as _abc  # noqa: E402
import decimal as _decimal  # noqa: E402
import enum as _enum  # noqa: E402
import importlib as _importlib  # noqa: E402
import inspect as _inspect  # noqa: E402
import json as _json  # noqa: E402
import os as _os  # noqa: E402
import typing as _t  # noqa: E402

from twinport_runner import data_of, fields_of, hints_of, is_a, is_typeddict, options, required  # noqa: E402

Cannot = _r.Unbuildable
ANY = {"t": "union", "of": [{"t": x} for x in ("null", "bool", "int", "float", "str")]}


def same(s: str) -> str:
    return s.replace("_", "").replace("-", "").lower()


LISTS = (list, tuple, _abc.Sequence, _abc.Iterable)


def decode(w: dict, hint) -> object:
    t, v = w["t"], w.get("v")
    opts = options(hint)
    free = None in opts
    named = [o for o in opts if o is not None]
    if t in ("null", "undefined"):
        if free or type(None) in opts:
            return None
        raise Cannot(f"None does not fit {hint}")
    if t == "bool":
        if free or bool in opts:
            return bool(v)
    elif t in ("int", "float"):
        n = int(v) if t == "int" else _r._float(v)
        whole = t == "int" or (n == n and abs(n) < 2**53 and n == int(n) and not (n == 0 and v.startswith("-")))
        if float in opts and not (t == "int" and int in opts):
            if t == "int" and int(float(n)) != n:
                raise Cannot(f"the integer {v} does not fit float")
            return float(n)
        if whole and (free or int in opts):
            return int(n)
        if free:
            return n
        if _decimal.Decimal in opts:
            return _decimal.Decimal(v)
        if int in opts:
            raise Cannot(f"the number {v} does not fit int")
    elif t == "str":
        for o in named:
            if is_a(o, _enum.Enum):
                for m in o:
                    if m.value == v or same(m.name) == same(v):
                        return m
                raise Cannot(f"no {o.__name__} for {v!r}")
        if free or str in opts:
            return v
    elif t == "decimal":
        return v if str in opts else _decimal.Decimal(v)
    elif t == "bytes":
        return bytearray(_b64.b64decode(v)) if bytearray in opts else _b64.b64decode(v)
    elif t == "datetime":
        return _r.decode(w)
    elif t in ("list", "set"):
        for o in named:
            args = _t.get_args(o)
            if is_a(o, tuple) and fields_of(o) is None:
                many = len(args) == 2 and args[1] is Ellipsis
                if args and not many and len(args) != len(v):
                    raise Cannot(f"{len(v)} values do not fit {o}")
                return tuple(decode(x, args[0] if many else args[i] if args else _t.Any) for i, x in enumerate(v))
            if is_a(o, set, frozenset, _abc.Set) and not is_a(o, list):
                made = (_r._hashable(decode(x, args[0] if args else _t.Any), "set member") for x in v)
                return frozenset(made) if is_a(o, frozenset) else set(made)
        kind = next((o for o in named if (_t.get_origin(o) or o) in LISTS or is_a(o, list, _abc.Sequence, _abc.Iterable) and not is_a(o, str, dict)), None)
        if free or kind is not None:
            args = _t.get_args(kind) if kind is not None else ()
            made = [decode(x, args[0] if args else _t.Any) for x in v]
            return set(made) if t == "set" and kind is None else made
    elif t == "map":
        for o in named:
            fields = fields_of(o)
            if fields is not None:
                return record(o, fields, v)
        kind = next((o for o in named if is_a(o, dict, _abc.Mapping)), None)
        if free or kind is not None:
            args = _t.get_args(kind) if kind is not None else ()
            k, x = args if len(args) == 2 else (_t.Any, _t.Any)
            return {_r._hashable(decode(a, k), "map key"): decode(b, x) for a, b in v}
    raise Cannot(f"a value of kind {t} does not fit {hint}")


def record(cls, fields: dict, entries: list):
    by = {same(n): n for n in fields}
    given = {}
    for k, x in entries:
        name = by.get(same(str(k.get("v"))))
        if name is None:
            raise Cannot(f"{cls.__name__} has no field for {k.get('v')}")
        given[name] = decode(x, fields[name])
    if is_typeddict(cls):
        return given
    for n, hint in fields.items():
        if n not in given and type(None) in options(hint) and n in required(cls):
            given[n] = None
    try:
        return cls(**given)
    except TypeError as e:
        raise Cannot(str(e)) from None


def encode(x, depth: int = 1) -> dict:
    if depth > _r.MAX_VALUE_DEPTH:
        raise _r.HarnessError("the result nests deeper than 64 levels")
    if isinstance(x, _enum.Enum):
        return encode(x.value, depth)
    names = data_of(x)
    if names is not None:
        return {"t": "map", "v": [[encode(n), encode(getattr(x, n), depth + 1)] for n in names], "object": True}
    if isinstance(x, (list, tuple)) or isinstance(x, _abc.Iterator):
        return {"t": "list", "v": [encode(m, depth + 1) for m in x]}
    if isinstance(x, _abc.Mapping):
        return {"t": "map", "v": [[encode(k, depth + 1), encode(m, depth + 1)] for k, m in x.items()]}
    if isinstance(x, (set, frozenset, _abc.Set)):
        return {"t": "set", "v": [encode(m, depth + 1) for m in x]}
    return _r.encode(x, depth)


def kept(x: dict, w: dict) -> bool:
    """Whether a value after the call is the one that was given: 2.0 without an annotation was given as the int 2."""
    if w["t"] == "float":
        return x["t"] == "int" and int(x["v"]) == _r._float(w["v"]) or x["t"] == "float" and _r._float_text(_r._float(w["v"])) == x["v"]
    if x["t"] != w["t"] or x["t"] not in ("list", "map"):
        return x == w
    return len(x["v"]) == len(w["v"]) and all(kept(a, b) for a, b in zip(members(x), members(w)))


def members(c: dict) -> list:
    return [m for entry in c["v"] for m in entry] if c["t"] == "map" else c["v"]


def alike(c: dict) -> str:
    """One text for all values that `kept` may take for the same: a number by its value, whatever its kind."""
    if c["t"] in ("int", "float"):
        return _r._float_text(_r._float(c["v"]) + 0.0)  # -0.0 is 0 as well
    return f"{c['t']}[{','.join(map(alike, members(c)))}]" if c["t"] in ("list", "map") else _json.dumps(c)


def as_given(x: dict, w: dict) -> dict:
    """An argument after the call, with every part the call left alone or moved written as it was given."""
    if kept(x, w):
        return w
    if x["t"] != w["t"] or x["t"] not in ("list", "set", "map"):
        return x
    was, now = members(w), []
    places: dict = _collections.defaultdict(list)
    for j, m in enumerate(was):
        places[alike(m)].append(j)
    left = {key: _collections.deque(at) for key, at in places.items()}  # in order, so what moved together is told apart: 3.0 and 3 in one list
    used = [False] * len(was)
    for i, m in enumerate(members(x)):
        key = alike(m)
        same = left.get(key, ())
        while same and used[same[0]]:
            same.popleft()
        own = [i] if i < len(was) and not used[i] else []
        at = next((j for some in (own, (j for j in same if not used[j]), places.get(key, ())) for j in some if kept(m, was[j])), None)
        if at is not None:
            used[at] = True
        now.append(was[at] if at is not None else as_given(m, was[i]) if i < len(was) else m)
    return {**x, "v": [now[i : i + 2] for i in range(0, len(now), 2)] if x["t"] == "map" else now}


# --- the program ------------------------------------------------------------------------


def module_name(file: str) -> str | None:
    parts = file[:-3].split("/")
    if parts[0] == "src" and len(parts) > 1:
        parts = parts[1:]
    if parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts) if parts and all(p.isidentifier() for p in parts) else None


def functions(root: str, files: list) -> dict:
    sys.path[:0] = [_os.path.abspath(root), _os.path.join(_os.path.abspath(root), "src")]
    out: dict = {}
    for file in files:
        name = module_name(file)
        if name is None or name.endswith("__main__") or name in ("setup", "conftest", "noxfile"):
            continue
        mod = _importlib.import_module(name)
        for n, x in list(vars(mod).items()):
            if n.startswith("_"):
                continue
            if _inspect.isfunction(x) and x.__module__ == mod.__name__:
                out[file, n] = (mod.__name__, n, x)
            elif isinstance(x, type) and x.__module__ == mod.__name__ and not issubclass(x, (BaseException, _enum.Enum)):
                try:
                    needs = [p for p in _inspect.signature(x).parameters.values() if p.default is p.empty and p.kind not in (p.VAR_POSITIONAL, p.VAR_KEYWORD)]
                except (TypeError, ValueError):
                    needs = [None]
                for m, raw in list(vars(x).items()):
                    if m.startswith("_") or not (isinstance(raw, (staticmethod, classmethod)) or _inspect.isfunction(raw)):
                        continue
                    if _inspect.isfunction(raw) and (needs or fields_of(x) is not None):
                        continue
                    out[file, f"{n}.{m}"] = (x.__qualname__, m, getattr(x, m) if not _inspect.isfunction(raw) else (x, m))
    return out


def target(found):
    fn = found[2]
    return getattr(fn[0](), fn[1]) if isinstance(fn, tuple) else fn


def parameters(fn) -> list:
    hints = hints_of(fn)
    return [(p, hints.get(p.name, _t.Any)) for p in _inspect.signature(fn).parameters.values()]


def list_functions(found: dict) -> None:
    for (file, symbol), f in found.items():
        params = parameters(target(f))
        line = {"owner": f[0], "name": f[1], "symbol": symbol, "file": file, "params": [{"name": p.name, "type": ANY} for p, _ in params], "returns": ANY}
        rest = next((p.name for p, _ in params if p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD)), None)
        if rest is not None:
            line["error"] = f"parameter {rest}: a variadic parameter has no fixed count"
        _r._emit(line)


def given(w: dict, p, hint):
    if w["t"] in ("null", "undefined") and p.default is not p.empty:
        # A parameter with a default that cannot be None is left out where the original gets nothing.
        if w["t"] == "undefined":
            return p.default
        try:
            return decode(w, hint)
        except Cannot:
            return p.default
    return decode(w, hint)


def run(c: dict, fn, params: list) -> dict:
    try:
        if len(c["args"]) != len(params):
            raise Cannot(f"{c['unit']['symbol']} takes {len(params)} arguments, not {len(c['args'])}")
        args = [given(w, p, hint) for w, (p, hint) in zip(c["args"], params)]
    except Cannot as e:
        return {"v": 1, "kind": "unbuildable", "reason": str(e)}
    _r._pre.apply_pinned(c["env"])
    cap = _r._Capture()
    real, sys.stdout = sys.stdout, cap
    try:
        positional = [a for a, (p, _) in zip(args, params) if p.kind is not p.KEYWORD_ONLY]
        named = {p.name: a for a, (p, _) in zip(args, params) if p.kind is p.KEYWORD_ONLY}
        result = fn(*positional, **named)
        if _inspect.iscoroutine(result):
            import asyncio

            result = asyncio.run(result)
        # Inside the try: a generator runs, and may raise, while it is read.
        obs = {"v": 1, "kind": "return", "value": encode(result)}
    except _r.HarnessError:
        raise
    except BaseException as e:  # noqa: BLE001  (every error of the port is an outcome)
        obs = {"v": 1, "kind": "throw", "error": _r.thrown(e)}
    finally:
        sys.stdout = real
    obs["stdout"] = cap.text()
    obs["mutated"] = [{"position": m["position"], "value": as_given(encode(args[m["position"]]), c["args"][m["position"]])} for m in c["mutable"]]
    if cap.overflow:
        obs["stdoutOverflow"] = True
    return obs


def main() -> None:
    root, list_file, mode = sys.argv[1:4]
    try:
        with open(list_file, encoding="utf-8") as f:
            files = _json.load(f)
        real, sys.stdout = sys.stdout, sys.stderr  # what a module prints while it loads is not a result
        first = None
        if mode == "run":
            lines = [x for x in sys.stdin.buffer.read().split(b"\n") if x.strip()]
            if lines:
                first = _r.parse_case(lines[0])
                _r._pre.apply_pinned(first["env"])
                # Only the module of the function is needed; the rest of the program loads with it.
                files = [f for f in files if f == first["unit"]["file"]] or files
        found = functions(root, files)
        sys.stdout = real
        if mode == "list":
            list_functions(found)
        elif first is not None:
            unit = first["unit"]
            f = found.get((unit["file"], unit["symbol"]))
            if f is None:
                raise _r.HarnessError(f"{unit['file']} has no function {unit['symbol']}")
            params = parameters(target(f))
            for line in lines:
                _r._emit(run(_r.parse_case(line), target(f), params))
    except Exception as e:
        import traceback

        where = traceback.extract_tb(e.__traceback__)[-1]
        at = f"{e.filename}:{e.lineno}" if isinstance(e, SyntaxError) else f"{where.filename}:{where.lineno}"
        sys.__stderr__.write(f"{type(e).__name__}: {e} ({at})\n")
        sys.__stderr__.flush()
        _os._exit(2)
    _os._exit(0)


if __name__ == "__main__":
    main()
