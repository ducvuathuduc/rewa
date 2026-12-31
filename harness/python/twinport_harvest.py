"""Twinport Python Real_Input harvester (task 12.2; Requirement 3.4).

Usage: python twinport_harvest.py <root> <file> <symbol> <max_args> [<parameter that no call gives> ...]
       python twinport_harvest.py objects <root> <file> <class>

Reads the project's pytest and unittest files with ``ast`` (nothing is imported or
run) and returns each call to the Unit whose arguments are all literals of a
Canonical_Value type. One JSON line goes to stdout:

  {"cases": [[<Canonical>, ...], ...], "skipped": <n>, "files": [<test file>, ...],
   "partial": [[<Canonical> or null, ...], ...]}

- Test files: ``test*.py`` and ``*_test.py`` anywhere under ``root`` (test
  directories included; dot dirs, __pycache__, venv, site-packages, node_modules,
  build and dist left out), read in sorted path order, calls in source order.
  "files" lists the test files that call the Unit.
- A call is to the Unit when it names the symbol through an import of the Unit's
  module: ``from pkg.mod import f [as g]``, ``from pkg.mod import *``,
  ``import pkg.mod [as m]`` then ``pkg.mod.f``/``m.f``, ``from pkg import mod`` then
  ``mod.f``. A module matches when it equals the Unit's module or is a dotted
  suffix of it ("mod" and "pkg.mod" both match "src/pkg/mod.py").
- A name in a call stands for what the test gives it: a variable of the test or
  of its module, a constant that it imports from another file of the project, the
  variables of a ``for`` loop over a table, and the arguments of
  ``pytest.mark.parametrize``. A call in a table test counts once for each row.
- Literals: None, bool, int, float, str, bytes, negative numbers, list, tuple
  (as list), set, dict of literals, ``Decimal("1.5")`` and ``float("nan")``/
  ``float("inf")``/``float("-inf")``; a call of a record class of the project
  (dataclass, NamedTuple, TypedDict ...) with literals, as an object with its
  defaults filled in; a member of an Enum of the project (``Color.RED``).
- A keyword argument goes to its parameter; a parameter that the call leaves out is
  ``{"t": "undefined"}``.
- A call to the Unit with any other argument, a ``*``/``**`` argument, or without a
  required one is skipped and counted in "skipped". Duplicate calls are kept (the
  Recorder drops them).
- A parameter that no call of REWA gives has no value in a case, whatever the test gives it.
- "partial" holds the skipped calls whose other arguments are known, with null for
  each argument that is not: they still show what a parameter takes.
"""

from __future__ import annotations

import ast
import base64
import decimal
import json
import math
import os
import sys

sys.dont_write_bytecode = True

import twinport_signature as _sig  # noqa: E402

SKIP_DIRS = frozenset({"__pycache__", "node_modules", "venv", "env", "site-packages", "build", "dist"})
MAX_DEPTH = 64
# Rows of one table that are read, as in the reader for JavaScript.
MAX_ROWS = 400


class RequestError(Exception):
    pass


class NotLiteral(Exception):
    pass


class Record(list):
    """(name, value) pairs of an object."""


class Member(tuple):
    """(tag, payload text) of an Enum member."""


def module_name(rel: str) -> str:
    norm = rel.replace("\\", "/")
    if not norm.endswith(".py") or norm.startswith("/") or any(p == ".." for p in norm.split("/")):
        raise RequestError(f"{rel} is not a .py path inside the root")
    parts = [p for p in norm[:-3].split("/") if p not in ("", ".")]
    if parts and parts[-1] == "__init__":
        parts.pop()
    if not parts or not all(p.isidentifier() for p in parts):
        raise RequestError(f"{rel} does not name an importable module")
    return ".".join(parts)


def test_files(root: str, own: str) -> list:
    out = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith(".") and d not in SKIP_DIRS)
        rel_dir = os.path.relpath(dirpath, root).replace(os.sep, "/")
        for f in filenames:
            if f.endswith(".py") and (f.startswith("test") or f.endswith("_test.py")):
                rel = f if rel_dir == "." else f"{rel_dir}/{f}"
                if rel != own:
                    out.append(rel)
    return sorted(out)


# --- literal values ------------------------------------------------------------------

def dotted(node) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = dotted(node.value)
        return None if base is None else f"{base}.{node.attr}"
    return None


def of_project(node, scope):
    """The object or Enum member an expression makes from a class of the project; None when it is neither."""
    name = dotted(node.func if isinstance(node, ast.Call) else node.value if isinstance(node, ast.Attribute) else None)
    found = scope.find(name) if scope is not None and name else None
    if not isinstance(found, tuple):
        return None
    at, cls = found
    try:
        if isinstance(node, ast.Attribute):
            if not isinstance(cls, ast.ClassDef) or _sig.record_kind(at, cls) != "enum":
                return None
            tag, members = _sig.enum_values(at, cls)
            return Member((tag, members[node.attr])) if node.attr in members else None
        fields = _sig.record_fields(at, cls)
    except _sig.Unsupported:
        return None
    if fields is None or len(node.args) > len(fields) or any(k.arg is None for k in node.keywords):
        return None
    given = {f.name: (v, scope) for f, v in zip(fields, node.args)}
    given.update({k.arg: (k.value, scope) for k in node.keywords})
    for f in fields:
        if f.name not in given and f.default is not None:
            given[f.name] = (f.default, f.scope)
        elif f.name not in given and not f.optional:
            raise NotLiteral(f"{f.name} has no value")
    return Record((f.name, literal(*given[f.name][:1], scope=given[f.name][1])) for f in fields if f.name in given)


class Names:
    """What the names of a test stand for: the values of one row over the names of its file."""

    def __init__(self, scope, row: dict | None = None) -> None:
        self.scope, self.row = scope, row or {}

    def find(self, name: str):
        return self.scope.find(name)

    def value(self, name: str):
        """(expression, the names in which it is written) for a variable or a constant, else None."""
        if name in self.row:
            return self.row[name]
        found = self.scope.find(name)
        if not isinstance(found, tuple) or isinstance(found[1], ast.ClassDef):
            return None
        return found[1], Names(found[0])


def literal(node, depth: int = 1, scope=None):
    """The Python value of a literal argument; raises NotLiteral."""
    if depth > MAX_DEPTH:
        raise NotLiteral("nests too deep")
    if isinstance(node, ast.Name) and isinstance(scope, Names):
        held = scope.value(node.id)
        if held is None or held[0] is node:
            raise NotLiteral(node.id)
        return literal(held[0], depth + 1, held[1])
    if isinstance(node, (ast.Call, ast.Attribute)):
        made = of_project(node, scope)
        if made is not None:
            return made
    if isinstance(node, ast.Constant):
        v = node.value
        if v is None or isinstance(v, (bool, int, float, str, bytes)):
            return v
        raise NotLiteral(f"{type(v).__name__} constant")
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        v = literal(node.operand, depth)
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            raise NotLiteral("sign on a non-number")
        return -v if isinstance(node.op, ast.USub) else v
    if isinstance(node, (ast.List, ast.Tuple)):
        return [literal(e, depth + 1, scope) for e in node.elts]
    if isinstance(node, ast.Set):
        members = [literal(e, depth + 1, scope) for e in node.elts]
        try:
            return set(members)
        except TypeError:
            raise NotLiteral("unhashable set member") from None
    if isinstance(node, ast.Dict):
        out = {}
        for k, v in zip(node.keys, node.values):
            if k is None:
                raise NotLiteral("** in a dict")
            key = literal(k, depth + 1, scope)
            try:
                out[key] = literal(v, depth + 1, scope)
            except TypeError:
                raise NotLiteral("unhashable dict key") from None
        return out
    if isinstance(node, ast.Call) and not node.keywords and len(node.args) == 1:
        name = dotted(node.func)
        arg = node.args[0]
        if isinstance(arg, ast.Constant) and isinstance(arg.value, str) and not isinstance(arg.value, bool):
            if name in ("Decimal", "decimal.Decimal"):
                try:
                    d = decimal.Decimal(arg.value)
                except decimal.InvalidOperation:
                    raise NotLiteral("bad Decimal text") from None
                if not d.is_finite():
                    raise NotLiteral("non-finite Decimal")
                return d
            if name == "float" and arg.value.strip().lower() in ("nan", "inf", "-inf", "+inf", "infinity", "-infinity"):
                return float(arg.value)
    raise NotLiteral(type(node).__name__)


def float_text(f: float) -> str:
    if math.isnan(f):
        return "nan"
    if math.isinf(f):
        return "inf" if f > 0 else "-inf"
    return repr(f)


def encode(x) -> dict:
    if x is None:
        return {"t": "null"}
    if isinstance(x, bool):
        return {"t": "bool", "v": x}
    if isinstance(x, int):
        return {"t": "int", "v": str(x)}
    if isinstance(x, float):
        return {"t": "float", "v": float_text(x)}
    if isinstance(x, str):
        return {"t": "str", "v": x}
    if isinstance(x, bytes):
        return {"t": "bytes", "v": base64.b64encode(x).decode("ascii")}
    if isinstance(x, decimal.Decimal):
        return {"t": "decimal", "v": format(x, "f")}
    if isinstance(x, Record):
        return {"t": "map", "v": [[encode(k), encode(v)] for k, v in x], "object": True}
    if isinstance(x, Member):
        return {"t": x[0], "v": x[1]}
    if isinstance(x, list):
        return {"t": "list", "v": [encode(m) for m in x]}
    if isinstance(x, set):
        return {"t": "set", "v": [encode(m) for m in x]}
    if isinstance(x, dict):
        return {"t": "map", "v": [[encode(k), encode(v)] for k, v in x.items()]}
    raise NotLiteral(type(x).__name__)


# --- calls to the Unit ---------------------------------------------------------------------

def rows_of(node, names: Names) -> list:
    """[(expression, names)] for each member of a table that is written out; raises NotLiteral."""
    while isinstance(node, ast.Name):
        held = names.value(node.id)
        if held is None or held[0] is node:
            raise NotLiteral(node.id)
        node, names = held
    if isinstance(node, (ast.List, ast.Tuple, ast.Set)):
        out = []
        for e in node.elts:
            out += rows_of(e.value, names) if isinstance(e, ast.Starred) else [(e, names)]
        return out[:MAX_ROWS]
    if isinstance(node, ast.Dict):
        return [(k, names) for k in node.keys if k is not None][:MAX_ROWS]
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        return [*rows_of(node.left, names), *rows_of(node.right, names)][:MAX_ROWS]
    if isinstance(node, ast.Call):
        held = node.func.value if isinstance(node.func, ast.Attribute) else None
        if held is not None and node.func.attr in ("items", "values", "keys") and not node.args:
            while isinstance(held, ast.Name):
                got = names.value(held.id)
                if got is None:
                    raise NotLiteral(held.id)
                held, names = got
            if isinstance(held, ast.Dict) and None not in held.keys:
                pick = {"items": lambda k, v: ast.Tuple([k, v], ast.Load()), "keys": lambda k, v: k, "values": lambda k, v: v}[node.func.attr]
                return [(pick(k, v), names) for k, v in zip(held.keys, held.values)][:MAX_ROWS]
        if dotted(node.func) == "enumerate" and node.args:
            return [(ast.Tuple([ast.Constant(i), e], ast.Load()), n) for i, (e, n) in enumerate(rows_of(node.args[0], names))]
        if dotted(node.func) in ("sorted", "list", "tuple") and len(node.args) == 1:
            return rows_of(node.args[0], names)
    raise NotLiteral(type(node).__name__)


def bound(target, held: tuple) -> dict:
    """The variables of a loop or an assignment with what each of them gets from an expression; none when that is not written out."""
    node, names = held
    if isinstance(target, ast.Name):
        return {target.id: held}
    if not isinstance(target, (ast.Tuple, ast.List)):
        return {}
    while isinstance(node, ast.Name) and names.value(node.id) is not None:
        node, names = names.value(node.id)
    if not isinstance(node, (ast.Tuple, ast.List)) or len(node.elts) != len(target.elts):
        return {}
    out: dict = {}
    for t, e in zip(target.elts, node.elts):
        out.update(bound(t, (e, names)))
    return out


def given_by(decorator, names: Names) -> list | None:
    """One dict of arguments for each row of ``pytest.mark.parametrize``; None for another decorator or a table that is not written out."""
    if not isinstance(decorator, ast.Call) or not (dotted(decorator.func) or "").endswith("parametrize") or len(decorator.args) < 2:
        return None
    named = _sig.strings(decorator.args[0])
    if named is None:
        return None
    target = ast.Name(named[0]) if len(named) == 1 else ast.Tuple([ast.Name(n) for n in named])
    try:
        rows = rows_of(decorator.args[1], names)
    except NotLiteral:
        return None
    out = []
    for e, at in rows:
        if isinstance(e, ast.Call) and (dotted(e.func) or "").endswith("param"):
            e = e.args[0] if len(named) == 1 and e.args else ast.Tuple(e.args, ast.Load())
        out.append(bound(target, (e, at)))
    return out


def calls_in(body: list, rows: list, wanted) -> list:
    """(call, names) for each wanted call of some statements, once for each row of the tables around it."""
    out = []
    for node in body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            inner = rows
            for d in node.decorator_list:
                given = given_by(d, rows[0])
                if given:
                    inner = [Names(r.scope, {**r.row, **g}) for r in inner for g in given][:MAX_ROWS]
            out += calls_in(node.body, inner, wanted)
            continue
        if isinstance(node, (ast.For, ast.AsyncFor)):
            inner = []
            for r in rows:
                try:
                    inner += [Names(r.scope, {**r.row, **bound(node.target, held)}) for held in rows_of(node.iter, r)]
                except NotLiteral:
                    inner.append(r)
            out += calls_in([ast.Expr(node.iter)], rows, wanted) + calls_in(node.body, inner[:MAX_ROWS], wanted) + calls_in(node.orelse, rows, wanted)
            continue
        blocks = [getattr(node, name, []) for name in ("body", "orelse", "finalbody")] + [h.body for h in getattr(node, "handlers", [])]
        inside = {id(x) for block in blocks if isinstance(block, list) for s in block for x in ast.walk(s)}
        found = [n for n in ast.walk(node) if isinstance(n, ast.Call) and id(n) not in inside and wanted(n)]
        out += [(call, r) for call in sorted(found, key=lambda n: (n.lineno, n.col_offset, n.end_lineno, n.end_col_offset)) for r in rows]
        for block in blocks:
            if isinstance(block, list):
                out += calls_in(block, rows, wanted)
        if isinstance(node, (ast.Assign, ast.AnnAssign)) and node.value is not None:
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            rows = [Names(r.scope, {**r.row, **{k: v for t in targets for k, v in bound(t, (node.value, r)).items()}}) for r in rows]
    return out


def matches(unit_module: str, imported: str) -> bool:
    return bool(imported) and (unit_module == imported or unit_module.endswith("." + imported))


def bindings(tree: ast.Module, unit_module: str, symbol: str):
    """Local names bound to the Unit, and dotted prefixes bound to its module."""
    names, prefixes = set(), set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            mod = node.module or ""
            for alias in node.names:
                if matches(unit_module, mod):
                    if alias.name == "*":
                        names.add(symbol)
                    elif alias.name == symbol:
                        names.add(alias.asname or symbol)
                full = f"{mod}.{alias.name}" if mod else alias.name
                if alias.name != "*" and matches(unit_module, full):
                    prefixes.add(alias.asname or alias.name)
        elif isinstance(node, ast.Import):
            for alias in node.names:
                if matches(unit_module, alias.name):
                    prefixes.add(alias.asname or alias.name)
    return names, prefixes


def is_unit_call(node: ast.Call, symbol: str, names: set, prefixes: set) -> bool:
    name = dotted(node.func)
    if name is None or name in names:
        return name is not None
    return name.endswith("." + symbol) and name[: -len(symbol) - 1] in prefixes


def parameters_of(root: str, own: str, symbol: str) -> tuple:
    """The parameters of a function of the module or of one of its classes: how many go by position, and for each one its name and whether a caller may leave it out."""
    try:
        with open(os.path.join(root, *own.split("/")), "rb") as fh:
            body = ast.parse(fh.read()).body
    except (SyntaxError, ValueError, OSError):
        return 0, []
    owner, _, method = symbol.rpartition(".")
    for fn in next((n.body for n in body if isinstance(n, ast.ClassDef) and n.name == owner), []) if owner else body:
        if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)) and fn.name == method:
            a = fn.args
            positional = [*a.posonlyargs, *a.args][1 if any(dotted(d) == "classmethod" for d in fn.decorator_list) else 0:]
            required = len(positional) - len(a.defaults)
            listed = [*((p.arg, i >= required) for i, p in enumerate(positional)), *((p.arg, d is not None) for p, d in zip(a.kwonlyargs, a.kw_defaults))]
            # Of **options, the names that the function takes: `format(sql, reindent=True)`.
            named = [p["name"] for p in _sig.signature(root, own, symbol)["params"]] if a.kwarg is not None else []
            return len(positional), [*listed, *((n, True) for n in named if n != a.kwarg.arg and n not in dict(listed))]
    return 0, []


def arguments(call: ast.Call, count: int, params: list, scope) -> list:
    """The value of each parameter in the order of the signature, None for one that is not written out; one that the call leaves out is undefined."""
    if len(call.args) > count or any(isinstance(a, ast.Starred) for a in call.args):
        raise NotLiteral
    given = {name: a for (name, _), a in zip(params, call.args)}
    for k in call.keywords:
        if k.arg in given or not any(k.arg == name for name, _ in params):
            raise NotLiteral
        given[k.arg] = k.value
    if any(name not in given and not optional for name, optional in params):
        raise NotLiteral

    def value(name: str):
        try:
            return encode(literal(given[name], scope=scope)) if name in given else {"t": "undefined"}
        except NotLiteral:
            return None

    return [value(name) for name, _ in params]


def harvest(root: str, rel: str, symbol: str, max_args: int, never: list) -> dict:
    unit_module = module_name(rel)
    own = rel.replace("\\", "/")
    count, params = parameters_of(root, own, symbol)
    # A class method is called on the class, which is what a test imports.
    owner, _, method = symbol.partition(".")
    cases, partial, skipped, files = [], [], 0, []
    for test in test_files(root, own):
        path = os.path.join(root, *test.split("/"))
        try:
            with open(path, "rb") as fh:
                tree = ast.parse(fh.read(), filename=path)
        except (SyntaxError, ValueError, OSError) as e:
            sys.stderr.write(f"twinport harvest: skipped {test}: {type(e).__name__}: {e}\n")
            continue
        names, prefixes = bindings(tree, unit_module, owner)
        if not names and not prefixes:
            continue
        names = {f"{n}.{method}" for n in names} if method else names
        calls = calls_in(tree.body, [Names(_sig.Scope(root, test, tree))], lambda n: is_unit_call(n, symbol, names, prefixes))
        if not calls:
            continue
        files.append(test)
        unread = set()
        for call, scope in calls:
            try:
                args = [a for a, (name, _) in zip(arguments(call, count, params, scope), params) if name not in never]
                if len(args) > max_args:
                    raise NotLiteral
                if None in args:
                    if any(a is not None and a["t"] != "undefined" for a in args):
                        partial.append(args)
                    raise NotLiteral
                cases.append(args)
            except NotLiteral:
                unread.add(id(call))
        skipped += len(unread)
    return {"cases": cases, "skipped": skipped, "files": files, "partial": partial}


def object_class(node, scope) -> str | None:
    """The class of the project that an expression makes an object of."""
    for _ in range(8):
        held = scope.value(node.id) if isinstance(node, ast.Name) else None
        if held is None:
            break
        node, scope = held
    name = dotted(node.func) if isinstance(node, ast.Call) else None
    found = scope.find(name) if name else None
    return found[1].name if isinstance(found, tuple) and isinstance(found[1], ast.ClassDef) else None


def kept_objects(tree: ast.Module, makes) -> dict:
    """What `self.cart` and the parameter `cart` of a test stand for: an object that setUp or a fixture makes."""
    out: dict = {}
    for n in ast.walk(tree):
        if isinstance(n, ast.Assign) and makes(n.value) and isinstance(n.targets[0], ast.Attribute):
            out.setdefault(dotted(n.targets[0]), n.value)
        elif isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and any((dotted(d.func if isinstance(d, ast.Call) else d) or "").endswith("fixture") for d in n.decorator_list):
            for r in ast.walk(n):
                if isinstance(r, (ast.Return, ast.Yield)) and r.value is not None and makes(r.value):
                    out.setdefault(n.name, r.value)
    return out


def every_file(root: str, own: str) -> list:
    """The test files, then the files of the program."""
    tests = test_files(root, own)
    return [*tests, *(f for f in _sig.walk_py(root, SKIP_DIRS) if f not in tests)]


def objects(root: str, rel: str, owner: str) -> dict:
    """Every object that the tests and the program make of a class, with the calls on it."""
    own = rel.replace("\\", "/")
    unit_module = module_name(rel)
    known = _sig.class_signature(root, own, owner)

    def shape(s: dict) -> tuple:
        """How many parameters go by position, for each its name and whether a call may leave it out, and the places of those that REWA gives."""
        left_out = lambda t: t["t"] == "union" and any(m["t"] == "undefined" for m in t["of"])  # noqa: E731
        return len(s["params"]), [(p["name"], "never" in p or left_out(p["type"])) for p in s["params"]], [i for i, p in enumerate(s["params"]) if "never" not in p]

    made_from, methods = shape(known["made"]), {m: shape(s) for m, s in known["methods"].items()}
    rows, files = [], []
    for file in every_file(root, own):
        try:
            with open(os.path.join(root, *file.split("/")), "rb") as fh:
                tree = ast.parse(fh.read(), filename=file)
        except (SyntaxError, ValueError, OSError):
            continue
        names, prefixes = ({owner}, set()) if file == own else bindings(tree, unit_module, owner)
        if not names and not prefixes:
            continue
        makes = lambda n: isinstance(n, ast.Call) and is_unit_call(n, owner, names, prefixes)  # noqa: E731, B023
        kept, past = kept_objects(tree, makes), {}
        calls = calls_in(tree.body, [Names(_sig.Scope(root, file, tree))], lambda n: makes(n) or isinstance(n.func, ast.Attribute) and n.func.attr in methods)  # noqa: B023
        for call, scope in calls:
            if makes(call):
                rows.append({"made": read(call, made_from, scope), "before": [], "args": []})
                continue
            node, at = call.func.value, scope
            # cart.add(1).add(2): a method that gives the object back for the next call.
            while isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in methods:
                node = node.func.value
            while isinstance(node, ast.Name) and at.value(node.id) is not None:
                node, at = at.value(node.id)
            node = node if makes(node) else kept.get(dotted(node))
            if node is None:
                continue
            made, args = read(node, made_from, at), read(call, methods[call.func.attr], scope)
            key = id(node), json.dumps(made)
            before = past.get(key, [])
            of = {i: c for i, c in enumerate(object_class(call.args[at], scope) for at in methods[call.func.attr][2] if at < len(call.args)) if c is not None and args[i] is None}
            rows.append({"made": made, "before": before, "name": call.func.attr, "args": args, **({"objects": of} if of else {})})
            if node is not call.func.value and len(before) < 20:
                past[key] = [*before, {"name": call.func.attr, "args": args}]
        if calls:
            files.append(file)
    return {"rows": list({json.dumps(r): r for r in rows}.values())[:2000], "files": files}


def read(call: ast.Call, shape: tuple, scope) -> list:
    """The arguments of a call with None for each that is not written out."""
    count, params, places = shape
    try:
        args = arguments(call, count, params, scope)
        return [args[i] for i in places]
    except NotLiteral:
        return [None] * len(places)


def main(argv: list) -> int:
    try:
        if len(argv) == 5 and argv[1] == "objects":
            sys.stdout.write(json.dumps(objects(os.path.abspath(argv[2]), argv[3], argv[4]), ensure_ascii=True, separators=(",", ":")) + "\n")
            return 0
        if len(argv) < 5:
            raise RequestError("usage: twinport_harvest.py <root> <file> <symbol> <max_args> [<parameter that no call gives> ...]")
        try:
            max_args = int(argv[4])
        except ValueError:
            raise RequestError("max_args must be an integer") from None
        out = harvest(os.path.abspath(argv[1]), argv[2], argv[3], max_args, argv[5:])
    except (RequestError, OSError) as e:
        sys.stderr.write(f"twinport harvest: {e}\n")
        return 2
    sys.stdout.write(json.dumps(out, ensure_ascii=True, separators=(",", ":")) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
