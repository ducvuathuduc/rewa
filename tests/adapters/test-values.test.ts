// A function without declared types takes what its tests give it. The tests may
// write those values in the call, in a table, or in a file beside them.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource, pythonCommand } from "../../src/adapters/lang/python.js";
import type { SourceAdapter } from "../../src/adapters/types.js";
import type { Canonical } from "../../src/engine/canonical.js";
import type { CanonicalType, UnitSignature } from "../../src/engine/types.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-test-values-"));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
const node = new NodeSourceAdapter();
afterAll(() => {
  node.dispose();
  made.forEach((dir) => removeTemp(dir));
});

/** A type the way a person writes it. */
function shown(t: CanonicalType): string {
  if (t.t === "union") return t.of.map(shown).sort().join("|");
  if (t.t === "list") return `[${shown(t.of)}]`;
  if (t.t !== "map") return t.t;
  return t.fields === undefined ? `map<${shown(t.key)}, ${shown(t.value)}>` : `{${t.fields.map((f) => `${f.name}${f.optional === true ? "?" : ""}: ${shown(f.type)}`).join(", ")}}`;
}
const text = (s: UnitSignature): string => `${s.params.map((p) => `${p.name}: ${shown(p.type)}`).join(", ")} -> ${shown(s.returns)}`;
const plain = (c: Canonical): unknown => (c.t === "list" ? c.v.map(plain) : c.t === "map" ? Object.fromEntries(c.v.map(([k, v]) => [plain(k), plain(v)])) : c.t === "null" ? null : c.t === "undefined" ? undefined : c.t === "float" || c.t === "int" ? Number(c.v) : (c as { v: unknown }).v);
/** The signature as text, and the arguments of every call that the tests make. */
async function read(source: SourceAdapter, root: string, file: string, symbol: string): Promise<{ type: string; calls: unknown[][] }> {
  const s = await source.readSignature(root, { file, symbol }, undefined, true);
  return { type: text(s), calls: (await source.harvestRealInputs(root, s)).cases.map((c) => c.args.map(plain)) };
}

const MAJOR = `const major = (a, loose) => {
  const m = (loose ? /^v?(\\d+)\\.\\d+\\.\\d+/ : /^(\\d+)\\.\\d+\\.\\d+$/).exec(a)
  if (m === null) throw new TypeError("Invalid Version: " + a)
  return +m[1]
}
module.exports = major
`;

describe("a JavaScript function that throws for any other text", () => {
  const values: Record<string, string> = {
    "a direct call": 'major("1.2.3"); major("v2.2.3", true)',
    "a table with rows of different lengths": '[["1.2.3", 1], ["v2.2.3", 2, true]].forEach(([v, want, loose]) => { if (major(v, loose) !== want) throw 1 })',
    "constants taken from a row": '[["1.2.3", 1], ["v2.2.3", 2, true]].forEach((row) => { const v = row[0]; const want = row[1]; const loose = row[2] || undefined; if (major(v, loose) !== want) throw 1 })',
    "a loop": 'for (const [v, loose] of [["1.2.3"], ["v2.2.3", true]]) major(v, loose)',
    "test.each": 'test.each([["1.2.3", undefined], ["v2.2.3", true]])("%s", (v, loose) => { major(v, loose) })',
    "a file beside it": 'const rows = require("./fixtures/rows"); rows.forEach(([v, loose]) => major(v, loose))',
    "a file that exports it by name": 'const { rows } = require("./fixtures/named.js"); for (const { v, loose } of rows) major(v, loose)',
    "a JSON file": 'const rows = require("./fixtures/rows.json"); rows.forEach((r) => major(r.v, r.loose))',
  };
  for (const [title, code] of Object.entries(values)) {
    it(`is called with the values of ${title}`, async () => {
      const root = project({
        "major.js": MAJOR,
        "test/major.js": `const major = require("../major");\n${code}\n`,
        "test/fixtures/rows.js": 'module.exports = [["1.2.3"], ["v2.2.3", true]]\n',
        "test/fixtures/named.js": 'const last = { v: "v2.2.3", loose: true }\nexports.rows = [{ v: "1.2.3" }, last]\n',
        "test/fixtures/rows.json": '[{ "v": "1.2.3" }, { "v": "v2.2.3", "loose": true }]',
      });
      const { type, calls } = await read(node, root, "major.js", "major");
      expect(type).toBe("a: str, loose: bool|undefined -> float");
      expect(calls).toEqual([["1.2.3", undefined], ["v2.2.3", true]]);
    });
  }

  it("is read from an ES module and from what a test imports", async () => {
    const root = project({
      "major.js": MAJOR.replace("const major", "export const major").replace("module.exports = major\n", ""),
      "test/major.js": 'import { major } from "../major.js"\nimport rows, { more } from "./rows.js"\nfor (const [v, loose] of [...rows, ...more]) major(v, loose)\n',
      "test/rows.js": 'export default [["1.2.3"]]\nexport const more = [["v2.2.3", true]]\n',
    });
    expect(await read(node, root, "major.js", "major")).toEqual({ type: "a: str, loose: bool|undefined -> float", calls: [["1.2.3", undefined], ["v2.2.3", true]] });
  });

  it("still finds what the tests never pass, with the values that they do pass", async () => {
    const root = project({
      "pick.js": 'module.exports = function pick (version, options) {\n  if (!/^\\d+\\.\\d+$/.test(version)) throw new TypeError("Invalid Version: " + version)\n  return version.split(".")[options && options.last ? 1 : 0]\n}\n',
      "test/pick.js": 'const pick = require("../pick")\npick("1.2")\n',
    });
    expect((await read(node, root, "pick.js", "pick")).type).toBe("version: str, options: undefined|{last?: bool} -> str");
  });

  it("does not take a kind of value that a test passes only to see it refused", async () => {
    const root = project({ "major.js": MAJOR, "test/major.js": 'const major = require("../major")\nmajor("1.2.3")\ntry { major(12) } catch {}\ntry { major({}) } catch {}\n' });
    expect((await read(node, root, "major.js", "major")).type).toMatch(/^a: str, loose: /);
  });
});

describe.skipIf(spawnSync(pythonCommand(), ["--version"]).status !== 0)("a Python function that throws for any other text", () => {
  const python = createPythonSource();
  const values: Record<string, string> = {
    "a direct call": 'def test_it():\n    major("1.2.3")\n    major("v2.2.3", loose=True)\n',
    "variables": 'GOOD = "1.2.3"\ndef test_it():\n    other = "v2.2.3"\n    major(GOOD)\n    major(other, loose=True)\n',
    "a loop": 'def test_it():\n    for v, loose in [("1.2.3", False), ("v2.2.3", True)]:\n        major(v, loose)\n',
    "parametrize": 'import pytest\n\n@pytest.mark.parametrize("v, loose", [("1.2.3", False), pytest.param("v2.2.3", True, id="v")])\ndef test_it(v, loose):\n    major(v, loose=loose)\n',
    "parametrize over a table of another file": 'import pytest\nfrom rows import ROWS\n\n@pytest.mark.parametrize(["v", "loose"], ROWS)\ndef test_it(v, loose):\n    assert major(v, loose) > 0\n',
  };
  for (const [title, code] of Object.entries(values)) {
    it(`is called with the values of ${title}`, async () => {
      const root = project({
        "util.py": 'import re\n\n\ndef major(a, loose=False):\n    m = re.match(r"v?(\\d+)\\.\\d+\\.\\d+" if loose else r"(\\d+)\\.\\d+\\.\\d+$", a)\n    if m is None:\n        raise TypeError("Invalid Version: " + a)\n    return int(m.group(1))\n',
        "tests/test_util.py": `from util import major\n${code}`,
        "tests/rows.py": 'ROWS = [("1.2.3", False), ("v2.2.3", True)]\n',
      });
      const { type, calls } = await read(python, root, "util.py", "major");
      expect(type).toBe("a: str, loose: bool|undefined -> int");
      expect(calls.map(([a]) => a)).toEqual(["1.2.3", "v2.2.3"]);
      expect(calls[1]![1]).toBe(true);
    });
  }
});

describe("types that nothing supports", () => {
  const INC = `module.exports = function inc (version, release) {
  try {
    if (!/^\\d+\\.\\d+\\.\\d+$/.test(version)) throw new TypeError("bad")
    return release === "major" ? version + "!" : version
  } catch { return null }
}
`;

  it("are not given when every call answers null, and the reason says what to do", async () => {
    const root = project({ "inc.js": INC });
    await expect(node.readSignature(root, { file: "inc.js", symbol: "inc" }, undefined, true)).rejects.toThrow(
      "inc.js#inc: nothing declares what version and release are, and inc gave nothing but null for everything REWA passed. Declare the types in inc.d.ts, or call inc with real values in a test. Then run the same command again",
    );
  });

  it("are not given when every call fails with an error of its own", async () => {
    // A text that the code itself names would be tried.
    const root = project({ "rank.js": 'module.exports = function rank (suit) {\n  if (suit.split("").reverse().join("") !== "x7Q") throw new RangeError("no such suit")\n  return 12\n}\n' });
    await expect(node.readSignature(root, { file: "rank.js", symbol: "rank" }, undefined, true)).rejects.toThrow(/rank gave nothing but errors for everything REWA passed\. Declare the types in rank\.d\.ts, or call rank with a real value in a test\. Then run the same command again$/);
  });

  it("are found when one test calls the function with values it takes", async () => {
    const root = project({ "inc.js": INC, "test/inc.js": 'const inc = require("../inc");\ninc("1.2.3", "major")\n' });
    expect((await read(node, root, "inc.js", "inc")).type).toBe("version: str, release: str -> null|str");
  });

  it("are not given for a value that changes no answer", async () => {
    const root = project({ "render.js": 'module.exports = function render (template, view) {\n  const own = Object(view)\n  return template.replace(/\\{(\\w+)\\}/g, (all, name) => Reflect.get(own, name) || "")\n}\n', "test/render.js": 'const render = require("../render");\nrender("Hi {name}", JSON.parse("{}"))\n' });
    await expect(node.readSignature(root, { file: "render.js", symbol: "render" }, undefined, true)).rejects.toThrow(
      "render.js#render: nothing declares what view is, and no value REWA tried changes what render gives. Declare the types in render.d.ts, or call render with a real value in a test. Then run the same command again",
    );
    // Two numbers that are added say nothing either, but they show in the answer.
    const sum = project({ "add.js": "module.exports = function add (a, b) { return a + b }\n" });
    expect((await read(node, sum, "add.js", "add")).type).toBe("a: float, b: float -> float");
  });

  it("are given for a function that only prints or changes what it gets", async () => {
    const root = project({ "act.js": 'exports.say = (text) => { console.log(text.trim()) }\nexports.add = (list, name) => { list.push(name.toUpperCase()) }\n' });
    expect((await read(node, root, "act.js", "say")).type).toBe("text: str -> undefined");
    expect((await read(node, root, "act.js", "add")).type).toMatch(/^list: \[\w+\], name: str -> undefined$/);
  });
});

describe("properties that only a test knows", () => {
  it("are no part of the type and of the inputs when the code never reads them", async () => {
    const root = project({
      "read.js": 'const loose = Object.freeze({ loose: true })\nmodule.exports = function read (options) {\n  if (!options) return {}\n  return typeof options === "object" ? options : loose\n}\n',
      "test/read.js": 'const read = require("../read");\nread({ loose: true, a: 1 }); read({ rtl: 2 }); read(true); read(null)\n',
    });
    expect(await read(node, root, "read.js", "read")).toEqual({ type: "options: bool|null|{loose?: bool} -> {loose?: bool}", calls: [[{ loose: true }], [{}], [true], [null]] });
  });

  it("stay when the code walks through them or hands the object on", async () => {
    const root = project({
      "walk.js": 'exports.names = (o) => { const out = []; for (const k in o) out.push(k + "=" + o[k]); return out.join("&") }\nexports.copy = (o) => ({ ...o, copied: true })\nexports.text = (o) => JSON.stringify(o)\nexports.count = (o, names) => names.filter((n) => o.hasOwnProperty(n)).length\n',
      "test/walk.js": 'const { names, copy, text, count } = require("../walk");\nnames({ apple: 1, pear: 2 }); copy({ apple: 1 }); text({ apple: 1 }); count({ apple: 1 }, ["apple", "fig"])\n',
    });
    for (const name of ["names", "copy", "text", "count"]) expect((await read(node, root, "walk.js", name)).calls[0]!.slice(0, 1), name).toEqual([name === "names" ? { apple: 1, pear: 2 } : { apple: 1 }]);
  });

  it("leave a refused kind of value out of the inputs", async () => {
    const root = project({ "major.js": MAJOR, "test/major.js": 'const major = require("../major");\nmajor("1.2.3", false)\ntry { major(12, false) } catch {}\n' });
    expect(await read(node, root, "major.js", "major")).toEqual({ type: "a: str, loose: bool -> float", calls: [["1.2.3", false]] });
  });
});

describe("a parameter that a call may leave out", () => {
  it("has the type that the constructor it goes to asks for", async () => {
    const root = project({
      "size.js": 'class Box {\n  constructor (text, options) {\n    if (!/^\\d+x\\d+$/.test(text)) throw new TypeError("bad")\n    this.turned = options && options.turned ? 1 : 0\n    this.text = text\n  }\n}\nexports.width = (text, options) => { const b = new Box(text, options); return +b.text.split("x")[b.turned] }\n',
      "test/size.js": 'const { width } = require("../size");\nwidth("3x4")\n',
    });
    expect((await read(node, root, "size.js", "width")).type).toBe("text: str, options: undefined|{turned?: bool} -> float");
  });

  it("is read from the header of an arrow function, also when its body calls something of the same name", async () => {
    const root = project({ "sort.js": 'const sort = (list, options) => list.slice().sort((a, b) => (options && options.down ? -1 : 1) * a.localeCompare(b))\nmodule.exports = sort\n', "test/sort.js": 'const sort = require("../sort");\nsort(["b", "a"])\n' });
    expect((await read(node, root, "sort.js", "sort")).type).toBe("list: [str], options: undefined|{down?: bool} -> [str]");
  });

  it("is named when neither a test nor the code says what it is", async () => {
    const root = project({ "keep.js": 'const lib = require("some-library")\nmodule.exports = (text, extra) => extra ? lib(text, extra) : text.trim()\n'.replace('require("some-library")', "globalThis.nothing"), "test/keep.js": 'const keep = require("../keep");\nkeep(" a ")\n' });
    const s = await node.readSignature(root, { file: "keep.js", symbol: "default" }, undefined, true);
    expect(text(s)).toMatch(/^text: str, extra: .* -> str$/);
  });
});

describe.skipIf(spawnSync(pythonCommand(), ["--version"]).status !== 0)("a keyword argument of a Python function", () => {
  const python = createPythonSource();
  const UTIL = "def show(xs, index='no', widths=None, extra=None):\n    rows = [str(x)[:widths[0]] if widths else str(x) for x in xs]\n    return '|'.join(rows) if index == 'no' else index + '|'.join(rows)\n";

  it("takes the values that a test gives it, also beside an argument that is not written out", async () => {
    const root = project({
      "util.py": UTIL,
      "tests/test_util.py": "from util import show\n\ndef test_it():\n    rows = [10, 20]\n    show(rows, index='always')\n    show(rows, widths=[1, None])\n    show(open('x').read(), widths=[2])\n",
    });
    const s = await python.readSignature(root, { file: "util.py", symbol: "show" }, undefined, true);
    expect(text(s)).toBe("xs: [int], index: str|undefined, widths: [int|null]|undefined, extra: undefined -> str");
    // The tests and the code say nothing about it, so the gate names it.
    expect(s.omitted).toEqual(["extra"]);
  });
});
