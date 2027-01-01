// Task 12.2 (Requirements 2.1, 3.4): the Python Source_Adapter discovers Units,
// reads Unit_Signatures from type hints, harvests literal test calls and runs
// Cases through harness/python/twinport_runner.py, against the fixture project
// under tests/fixtures/python-adapter/. A missing Python fails these tests with
// the toolchain name (Requirement 11.7).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  PYTHON_ANY,
  PythonSignatureError,
  type PythonSourceAdapter,
  createPythonSource,
  pythonCommand,
  pythonToolchain,
} from "../../src/adapters/lang/python.js";
import type { CaseEnv } from "../../src/adapters/types.js";
import { type Canonical, object } from "../../src/engine/canonical.js";
import type { CanonicalType, UnitSignature } from "../../src/engine/types.js";
import { findPython, requireToolchain } from "../helpers/toolchains.js";

const root = join(__dirname, "..", "fixtures", "python-adapter");
const OPS = "calc/ops.py";
const env: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };

const int = (v: number): Canonical => ({ t: "int", v: String(v) });
const float = (v: string): Canonical => ({ t: "float", v });
const str = (v: string): Canonical => ({ t: "str", v });

/** Relative path -> SHA-256 of every file under `dir`. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[relative(dir, p)] = createHash("sha256").update(readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

describe("Python Source_Adapter", () => {
  let py: PythonSourceAdapter;
  let before: Record<string, string>;
  requireToolchain(() => {
    py = createPythonSource({ python: findPython() });
    before = snapshot(root);
  }, 60_000);

  it("discovers public top-level functions outside test files", async () => {
    const units = await py.discoverUnits(root);
    expect(units).toEqual(["add", "scale", "greet", "price", "apply", "total"].map((symbol) => ({ file: OPS, symbol })));
  });

  it("reads type hints into a Unit_Signature", async () => {
    expect(await py.readSignature(root, { file: OPS, symbol: "add" })).toEqual({
      unit: { file: OPS, symbol: "add" },
      params: [
        { name: "a", type: { t: "int" } },
        { name: "b", type: { t: "int" } },
      ],
      returns: { t: "int" },
    });
    const price = await py.readSignature(root, { file: OPS, symbol: "price" });
    expect(price.params.map((p) => p.type)).toEqual([{ t: "decimal" }, { t: "map", key: { t: "str" }, value: { t: "int" } }]);
    expect(price.returns).toEqual({ t: "decimal" });
  });

  it("gives an un-annotated parameter the ANY type and lists it as untyped", async () => {
    const d = await py.readSignatureDetail(root, { file: OPS, symbol: "greet" });
    expect(d.params.map((p) => p.type)).toEqual([PYTHON_ANY, { t: "union", of: [{ t: "str" }, { t: "null" }, { t: "undefined" }] }]);
    expect(d.untyped).toEqual(["name"]);
  });

  it("marks a container parameter the body changes in place as mutable", async () => {
    const s = await py.readSignature(root, { file: OPS, symbol: "scale" });
    expect(s.params).toEqual([
      { name: "xs", type: { t: "list", of: { t: "float" } }, mutable: true },
      { name: "k", type: { t: "float" } },
    ]);
    expect(s.returns).toEqual({ t: "null" });
  });

  it("refuses a hint with no Canonical_Value type and *args", async () => {
    await expect(py.readSignature(root, { file: OPS, symbol: "apply" })).rejects.toThrow(PythonSignatureError);
    await expect(py.readSignature(root, { file: OPS, symbol: "apply" })).rejects.toThrow(/cb \(Callable\[\[int\], int\]\)/);
    await expect(py.readSignature(root, { file: OPS, symbol: "total" })).rejects.toThrow(/\*args/);
    await expect(py.readSignature(root, { file: OPS, symbol: "missing" })).rejects.toThrow(/no top-level function missing/);
  });

  it("harvests all-literal calls from pytest and unittest files and counts the skipped ones", async () => {
    const add = await py.readSignature(root, { file: OPS, symbol: "add" });
    const h = await py.harvestDetail(root, add);
    expect(h.cases).toEqual([
      { origin: "real", args: [int(1), int(2)] },
      { origin: "real", args: [int(-5), int(10)] },
      // x = 3, then add(x, 1)
      { origin: "real", args: [int(3), int(1)] },
      // add(a=1, b=2)
      { origin: "real", args: [int(1), int(2)] },
      { origin: "real", args: [int(0), int(0)] },
    ]);
    // ops.add(2**3, 1).
    expect(h.skipped).toBe(1);
    expect(h.files).toEqual(["tests/test_ops.py", "tests/test_unit.py"]);

    const greet = await py.readSignature(root, { file: OPS, symbol: "greet" });
    expect(await py.harvestRealInputs(root, greet)).toEqual({ cases: [{ origin: "real", args: [str("Lan"), { t: "undefined" }] }], skipped: 0 });
  });

  it("runs a Case and captures the return value and stdout", async () => {
    const add = await py.readSignature(root, { file: OPS, symbol: "add" });
    expect(await py.runCase(root, add, { origin: "real", args: [int(1), int(2)] }, env)).toEqual({
      kind: "return",
      value: int(3),
      stdout: "add 1 2\n",
      mutated: [],
    });
  });

  it("reports an exception as a throw Observation and keeps Vietnamese text", async () => {
    const greet = await py.readSignature(root, { file: OPS, symbol: "greet" });
    const ok = await py.runCase(root, greet, { origin: "real", args: [str("Lan"), str("!")] }, env);
    expect(ok).toEqual({ kind: "return", value: str("Xin chào, Lan!"), stdout: "", mutated: [] });
    const err = await py.runCase(root, greet, { origin: "generated", args: [str("")] }, env);
    expect(err).toEqual({ kind: "throw", error: { kind: "ValueError", message: "empty name", bases: ["Exception", "BaseException"] }, stdout: "", mutated: [] });
  });

  it("records the post-call state of a mutable argument", async () => {
    const scale = await py.readSignature(root, { file: OPS, symbol: "scale" });
    const obs = await py.runCase(root, scale, { origin: "real", args: [{ t: "list", v: [float("1.0"), float("2.5")] }, float("2.0")] }, env);
    expect(obs).toEqual({
      kind: "return",
      value: { t: "null" },
      stdout: "",
      mutated: [{ position: 0, name: "xs", value: { t: "list", v: [float("2"), float("5")] } }],
    });
  });

  it("reports a Unit that is not in the file as missing", async () => {
    const sig: UnitSignature = { unit: { file: OPS, symbol: "nope" }, params: [], returns: PYTHON_ANY };
    const obs = await py.runCase(root, sig, { origin: "generated", args: [] }, env);
    expect(obs.kind).toBe("missing");
  });

  it("leaves the checkout unchanged (no __pycache__, no edits)", () => {
    expect(snapshot(root)).toEqual(before);
  });
});

describe("types of Python code (tests/fixtures/python-types)", () => {
  const types = join(__dirname, "..", "fixtures", "python-types");
  const TYPES = "shop/ops.py";
  let py: PythonSourceAdapter;
  requireToolchain(() => {
    py = createPythonSource({ python: findPython() });
  }, 60_000);

  const list = (...v: Canonical[]): Canonical => ({ t: "list", v });
  const nul: Canonical = { t: "null" };
  const obj = (o: Record<string, Canonical>): Canonical => object(Object.entries(o));
  /** An object type with these fields; a name that ends in "?" may be left out. */
  const record = (fields: Record<string, CanonicalType>): CanonicalType => {
    const all = Object.entries(fields).map(([name, type]) => (name.endsWith("?") ? { name: name.slice(0, -1), type, optional: true as const } : { name, type }));
    const kinds = [...new Map(all.flatMap(({ type: t }) => (t.t === "union" ? t.of : [t])).map((t) => [JSON.stringify(t), t])).values()];
    return { t: "map", key: { t: "str" }, value: kinds.length === 1 ? kinds[0]! : { t: "union", of: kinds }, object: true, fields: all };
  };
  const INT: CanonicalType = { t: "int" };
  const FLOAT: CanonicalType = { t: "float" };
  const STR: CanonicalType = { t: "str" };
  const listOf = (of: CanonicalType): CanonicalType => ({ t: "list", of });
  const orNull = (t: CanonicalType): CanonicalType => ({ t: "union", of: [t, { t: "null" }] });
  const RANGE = record({ start: INT, end: INT });
  const PAIR = record({ left: PYTHON_ANY, right: PYTHON_ANY });
  const SIZE = record({ w: FLOAT, h: FLOAT });
  const ITEM = record({ sku: STR, count: INT, tags: listOf(STR), size: orNull(SIZE) });
  const ACCOUNT = record({ owner: STR, cents: INT });
  const shape = (kind: string): CanonicalType => record({ kind: { t: "str", values: [kind] }, size: FLOAT });
  const tree = (children: CanonicalType): CanonicalType => record({ value: INT, children });
  const item = (count: number, ...tags: string[]): Canonical => obj({ sku: str("a"), count: int(count), tags: list(...tags.map(str)), size: nul });
  const color: CanonicalType = { t: "str", values: ["red", "green"] };
  const level: CanonicalType = { t: "int", values: ["1", "5"] };
  const step: CanonicalType = { t: "str", values: ["START", "STOP"] };

  // [kind of type, Unit, parameter types, returned type, arguments, returned value, changed first argument]
  const KINDS: [string, string, CanonicalType[], CanonicalType, Canonical[], Canonical, Canonical?][] = [
    ["NamedTuple", "shift", [RANGE, INT], RANGE, [obj({ start: int(1), end: int(4) }), int(2)], obj({ start: int(3), end: int(4) })],
    ["namedtuple", "flip", [PAIR], PAIR, [obj({ left: int(1), right: str("b") })], obj({ left: str("b"), right: int(1) })],
    ["TypedDict", "bill", [listOf(record({ name: STR, "price?": FLOAT }))], FLOAT, [list(obj({ name: str("pen"), price: float("1.5") }), obj({ name: str("cap") }))], float("2")],
    ["dataclass", "restock", [ITEM, INT], INT, [item(1, "old"), int(2)], int(3), item(3, "old", "new")],
    ["frozen dataclass with slots", "grow", [orNull(SIZE)], orNull(SIZE), [obj({ w: float("1.5"), h: float("2") })], obj({ w: float("3"), h: float("2") })],
    ["class with an annotated __init__", "pay", [listOf(ACCOUNT), INT], ACCOUNT, [list(obj({ owner: str("An"), cents: int(1) })), int(5)], obj({ owner: str("An"), cents: int(6) }), list(obj({ owner: str("An"), cents: int(6) }))],
    ["Enum, IntEnum and Literal", "paint", [color, level, { t: "str", values: ["fast", "slow"] }], { t: "map", key: color, value: level }, [str("green"), int(1), str("fast")], { t: "map", v: [[str("green"), int(5)]] }],
    ["Enum without texts", "follow", [step], step, [str("START")], str("STOP")],
    ["union of dataclasses", "area", [{ t: "union", of: [shape("circle"), shape("square")] }], FLOAT, [obj({ kind: str("square"), size: float("2") })], float("4")],
    ["class that holds itself", "deep", [tree(listOf(tree({ t: "list", of: { t: "null" }, items: [] })))], INT, [obj({ value: int(1), children: list(obj({ value: int(2), children: list() })) })], int(2)],
    ["alias, Mapping and Iterable", "counts", [{ t: "map", key: STR, value: listOf(ITEM) }, listOf(STR)], { t: "map", key: STR, value: INT }, [{ t: "map", v: [[str("k"), list(item(2), item(3))]] }, list(str("k"))], { t: "map", v: [[str("k"), int(5)]] }],
    ["tuple", "swap", [{ t: "list", of: { t: "union", of: [INT, STR] }, items: [INT, STR] }], { t: "list", of: { t: "union", of: [STR, INT] }, items: [STR, INT] }, [list(int(1), str("a"))], list(str("a"), int(1))],
    ["TypeVar and a generator", "chunks", [listOf(PYTHON_ANY), INT], listOf(listOf(PYTHON_ANY)), [list(int(1), float("2.5"), nul), int(2)], list(list(int(1), float("2.5")), list(nul))],
  ];

  it.each(KINDS)("reads, builds and writes back: %s", async (_, symbol, params, returns, args, value, changed) => {
    const sig = await py.readSignature(types, { file: TYPES, symbol });
    expect(sig.params.map((p) => p.type)).toEqual(params);
    expect(sig.returns).toEqual(returns);
    const watched = { ...sig, params: sig.params.map((p, i) => (i === 0 ? { ...p, mutable: true } : p)) };
    const obs = await py.runCase(types, watched, { origin: "generated", args }, env);
    expect(obs).toEqual({ kind: "return", value, stdout: "", mutated: [{ position: 0, name: sig.params[0]!.name, value: changed ?? args[0] }] });
  });

  it("reads records and enum members from the calls in tests", async () => {
    const first = async (symbol: string): Promise<Canonical[]> => (await py.harvestRealInputs(types, await py.readSignature(types, { file: TYPES, symbol }))).cases[0]!.args;
    expect(await first("shift")).toEqual([obj({ start: int(2), end: int(9) }), int(1)]);
    expect(await first("bill")).toEqual([list(obj({ name: str("pen"), price: float("1.5") }), obj({ name: str("cap") }))]);
    expect(await first("restock")).toEqual([obj({ sku: str("a"), count: int(1), tags: list(), size: obj({ w: float("1"), h: float("2") }) }), int(2)]);
    expect(await first("paint")).toEqual([str("red"), int(1), str("slow")]);
  });

  it("says why a value does not make an object, and leaves other classes out", async () => {
    const restock = await py.readSignature(types, { file: TYPES, symbol: "restock" });
    expect(await py.runCase(types, restock, { origin: "generated", args: [obj({ count: int(1) }), int(1)] }, env)).toEqual({ kind: "missing", reason: expect.stringMatching(/Item is made from sku, count, tags, size, not from count/) });
    const paint = await py.readSignature(types, { file: TYPES, symbol: "paint" });
    expect(await py.runCase(types, paint, { origin: "generated", args: [str("blue"), int(1), str("fast")] }, env)).toEqual({ kind: "missing", reason: expect.stringMatching(/no Color for 'blue'/) });
    await expect(py.readSignature(types, { file: TYPES, symbol: "opened" })).rejects.toThrow(/File.__init__ does not say the type of path/);
  });
});

describe("Python toolchain entry", () => {
  it("names python with an install hint and a version query that runs", () => {
    const python = findPython();
    const tc = pythonToolchain(python);
    expect(tc).toMatchObject({ adapter: "source", name: "python", versionQuery: { command: python, args: ["--version"] } });
    expect(tc.installHint).toMatch(/python\.org/);
    expect(tc.envVars).toContain("PATH");
    const r = spawnSync(tc.versionQuery.command, tc.versionQuery.args, { encoding: "utf8", windowsHide: true });
    expect(r.status).toBe(0);
    expect(`${r.stdout}${r.stderr}`).toMatch(/^Python 3\./);
  });

  it("picks REWA_PYTHON, then TWINPORT_PYTHON, else the platform default", () => {
    expect(pythonCommand({ REWA_PYTHON: " C:\\Py\\python.exe " }, "win32")).toBe("C:\\Py\\python.exe");
    expect(pythonCommand({ REWA_PYTHON: "py3" , TWINPORT_PYTHON: "py" }, "win32")).toBe("py3");
    expect(pythonCommand({ REWA_PYTHON: "", TWINPORT_PYTHON: "py" }, "win32")).toBe("py");
    expect(pythonCommand({ REWA_PYTHON: "  ", TWINPORT_PYTHON: "py" }, "win32")).toBe("py");
    expect(pythonCommand({}, "win32")).toBe("python");
    expect(pythonCommand({}, "linux")).toBe("python3");
  });
});
