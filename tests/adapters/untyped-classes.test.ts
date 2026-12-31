// Classes for which nobody wrote types: what makes an object and what its
// methods take comes from the types beside the file, from the calls in tests,
// and from calling the original.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { bodyOf } from "../../src/adapters/lang/literals.js";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource, pythonCommand } from "../../src/adapters/lang/python.js";
import type { CanonicalType, UnitSignature } from "../../src/engine/types.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-classes-"));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
const node = new NodeSourceAdapter({ methods: true });
afterAll(() => {
  node.dispose();
  made.forEach((dir) => removeTemp(dir));
});

const kind = (t: CanonicalType): string => (t.t === "union" ? t.of.map(kind).sort().join("|") : t.t === "list" ? `[${kind(t.of)}]` : t.t);
/** `new limit: float; add(name: str) -> null; shows limit: float` */
function said(s: UnitSignature): string {
  const at = s.calls!;
  const list = (ps: UnitSignature["params"]): string => ps.map((p) => `${p.name}: ${kind(p.type)}`).join(", ");
  const after = s.params[at]!.after as { of: { fields: { name: string; type: CanonicalType }[] } };
  return `${list(s.params.slice(0, at))}; ${s.unit.symbol.split(".")[1]}(${list(s.params.slice(at + 1))}) -> ${kind(s.returns)}; shows ${after.of.fields.map((f) => `${f.name}: ${kind(f.type)}`).join(", ")}`;
}
const read = async (root: string, file: string, symbol: string): Promise<string> => said(await node.readSignature(root, { file, symbol }, undefined, true));

describe("a JavaScript class without types", () => {
  const COUNTER = `
class Counter {
  constructor (start) {
    if (typeof start !== 'number') throw new TypeError('start is a number')
    this.count = start
    this.kind = Symbol('counter')
    this._steps = []
  }
  add (step, note) {
    this.count += step
    this._steps.push(note ? note.toUpperCase() : '-')
    return this
  }
  get double () { return this.count * 2 }
  notes () { return this._steps }
}
module.exports = { Counter }
`;

  it("takes what tests give the constructor and the methods, in a variable that a hook fills as well", async () => {
    const root = project({
      "counter.js": COUNTER,
      "test/counter.js": "const { Counter } = require('../counter')\nlet c\nbeforeEach(() => { c = new Counter(4) })\nit('adds', () => { c.add(2, 'two').add(3) })\n",
    });
    expect(await node.discoverUnits(root)).toEqual([{ file: "counter.js", symbol: "Counter.add" }, { file: "counter.js", symbol: "Counter.notes" }]);
    expect(await read(root, "counter.js", "Counter.add")).toBe("new start: int; add(step: int, note: str|undefined) -> null; shows count: float, double: float");
    expect(await read(root, "counter.js", "Counter.notes")).toBe("new start: int; notes() -> [str]; shows count: float, double: float");
    const { cases } = await node.harvestRealInputs(root, await node.readSignature(root, { file: "counter.js", symbol: "Counter.add" }, undefined, true));
    // The second call comes after the first one, as it does in the test.
    expect(cases[0]!.args.slice(1)).toMatchObject([{ v: [] }, { v: "2" }, { v: "two" }]);
    expect(cases[1]!.args[1]).toMatchObject({ t: "list", v: [{ t: "map", v: [[{ v: "." }, { v: "add" }], [{ v: "step" }, { v: "2" }], [{ v: "note" }, { v: "two" }]] }] });
  });

  it("is made by trying when no test makes one", async () => {
    const root = project({ "counter.js": COUNTER });
    expect(await read(root, "counter.js", "Counter.add")).toBe("new start: int; add(step: int, note: str) -> null; shows count: float, double: float");
  });

  it("is named with the reason and with what to do when nothing makes one", async () => {
    const root = project({ "door.js": "module.exports = class Door {\n  constructor (key) { if (key !== 'x7-' + 41 * 3) throw new Error('wrong key') }\n  open () { return true }\n}\n" });
    await expect(node.readSignature(root, { file: "door.js", symbol: "Door.open" }, undefined, true)).rejects.toThrow(
      /^REWA cannot make an object of Door: nothing declares what key is, and new Door .*\. Declare the types in door\.d\.ts, or call new Door with a real value in a test\. Then run the same command again$/,
    );
  });

  it("is named where the port has no objects, also when it is a function with methods on its prototype", async () => {
    const root = project({ "old.js": "function Old (a) { this.a = a }\nOld.prototype = { twice: function () { return this.a * 2 }, _hidden: function () {} }\nmodule.exports = Old\n" });
    const functions = new NodeSourceAdapter();
    expect(await functions.discoverUnits(root)).toEqual([]);
    expect(await functions.leftOut(root)).toEqual([{ file: "old.js", symbol: "Old", reason: "REWA calls functions, so the methods of this class are not compared: twice" }]);
    functions.dispose();
    expect(await node.discoverUnits(root)).toEqual([{ file: "old.js", symbol: "Old.twice" }]);
  });

  it("takes the types of a .d.ts file beside it, and of several forms the one that the tests use", async () => {
    const types = "export class Counter {\n  constructor(start: number);\n  readonly count: number;\n  add(step: string): string;\n  add(step: number, note?: string): this;\n  add(step: string, note: boolean): this;\n  notes(): string[];\n}\n";
    const declared = "new start: float; add(step: float, note: str|undefined) -> null; shows count: float";
    const root = project({ "counter.js": COUNTER, "counter.d.ts": types, "test/counter.js": "const { Counter } = require('../counter')\nnew Counter(1).add(2)\n" });
    expect(await read(root, "counter.js", "Counter.add")).toBe(declared);
    const last = project({ "counter.js": COUNTER, "counter.d.ts": types });
    expect(await read(last, "counter.js", "Counter.add")).toBe("new start: float; add(step: str, note: bool) -> null; shows count: float");
  });
});

describe("a function with several forms in a .d.ts file", () => {
  const FILES = {
    "pad.js": "module.exports = (value, width) => String(value).padStart(width || 2, '0')\n",
    "pad.d.ts": "declare function pad(value: string): string;\ndeclare function pad(value: number, width?: number): string;\ndeclare function pad(value: boolean): string;\nexport = pad;\n",
  };
  const kinds = async (root: string): Promise<string[]> => (await node.readSignature(root, { file: "pad.js", symbol: "pad" }, undefined, true)).params.map((p) => kind(p.type));

  it("has the form that the tests use, else the last one", async () => {
    expect(await kinds(project({ ...FILES, "test/pad.js": "const pad = require('../pad')\npad(7)\npad(7, 3)\npad('a')\n" }))).toEqual(["float", "float|undefined"]);
    expect(await kinds(project(FILES))).toEqual(["bool"]);
  });
});

describe("what a call of a class runs", () => {
  it("is the constructor, also one from a base class, and a method by its name", () => {
    const js = "class Base {\n  constructor (x) {\n    if (!x) throw new Error('no x')\n  }\n}\nclass Version extends Base {\n  major (loose) {\n    return new Version(loose)\n  }\n}\nmodule.exports = Version\n";
    expect(bodyOf(js, "Version")).toMatch(/^ {2}constructor \(x\) \{\n.*throw new Error/);
    expect(bodyOf(js, "major")).toMatch(/^ {2}major \(loose\) \{\n {4}return new Version\(loose\)\n/);
    expect(bodyOf("class Money:\n    def __init__(self, text):\n        raise ValueError(text)\n\n    def label(self):\n        return 1\n", "Money")).toBe("    def __init__(self, text):\n        raise ValueError(text)\n");
    expect(bodyOf("const a = 1\nif (check(a)) {\n  check(a)\n}\n", "check")).toBeUndefined();
  });

  it("keeps a class to its own constructor, and a call line is no definition", () => {
    const py = "class Problem(Exception):\n    def __init__(self, msg):\n        super().__init__(msg)\n\nclass Store:\n    def __init__(self, path):\n        shutil.copy('a', path)\n\ndef f(x):\n    raise Problem(x)\n";
    expect(bodyOf(py, "Problem")).toBe("    def __init__(self, msg):\n        super().__init__(msg)\n");
    expect(bodyOf(py, "Problem")).not.toContain("shutil.copy");
    expect(bodyOf(py, "f")).toContain("raise Problem(x)");
    expect(bodyOf(py, "Problem")).not.toContain("raise Problem(x)");
  });
});

describe.skipIf(spawnSync(pythonCommand(), ["--version"]).status !== 0)("a Python class without hints", () => {
  const TANK = "class Tank:\n    def __init__(self, size, unit='l'):\n        self.size = size\n        self.unit = unit\n        self._level = 0\n\n    def fill(self, amount):\n        if self._level + amount > self.size:\n            raise ValueError('too much')\n        self._level += amount\n        return self\n\n    def level(self):\n        return self._level\n";
  const python = createPythonSource({ methods: true });

  it("has the types of a stub beside the file", async () => {
    const root = project({ "tank.py": TANK, "tank.pyi": "class Tank:\n    size: int\n    def __init__(self, size: int, unit: str = ...) -> None: ...\n    def fill(self, amount: int) -> Tank: ...\n    def level(self) -> int: ...\n" });
    expect(said(await python.readSignature(root, { file: "tank.py", symbol: "Tank.fill" }, undefined, true))).toBe("new size: int, new unit: str|undefined; fill(amount: int) -> null; shows size: int, unit: str");
  });

  it("reads a class whose constructor takes a list, and names a class that its stub describes with what REWA cannot pass", async () => {
    const root = project({
      "bag.py": "class Bag:\n    def __init__(self, names: list[str]):\n        self.names = names\n\n    def first(self):\n        return self.names[0] if self.names else None\n",
      "pipe.py": "class Pipe:\n    def __init__(self, end):\n        self.end = end\n\n    def close(self):\n        self.end.close()\n",
      "pipe.pyi": "from io import TextIOBase\n\nclass Pipe:\n    def __init__(self, end: TextIOBase) -> None: ...\n    def close(self) -> None: ...\n",
    });
    expect((await python.discoverUnits(root)).map((u) => u.symbol)).toEqual(["Bag.first"]);
    expect(await python.leftOut!(root)).toEqual([{ file: "pipe.py", symbol: "Pipe", reason: "its methods are not compared: close. REWA cannot make such an object: end: TextIOBase cannot be compared across languages" }]);
    expect(said(await python.readSignature(root, { file: "bag.py", symbol: "Bag.first" }, undefined, true))).toBe("new names: [str]; first() -> null|str; shows names: [str]");
  });

  it("takes what tests give it, and names what it shows", async () => {
    const root = project({ "tank.py": TANK, "test_tank.py": "from tank import Tank\n\ndef test_fill():\n    t = Tank(10)\n    assert t.fill(4).level() == 4\n    t.fill(2)\n" });
    expect((await python.discoverUnits(root)).map((u) => u.symbol)).toEqual(["Tank.fill", "Tank.level"]);
    const level = await python.readSignature(root, { file: "tank.py", symbol: "Tank.level" }, undefined, true);
    expect((await python.harvestRealInputs(root, level)).cases[1]!.args[2]).toMatchObject({ t: "list", v: [{ t: "map", v: [[{ v: "." }, { v: "fill" }], [{ v: "amount" }, { v: "4" }]] }] });
    expect(said(await python.readSignature(root, { file: "tank.py", symbol: "Tank.level" }, undefined, true))).toBe("new size: int, new unit: str|undefined; level() -> int; shows size: int, unit: str");
  });
});
