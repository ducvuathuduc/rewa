// A function that looks for a fixed text answers nothing to all others, so its
// inputs hold that text: alone, and where the function looks for it.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { lookedFor } from "../../src/adapters/lang/literals.js";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource } from "../../src/adapters/lang/python.js";
import type { CaseEnv, SourceAdapter } from "../../src/adapters/types.js";
import { planForSource } from "../../src/engine/fuzzer.js";
import { removeTemp } from "../../src/temp.js";

const root = mkdtempSync(join(tmpdir(), "rewa-looked-for-"));
const node = new NodeSourceAdapter();
const ENV: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
writeFileSync(join(root, "marks.py"), `def attribute(key: str):
    if key.startswith("attr[") and key.endswith("]"):
        return key[5:-1].lower()
    return None


def guess(key):
    if key.startswith("attr[") and key.endswith("]"):
        return key[5:-1].lower()
    return None
`);
writeFileSync(join(root, "marks.js"), `/** @param {string} key @returns {string | null} */
exports.attribute = (key) => (key.startsWith("attr[") && key.endsWith("]") ? key.slice(5, -1).toLowerCase() : null);
exports.guess = (key) => (key.startsWith("attr[") && key.endsWith("]") ? key.slice(5, -1).toLowerCase() : null);
`);
afterAll(() => {
  node.dispose();
  removeTemp(root);
});

/** How many different answers the inputs of a plan get. */
async function answers(source: SourceAdapter, file: string, symbol: string): Promise<number> {
  const signature = await source.readSignature(root, { file, symbol }, undefined, true);
  const { cases } = await planForSource(source, root, signature, { seed: 1, caseBudget: 60 });
  const seen = await source.runCases!(root, signature, cases, ENV);
  return new Set(seen.map((o) => (o?.kind === "return" ? JSON.stringify(o.value) : "none"))).size;
}

describe("a text that a function looks for", () => {
  it("stands at the start, at the end and inside of longer texts", () => {
    const found = lookedFor(`if key.startswith("attr[") and key.endswith("]"): pass\nif "://" in url: pass`);
    expect(found).toEqual(expect.arrayContaining(["attr[Ab 1]", "attr[]", "attr[Ab 1", "Ab 1]", "Ab 1://b", "://b"]));
    expect(lookedFor("if (s.indexOf('=>') > 0 || s.slice(0, 2) === '--' || name[0] === '_') return;")).toEqual(expect.arrayContaining(["Ab 1=>b", "--Ab 1", "_Ab 1"]));
    expect(lookedFor(`url.startswith(("http://", "https://"))`)).toEqual(expect.arrayContaining(["http://Ab 1", "https://Ab 1"]));
    expect(lookedFor("return a + b")).toEqual([]);
    // REWA hides what looks like a secret, so such a text would come back changed.
    expect(lookedFor(`if (header.startsWith("Bearer ")) return 1`)).toEqual([]);
  });

  it("is in the inputs of a function in Python and in JavaScript, also of one without types", { timeout: 120_000 }, async () => {
    for (const [source, file] of [[createPythonSource(), "marks.py"], [node, "marks.js"]] as const) {
      expect([file, await answers(source, file, "attribute")]).toEqual([file, expect.any(Number)]);
      expect(await answers(source, file, "attribute")).toBeGreaterThan(2);
      expect(await answers(source, file, "guess")).toBeGreaterThan(2);
    }
  });
});
