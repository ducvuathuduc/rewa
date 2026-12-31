"""Twinport Python signature reader: Units and Unit_Signatures from source text (task 12.2; Requirement 2.1).

Usage:
  python twinport_signature.py discover <root>
  python twinport_signature.py signature <root> <file> <symbol>
  python twinport_signature.py class <root> <file> <class>

Nothing is imported or executed: every answer comes from ``ast`` over the file
text, so the checkout is read only. One JSON line goes to stdout; a problem with
the request (bad path, missing symbol, syntax error) goes to stderr with exit 2.

discover  -> [{"file": "pkg/mod.py", "symbol": "f"}, ...]
  Top-level ``def``/``async def`` whose name does not start with "_", in files
  whose path is an importable module under ``root`` (the runner imports
  "pkg/mod.py" as ``pkg.mod``). Test files (test*.py, *_test.py, conftest.py),
  test directories and tool directories (dot dirs, __pycache__, venv,
  site-packages, node_modules, build, dist) are left out. Sorted by file, then
  source order.

signature -> {"unit": {...}, "params": [{"name", "type", "annotation", "mutable"?}],
              "returns": <type>, "untyped": [names], "unsupported": [{"name", "annotation", "reason"}],
              "omitted"?: [names with the reason]}
  Type hints map to Canonical_Value types:
    int -> int; float -> float; bool -> bool; str -> str; bytes, bytearray -> bytes;
    Decimal -> decimal; datetime -> datetime; None -> null;
    list[X], List, Sequence, MutableSequence, Iterable, Collection, tuple[X, ...] -> list
      of X (tuple[A, B] -> list with a type per position; a returned Iterator or
      Generator is read to its end); dict[K, V], Dict, Mapping, MutableMapping -> map;
    set[X], Set, frozenset, FrozenSet, AbstractSet, MutableSet -> set;
    Optional[X] -> X | null; Union[A, B] and A | B -> union; quoted hints are parsed;
    Annotated, Final, Required, NotRequired and ReadOnly stand for what they hold.
  Names are followed through the imports of the project's own files:
    a dataclass, NamedTuple, namedtuple, TypedDict, pydantic model, or a class whose
      annotated __init__ takes its public attributes -> map with "object" and "fields"
      (a key a TypedDict does not require is "optional");
    an Enum -> str with the texts of its members as "values", an IntEnum -> int with
      theirs, any other Enum -> str with the member names; Literal[...] -> its "values";
    type X = ..., X: TypeAlias = ... and X = ... -> what they stand for; NewType -> its
      base; a TypeVar -> its bound or constraints, else ANY.
  A parameter (or the return) with no hint, or the hint Any/object, gets the type
  ANY = null | bool | int | float | str, marked "open", and its name is listed in "untyped"
  ("<return>" for the return). A bare container (list, dict, set) holds ANY.
  A hint with no Canonical_Value form (any other class, Callable, date ...) and *args
  are listed in "unsupported" with the reason. Of **options, the names that the function
  reads, or that a function it hands them on to takes, are parameters like any other. A
  parameter with a default is in "omitted" instead: no call gives it, and the runner
  keeps its default. So is a key that a TypedDict does not require, as "options.key".
  A stub beside the file, "pkg/mod.pyi", says the types of its functions before
  the file itself does; defaults and the order of the parameters are those of the file.
  A container or object parameter is marked "mutable" when the body changes it, or
  something inside it, in place (a mutating method call such as append/update/add, an
  item or attribute assignment or deletion, or ``+=`` on it), so its post-call state is
  recorded (Requirement 36.1).
"""

from __future__ import annotations

import ast
import base64
import json
import math
import os
import re
import sys
from typing import NamedTuple

sys.dont_write_bytecode = True

SKIP_DIRS = frozenset({
    "__pycache__", "node_modules", "venv", "env", "site-packages", "build", "dist",
    "test", "tests", "testing",
})

SCALARS = {
    "int": "int",
    "float": "float",
    "bool": "bool",
    "str": "str",
    "bytes": "bytes",
    "bytearray": "bytes",
    "Decimal": "decimal",
    "datetime": "datetime",
    "None": "null",
    "NoneType": "null",
}
ANY_NAMES = frozenset({"Any", "object"})
LIST_NAMES = frozenset({"list", "List", "Sequence", "MutableSequence", "Iterable", "Collection"})
STREAM_NAMES = frozenset({"Iterator", "Generator"})
WRAPPERS = frozenset({"Annotated", "Final", "Required", "NotRequired", "ReadOnly"})
TUPLE_NAMES = frozenset({"tuple", "Tuple"})
MAP_NAMES = frozenset({"dict", "Dict", "Mapping", "MutableMapping"})
SET_NAMES = frozenset({"set", "Set", "frozenset", "FrozenSet", "AbstractSet", "MutableSet"})

ANY = {"t": "union", "of": [{"t": "null"}, {"t": "bool"}, {"t": "int"}, {"t": "float"}, {"t": "str"}], "open": True}

MUTATORS = frozenset({
    "append", "extend", "insert", "remove", "pop", "clear", "sort", "reverse",
    "add", "discard", "update", "setdefault", "popitem",
    "difference_update", "intersection_update", "symmetric_difference_update",
})


class RequestError(Exception):
    pass


class Unsupported(Exception):
    pass


class Recursive(Unsupported):
    """A type that contains itself and was followed as far as it is useful."""


def never(name: str, why: Unsupported) -> dict:
    """A parameter that no call gives. It keeps its place among the others until `told` takes it out; the reason names the type by its last name."""
    form = re.match(r"(?:\w+: )*(?:\w+\.)*(\w+).* cannot be compared across languages", str(why), re.S)
    return {"name": name, "never": f"{form[1]} has no form in another language" if form else str(why)}


def told(s: dict) -> dict:
    """A signature as others read it: what no call gives stands in "omitted" with the reason."""
    omitted = []
    for p in s["params"]:
        members = [] if "never" in p else p["type"]["of"] if p["type"]["t"] == "union" else [p["type"]]
        omitted += [f"{p['name']} ({p['never']})"] if "never" in p else [f"{p['name']}.{key}" for m in members for key in m.get("omits", [])]
    given = lambda params: [p for p in params if "never" not in p]  # noqa: E731
    return {**s, "params": given(s["params"]), **({"calls": len(given(s["params"][:s["calls"]]))} if "calls" in s else {}), **({"omitted": omitted} if omitted else {})}


# Levels of a recursive type (a tree) that inputs are made for.
RECURSION_LEVELS = 2


# --- paths ---------------------------------------------------------------------------

def is_test_file(name: str) -> bool:
    return name.endswith(".py") and (name.startswith("test") or name.endswith("_test.py") or name == "conftest.py")


def module_parts(rel: str):
    """Module path parts of a root-relative .py path, or None when it is not importable."""
    if not rel.endswith(".py"):
        return None
    parts = [p for p in rel[:-3].split("/") if p not in ("", ".")]
    if parts and parts[-1] == "__init__":
        parts.pop()
    if not parts or any(p == ".." or not p.isidentifier() for p in parts):
        return None
    return parts


def walk_py(root: str, skip_dirs: frozenset):
    """Root-relative paths ("/" separators) of .py files, sorted, skipping tool directories."""
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d not in skip_dirs)
        rel_dir = os.path.relpath(dirpath, root).replace(os.sep, "/")
        for f in sorted(filenames):
            if f.endswith(".py"):
                out.append(f if rel_dir == "." else f"{rel_dir}/{f}")
    return sorted(out)


def resolve_file(root: str, rel: str) -> str:
    norm = rel.replace("\\", "/")
    if os.path.isabs(rel) or norm.startswith("/") or any(p == ".." for p in norm.split("/")):
        raise RequestError(f"{rel} is not a path inside the root")
    path = os.path.join(root, *norm.split("/"))
    if not os.path.isfile(path):
        raise RequestError(f"{rel} does not exist under {root}")
    return path


def parse_file(path: str) -> ast.Module:
    with open(path, "rb") as fh:
        data = fh.read()
    return ast.parse(data, filename=path)


# --- discover ----------------------------------------------------------------------------

def discover(root: str, methods: bool = False) -> list:
    units = []
    for rel in walk_py(root, SKIP_DIRS):
        name = rel.rsplit("/", 1)[-1]
        if is_test_file(name) or name in ("setup.py", "__main__.py") or module_parts(rel) is None:
            continue
        try:
            tree = parse_file(os.path.join(root, *rel.split("/")))
        except (SyntaxError, ValueError, OSError) as e:
            sys.stderr.write(f"twinport signature: skipped {rel}: {type(e).__name__}: {e}\n")
            continue
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and not node.name.startswith("_"):
                units.append({"file": rel, "symbol": node.name})
            elif isinstance(node, ast.ClassDef) and not node.name.startswith("_"):
                scope = declared_scope(root, rel, tree, node)
                known, _ = methods_of(scope, node) if methods else ({}, {})
                units += [{"file": rel, "symbol": f"{node.name}.{n.name}"} for n in node.body if known.get(getattr(n, "name", None)) is n or is_function_of_class(scope, n)]
    return units


def operator_reason(name: str) -> str:
    """Why an operator method of a class is not compared."""
    return f"{name} is an operator of the class. REWA compares methods and __str__, but not operators. Compare it through a small program that calls it, once in each language: rewa app replay --help"


def left_out(root: str, methods: bool = False) -> list:
    """Public methods that are no Units, by class or one by one."""
    out = []
    for rel in walk_py(root, SKIP_DIRS):
        name = rel.rsplit("/", 1)[-1]
        if is_test_file(name) or name in ("setup.py", "__main__.py") or module_parts(rel) is None:
            continue
        try:
            tree = parse_file(os.path.join(root, *rel.split("/")))
        except (SyntaxError, ValueError, OSError):
            continue  # discover has said so
        for node in tree.body:
            if not isinstance(node, ast.ClassDef) or node.name.startswith("_"):
                continue
            scope = declared_scope(root, rel, tree, node)
            own = {m.name for m in node.body if is_function_of_class(scope, m)}
            named = sorted({
                m.name
                for m in node.body
                if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)) and (not m.name.startswith("_") or m.name in CALLED) and m.name not in own
                and not any(ast.unparse(d).split(".")[-1] in ("property", "cached_property", "setter", "abstractmethod", "overload") for d in m.decorator_list)
            })
            operators = sorted({
                m.name for m in node.body
                if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef)) and m.name in OPERATORS
                and not any(ast.unparse(d).split(".")[-1] in ("property", "cached_property", "setter", "abstractmethod", "overload") for d in m.decorator_list)
            })
            if not methods:
                listed = sorted({*named, *operators})
                if not listed:
                    continue
                reason = "REWA calls functions of a module, so the methods of this class are not compared: " + ", ".join(listed)
                out.append({"file": rel, "symbol": node.name, "reason": reason})
                continue
            if not named and not operators:
                continue
            known, lost = methods_of(scope, node)
            lost = {m: lost[m] for m in named if m not in known and m in lost}
            if lost:
                if not known and len(set(lost.values())) == 1:
                    out.append({"file": rel, "symbol": node.name, "reason": f"its methods are not compared: {', '.join(lost)}. {next(iter(lost.values()))}"})
                else:
                    out += [{"file": rel, "symbol": f"{node.name}.{m}", "reason": why} for m, why in lost.items()]
            out += [{"file": rel, "symbol": f"{node.name}.{m}", "reason": operator_reason(m)} for m in operators]
    return out


# --- type hints ---------------------------------------------------------------------------

def dotted(node) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = dotted(node.value)
        return None if base is None else f"{base}.{node.attr}"
    return None


def union(members: list) -> dict:
    flat = []
    for m in members:
        flat.extend(m["of"] if m["t"] == "union" else [m])
    seen, out = set(), []
    for m in flat:
        key = json.dumps(m, sort_keys=True)
        if key not in seen:
            seen.add(key)
            out.append(m)
    return out[0] if len(out) == 1 else {"t": "union", "of": out}


def subscript_args(node: ast.Subscript) -> list:
    s = node.slice
    if isinstance(s, ast.Index):  # Python 3.8
        s = s.value  # type: ignore[attr-defined]
    return list(s.elts) if isinstance(s, ast.Tuple) else [s]


class Scope:
    """What the names of one file stand for, read from its text."""

    files: dict = {}

    def __init__(self, root: str, rel: str, tree: ast.Module) -> None:
        self.root, self.rel, self.parts = root, rel, module_parts(rel) or []
        self.functions = {n.name: n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
        self.package = self.parts if rel.endswith("/__init__.py") or rel == "__init__.py" else self.parts[:-1]
        self.names: dict = {}
        self.stars: list = []
        self.collect(tree.body)
        for node in ast.walk(tree):
            for t in getattr(node, "type_params", []):
                bound = getattr(t, "bound", None)
                one_of = bound.elts if isinstance(bound, ast.Tuple) else []
                self.names.setdefault(t.name, ast.Call(ast.Name("TypeVar"), [ast.Constant(t.name), *one_of], [] if bound is None or one_of else [ast.keyword("bound", bound)]))

    def collect(self, body: list) -> None:
        """A class or the expression of an alias by name; the full dotted name of what is imported."""
        for node in body:
            if isinstance(node, ast.ClassDef):
                self.names.setdefault(node.name, node)
            elif isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
                self.names.setdefault(node.targets[0].id, node.value)
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value is not None:
                self.names.setdefault(node.target.id, node.value)
            elif type(node).__name__ == "TypeAlias":
                self.names.setdefault(node.name.id, node.value)
            elif isinstance(node, ast.Import):
                for a in node.names:
                    self.names.setdefault(a.asname or a.name.split(".")[0], a.name if a.asname else a.name.split(".")[0])
            elif isinstance(node, ast.ImportFrom):
                base = self.package[: len(self.package) - node.level + 1] if node.level else []
                module = ".".join([*base, *([node.module] if node.module else [])])
                for a in node.names:
                    if a.name == "*":
                        self.stars.append(module)
                    else:
                        self.names.setdefault(a.asname or a.name, f"{module}.{a.name}" if module else a.name)
            elif isinstance(node, (ast.If, ast.Try)):
                self.collect(node.body)
                self.collect([n for h in getattr(node, "handlers", []) for n in h.body] + node.orelse)

    def find(self, name: str, seen: tuple = ()):
        """(scope, node) of a class or alias of the project, else the full name as another package knows it."""
        first, *rest = name.split(".")
        here = self.names.get(first)
        if here is None:
            for module in self.stars:
                got = self.open(f"{module}.{name}", seen)
                if not isinstance(got, str):
                    return got
            return name
        if isinstance(here, str):
            return self.open(".".join([here, *rest]), seen)
        for part in rest:
            here = next((n for n in here.body if isinstance(n, ast.ClassDef) and n.name == part), None) if isinstance(here, ast.ClassDef) else None
            if here is None:
                return name
        return self, here

    def open(self, full: str, seen: tuple = ()):
        for scope, name in self.places(full):
            if (scope.rel, full) not in seen:
                got = scope.find(name, (*seen, (scope.rel, full)))
                if not isinstance(got, str) or got != name:
                    return got
        return full

    def places(self, full: str):
        """The files of the project that may define what a dotted name means, each with the rest of the name."""
        parts = full.split(".")
        for i in range(len(parts) - 1, 0, -1):
            # A test imports what lies beside it as well.
            for top in dict.fromkeys(("", "src/", "".join(f"{p}/" for p in self.package))):
                for rel in (f"{top}{'/'.join(parts[:i])}.py", f"{top}{'/'.join(parts[:i])}/__init__.py"):
                    scope = self.of(self.root, rel)
                    if scope is not None:
                        yield scope, ".".join(parts[i:])

    def called(self, name: str, depth: int = 0):
        """(scope, function or class) that a call of this name runs, when the project defines it."""
        if name in self.functions:
            return self, self.functions[name]
        first, _, rest = name.partition(".")
        here = self.names.get(first)
        if isinstance(here, ast.ClassDef):
            return None if rest else (self, here)
        full = [f"{here}.{rest}" if rest else here] if isinstance(here, str) else [f"{module}.{name}" for module in self.stars]
        found = (scope.called(rest, depth + 1) for f in full if depth < 8 for scope, rest in self.places(f))
        return next((x for x in found if x is not None), None)

    @classmethod
    def of(cls, root: str, rel: str):
        key = root, rel
        if key not in cls.files:
            path = os.path.join(root, *rel.split("/"))
            try:
                cls.files[key] = cls(root, rel, parse_file(path)) if os.path.isfile(path) else None
            except (SyntaxError, ValueError, OSError):
                cls.files[key] = None
        return cls.files[key]


def last_name(scope: Scope, node) -> str | None:
    """The last part of the name a class, decorator or special form has where it is defined."""
    base = dotted(node.func if isinstance(node, ast.Call) else node.value if isinstance(node, ast.Subscript) else node)
    if base is None:
        return None
    got = scope.find(base)
    return got.rsplit(".", 1)[-1] if isinstance(got, str) else None


class Field:
    def __init__(self, name: str, scope: Scope, hint, default=None, optional: bool = False) -> None:
        self.name, self.scope, self.hint, self.default, self.optional = name, scope, hint, default, optional


def strings(node) -> list | None:
    """The texts of a list of names, or of one text with spaces or commas between them."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value.replace(",", " ").split()
    if isinstance(node, (ast.List, ast.Tuple)) and all(isinstance(e, ast.Constant) and isinstance(e.value, str) for e in node.elts):
        return [e.value for e in node.elts]
    return None


def called_record(scope: Scope, node) -> list | None:
    """The fields of ``namedtuple("P", "x y")``, ``NamedTuple("P", [("x", int)])`` or ``TypedDict("P", {"x": int})``."""
    if not isinstance(node, ast.Call) or len(node.args) < 2:
        return None
    kind, given = last_name(scope, node), node.args[1]
    if kind == "namedtuple":
        names = strings(given)
        return None if names is None else [Field(n, scope, None) for n in names]
    if kind == "NamedTuple" and isinstance(given, (ast.List, ast.Tuple)):
        return [Field(e.elts[0].value, scope, e.elts[1]) for e in given.elts]
    if kind == "TypedDict" and isinstance(given, ast.Dict):
        total = not any(k.arg == "total" and isinstance(k.value, ast.Constant) and k.value.value is False for k in node.keywords)
        return [Field(k.value, scope, v, optional=not_required(scope, v, total)) for k, v in zip(given.keys, given.values)]
    return None


def not_required(scope: Scope, hint, total: bool) -> bool:
    kinds = set()
    while isinstance(hint, ast.Subscript):
        kinds.add(last_name(scope, hint))
        hint = subscript_args(hint)[0]
    return "NotRequired" in kinds or not total and "Required" not in kinds


def record_kind(scope: Scope, cls: ast.ClassDef, seen: tuple = ()) -> str | None:
    """What makes a class a record: "tuple", "dict", "model", "dataclass" or "enum", through its bases."""
    if any(last_name(scope, d) == "dataclass" for d in cls.decorator_list):
        return "dataclass"
    for b in cls.bases:
        got = scope.find(base_name(b)) if base_name(b) else None
        if isinstance(got, tuple) and isinstance(got[1], ast.ClassDef) and got[1] not in seen:
            kind = record_kind(*got, (*seen, cls))
        else:
            where, node = got if isinstance(got, tuple) else (scope, b)
            last = last_name(where, node)
            kind = "enum" if last in ("Enum", "IntEnum", "StrEnum") else {"NamedTuple": "tuple", "namedtuple": "tuple", "TypedDict": "dict", "BaseModel": "model"}.get(last)
        if kind is not None and kind != "dataclass":
            return kind
    return None


def bases(scope: Scope, cls: ast.ClassDef) -> list:
    """The project's own base classes, and the base a call makes."""
    out = []
    for b in cls.bases:
        got = scope.find(dotted(b)) if dotted(b) else (scope, b)
        if isinstance(got, tuple):
            out.append(got)
    return out


def base_name(b) -> str | None:
    """The name of a base class, without what it is filled in with: `Box[int]` is the class Box."""
    return dotted(b.value if isinstance(b, ast.Subscript) else b)


def lookup_order(scope: Scope, cls: ast.ClassDef, seen: tuple = ()) -> list:
    """(scope, class) in the order in which Python looks for a method; a base of a library stands there as its name."""
    parts = []
    for b in cls.bases:
        got = scope.find(base_name(b)) if base_name(b) else None
        if isinstance(got, tuple) and isinstance(got[1], ast.ClassDef):
            if got[1] not in seen:
                parts.append(lookup_order(*got, (*seen, cls)))
        else:
            parts.append([(scope, ast.unparse(b))])
    parts.append([part[0] for part in parts])
    out = [(scope, cls)]
    while any(parts):
        parts = [part for part in parts if part]
        # The next one is first in its list and no later base of another; Python refuses a class where there is none.
        first = next((part[0] for part in parts if not any(part[0][1] is x or part[0][1] == x for other in parts for _, x in other[1:])), parts[0][0])
        out.append(first)
        parts = [[x for x in part if x[1] is not first[1] and x[1] != first[1]] for part in parts]
    return out


def plain_base(scope: Scope, cls: ast.ClassDef) -> str | None:
    """The plain type that a class extends, as in `class Html(str)`, also under another name: `text = type("")`."""
    for at, base in lookup_order(scope, cls):
        found = at.find(base) if isinstance(base, str) else None
        node = found[1] if isinstance(found, tuple) else None
        if isinstance(node, ast.Call) and dotted(node.func) == "type" and len(node.args) == 1:
            made = node.args[0]
            decoded = isinstance(made, ast.Call) and isinstance(made.func, ast.Attribute) and made.func.attr == "decode"
            last = "str" if decoded else type(made.value).__name__ if isinstance(made, ast.Constant) else None
        else:
            last = found.rsplit(".", 1)[-1] if isinstance(found, str) else last_name(at, node) if node is not None else None
        if last in SCALARS:
            return last
    return None


def own_init(cls: ast.ClassDef):
    return next((n for n in cls.body if isinstance(n, ast.FunctionDef) and n.name == "__init__"), None)


def record_fields(scope: Scope, cls, seen: tuple = ()) -> list | None:
    """What an object of the class is made from, or None when the class is no record. Raises Unsupported with the reason."""
    if not isinstance(cls, ast.ClassDef):
        return called_record(scope, cls)
    kind = record_kind(scope, cls)
    if kind == "enum" or cls in seen:
        return None
    if kind is None or kind == "dataclass" and not any(last_name(scope, d) == "dataclass" for d in cls.decorator_list):
        return init_fields(scope, cls)
    total = not any(k.arg == "total" and isinstance(k.value, ast.Constant) and k.value.value is False for k in cls.keywords)
    out: dict = {}
    for at, base in reversed(bases(scope, cls)):
        inherits = not isinstance(base, ast.ClassDef) or kind != "dataclass" or record_kind(at, base) == "dataclass"
        for f in (record_fields(at, base, (*seen, cls)) or []) if inherits else []:
            out[f.name] = f
    for node in cls.body:
        if not isinstance(node, ast.AnnAssign) or not isinstance(node.target, ast.Name):
            continue
        name, hint, default = node.target.id, node.annotation, node.value
        if isinstance(hint, ast.Constant) and isinstance(hint.value, str) and re.match(r"(\w+\.)*(ClassVar|InitVar|KW_ONLY)\b", hint.value):
            hint = ast.parse(hint.value, mode="eval").body
        last = last_name(scope, hint)
        if last in ("ClassVar", "KW_ONLY"):
            continue
        if last == "InitVar":
            raise Unsupported(f"{cls.name}.{name} is an InitVar, which an object does not keep")
        if isinstance(default, ast.Call) and last_name(scope, default) in ("field", "Field"):
            if any(k.arg == "init" and isinstance(k.value, ast.Constant) and k.value.value is False for k in default.keywords):
                continue
            given = {k.arg: k.value for k in default.keywords}
            made = given.get("default_factory")
            empty = {"list": ast.List([]), "dict": ast.Dict([], []), "set": ast.Call(ast.Name("set"), [], []), "tuple": ast.Tuple([])}
            default = given.get("default", empty.get(made.id) if isinstance(made, ast.Name) else made.body if isinstance(made, ast.Lambda) else made)
        out[name] = Field(name, scope, hint, default, kind == "dict" and not_required(scope, hint, total))
    return list(out.values())


def init_fields(scope: Scope, cls: ast.ClassDef) -> list | None:
    """The parameters of an annotated ``__init__`` when each of them is a public attribute of the object."""
    init = own_init(cls)
    if init is None:
        above = next(((at, base) for at, base in lookup_order(scope, cls)[1:] if isinstance(base, ast.ClassDef) and (own_init(base) is not None or record_kind(at, base) is not None)), None)
        return None if above is None else record_fields(*above, (cls,))
    a = init.args
    params = [*getattr(a, "posonlyargs", []), *a.args][1:]
    if a.vararg or a.kwarg or getattr(a, "posonlyargs", [])[1:] or not params + a.kwonlyargs:
        return None
    kept = {n.attr for n in ast.walk(init) if isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Store) and dotted(n.value) == [*getattr(a, "posonlyargs", []), *a.args][0].arg}
    kept |= {n.name for n in cls.body if isinstance(n, ast.FunctionDef) and any(last_name(scope, d) in ("property", "cached_property") for d in n.decorator_list)}
    out = []
    defaults = [None] * (len(params) - len(a.defaults)) + a.defaults
    for p, default in [*zip(params, defaults), *zip(a.kwonlyargs, a.kw_defaults)]:
        if p.annotation is None:
            raise Unsupported(f"{cls.name}.__init__ does not say the type of {p.arg}")
        if p.arg not in kept or p.arg.startswith("_"):
            raise Unsupported(f"{cls.name} does not keep {p.arg} as a public attribute")
        out.append(Field(p.arg, scope, p.annotation, default))
    return out


def enum_values(scope: Scope, cls: ast.ClassDef) -> tuple:
    """("str" or "int", {member name: payload text}) of an Enum; twinport_runner.encode writes members the same way."""
    kinds, todo = set(), [(scope, cls)]
    members: dict = {}
    while todo:
        at, node = todo.pop()
        kinds |= {last_name(at, b) for b in node.bases}
        todo += [b for b in bases(at, node) if isinstance(b[1], ast.ClassDef)]
    if kinds & {"Flag", "IntFlag"}:
        raise Unsupported(f"{cls.name} is a Flag, whose members combine")
    for node in cls.body:
        to = node.targets[0] if isinstance(node, ast.Assign) else node.target if isinstance(node, ast.AnnAssign) and node.value is not None else None
        if not isinstance(to, ast.Name) or to.id.startswith("_"):
            continue
        name = to.id
        if isinstance(node.value, ast.Call) and last_name(scope, node.value) == "auto":
            numbers = [v for v in members.values() if isinstance(v, int)]
            members[name] = name.lower() if "StrEnum" in kinds else max(numbers, default=0) + 1
            continue
        try:
            members[name] = ast.literal_eval(node.value)
        except (ValueError, TypeError):
            raise Unsupported(f"the value of {cls.name}.{name} is not written as a literal") from None
    if not members:
        raise Unsupported(f"{cls.name} has no members")
    kind = "int" if kinds & {"IntEnum", "int"} else "str" if kinds & {"StrEnum", "str"} else None
    if kind is not None and not all(type(v).__name__ == kind for v in members.values()):
        raise Unsupported(f"{cls.name} makes its values from something else")
    if kind == "int":
        return "int", {n: str(v) for n, v in members.items()}
    if all(isinstance(v, str) for v in members.values()):
        return "str", members
    first: dict = {}  # a second name for a value is an alias of the first
    return "str", {n: first.setdefault(repr(v), n) for n, v in members.items()}


def values_type(tag: str, values) -> dict:
    return {"t": tag, "values": list(dict.fromkeys(values))}


def literal_type(node, scope: Scope) -> dict:
    """The type of one member of ``Literal[...]``."""
    if isinstance(node, ast.Attribute) and dotted(node.value):
        got = scope.find(dotted(node.value))
        if isinstance(got, tuple) and isinstance(got[1], ast.ClassDef) and record_kind(*got) == "enum":
            tag, members = enum_values(*got)
            if node.attr in members:
                return {"t": tag, "values": [members[node.attr]]}
    try:
        v = ast.literal_eval(node)
    except (ValueError, TypeError):
        v = ...
    if v is None:
        return {"t": "null"}
    if isinstance(v, bool):
        return {"t": "bool"}
    if isinstance(v, (int, str)):
        return {"t": "int" if isinstance(v, int) else "str", "values": [str(v)]}
    raise Unsupported(f"Literal[{ast.unparse(node)}] cannot be compared across languages")


class Place(NamedTuple):
    """Where a hint is written: its file, the classes around it, and whether it is a returned value."""

    scope: Scope
    path: tuple = ()
    returned: bool = False


def convert(node, untyped: list, name: str, at: Place) -> dict:
    """The Canonical type of a hint; raises Unsupported with the reason."""
    def of(n) -> dict:
        return convert(n, untyped, name, at)

    def any_of(nodes: list) -> dict:
        members, deep = [], None
        for n in nodes:
            try:
                members.append(of(n))
            except Recursive as e:
                deep = e  # the finite members of a tree type are enough
        if not members and deep is not None:
            raise deep
        return union(members)

    def list_of(n) -> dict:
        try:
            return {"t": "list", "of": of(n)}
        except Recursive:
            return {"t": "list", "of": {"t": "null"}, "items": []}

    if node is None:
        untyped.append(name)
        return ANY
    if isinstance(node, ast.Constant):
        if node.value is None:
            return {"t": "null"}
        if isinstance(node.value, str):
            try:
                inner = ast.parse(node.value.strip(), mode="eval").body
            except SyntaxError:
                raise Unsupported(f"the quoted hint {node.value!r} does not parse") from None
            return of(inner)
        raise Unsupported("a constant is not a type")
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.BitOr):
        return any_of([node.left, node.right])
    base = dotted(node.value if isinstance(node, ast.Subscript) else node)
    found = at.scope.find(base) if base else None
    if isinstance(found, tuple):
        return named_type(found, untyped, name, at)
    last = found.rsplit(".", 1)[-1] if found else None
    if isinstance(node, ast.Subscript):
        args = subscript_args(node)
        if last in WRAPPERS:
            return of(args[0])
        if last == "Literal":
            return literals([literal_type(a, at.scope) for a in args])
        if last == "Optional" and len(args) == 1:
            return any_of([args[0], ast.Constant(None)])
        if last == "Union":
            return any_of(args)
        if last in LIST_NAMES and len(args) == 1 or last in STREAM_NAMES and at.returned:
            return list_of(args[0])
        if last in TUPLE_NAMES:
            if len(args) == 2 and isinstance(args[1], ast.Constant) and args[1].value is Ellipsis:
                return list_of(args[0])
            if len(args) == 1 and isinstance(args[0], ast.Tuple) and not args[0].elts:
                return {"t": "list", "of": ANY}
            items = [of(a) for a in args]
            return {"t": "list", "of": union(items), "items": items}
        if last in SET_NAMES and len(args) == 1:
            return {"t": "set", "of": of(args[0])}
        if last in MAP_NAMES and len(args) == 2:
            try:
                return {"t": "map", "key": of(args[0]), "value": of(args[1])}
            except Recursive:
                return {"t": "map", "key": of(args[0]), "value": {"t": "null"}, "object": True, "fields": []}
        raise Unsupported(f"{ast.unparse(node)} cannot be compared across languages")
    if last is None:
        raise Unsupported(f"{ast.unparse(node)} cannot be compared across languages")
    if last in SCALARS and (last != "datetime" or found in ("datetime", "datetime.datetime", "dt.datetime")):
        return {"t": SCALARS[last]}
    if last in ANY_NAMES:
        untyped.append(name)
        return ANY
    if last in LIST_NAMES or last in TUPLE_NAMES or last in STREAM_NAMES and at.returned:
        return {"t": "list", "of": ANY}
    if last in SET_NAMES:
        return {"t": "set", "of": ANY}
    if last in MAP_NAMES:
        return {"t": "map", "key": ANY, "value": ANY}
    raise Unsupported(f"{base} cannot be compared across languages")


def literals(members: list) -> dict:
    """A union with the values of one kind in one member."""
    out = []
    for tag in ("str", "int"):
        values = [v for m in members if m["t"] == tag for v in m["values"]]
        if values:
            out.append(values_type(tag, values))
    return union([m for m in members if "values" not in m] + out)


def named_type(found: tuple, untyped: list, name: str, at: Place) -> dict:
    """The type of a class or an alias of the project."""
    scope, node = found
    if at.path.count(node) >= RECURSION_LEVELS:
        raise Recursive(f"{getattr(node, 'name', name)} contains itself")
    here = Place(scope, (*at.path, node), at.returned)
    fields = record_fields(scope, node)
    if fields is not None:
        if not fields:
            raise Unsupported(f"{getattr(node, 'name', name)} has no fields")
        out, omits = [], []
        for f in fields:
            try:
                out.append({"name": f.name, "type": convert(f.hint, untyped, f"{name}.{f.name}", here._replace(scope=f.scope)), **({"optional": True} if f.optional else {})})
            except Recursive:
                if not f.optional:
                    raise
            except Unsupported as e:
                if not f.optional:
                    raise Unsupported(f"{f.name}: {e}") from None
                omits.append(f.name)
        return {"t": "map", "key": {"t": "str"}, "value": union([f["type"] for f in out]) if out else {"t": "null"}, "object": True, "fields": out, **({"omits": omits} if omits else {})}
    if isinstance(node, ast.ClassDef):
        if record_kind(scope, node) == "enum":
            tag, members = enum_values(scope, node)
            return values_type(tag, members.values())
        # `class Html(str)` is a text for everybody who gets it; a call may need more of it than the text.
        scalar = plain_base(scope, node)
        if at.returned and scalar is not None:
            return {"t": SCALARS[scalar]}
        raise Unsupported(f"{node.name} cannot be compared across languages: it is no dataclass, NamedTuple, TypedDict or Enum, and no annotated __init__ says what it is made from")
    if isinstance(node, ast.Call):
        kind = last_name(scope, node)
        if kind == "NewType" and len(node.args) == 2:
            return convert(node.args[1], untyped, name, here)
        if kind == "TypeVar":
            bound = next((k.value for k in node.keywords if k.arg == "bound"), None)
            if bound is not None:
                return convert(bound, untyped, name, here)
            if node.args[1:]:
                return union([convert(a, untyped, name, here) for a in node.args[1:]])
            untyped.append(name)
            return ANY
    return convert(node, untyped, name, here)


GIVES_FUNCTION = "it gives back a function, which has no form in another language"


def gives_function(fn) -> bool:
    """Whether every ``return`` gives a function that the body makes, as in a decorator with settings."""
    inner, returns, todo = {}, [], list(fn.body)
    while todo:
        n = todo.pop()
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)):
            inner[n.name] = n
        elif isinstance(n, ast.Assign) and isinstance(n.value, ast.Lambda):
            inner.update({t.id: n.value for t in n.targets if isinstance(t, ast.Name)})
        elif not isinstance(n, (ast.Lambda, ast.ClassDef)):
            returns += [n.value] if isinstance(n, ast.Return) else []
            todo += ast.iter_child_nodes(n)

    def function(v) -> bool:
        if isinstance(v, ast.IfExp):
            return function(v.body) and function(v.orelse)
        if not isinstance(v, ast.Call):
            return isinstance(v, ast.Lambda) or isinstance(v, ast.Name) and v.id in inner
        made = inner.get(v.func.id) if isinstance(v.func, ast.Name) else None
        maker = v.func.func if isinstance(v.func, ast.Call) else v.func  # functools.wraps(f)(g)
        return (dotted(maker) or "").rsplit(".", 1)[-1] in ("partial", "update_wrapper", "wraps") if made is None else isinstance(made, (ast.FunctionDef, ast.AsyncFunctionDef)) and gives_function(made)

    return bool(returns) and all(function(v) for v in returns)


def result_type(at: Place, fn, untyped: list) -> dict:
    """The type of what a function gives back; raises Unsupported for one that gives a function."""
    if gives_function(fn) if fn.returns is None else last_name(at.scope, fn.returns) == "Callable":
        raise Unsupported(GIVES_FUNCTION)
    return convert(fn.returns, untyped, "<return>", at._replace(returned=True))


def is_container(t: dict) -> bool:
    if t["t"] == "union":
        return any(is_container(m) for m in t["of"])
    return t["t"] in ("list", "set", "map")


def mutated_names(fn) -> set:
    """Parameter names the body changes in place, themselves or something inside them."""
    out = set()
    inside: dict = {}  # what a loop variable or a second name was taken from

    def root_name(node) -> str | None:
        while isinstance(node, (ast.Subscript, ast.Attribute)):
            node = node.value
        return node.id if isinstance(node, ast.Name) else None

    def changed(node) -> None:
        todo = [root_name(node)]
        while todo:
            name = todo.pop()
            if name is not None and name not in out:
                out.add(name)
                todo += inside.get(name, [])

    for node in ast.walk(fn):
        if isinstance(node, (ast.For, ast.AsyncFor, ast.comprehension)):
            into, source = node.target, node.iter
        elif isinstance(node, ast.Assign) and isinstance(node.targets[0], ast.Name):
            into, source = node.targets[0], node.value
        else:
            continue
        # enumerate(xs), zip(xs, ys) and d.items() walk through what they are given.
        parts = [*source.args, source.func] if isinstance(source, ast.Call) and not isinstance(node, ast.Assign) else [source]
        for t in ast.walk(into):
            if isinstance(t, ast.Name):
                inside.setdefault(t.id, []).extend(root_name(x) for x in parts)
    for node in ast.walk(fn):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            if node.func.attr in MUTATORS:
                changed(node.func.value)
        elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in ("setattr", "delattr") and node.args:
            changed(node.args[0])
        elif isinstance(node, (ast.Assign, ast.Delete)):
            for t in node.targets:
                for x in t.elts if isinstance(t, (ast.Tuple, ast.List)) else [t]:
                    if isinstance(x, (ast.Subscript, ast.Attribute)):
                        changed(x)
        elif isinstance(node, ast.AugAssign):
            changed(node.target)
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, (ast.Subscript, ast.Attribute)):
            changed(node.target)
    return out


def optional_type(t: dict) -> dict:
    """The type of a parameter that a caller may leave out."""
    missing = {"t": "undefined"}
    return {**t, "of": [*t["of"], missing]} if t["t"] == "union" else {"t": "union", "of": [t, missing]}


def canonical_value(value) -> dict | None:
    """A constant of a default as a Canonical_Value, or None when it has no form."""
    if value is None:
        return {"t": "null"}
    if isinstance(value, bool):
        return {"t": "bool", "v": value}
    if isinstance(value, int):
        return {"t": "int", "v": str(value)}
    if isinstance(value, float):
        if not math.isfinite(value):
            return None
        if value == 0 and math.copysign(1.0, value) < 0:
            return {"t": "float", "v": "-0"}
        return {"t": "float", "v": repr(value).replace("e+", "e")}
    if isinstance(value, str):
        return {"t": "str", "v": value}
    if isinstance(value, (bytes, bytearray)):
        return {"t": "bytes", "v": base64.b64encode(bytes(value)).decode("ascii")}
    if isinstance(value, (list, tuple)):
        items = [canonical_value(x) for x in value]
        return None if any(x is None for x in items) else {"t": "list", "v": items}
    if isinstance(value, (set, frozenset)):
        items = [canonical_value(x) for x in value]
        return None if any(x is None for x in items) else {"t": "set", "v": items}
    if isinstance(value, dict):
        pairs = []
        for k, x in value.items():
            key, val = canonical_value(k), canonical_value(x)
            if key is None or val is None:
                return None
            pairs.append([key, val])
        return {"t": "map", "v": pairs}
    return None


def canonical_default(node) -> dict | None:
    """The Canonical_Value of a default written as a constant, or None when the default is no constant."""
    if node is None:
        return None
    try:
        value = ast.literal_eval(node)
    except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
        return None
    return canonical_value(value)


class Taken:
    """The names that a function takes in its `**options`, from how it reads them and where it hands them on."""

    def __init__(self, scope: Scope, cls: ast.ClassDef | None, fn) -> None:
        self.fields: dict = {}  # name -> Field; one without a default has to be given
        self.kinds: dict = {}  # name -> the type that the code shows where nothing declares one
        self.others = False  # it goes on to where nobody knows which names it takes
        self.needed: dict = {}  # name -> (Field, type) of what is read without asking whether it is there
        self.written: set = set()
        self.seen: dict = {}
        if self.read(scope, cls, fn, fn.args.kwarg.arg):
            self.others = True
        for name, (field, kind) in self.needed.items():
            # What the program writes before it reads it is no option of the caller.
            if name not in self.written:
                self.add(field, kind)

    def add(self, field: Field, kind: dict | None = None) -> None:
        known = self.fields.get(field.name)
        if known is None or known.default is None and field.default is not None:
            self.fields[field.name] = field
        if kind is not None:
            self.kinds.setdefault(field.name, kind)

    def read(self, scope: Scope, cls: ast.ClassDef | None, fn, name: str) -> bool:
        """Everything that `fn` does with its variable `name`, which holds the options; tells whether it gives them back."""
        if (id(fn), name) in self.seen:
            return self.seen[id(fn), name]
        self.seen[id(fn), name] = False
        rest = fn.args.kwarg if fn.args.kwarg is not None and fn.args.kwarg.arg == name else None
        hint = None if rest is None or rest.annotation is None or last_name(scope, rest.annotation) in ANY_NAMES else rest.annotation
        parents = {id(c): n for n in ast.walk(fn) for c in ast.iter_child_nodes(n)}
        text = lambda n: n.value if isinstance(n, ast.Constant) and isinstance(n.value, str) else None  # noqa: E731
        for node in sorted((n for n in ast.walk(fn) if isinstance(n, ast.Name) and n.id == name and isinstance(n.ctx, ast.Load)), key=lambda n: (n.lineno, n.col_offset)):
            up = parents[id(node)]
            above = parents.get(id(up))
            if isinstance(up, ast.Attribute) and up.attr in ("get", "pop", "setdefault") and isinstance(above, ast.Call) and above.func is up and above.args and text(above.args[0]) is not None:
                default = above.args[1] if len(above.args) > 1 else None if up.attr == "pop" else ast.Constant(None)
                self.add(Field(text(above.args[0]), scope, hint, default), self.shown(fn, above, parents, default))
            elif isinstance(up, ast.Subscript) and up.value is node and text(up.slice) is not None:
                if isinstance(up.ctx, ast.Load):
                    self.needed.setdefault(text(up.slice), (Field(text(up.slice), scope, hint), self.shown(fn, up, parents, None)))
                else:
                    self.written.add(text(up.slice))
            elif isinstance(up, ast.Compare) and text(up.left) is not None and isinstance(up.ops[0], (ast.In, ast.NotIn)):
                self.add(Field(text(up.left), scope, hint, ast.Constant(None)))
            elif isinstance(up, ast.keyword) and up.arg is None:
                self.hand_on(scope, cls, above, None)
            elif isinstance(up, ast.Call) and node in up.args:
                if self.hand_on(scope, cls, up, up.args.index(node)):
                    to = above.targets[0] if isinstance(above, ast.Assign) else None
                    if isinstance(to, ast.Name):
                        self.seen[id(fn), name] |= self.read(scope, cls, fn, to.id) and to.id != name
                    else:
                        self.others = True
            elif isinstance(up, ast.Return):
                self.seen[id(fn), name] = True
            elif not isinstance(up, (ast.If, ast.UnaryOp, ast.BoolOp, ast.IfExp)):
                self.others = True
        return self.seen[id(fn), name]

    def hand_on(self, scope: Scope, cls: ast.ClassDef | None, call: ast.Call, place: int | None) -> bool:
        """The options go to a call: as `**options`, or as its argument number `place`; tells whether the call gives them back."""
        found, first = self.callee(scope, cls, call)
        if found is None:
            self.others = True
            return False
        at, owner, fn = found
        positional = [*getattr(fn.args, "posonlyargs", []), *fn.args.args][first:]
        if place is not None:
            return place < len(positional) and self.read(at, owner, fn, positional[place].arg)
        given = {k.arg for k in call.keywords}
        defaults = [None] * (len(positional) - len(fn.args.defaults)) + fn.args.defaults
        for p, default in [*[*zip(positional, defaults)][len(call.args):], *zip(fn.args.kwonlyargs, fn.args.kw_defaults)]:
            if p.arg not in given:
                self.add(Field(p.arg, at, p.annotation, default), literal_kind(default))
        if fn.args.kwarg is not None and self.read(at, owner, fn, fn.args.kwarg.arg):
            self.others = True
        return False

    @staticmethod
    def callee(scope: Scope, cls: ast.ClassDef | None, call: ast.Call) -> tuple:
        """((scope, class, function) that a call runs, how many of its parameters the call does not write)."""
        name = dotted(call.func) or ""
        above = lookup_order(scope, cls) if cls is not None else []
        if isinstance(call.func, ast.Attribute) and isinstance(call.func.value, ast.Call) and dotted(call.func.value.func) == "super":
            above, name = above[1:], f"self.{call.func.attr}"
        found = None if name.startswith("self.") else scope.called(name)
        if found is not None and isinstance(found[1], ast.ClassDef):
            above, name = lookup_order(*found), "self.__init__"
        elif found is not None:
            return (*found[:1], None, found[1]), 0
        for at, base in above if name.startswith("self.") else []:
            for fn in base.body if isinstance(base, ast.ClassDef) else []:
                if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)) and fn.name == name[5:]:
                    return (at, base, fn), 0 if any(dotted(d) == "staticmethod" for d in fn.decorator_list) else 1
        return None, 0

    @staticmethod
    def shown(fn, read, parents: dict, default) -> dict | None:
        """The type of an option from its default, from a list of what it may be, and from `int(option)`."""
        up = parents[id(read)]
        name = up.targets[0].id if isinstance(up, ast.Assign) and isinstance(up.targets[0], ast.Name) else None
        same = lambda n: n is read or name is not None and isinstance(n, ast.Name) and n.id == name  # noqa: E731
        for n in ast.walk(fn):
            if isinstance(n, ast.Compare) and same(n.left) and isinstance(n.ops[0], (ast.In, ast.NotIn)) and isinstance(n.comparators[0], (ast.List, ast.Tuple, ast.Set)):
                members = n.comparators[0].elts
                if all(isinstance(m, ast.Constant) and (m.value is None or isinstance(m.value, (bool, int, str))) for m in members):
                    return literals([literal_type(m, None) for m in members])
            if isinstance(n, ast.Call) and dotted(n.func) in ("int", "float") and len(n.args) == 1 and same(n.args[0]):
                return {"t": dotted(n.func)}
        return literal_kind(default)


def names_class(scope: Scope, hint) -> bool:
    """Whether a hint names a class of the project: REWA passes only plain values in `**options`."""
    return any(isinstance(found, tuple) and isinstance(found[1], ast.ClassDef) for found in (scope.find(dotted(n)) for n in ast.walk(hint) if dotted(n)))


def by_name(at: Place, cls: ast.ClassDef | None, fn, untyped: list) -> tuple:
    """(parameters, why there are none) for what a function takes in its `**options`."""
    code = Scope.of(at.scope.root, at.scope.rel) or at.scope
    taken = Taken(code, cls, fn)
    own = {p.arg for p in every_parameter(fn.args)}
    params = []
    for f in taken.fields.values():
        if f.name in own:
            continue
        kind = taken.kinds.get(f.name)
        try:
            if f.hint is not None and names_class(f.scope, f.hint):
                raise Unsupported("REWA passes only plain values by name")
            t = kind if f.hint is None and kind is not None else convert(f.hint, untyped, f.name, Place(f.scope))
        except Unsupported as e:
            params.append(never(f.name, e))
            continue
        entry = {"name": f.name, "type": t if f.default is None else optional_type(t), "annotation": None if f.hint is None else ast.unparse(f.hint)}
        default = canonical_default(f.default)
        if default is not None:
            entry["default"] = default
        params.append(entry)
    if taken.others:
        rest = Unsupported("other names than the ones the code reads")
        params.append(never(fn.args.kwarg.arg, rest))
    return params, f"the code does not say which names **{fn.args.kwarg.arg} takes" if taken.others and len(params) == 1 else None


def described(fn, changed: set, at: Place, first: int = 0, cls: ast.ClassDef | None = None) -> tuple:
    """The parameters of a function from number `first` on, the ones without a type, and those REWA cannot pass."""
    a = fn.args
    untyped, unsupported, params = [], [], []
    positional = [*getattr(a, "posonlyargs", []), *a.args]
    required = len(positional) - len(a.defaults)
    listed = [(p, a.defaults[i - required] if i >= required else None) for i, p in enumerate(positional)][first:]
    listed += [(p, default) for p, default in zip(a.kwonlyargs, a.kw_defaults)]
    for p, default in listed:
        optional = default is not None
        hint = ast.unparse(p.annotation) if p.annotation is not None else None
        try:
            t = convert(p.annotation, untyped, p.arg, at)
        except Unsupported as e:
            if optional:
                params.append(never(p.arg, e))
            else:
                unsupported.append({"name": p.arg, "annotation": hint, "reason": str(e)})
            continue
        entry = {"name": p.arg, "type": optional_type(t) if optional else t, "annotation": hint}
        value = canonical_default(default)
        if value is not None:
            entry["default"] = value
        if is_container(t) and p.arg in changed:
            entry["mutable"] = True
        params.append(entry)
    if a.vararg is not None:
        unsupported.append({"name": a.vararg.arg, "annotation": None, "reason": "*args parameters are not supported"})
    if a.kwarg is not None:
        named, why = by_name(at, cls, fn, untyped)
        if why is None:
            params += named
        else:
            unsupported.append({"name": a.kwarg.arg, "annotation": None, "reason": why})
    return params, untyped, unsupported


# Marks of functions that are no methods of an object, or none that a user calls.
NO_METHOD = frozenset({"property", "cached_property", "setter", "deleter", "getter", "abstractmethod", "overload", "staticmethod", "classmethod"})
# Special methods that Python calls as operators or protocol hooks. REWA compares __str__ with the text form of the port, not these.
OPERATORS = frozenset({
    "__repr__", "__hash__", "__bool__", "__len__", "__iter__", "__next__", "__contains__", "__getitem__", "__setitem__",
    "__delitem__", "__call__", "__enter__", "__exit__", "__eq__", "__ne__", "__lt__", "__le__", "__gt__", "__ge__",
    "__add__", "__radd__", "__iadd__", "__sub__", "__rsub__", "__isub__", "__mul__", "__rmul__", "__imul__",
    "__matmul__", "__rmatmul__", "__truediv__", "__rtruediv__", "__itruediv__", "__floordiv__", "__rfloordiv__",
    "__mod__", "__rmod__", "__divmod__", "__rdivmod__", "__pow__", "__rpow__", "__ipow__", "__neg__", "__pos__",
    "__abs__", "__invert__", "__and__", "__rand__", "__iand__", "__or__", "__ror__", "__ior__", "__xor__",
    "__rxor__", "__ixor__", "__lshift__", "__rlshift__", "__rshift__", "__rrshift__", "__int__", "__float__",
    "__complex__", "__index__", "__round__", "__trunc__", "__floor__", "__ceil__", "__format__", "__bytes__",
    "__copy__", "__deepcopy__", "__getattr__", "__setattr__", "__delattr__",
})
# Methods of a class that a user calls by name, or by a form that REWA compares with another language.
CALLED = frozenset({"__str__"})
# Bases that bring no constructor and no state.
PLAIN_BASES = frozenset({"object", "ABC", "Generic", "Protocol"})


def brings_nothing(scope: Scope, base: str) -> bool:
    """Whether a base class of a library adds no fields and no methods, whatever the file calls it."""
    return last_name(scope, ast.parse(base, mode="eval").body) in PLAIN_BASES


def passed(cls: ast.ClassDef, fn, changed: set, at: Place, untyped: list | None = None) -> list:
    """The parameters of a method or constructor, those without a type also in `untyped`; raises Unsupported for one that REWA cannot pass."""
    params, names, unsupported = described(fn, changed, at, 1, cls)
    if unsupported:
        raise Unsupported(f"{unsupported[0]['name']}: {unsupported[0]['reason']}")
    if untyped is not None:
        untyped += names
    return params


def constructor(at: Place, cls: ast.ClassDef, untyped: list | None = None) -> list:
    """What a class is made from: the parameters of the first `__init__` that Python finds for it, or the fields of a dataclass."""
    if record_kind(at.scope, cls) == "enum":
        raise Unsupported("it is an Enum")
    for scope, base in lookup_order(at.scope, cls):
        if isinstance(base, str):
            if not brings_nothing(scope, base):
                plain = plain_base(at.scope, cls)
                raise Unsupported(f"its base class {base} comes from a library" if plain is None else f"it extends {plain}, and REWA makes no objects of such a class. Compare its methods in a test of the port")
        elif own_init(base) is not None:
            return passed(cls, own_init(base), set(), Place(scope), untyped)
        elif record_kind(scope, base) is not None:
            return made_by_fields(Place(scope), base, untyped)
    return []


def made_by_fields(at: Place, cls: ast.ClassDef, untyped: list | None) -> list:
    """The fields of a dataclass or another record as parameters."""
    out = []
    for f in record_fields(at.scope, cls) or []:
        try:
            t = convert(f.hint, [] if untyped is None else untyped, f.name, at._replace(scope=f.scope))
        except Unsupported as e:
            if f.default is None:
                raise
            out.append(never(f.name, e))
            continue
        entry = {"name": f.name, "type": t if f.default is None else optional_type(t), "annotation": None}
        value = canonical_default(f.default)
        if value is not None:
            entry["default"] = value
        out.append(entry)
    return out


def literal_kind(node) -> dict | None:
    v = node.value if isinstance(node, ast.Constant) else None
    return {bool: {"t": "bool"}, int: {"t": "int"}, float: {"t": "float"}, str: {"t": "str"}}.get(type(v))


def shown_by(at: Place, cls: ast.ClassDef) -> list:
    """What an object lets others read: its properties and public attributes, as far as their types are known."""
    out: dict = {}

    def add(name: str, hint, kind: dict | None = None) -> None:
        if name.startswith("_") or name in out:
            return
        try:
            untyped: list = []
            t = kind or convert(hint, untyped, name, at)
            if not untyped:
                out[name] = t
        except Unsupported:
            pass

    for n in cls.body:
        if isinstance(n, ast.FunctionDef) and any(last_name(at.scope, d) in ("property", "cached_property") for d in n.decorator_list):
            add(n.name, n.returns)
        elif isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name):
            add(n.target.id, n.annotation)
        elif isinstance(n, ast.FunctionDef) and n.name == "__init__":
            me = [*getattr(n.args, "posonlyargs", []), *n.args.args][0].arg
            given = {p.arg: p.annotation for p in [*n.args.args, *n.args.kwonlyargs] if p.annotation is not None}
            for s in ast.walk(n):
                target = s.target if isinstance(s, ast.AnnAssign) else s.targets[0] if isinstance(s, ast.Assign) else None
                if not isinstance(target, ast.Attribute) or dotted(target.value) != me:
                    continue
                if isinstance(s, ast.AnnAssign):
                    add(target.attr, s.annotation)
                elif isinstance(s.value, ast.Name) and s.value.id in given:
                    add(target.attr, given[s.value.id])
                elif literal_kind(s.value) is not None:
                    add(target.attr, None, literal_kind(s.value))
    return [{"name": n, "type": t} for n, t in out.items()]


def is_function_of_class(scope: Scope, node) -> bool:
    """A public class method or static method: it is called on the class, so it is a function with the name `Class.method`."""
    return isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and not node.name.startswith("_") and bool({last_name(scope, d) for d in node.decorator_list} & {"staticmethod", "classmethod"}) and not any(last_name(scope, d) in ("property", "abstractmethod", "overload") for d in node.decorator_list)


def only_as_base(scope: Scope, cls: ast.ClassDef, method) -> None:
    """Raises Unsupported for a method of a mixin that uses something which only the classes that extend it have."""
    order = lookup_order(scope, cls)
    if any(isinstance(base, str) and not brings_nothing(at, base) for at, base in order):
        return
    classes = [base for _, base in order if isinstance(base, ast.ClassDef)]
    if any(own_init(base) is not None or any(getattr(n, "name", "") in ("__getattr__", "__getattribute__", "__new__") for n in base.body) for base in classes) or record_kind(scope, cls) is not None:
        return
    own = lambda n: isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name) and n.value.id == every_parameter(method.args)[0].arg  # noqa: E731
    known = {getattr(n, "name", None) for base in classes for n in base.body}
    known |= {n.attr for base in classes for n in ast.walk(base) if isinstance(n, ast.Attribute) and isinstance(n.ctx, ast.Store)}
    known |= {n.id for base in classes for line in base.body for n in ast.walk(line) if isinstance(line, (ast.Assign, ast.AnnAssign)) and isinstance(n, ast.Name)}
    lacks = next((n.attr for n in ast.walk(method) if every_parameter(method.args) and own(n) and n.attr not in known and not n.attr.startswith("__")), None)
    if lacks is not None:
        raise Unsupported(f"{cls.name} works only as a base of other classes, which bring {lacks}. Compare it through a class that extends it")


def methods_of(scope: Scope, cls: ast.ClassDef) -> tuple:
    """({method: its node}, {method: why REWA cannot call it}) for the public methods of an object."""
    at = Place(scope)
    known, lost = {}, {}
    nodes = {n.name: n for n in cls.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and (not n.name.startswith("_") or n.name in CALLED) and not any(last_name(scope, d) in NO_METHOD for d in n.decorator_list)}
    try:
        constructor(at, cls)
    except (Unsupported, Recursive) as e:
        return {}, {name: f"REWA cannot make such an object: {e}" for name in nodes}
    for name, node in nodes.items():
        try:
            only_as_base(scope, cls, node)
            passed(cls, node, set(), at)
            result_of(at, cls, node, [])
            known[name] = node
        except (Unsupported, Recursive) as e:
            lost[name] = str(e)
    return known, lost


def result_of(at: Place, cls: ast.ClassDef, method, untyped: list) -> dict:
    """The type of what a method returns; one that gives the object back for the next call gives nothing new."""
    hint = method.returns
    found = at.scope.find(dotted(hint)) if hint is not None and dotted(hint) else None
    same = hint is not None and (last_name(at.scope, hint) == "Self" or isinstance(found, tuple) and found[1] is cls or isinstance(hint, ast.Constant) and hint.value == cls.name)
    return {"t": "null"} if same else result_type(at, method, untyped)


def method_signature(unit: dict, scope: Scope, cls: ast.ClassDef, name: str) -> dict:
    """`Cart.add` as a function: what makes the object, the calls made on it before, and what the method takes.

    After the call, the list of calls holds what the object shows.
    """
    at = Place(scope)
    known, lost = methods_of(scope, cls)
    if name not in known:
        raise RequestError(f"{unit['file']} has no method {cls.name}.{name} that REWA can call{': ' + lost[name] if name in lost else ''}")
    own = known[name]
    untyped: list = []
    made = [{**p, "name": f"new {p['name']}"} for p in constructor(at, cls, untyped=untyped)]
    untyped[:] = [f"new {n}" for n in untyped]
    record = lambda fields: {"t": "map", "key": {"t": "str"}, "value": union([f["type"] for f in fields]) if fields else {"t": "null"}, "object": True, "fields": fields}  # noqa: E731
    step = lambda m: record([{"name": ".", "type": {"t": "str", "values": [m]}}, *({"name": p["name"], "type": p["type"]} for p in passed(cls, known[m], set(), at) if "never" not in p)])  # noqa: E731

    def declared(m: str) -> bool:
        names: list = []
        passed(cls, known[m], set(), at, names)
        return not names

    # A method that takes something without a declared type is never part of the calls before, nor the text form of the object.
    steps = [step(m) for m in known if m not in CALLED and declared(m)]
    calls = {
        "name": "calls", "annotation": None, "mutable": True,
        "type": {"t": "list", "of": {"t": "union", "of": steps} if steps else {"t": "null"}},
        "after": {"t": "list", "of": record(shown_by(at, cls))},
    }
    params = passed(cls, own, mutated_names(own), at, untyped)
    returns = result_of(at, cls, own, untyped)
    return {
        "unit": unit, "params": [*made, calls, *params], "returns": returns,
        "untyped": untyped, "unsupported": [], "calls": len(made),
    }


def class_signature(root: str, rel: str, owner: str) -> dict:
    """The constructor of a class and its public methods, each as `signature` gives a function."""
    file, scope, cls = found_class(root, rel, owner)
    known, _ = methods_of(scope, cls)
    at = Place(scope)
    names: list = []
    made = constructor(at, cls, untyped=names)
    whole = lambda name, params, returns, untyped: {"unit": {"file": file, "symbol": f"{owner}.{name}"}, "params": params, "returns": returns, "untyped": untyped, "unsupported": []}  # noqa: E731
    methods = {}
    for name in known:
        s = method_signature({"file": file, "symbol": f"{owner}.{name}"}, scope, cls, name)
        own = s["params"][s["calls"] + 1:]
        methods[name] = whole(name, own, s["returns"], [n for n in s["untyped"] if not n.startswith("new ")])
    return {"made": whole("", made, ANY, names), "methods": methods}


def found_class(root: str, rel: str, owner: str) -> tuple:
    """(file, scope, class) with the hints of the stub file beside the file, when it declares the class."""
    path = resolve_file(root, rel)
    file = rel.replace("\\", "/")
    try:
        tree = parse_file(path)
    except SyntaxError as e:
        raise RequestError(f"{rel} does not parse: {e}") from None
    cls = next((n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == owner), None)
    if cls is None:
        raise RequestError(f"{rel} has no top-level class {owner}")
    return file, declared_scope(root, file, tree, cls), cls


def declared_scope(root: str, rel: str, tree: ast.Module, cls: ast.ClassDef) -> Scope:
    """What the names in the hints of a class stand for: in the stub beside the file when it declares the class, else in the file."""
    return Scope(root, rel, stub_class(os.path.join(root, *rel.split("/")) + "i", cls) or tree)


def every_parameter(a: ast.arguments) -> list:
    return [*getattr(a, "posonlyargs", []), *a.args, *a.kwonlyargs]


def hinted(fn, stub) -> None:
    """Gives a function the hints of its stub."""
    hints = {p.arg: p.annotation for p in every_parameter(stub.args)}
    for p in every_parameter(fn.args):
        p.annotation = hints.get(p.arg)
    fn.returns = stub.returns


def stub_class(path: str, cls: ast.ClassDef):
    """Gives a class the hints that its stub file declares, for its methods and what it shows; the tree of that file, or None."""
    try:
        tree = parse_file(path)
    except (SyntaxError, ValueError, OSError):
        return None
    stub = next((n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == cls.name), None)
    if stub is None:
        return None
    declared = {n.name: n for n in stub.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}
    for n in cls.body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name in declared:
            hinted(n, declared[n.name])
    cls.body += [n for n in stub.body if isinstance(n, ast.AnnAssign)]
    # The name of the class in a hint is the class itself.
    tree.body[tree.body.index(stub)] = cls
    return tree


def stub_types(path: str, fn):
    """Gives a function the hints that its stub file declares; the tree of that file, or None when it does not declare the function."""
    try:
        tree = parse_file(path)
    except (SyntaxError, ValueError, OSError):
        return None
    stub = next((n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == fn.name), None)
    if stub is None:
        return None
    hinted(fn, stub)
    return tree


def signature(root: str, rel: str, symbol: str) -> dict:
    path = resolve_file(root, rel)
    if module_parts(rel.replace("\\", "/")) is None:
        raise RequestError(f"{rel} does not name an importable module under the root")
    try:
        tree = parse_file(path)
    except SyntaxError as e:
        raise RequestError(f"{rel} does not parse: {e}") from None
    owner, _, method = symbol.partition(".")
    cls = next((n for n in tree.body if isinstance(n, ast.ClassDef) and n.name == owner), None) if method else None
    if cls is not None:
        file, scope, cls = found_class(root, rel, owner)
        own = next((n for n in cls.body if getattr(n, "name", None) == method and is_function_of_class(scope, n)), None)
        if own is None:
            return method_signature({"file": file, "symbol": symbol}, scope, cls, method)
        return function_signature({"file": file, "symbol": symbol}, Place(scope), own, 1 if any(last_name(scope, d) == "classmethod" for d in own.decorator_list) else 0, cls)
    fn = next(
        (n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == symbol),
        None,
    )
    if fn is None:
        raise RequestError(f"{rel} has no top-level function {symbol}")

    file = rel.replace("\\", "/")
    return function_signature({"file": file, "symbol": symbol}, Place(Scope(root, file, stub_types(path + "i", fn) or tree)), fn)


def function_signature(unit: dict, at: Place, fn, first: int = 0, cls: ast.ClassDef | None = None) -> dict:
    """The signature of a function; `first`: how many of its parameters no caller writes, such as the class of a class method."""
    params, untyped, unsupported = described(fn, mutated_names(fn), at, first, cls)
    try:
        returns = result_type(at, fn, untyped)
    except Unsupported as e:
        unsupported.append({"name": "<return>", "annotation": None if fn.returns is None else ast.unparse(fn.returns), "reason": str(e)})
        returns = ANY
    return {"unit": unit, "params": params, "returns": returns, "untyped": untyped, "unsupported": unsupported}


def main(argv: list) -> int:
    try:
        methods = argv[-1] == "--methods"
        if methods:
            argv = argv[:-1]
        if len(argv) == 3 and argv[1] == "discover":
            out = discover(os.path.abspath(argv[2]), methods)
        elif len(argv) == 3 and argv[1] == "left-out":
            out = left_out(os.path.abspath(argv[2]), methods)
        elif len(argv) == 5 and argv[1] == "signature":
            out = told(signature(os.path.abspath(argv[2]), argv[3], argv[4]))
        elif len(argv) == 5 and argv[1] == "class":
            whole = class_signature(os.path.abspath(argv[2]), argv[3], argv[4])
            out = {"made": told(whole["made"]), "methods": {name: told(s) for name, s in whole["methods"].items()}}
        else:
            raise RequestError("usage: twinport_signature.py discover <root> | signature <root> <file> <symbol>")
    except (RequestError, OSError, ValueError) as e:
        sys.stderr.write(f"twinport signature: {e}\n")
        return 2
    sys.stdout.write(json.dumps(out, ensure_ascii=True, separators=(",", ":")) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
