// An object that a function gives back: with the same properties for every
// input it is a record, with keys out of the input it is a table.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource } from "../../src/adapters/lang/python.js";
import type { SourceAdapter } from "../../src/adapters/types.js";
import type { CanonicalType } from "../../src/engine/types.js";
import { removeTemp } from "../../src/temp.js";

const root = mkdtempSync(join(tmpdir(), "rewa-keys-"));
const node = new NodeSourceAdapter();
beforeAll(() => {
  mkdirSync(join(root, "test"));
  writeFileSync(join(root, "read.js"), `const path = require("path");
exports.settings = function (text) {
  const out = {};
  for (const line of text.split("\\n")) { const [k, v] = line.split("="); if (v !== undefined) out[k] = { value: v, size: v.length }; }
  return out;
};
exports.person = function (text) { const [name, city] = text.split(","); return { name: name, city: city === undefined ? null : city }; };
exports.parts = function (file) { return path.posix.parse(file); };
`);
  writeFileSync(join(root, "test", "read.js"), `const { settings, person, parts } = require("../read.js");
settings("foo=1\\nbar=two");
settings("_=x\\nfoo=1");
person("Ada,London");
parts("/a/b.txt");
`);
  writeFileSync(join(root, "read.py"), `def settings(text):
    out = {}
    for line in text.split("\\n"):
        key, _, value = line.partition("=")
        out[key] = {"value": value, "size": len(value)}
    return out


def checked(options):
    if options.get("width", 2) < 1:
        raise ValueError("width")
    if options.get("case") not in (None, "upper"):
        raise ValueError("case")
    return {"width": options.get("width", 2) * 2, "case": options.get("case")}
`);
});
afterAll(() => {
  node.dispose();
  removeTemp(root);
});

const shown = (t: CanonicalType): string => (t.t === "union" ? t.of.map(shown).sort().join("|") : t.t !== "map" ? t.t : t.fields === undefined ? `table of ${shown(t.value)}` : `{${t.fields.map((f) => `${f.name}: ${shown(f.type)}`).join(", ")}}`);
const result = async (source: SourceAdapter, file: string, symbol: string): Promise<string> => shown((await source.readSignature(root, { file, symbol }, undefined, true)).returns);

describe("an object that a function gives back", () => {
  it("is a table when its keys come out of the input, also where the tests always use the same ones", async () => {
    expect(await result(node, "read.js", "settings")).toBe("table of {value: str, size: float}");
    expect(await result(createPythonSource(), "read.py", "settings")).toBe("table of {value: str, size: int}");
  });

  it("is a record when the code writes its properties, or when every answer has the same ones", async () => {
    expect(await result(node, "read.js", "person")).toBe("{name: str, city: null|str}");
    expect(await result(node, "read.js", "parts")).toBe("{root: str, dir: str, base: str, ext: str, name: str}");
  });

  it("is a record as a parameter when the code names the keys that it asks for", async () => {
    const s = await createPythonSource().readSignature(root, { file: "read.py", symbol: "checked" }, undefined, true);
    expect(shown(s.params[0]!.type)).toMatch(/^\{width: (?:int|float), case: .*str.*\}$/);
  });
});
