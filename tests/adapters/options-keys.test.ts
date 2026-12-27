// An options object without declared types: its keys are the names that the
// code reads, whatever form the reading has, and no names of other functions.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource, pythonCommand } from "../../src/adapters/lang/python.js";
import type { SourceAdapter } from "../../src/adapters/types.js";
import type { CanonicalType } from "../../src/engine/types.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-options-"));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
const node = new NodeSourceAdapter();
const python = createPythonSource();
afterAll(() => {
  node.dispose();
  made.forEach((dir) => removeTemp(dir));
});

const show = (t: CanonicalType): string => (t.t === "union" ? t.of.map(show).sort().join("|") : t.t !== "map" ? t.t : t.fields === undefined ? "table" : `{ ${t.fields.map((f) => `${f.name}${f.optional ? "?" : ""}: ${show(f.type)}`).join(", ")} }`);
/** The type of the last parameter. */
const options = async (a: SourceAdapter, root: string, file: string, symbol: string): Promise<string> => show((await a.readSignature(root, { file, symbol }, undefined, true)).params.at(-1)!.type);

describe.skipIf(spawnSync(pythonCommand(), ["--version"]).status !== 0)("the keys of a dict of options in Python", () => {
  const root = project({
    "forms.py": `
def norm(options):
    width = options.get("width", 2)
    if width < 1:
        raise ValueError("width must be positive")
    options["width"] = width
    return options


def asked(options):
    out = []
    if "upper" in options:
        out.append("U")
    if "lower" not in options:
        out.append("L")
    return out


def filled(options):
    options.setdefault("allowed", True)
    return "yes" if options["allowed"] else "no"


def clean(text, options=None):
    options = options or {}
    text = text.upper() if options.get("case") == "upper" else text
    return text.strip() if options.get("strip", True) else text
`,
    "other/__init__.py": "from . import check\n\n\ndef run(sql, **options):\n    options = check.validate(options)\n    return sql if options else ''\n",
    "other/check.py": "def validate(options):\n    if options.get('reindent', False) not in [True, False]:\n        raise ValueError('reindent')\n    return options\n",
  });

  it("are those that the function reads, with the kind of what stands in for a missing one", async () => {
    expect(await options(python, root, "forms.py", "norm")).toBe("{ width?: int }");
    expect(await options(python, root, "forms.py", "asked")).toBe("{ upper?: float, lower?: float }");
    expect(await options(python, root, "forms.py", "filled")).toBe("{ allowed?: bool }");
    expect(await options(python, root, "forms.py", "clean")).toBe("null|undefined|{ case?: str, strip?: bool }");
    expect(await options(python, root, "other/check.py", "validate")).toBe("{ reindent?: bool }");
  });
});

describe("the keys of an options object in JavaScript", () => {
  const root = project({
    "forms.js": `
exports.dot = function (text, opts) { opts = opts || {}; return text.padEnd(opts.width || 4, opts.fill || '.') }
exports.quoted = function (text, opts) { return text.padEnd(opts['width'] * 2, opts['fill'] || '.') }
exports.asked = function (text, opts) { return ('upper' in opts ? text.toUpperCase() : text) + (opts.hasOwnProperty('bang') ? '!' : '') + (Object.hasOwn(opts, 'dots') ? '..' : '') }
exports.taken = function (text, opts) { const { width = 3, fill = '.' } = opts || {}; return text.padEnd(width, fill) }
exports.inHeader = function (text, { width = 3, fill = '.' } = {}) { return text.padEnd(width, fill) }
`,
  });

  it("are those that the function reads, with the kind of what stands in for a missing one", async () => {
    expect(await options(node, root, "forms.js", "dot")).toBe("null|{ width?: float|null, fill?: null|str }");
    expect(await options(node, root, "forms.js", "quoted")).toBe("{ width: float, fill?: null|str }");
    expect(await options(node, root, "forms.js", "asked")).toBe("{ upper?: float, bang?: float, dots?: float }");
    expect(await options(node, root, "forms.js", "taken")).toBe("null|{ width?: float, fill?: str }");
    expect(await options(node, root, "forms.js", "inHeader")).toBe("undefined|{ width?: float, fill?: str }");
  });
});
