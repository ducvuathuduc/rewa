"""Twinport Python runner harness: runs one Case of a Unit (task 4.4; Requirements 2.1, 3.2, 3.3).

Usage: python harness/python/twinport_runner.py [root]
       python harness/python/twinport_runner.py <root> --loads <file>

Reads one Case line from stdin (see src/engine/harness-protocol.ts), applies the
Pinned_Environment, imports the Unit's module from ``root`` (default: the working
directory) and calls ``unit.symbol`` once, then writes exactly one Observation line
to stdout. ``unit.file`` "pkg/mod.py" is imported as module ``pkg.mod`` with ``root``
first on ``sys.path``, so package-relative imports work. The symbol may be a dotted
path ("Parser.parse"). A coroutine result is run with ``asyncio.run``.

- The Unit's stdout (``print``, ``sys.stdout.write``) is captured into the
  Observation's ``stdout`` field, capped at 1,048,576 UTF-8 bytes with
  ``stdoutOverflow`` set past the cap. Writes made while the module is imported go
  to stderr.
- An exception from the Unit (any ``BaseException``) gives a throw Observation whose
  kind is the exception class name.
- A problem of the harness itself (bad Case line, missing module or symbol, a value
  that has no Canonical form, a rejected Pinned_Environment) is written to stderr and
  the process exits non-zero, so the parent records the Case as missing.

Values on the wire (Canonical_Value):
  decode: int -> int; float -> float; str -> str; bytes -> bytes; decimal ->
          decimal.Decimal; list -> list; map -> dict; set -> set; datetime -> aware
          datetime (ZoneInfo of the zone, else UTC); null -> None. ``undefined`` and
          unhashable map keys or set members are unbuildable.
  encode: None, bool, int, float (repr text: "nan", "inf", "-0.0", "1e+21"), str,
          bytes/bytearray/memoryview, Decimal, list/tuple -> list, dict -> map,
          set/frozenset -> set, datetime -> datetime (a naive value is read in the
          pinned zone; the zone is the ZoneInfo key, omitted for UTC).

The annotations of the Unit say more than the wire does. A map is built into the
dataclass, NamedTuple, TypedDict or class with an annotated ``__init__`` the parameter
declares, a text or an integer into the member of its Enum, a list into its tuple,
at every depth. An object is written back as a map of its public data (``object``),
an Enum member as twinport_signature.py declares it: its text, the integer of an
IntEnum, else its name. rewa_port.py uses the same functions for a port.
"""

from __future__ import annotations

import sys

# The Unit's checkout is read-only to the harness: no __pycache__ written into it.
sys.dont_write_bytecode = True

# The real stdout carries the one Observation line; capture it before anything can replace it.
_PROTO_OUT = sys.stdout.buffer
_STDERR = sys.stderr

import twinport_preamble as _pre  # noqa: E402  (must precede the Unit's import)

import base64 as _b64  # noqa: E402
import copy as _copy  # noqa: E402
import collections.abc as _abc  # noqa: E402
import dataclasses as _dc  # noqa: E402
import datetime as _dt  # noqa: E402
import decimal as _decimal  # noqa: E402
import enum as _enum  # noqa: E402
import functools as _functools  # noqa: E402
import importlib as _importlib  # noqa: E402
import inspect as _inspect  # noqa: E402
import io as _io  # noqa: E402
import json as _json  # noqa: E402
import math as _math  # noqa: E402
import os as _os  # noqa: E402
import types as _types  # noqa: E402
import typing as _t  # noqa: E402

PROTOCOL_VERSION = 1
STDOUT_CAP_BYTES = 1_048_576
MAX_VALUE_DEPTH = 64

_UTC = _dt.timezone.utc
_EPOCH = _dt.datetime(1970, 1, 1, tzinfo=_UTC)
_REAL_DATETIME = _dt.datetime


class HarnessError(Exception):
    pass


class Unbuildable(Exception):
    pass


class _Capture(_io.TextIOBase):
    """Stand-in for sys.stdout while the Unit runs: keeps up to the cap, flags overflow."""

    def __init__(self) -> None:
        super().__init__()
        self.parts: list[str] = []
        self.bytes = 0
        self.overflow = False

    @property
    def encoding(self) -> str:  # type: ignore[override]
        return "utf-8"

    def writable(self) -> bool:
        return True

    def isatty(self) -> bool:
        return False

    def write(self, s: str) -> int:
        if not isinstance(s, str):
            raise TypeError(f"write() argument must be str, not {type(s).__name__}")
        n = len(s.encode("utf-8", "surrogatepass"))
        if self.overflow or self.bytes + n > STDOUT_CAP_BYTES:
            self.overflow = True
        else:
            self.parts.append(s)
            self.bytes += n
        return len(s)

    def text(self) -> str:
        return "".join(self.parts)


# --- Canonical_Value decoding ---------------------------------------------------------

def _float(v):
    if v == "nan":
        return _math.nan
    if v == "inf":
        return _math.inf
    if v == "-inf":
        return -_math.inf
    try:
        return float(v)
    except (TypeError, ValueError):
        raise Unbuildable(f"float payload {v!r}") from None


def _hashable(x, what: str):
    try:
        hash(x)
    except TypeError:
        raise Unbuildable(f"{what} of type {type(x).__name__} is not hashable in Python") from None
    return x


def decode(c, depth: int = 1):
    if depth > MAX_VALUE_DEPTH + 1:
        raise Unbuildable(f"value nests deeper than {MAX_VALUE_DEPTH} levels")
    t = c.get("t") if isinstance(c, dict) else None
    v = c.get("v") if isinstance(c, dict) else None
    if t == "null":
        return None
    if t == "bool":
        return bool(v)
    if t == "int":
        return int(v)
    if t == "float":
        return _float(v)
    if t == "str":
        return v
    if t == "bytes":
        return _b64.b64decode(v)
    if t == "decimal":
        return _decimal.Decimal(v)
    if t == "list":
        return [decode(m, depth + 1) for m in v]
    if t == "set":
        return {_hashable(decode(m, depth + 1), "set member") for m in v}
    if t == "map":
        return {_hashable(decode(k, depth + 1), "map key"): decode(x, depth + 1) for k, x in v}
    if t == "datetime":
        zone = v.get("zone")
        tz = _UTC
        if zone:
            try:
                import zoneinfo

                tz = zoneinfo.ZoneInfo(zone)
            except Exception:
                raise Unbuildable(f"no time zone data for {zone!r} on this interpreter") from None
        return (_EPOCH + _dt.timedelta(milliseconds=int(v["ms"]))).astimezone(tz)
    if t == "undefined":
        raise Unbuildable("Python has no undefined value")
    raise Unbuildable(f"unknown Canonical tag {t!r}")


# --- Declared types ---------------------------------------------------------------------

def _typing_only(module) -> dict:
    """The names a module imports for type checkers only, under ``if TYPE_CHECKING``."""
    import ast

    out: dict = {}
    try:
        body = ast.parse(_inspect.getsource(module)).body
    except (OSError, TypeError, SyntaxError):
        return out
    for node in body:
        if isinstance(node, ast.If) and ast.unparse(node.test).rsplit(".", 1)[-1] == "TYPE_CHECKING":
            for line in node.body:
                try:
                    exec(compile(ast.Module([line], []), "<types>", "exec"), {"__package__": module.__package__, "__name__": module.__name__}, out)
                except Exception:  # noqa: BLE001  (a name nobody can import stays unknown)
                    pass
    return out


def hints_of(x) -> dict:
    """The resolved annotations of a function or a class; empty when a name in them cannot be found."""
    try:
        return _t.get_type_hints(x)
    except Exception:  # noqa: BLE001
        pass
    module = sys.modules.get(getattr(x, "__module__", None) or "")
    if module is None:
        return {}
    added = {n: v for n, v in _typing_only(module).items() if n not in vars(module)}
    vars(module).update(added)
    try:
        return _t.get_type_hints(x)
    except Exception:  # noqa: BLE001
        return {}
    finally:
        for n in added:
            vars(module).pop(n, None)


def options(hint) -> list:
    """The members of a union, or the hint alone; None stands for "not declared"."""
    if hint is _t.Any or hint is object or isinstance(hint, _t.TypeVar) or hint is _inspect.Parameter.empty:
        return [None]
    if isinstance(hint, str):
        return [None]
    if type(hint).__name__ == "TypeAliasType":
        return options(hint.__value__)
    origin = _t.get_origin(hint)
    if type(origin).__name__ == "TypeAliasType":
        return options(origin.__value__)
    if origin is _t.Union or origin is getattr(_types, "UnionType", _t.Union):
        return [m for a in _t.get_args(hint) for m in options(a)]
    if origin is _t.Annotated or origin is _t.Final:
        return options(_t.get_args(hint)[0])
    if origin is _t.Literal:
        return [type(v) for v in _t.get_args(hint)]
    if hasattr(hint, "__supertype__"):
        return options(hint.__supertype__)
    return [hint]


def is_typeddict(cls) -> bool:
    return isinstance(cls, type) and issubclass(cls, dict) and hasattr(cls, "__total__")


@_functools.lru_cache(maxsize=None)
def fields_of(cls) -> dict | None:
    """Names and types of a record type: dataclass, NamedTuple or TypedDict."""
    if not isinstance(cls, type):
        return None
    if _dc.is_dataclass(cls):
        names = [f.name for f in _dc.fields(cls) if f.init]
    elif issubclass(cls, tuple) and hasattr(cls, "_fields"):
        names = list(cls._fields)
    elif is_typeddict(cls):
        names = list(cls.__annotations__)
    else:
        return None
    hints = hints_of(cls)
    return {n: hints.get(n, _t.Any) for n in names}


@_functools.lru_cache(maxsize=None)
def made_from(cls) -> dict | None:
    """Names and types of a record type, or of what the constructor of any other class takes when all of it is annotated."""
    fields = fields_of(cls)
    if fields is not None or not isinstance(cls, type) or issubclass(cls, (str, int, float, bytes, list, tuple, dict, set, frozenset, _enum.Enum)):
        return fields
    try:
        params = list(_inspect.signature(cls).parameters.values())
    except (TypeError, ValueError):
        return None
    if not params or any(p.annotation is p.empty or p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD) for p in params):
        return None
    hints = {**hints_of(cls), **hints_of(cls.__init__)}
    return {p.name: hints.get(p.name, p.annotation) for p in params}


@_functools.lru_cache(maxsize=None)
def required(cls) -> set:
    """The fields a record cannot be made without."""
    if is_typeddict(cls):
        return set(cls.__required_keys__)
    if _dc.is_dataclass(cls):
        return {f.name for f in _dc.fields(cls) if f.init and f.default is _dc.MISSING and f.default_factory is _dc.MISSING}
    if issubclass(cls, tuple):
        return set(cls._fields) - set(getattr(cls, "_field_defaults", {}))
    return {p.name for p in _inspect.signature(cls).parameters.values() if p.default is p.empty}


def is_a(hint, *kinds) -> bool:
    base = _t.get_origin(hint) or hint
    return isinstance(base, type) and issubclass(base, kinds)


def build(c, hint, depth: int = 1):
    """The value of ``c`` as an argument annotated ``hint``; without a class in the hint it is what the wire says."""
    if not isinstance(c, dict) or depth > MAX_VALUE_DEPTH + 1:
        return decode(c, depth)
    t, v = c.get("t"), c.get("v")
    if _t.get_origin(hint) is _t.Literal:
        x = decode(c, depth)
        for m in _t.get_args(hint):
            if m == x and type(m) is type(x) or isinstance(m, _enum.Enum) and encode(m).get("v") == v:
                return m
        raise Unbuildable(f"{x!r} is none of {_t.get_args(hint)}")
    named = [o for o in options(hint) if o is not None]
    if t in ("str", "int"):
        for o in named:
            for m in o if is_a(o, _enum.Enum) else ():
                if encode(m) == {"t": t, "v": v}:
                    return m
        if named and all(is_a(o, _enum.Enum, type(None)) for o in named):
            raise Unbuildable(f"no {named[0].__name__} for {v!r}")
    elif t in ("list", "set"):
        for o in named:
            args = _t.get_args(o)
            if is_a(o, tuple) and t == "list" and fields_of(o) is None:
                many = len(args) == 2 and args[1] is Ellipsis
                if args and not many and len(args) != len(v):
                    continue
                return tuple(build(x, args[0] if many else args[i] if args else _t.Any, depth + 1) for i, x in enumerate(v))
            if is_a(o, set, frozenset, _abc.Set) and t == "set":
                made = {_hashable(build(x, args[0] if args else _t.Any, depth + 1), "set member") for x in v}
                return frozenset(made) if is_a(o, frozenset) else made
            if is_a(o, list, _abc.Iterable) and t == "list" and not is_a(o, str, bytes, dict, _abc.Mapping, _abc.Set, tuple):
                return [build(x, args[0] if args else _t.Any, depth + 1) for x in v]
    elif t == "map":
        why = None
        names = {k["v"] for k, _ in v if k.get("t") == "str"}
        for o in (_t.get_origin(o) or o for o in named):
            fields = made_from(o)
            if fields is None:
                continue
            if len(names) < len(v) or not required(o) <= names <= set(fields):
                why = f"{o.__name__} is made from {', '.join(fields)}, not from {', '.join(sorted(names)) or 'these keys'}"
                continue
            try:
                given = {k["v"]: build(x, fields[k["v"]], depth + 1) for k, x in v}
                return given if is_typeddict(o) else o(**given)
            except Unbuildable as e:
                why = str(e)
            except Exception as e:  # noqa: BLE001  (a class may refuse a value)
                why = f"{o.__name__} refuses the values: {type(e).__name__}: {e}"
        for o in named:
            if is_a(o, dict, _abc.Mapping) and not is_typeddict(o):
                k, x = (*_t.get_args(o), _t.Any, _t.Any)[:2]
                return {_hashable(build(a, k, depth + 1), "map key"): build(b, x, depth + 1) for a, b in v}
        if why is not None:
            raise Unbuildable(why)
        if c.get("object") and named:
            raise Unbuildable(f"no class of {hint} takes an object")
    return decode(c, depth)


def data_of(x) -> list | None:
    """The names of the public data of an object; None for a value that is no record."""
    if _dc.is_dataclass(x) and not isinstance(x, type):
        return [f.name for f in _dc.fields(x)]
    if isinstance(x, tuple) and hasattr(x, "_fields"):
        return list(x._fields)
    if isinstance(x, (type, str, bytes, bytearray, memoryview, int, float, list, tuple, dict, set, frozenset, _decimal.Decimal, _dt.datetime, _REAL_DATETIME, type(None), _abc.Iterator)) or callable(x):
        return None
    slots = [n for n in made_from(type(x)) or {} if hasattr(x, n)]
    return [n for n in dict.fromkeys([*slots, *getattr(x, "__dict__", {})]) if not n.startswith("_")] or None


# --- Canonical_Value encoding ---------------------------------------------------------

def _float_text(f: float) -> str:
    if _math.isnan(f):
        return "nan"
    if _math.isinf(f):
        return "inf" if f > 0 else "-inf"
    return repr(f)


def _datetime(d) -> dict:
    if d.tzinfo is None:
        # The pinned datetime class reads a naive value in the pinned zone.
        aware = _dt.datetime.astimezone(d, _UTC)
    else:
        aware = d
    ms = (aware - _EPOCH) // _dt.timedelta(milliseconds=1)
    out: dict = {"ms": str(ms)}
    tz = d.tzinfo
    key = getattr(tz, "key", None)
    if isinstance(key, str) and key:
        out["zone"] = key
    elif tz is not None and tz is not _UTC:
        out["zone"] = str(tz)
    return {"t": "datetime", "v": out}


class Shown:
    """What an object lets others read: its properties and public attributes, those that another language can hold."""

    def __init__(self, x) -> None:
        names = [n for k in type(x).__mro__ for n, v in vars(k).items() if isinstance(v, property) or hasattr(v, "func") and hasattr(v, "attrname")]
        slots = [n for k in type(x).__mro__ for n in ([k.__slots__] if isinstance(getattr(k, "__slots__", None), str) else getattr(k, "__slots__", ()))]
        pairs = []
        for n in dict.fromkeys([*names, *slots, *getattr(x, "__dict__", {})]):
            if n.startswith("_"):
                continue
            try:
                pairs.append([encode(n), encode(getattr(x, n), 3)])
            except BaseException:  # noqa: BLE001  (a value without a form, or a property that raises, is not shown)
                pass
        self.value = {"t": "map", "v": pairs, "object": True}


def encode(x, depth: int = 1) -> dict:
    if depth > MAX_VALUE_DEPTH:
        raise HarnessError(f"result nests deeper than {MAX_VALUE_DEPTH} levels (or is cyclic)")
    if x is None:
        return {"t": "null"}
    if isinstance(x, _enum.Enum) and not isinstance(x, (str, int)):
        return {"t": "str", "v": x.value if all(isinstance(m.value, str) for m in type(x)) else x.name}
    if isinstance(x, bool):
        return {"t": "bool", "v": x}
    if isinstance(x, int):
        return {"t": "int", "v": str(int(x))}
    if isinstance(x, float):
        return {"t": "float", "v": _float_text(x)}
    if isinstance(x, str):
        return {"t": "str", "v": str.__str__(x)}
    if isinstance(x, (bytes, bytearray, memoryview)):
        return {"t": "bytes", "v": _b64.b64encode(bytes(x)).decode("ascii")}
    if isinstance(x, _decimal.Decimal):
        if not x.is_finite():
            raise HarnessError(f"Decimal {x} cannot be compared across languages")
        return {"t": "decimal", "v": format(x, "f")}
    if isinstance(x, _dt.datetime):
        return _datetime(x)
    if isinstance(x, Shown):
        return x.value
    names = data_of(x)
    if names is not None:
        return {"t": "map", "v": [[encode(n), encode(getattr(x, n), depth + 1)] for n in names], "object": True}
    if isinstance(x, (list, tuple)):
        return {"t": "list", "v": [encode(m, depth + 1) for m in x]}
    if isinstance(x, _abc.Mapping):
        return {"t": "map", "v": [[encode(k, depth + 1), encode(m, depth + 1)] for k, m in x.items()]}
    if isinstance(x, _abc.Set):
        return {"t": "set", "v": [encode(m, depth + 1) for m in x]}
    raise HarnessError(f"a {type(x).__name__} cannot be compared across languages")


# --- Case line and Unit loading -------------------------------------------------------

def parse_case(raw: bytes) -> dict:
    line = raw.split(b"\n", 1)[0].rstrip(b"\r")
    try:
        c = _json.loads(line.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise HarnessError("Case line is not valid JSON") from None
    if not isinstance(c, dict) or c.get("v") != PROTOCOL_VERSION:
        raise HarnessError(f"Case line version is not {PROTOCOL_VERSION}")
    unit = c.get("unit")
    if not isinstance(unit, dict) or not isinstance(unit.get("file"), str) or not isinstance(unit.get("symbol"), str):
        raise HarnessError("Case line has no unit.file/unit.symbol")
    if not isinstance(c.get("args"), list) or not isinstance(c.get("mutable"), list) or not isinstance(c.get("env"), dict):
        raise HarnessError("Case line lacks args, mutable or env")
    return c


def _module_name(file: str) -> str:
    rel = file.replace("\\", "/")
    if not rel.endswith(".py"):
        raise HarnessError(f"{file} is not a .py file")
    parts = [p for p in rel[:-3].split("/") if p not in ("", ".")]
    if parts and parts[-1] == "__init__":
        parts.pop()
    if not parts or any(p == ".." or not p.isidentifier() for p in parts):
        raise HarnessError(f"{file} does not name an importable module under the root")
    return ".".join(parts)


def load_unit(root: str, unit: dict):
    name = _module_name(unit["file"])
    sys.path.insert(0, _os.path.abspath(root))
    real_stdout = sys.stdout
    sys.stdout = sys.stderr  # import-time prints are diagnostics, not the Unit's stdout
    try:
        mod = _importlib.import_module(name)
    except Exception as e:
        raise HarnessError(f"cannot import {name} from {root}: {type(e).__name__}: {e}") from None
    finally:
        sys.stdout = real_stdout
    target = mod
    for part in unit["symbol"].split("."):
        if not hasattr(target, part):
            raise HarnessError(f"{unit['file']} has no symbol {unit['symbol']}")
        target = getattr(target, part)
    if not callable(target):
        raise HarnessError(f"{unit['file']}#{unit['symbol']} is not callable")
    return target


# --- one Case ----------------------------------------------------------------------------

def _emit(obs: dict) -> None:
    line = _json.dumps(obs, ensure_ascii=True, separators=(",", ":"), allow_nan=False)
    _STDERR.flush()
    _PROTO_OUT.write(line.encode("ascii") + b"\n")
    _PROTO_OUT.flush()


def thrown(e: BaseException) -> dict:
    """An error with the classes it extends, and whether the program declares it itself."""
    cls = type(e)
    bases = [b.__name__ for b in cls.__mro__[1:] if issubclass(b, BaseException)]
    file = getattr(sys.modules.get(cls.__module__), "__file__", None) or ""
    library = not file.endswith(".py") or file.startswith(_os.path.dirname(_os.__file__)) or "site-packages" in file or "dist-packages" in file
    return {"kind": cls.__name__, "message": str(e), "bases": bases, **({} if library else {"own": True})}


# The value of an option that a call leaves out of `**options`: the function has to see that it is not there.
NOT_GIVEN = object()


def parameters(fn, names=()) -> list:
    """Each parameter a Case line gives a value for, with its annotation. Of `names`, those that the function does not list go into its `**options`."""
    hints = hints_of(fn)
    try:
        listed = list(_inspect.signature(fn).parameters.values())
    except (TypeError, ValueError):
        return []
    if any(p.kind is p.VAR_KEYWORD for p in listed):
        known = {p.name for p in listed}
        listed = [p for p in listed if p.kind is not p.VAR_KEYWORD] + [_inspect.Parameter(n, _inspect.Parameter.KEYWORD_ONLY, default=NOT_GIVEN) for n in names if n not in known]
    return [(p, hints.get(p.name, _t.Any)) for p in listed]


def spread(values, params: list) -> tuple:
    """The values of a signature as a call passes them: by place, and by name where the function asks for the name."""
    pairs = [(x, p) for x, p in zip(values, params) if x is not NOT_GIVEN]
    return [x for x, (p, _) in pairs if p is None or p.kind is not p.KEYWORD_ONLY], {p.name: x for x, (p, _) in pairs if p is not None and p.kind is p.KEYWORD_ONLY}


def never_given(of: str = "") -> set:
    """The parameters that no call gives, as REWA_LEFT_OUT names them: those of a constructor stand there as `new name`."""
    return {n[len(of):] for n in _os.environ.get("REWA_LEFT_OUT", "").split(",") if n.startswith(of)}


def without(fn, params: list, left: set) -> tuple:
    """A function, or a class, and its parameters, as a call sees them that never gives some: these keep their defaults."""
    gaps = [(i, p.default) for i, (p, _) in enumerate(params) if p.name in left and p.kind is not p.KEYWORD_ONLY]

    def call(*args, **named):
        args = list(args)
        for i, default in gaps:
            if i < len(args):
                args.insert(i, default)
        return fn(*args, **named)

    return call if gaps else fn, [x for x in params if x[0].name not in left]


class Past:
    """The calls that an object got before: the way to read them from a Case line."""

    def __init__(self, cls) -> None:
        self.cls = cls

    def steps(self, a: dict) -> list:
        out = []
        for x in a.get("v", []):
            (_, step), *rest = x["v"]
            fn = getattr(self.cls, step["v"])
            me, *every = parameters(fn, [name["v"] for name, _ in rest])
            fn, (_, *params) = without(fn, [me, *every], {p.name for p, _ in every} - {name["v"] for name, _ in rest})
            out.append((fn, *spread([given(v, p, hint) for (_, v), (p, hint) in zip(rest, params)], params)))
        return out


class RewaNoForm(Exception):
    """The result holds an object of a class, whose name is the message; "function" for a function."""


def class_in(x, depth: int = 1) -> str | None:
    """The class of an object inside of a value; None for a value that other languages can hold."""
    if x is None or isinstance(x, (bool, int, float, str, bytes, bytearray, memoryview, _decimal.Decimal, _dt.datetime, _REAL_DATETIME, _enum.Enum)):
        return None
    if depth > MAX_VALUE_DEPTH:
        return type(x).__name__
    if isinstance(x, _abc.Mapping):
        inside = [*x.keys(), *x.values()]
    elif isinstance(x, (list, tuple, _abc.Set)):
        inside = list(x)
    elif _dc.is_dataclass(x) and not isinstance(x, type):
        inside = [getattr(x, f.name) for f in _dc.fields(x)]
    else:
        return type(x).__name__
    return next((c for c in (class_in(m, depth + 1) for m in inside) if c is not None), None)


def digest(x, depth: int = 1, seen: tuple = ()) -> str:
    """Everything an object holds as one text, also what it does not show."""
    if depth > 8 or id(x) in seen:
        return "~"
    of = lambda m: digest(m, depth + 1, (*seen, id(x)))  # noqa: E731
    if isinstance(x, _abc.Mapping):
        return "{" + ",".join(f"{of(k)}:{of(v)}" for k, v in x.items()) + "}"
    if isinstance(x, (list, tuple)):
        return "[" + ",".join(of(m) for m in x) + "]"
    if isinstance(x, _abc.Set):
        return "{" + ",".join(sorted(of(m) for m in x)) + "}"
    held = getattr(x, "__dict__", None)
    if isinstance(held, dict) and not isinstance(x, type) and not callable(x):
        return type(x).__name__ + of(held)
    return repr(x) if class_in(x) is None else type(x).__name__


class Look(Shown):
    """What an object shows and answers while nothing declares its types: the names of values without a form under "-", a digest of all it holds under ""."""

    def __init__(self, x) -> None:
        self.text = digest(x)
        super().__init__(x)
        pairs, formless = [], []
        for name, value in self.value["v"]:
            try:
                plain = class_in(getattr(x, name["v"])) is None
            except Exception:  # noqa: BLE001
                plain = False
            if plain:
                pairs.append([name, value])
            else:
                formless.append(name)
        for name, fn in _inspect.getmembers(type(x), _inspect.isfunction):
            if name.startswith("_") or len(_inspect.signature(fn).parameters) != 1:
                continue
            try:
                r = getattr(x, name)()
            except (TypeError, AttributeError, NameError):
                raise
            except Exception:  # noqa: BLE001  (an error of the program itself says that it works with what it has)
                continue
            if hasattr(r, "close") and hasattr(r, "send"):
                r.close()
            elif r is not None and r is not x and class_in(r) is None:
                pairs.append([encode(f"{name}()"), encode(r)])
        self.value = {"t": "map", "v": [*pairs, [encode(""), encode(self.text)], *([[encode("-"), {"t": "list", "v": formless}]] if formless else [])], "object": True}

    @staticmethod
    def quiet(x):
        try:
            return Look(x)
        except Exception:  # noqa: BLE001
            only = Shown.__new__(Shown)
            only.value = {"t": "map", "v": [[encode(""), encode(digest(x))]], "object": True}
            return only


def object_unit(cls, names: list) -> tuple:
    """The object alone: what it shows and answers, with the parameters of the constructor."""
    make, made = without(cls, parameters(cls, names), never_given())
    plain = [(p.replace(kind=p.POSITIONAL_ONLY) if p.kind is p.KEYWORD_ONLY else p, hint) for p, hint in made]

    def call(*args):
        positional, named = spread(args, made)
        return Look(make(*positional, **named))

    return call, plain


def method_unit(cls, name: str, names: list) -> tuple:
    """A method as a function of the object's past, with its parameters: see method_signature in twinport_signature.py.

    With REWA_LOOK set, nobody knows yet what the object shows: the past is then what the object shows and answers when
    the call changed anything of it, compared with a second object that did not get the call.
    """
    make, made = without(cls, parameters(cls, [n[4:] for n in names if n.startswith("new ")]), never_given("new "))
    method, (_, *own) = without(getattr(cls, name), parameters(getattr(cls, name), names[names.index("calls") + 1 :] if "calls" in names else ()), never_given())
    look = _os.environ.get("REWA_LOOK") == "1"
    plain = [(p.replace(kind=p.POSITIONAL_ONLY) if p.kind is p.KEYWORD_ONLY else p, hint) for p, hint in [*made, *own]]

    def call(*args):
        past = args[len(made)]
        steps = past[:]
        past.clear()

        def object_of(values, steps):
            positional, named = spread(values, made)
            me = make(*positional, **named)
            for step, by_place, by_name in steps:
                try:
                    finished(step(me, *by_place, **by_name))
                except Exception:  # noqa: BLE001  (what an earlier call raises belongs to the past of the object)
                    pass
            return me

        without = Look.quiet(object_of(*_copy.deepcopy((args[: len(made)], steps)))) if look else None
        me = object_of(args[: len(made)], steps)
        try:
            positional, named = spread(args[len(made) + 1 :], own)
            r = finished(method(me, *positional, **named))
            if look and r is not me and class_in(r) is not None:
                raise RewaNoForm(class_in(r))
            return None if r is me else r
        finally:
            now = Look.quiet(me) if look else Shown(me)
            if without is None or now.value != without.value:
                past.append(now)

    return call, [*plain[: len(made)], (None, Past(cls)), *plain[len(made) :]]


def finished(result):
    """The result of a coroutine or a generator, once it has run."""
    if hasattr(result, "__await__") and hasattr(result, "send"):
        import asyncio

        result = asyncio.run(result)
    return list(result) if isinstance(result, _abc.Iterator) else result


def given(a: dict, p, hint):
    """The value of an argument; one that the caller leaves out is the default itself."""
    if isinstance(hint, Past):
        return hint.steps(a)
    return p.default if a.get("t") == "undefined" and p is not None and p.default is not p.empty else build(a, hint)


def run(c: dict, fn, params: list) -> dict:
    listed = [params[i] if i < len(params) else (None, _t.Any) for i in range(len(c["args"]))]
    try:
        args = [given(a, p, hint) for a, (p, hint) in zip(c["args"], listed)]
    except Unbuildable as e:
        return {"v": PROTOCOL_VERSION, "kind": "unbuildable", "reason": str(e)}

    # Reapply so the random sequence starts at the seed for the call itself.
    _pre.apply_pinned(c["env"])
    cap = _Capture()
    real_stdout = sys.stdout
    sys.stdout = cap
    outcome: dict
    try:
        positional, named = spread(args, listed)
        # A generator runs, prints and may raise while it is read.
        result = finished(fn(*positional, **named))
        outcome = {"kind": "return", "value": None, "result": result}
    except BaseException as e:  # noqa: BLE001  (every Unit exception is an outcome)
        outcome = {"kind": "throw", "error": thrown(e)}
    finally:
        sys.stdout = real_stdout

    obs: dict = {"v": PROTOCOL_VERSION, "kind": outcome["kind"]}
    if outcome["kind"] == "return":
        try:
            obs["value"] = encode(outcome["result"])
        except HarnessError:
            # Who looks for the types wants to know what came instead.
            if _os.environ.get("REWA_LEARN") != "1":
                raise
            kind = "function" if _inspect.isroutine(outcome["result"]) or isinstance(outcome["result"], _functools.partial) else class_in(outcome["result"])
            obs |= {"kind": "throw", "error": {"kind": "RewaNoForm", "message": kind or "object", "bases": []}}
    else:
        obs["error"] = outcome["error"]
    obs["stdout"] = cap.text()
    # Nobody sees the default that stands in for an argument that was left out.
    state = lambda i: {"t": "undefined"} if c["args"][i].get("t") == "undefined" else encode(args[i])  # noqa: E731
    obs["mutated"] = [{"position": m["position"], "value": state(m["position"])} for m in c["mutable"]]
    if cap.overflow:
        obs["stdoutOverflow"] = True
    return obs


def loads(root: str, file: str) -> dict:
    """What stops a file from loading: {"missing": the library}, {"error": its words}, or nothing."""
    _pre.apply_pinned({})
    sys.path.insert(0, _os.path.abspath(root))
    real_stdout = sys.stdout
    sys.stdout = sys.stderr
    try:
        _importlib.import_module(_module_name(file))
    except ModuleNotFoundError as e:
        library = (e.name or "").partition(".")[0]
        own = any(_os.path.exists(_os.path.join(root, *place, library + end)) for place in ((), ("src",)) for end in ("", ".py"))
        return {"error": f"{type(e).__name__}: {e}"} if own or not library else {"missing": library}
    except BaseException as e:  # noqa: BLE001  (a file may even end the program when it loads)
        return {"error": f"{type(e).__name__}: {e}".strip(": ")}
    finally:
        sys.stdout = real_stdout
    return {}


def main() -> None:
    root = sys.argv[1] if len(sys.argv) > 1 else _os.getcwd()
    if len(sys.argv) == 4 and sys.argv[2] == "--loads":
        _emit(loads(root, sys.argv[3]))
        _os._exit(0)
    fn = None
    params: list = []
    # How the signature calls its parameters; the program itself does not see it.
    names = [n for n in _os.environ.pop("REWA_NAMES", "").split(",") if n]
    try:
        # One line is one Case. Several Cases of one Unit share this process and the imported module.
        lines = sys.stdin.buffer.read().split(b"\n")
        if len(lines) > 1 and lines[-1] == b"":
            lines.pop()
        for line in lines:
            c = parse_case(line)
            # Pin before the import so module-level clock and random reads are pinned too.
            _pre.apply_pinned(c["env"])
            if fn is None:
                owner, _, method = c["unit"]["symbol"].partition(".")
                alone = c["unit"]["symbol"].endswith(".")
                fn = load_unit(root, {**c["unit"], "symbol": owner} if alone else c["unit"])
                fn, params = object_unit(fn, names) if alone else without(fn, parameters(fn, names), never_given())
                if method:
                    cls = load_unit(root, {**c["unit"], "symbol": owner})
                    if isinstance(cls, type) and not isinstance(_inspect.getattr_static(cls, method), (staticmethod, classmethod)):
                        fn, params = method_unit(cls, method, names)
            _emit(run(c, fn, params))
    except (HarnessError, ValueError) as e:
        _STDERR.write(f"twinport runner: {e}\n")
        _STDERR.flush()
        _os._exit(2)
    # Skip interpreter shutdown: threads or atexit hooks left by the Unit must not
    # delay the exit or write after the Observation line.
    _os._exit(0)


if __name__ == "__main__":
    main()
