// A user may not change the original, so the types that REWA asks for can stand
// beside it: in a .d.ts file, in the types of the package, or in a Python stub.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource, pythonCommand } from "../../src/adapters/lang/python.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-declared-"));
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
const TWICE = "const twice = (a, times) => { if (a > 1e6) throw new RangeError('too much'); return a * (times || 2) }\nmodule.exports = twice\n";
const signature = (root: string, file = "twice.js", symbol = "twice") => node.readSignature(root, { file, symbol }, undefined, true);
const FLOAT = { t: "float" };
const MAYBE_FLOAT = { t: "union", of: [{ t: "undefined" }, { t: "float" }] };

describe("types beside a JavaScript file", () => {
  const forms: Record<string, string> = {
    "a default export": "export default function twice(a: number, times?: number): number;\n",
    "export =": "declare function twice(a: number, times?: number): number;\nexport = twice;\n",
    "a name": "export function twice(a: number, times?: number): number;\n",
    "a constant": "declare const twice: (a: number, times?: number) => number;\nexport default twice;\n",
  };
  for (const [title, types] of Object.entries(forms)) {
    it(`are read from a .d.ts file with ${title}`, async () => {
      const root = project({ "twice.js": TWICE, "twice.d.ts": types, "index.js": 'const twice = require("./twice"); module.exports = { twice }\n' });
      const s = await signature(root);
      expect(s).toMatchObject({ params: [{ name: "a", type: FLOAT }, { name: "times", type: MAYBE_FLOAT }], returns: FLOAT });
      expect(s.inferred).toBeUndefined();
      // The barrel once ended in "Cannot read properties of undefined".
      expect(await node.discoverUnits(root)).toEqual([{ file: "twice.js", symbol: "twice" }]);
      expect(await node.leftOut(root)).toEqual([]);
      const run = await node.runCase(root, s, { origin: "real", args: [{ t: "float", v: "4" }, { t: "undefined" }] }, { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} });
      expect(run).toMatchObject({ kind: "return", value: { t: "float", v: "8" } });
    });
  }

  it("are read from the types of package.json, by the name under which the package offers the function", async () => {
    const root = project({
      "package.json": JSON.stringify({ name: "twice", main: "index.js", types: "types/index.d.ts" }),
      "index.js": 'module.exports = { double: require("./lib/twice") }\n',
      "lib/twice.js": TWICE,
      "types/index.d.ts": "export function double(a: number, times?: number): number;\n",
    });
    expect(await signature(root, "lib/twice.js")).toMatchObject({ params: [{ name: "a", type: FLOAT }, { name: "times", type: MAYBE_FLOAT }], returns: FLOAT });
  });

  it("win over what the tests show, and leave out a form that REWA cannot pass", async () => {
    const root = project({
      "twice.js": TWICE,
      "twice.d.ts": "declare class Big { private n: number; plus(o: Big): Big }\nexport default function twice(a: number | Big, times?: number): number;\n",
      "test/twice.js": 'const twice = require("../twice");\ntwice("4")\ntwice(3)\n',
    });
    const s = await signature(root);
    expect(s.params[0]).toEqual({ name: "a", type: FLOAT });
    expect(s.omitted).toEqual(["a as Big"]);
  });

  it("leave a function without a declaration to its tests", async () => {
    const root = project({ "twice.js": TWICE, "twice.d.ts": "export type Nothing = string;\n", "test/twice.js": 'const twice = require("../twice");\ntwice(3)\n' });
    expect((await signature(root)).inferred).toEqual(["a", "times"]);
  });
});

describe.skipIf(spawnSync(pythonCommand(), ["--version"]).status !== 0)("types in a Python stub", () => {
  it("are those of the function", async () => {
    const root = project({
      "util.py": "def pick(rows, name, most=3):\n    return [r[name] for r in rows][:most]\n",
      "util.pyi": "from typing import TypedDict\n\nclass Row(TypedDict):\n    name: str\n    age: int\n\ndef pick(rows: list[Row], name: str, most: int = ...) -> list[str]: ...\n",
    });
    const s = await createPythonSource().readSignature(root, { file: "util.py", symbol: "pick" }, undefined, true);
    expect(s).toMatchObject({
      params: [
        { name: "rows", type: { t: "list", of: { t: "map", object: true, fields: [{ name: "name", type: { t: "str" } }, { name: "age", type: { t: "int" } }] } } },
        { name: "name", type: { t: "str" } },
        { name: "most", type: { t: "union", of: [{ t: "int" }, { t: "undefined" }] } },
      ],
      returns: { t: "list", of: { t: "str" } },
    });
    expect(s.inferred).toBeUndefined();
  });
});
