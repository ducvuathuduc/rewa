// A parameter that the program reads as a regular expression: its port gets
// another engine, so the patterns on which engines differ are tried with texts
// that show it.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter } from "../../src/adapters/lang/node.js";
import { createPythonSource } from "../../src/adapters/lang/python.js";
import type { CaseEnv, InputDictionary, SourceAdapter } from "../../src/adapters/types.js";
import type { Canonical } from "../../src/engine/canonical.js";
import { planCases } from "../../src/engine/fuzzer.js";
import type { UnitSignature } from "../../src/engine/types.js";
import { removeTemp } from "../../src/temp.js";

const ENV: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-regex-"));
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

/** Without the texts of the whole file: there the wrong ports stand beside the original and say what they do. */
const inputs = (s: UnitSignature, dictionary: InputDictionary): Canonical[][] => planCases(s, { seed: 3, caseBudget: 60, dictionary: { ...dictionary, strings: [] } }).cases.map((c) => c.args);
/** The names of the functions that answer one of the calls in another way than the original does. */
async function differing(a: SourceAdapter, root: string, s: UnitSignature, calls: Canonical[][], ports: readonly string[]): Promise<string[]> {
  const answers = async (symbol: string): Promise<string[]> =>
    (await a.runCases!(root, { ...s, unit: { ...s.unit, symbol } }, calls.map((args) => ({ origin: "generated" as const, args })), ENV)).map((o) => JSON.stringify(o?.kind === "return" ? o.value : o?.kind));
  const own = await answers(s.unit.symbol);
  const out: string[] = [];
  for (const port of ports) if ((await answers(port)).some((x, i) => x !== own[i])) out.push(port);
  return out;
}

describe("a pattern that a Python function is given", () => {
  const root = project({
    "find.py": `
import re


def find(pattern: str, text: str) -> list[str | None]:
    return [g for m in re.finditer(pattern, text) for g in [m[0], *m.groups()]]


def right(pattern: str, text: str) -> list[str | None]:
    rule = re.compile(pattern)
    out, at = [], 0
    while (m := rule.search(text, at)) and at <= len(text):
        return find(pattern, text)
    return out


def one_line(pattern: str, text: str) -> list[str | None]:
    return find(pattern.replace("(?m)", ""), text)


def ascii_only(pattern: str, text: str) -> list[str | None]:
    return find(pattern.replace("\\\\d", "[0-9]"), text)


def literal_braces(pattern: str, text: str) -> list[str | None]:
    return find(pattern.replace("{,", "\\\\{,"), text)


def very_end(pattern: str, text: str) -> list[str | None]:
    return find(pattern.replace("$", "\\\\Z"), text)


def other_folding(pattern: str, text: str) -> list[str | None]:
    return [g for g in find(pattern, text) if g != "\\u212a"]


def empty_groups(pattern: str, text: str) -> list[str | None]:
    return [g or "" for g in find(pattern, text)]


def longest(pattern: str, text: str) -> list[str | None]:
    return find(pattern.replace("(a|ab)", "(ab|a)"), text)


def replaced(text: str, what: str) -> str:
    return change(text, what)


def change(text: str, rule: str) -> str:
    return re.sub(rule, "<>", text)


def safe(pattern: str, text: str) -> str:
    try:
        return str(bool(re.search(pattern, text)))
    except re.error:
        return "bad pattern"


def lenient(pattern: str, text: str) -> str:
    try:
        return str(bool(re.search(pattern, text)))
    except re.error:
        return "False"


def word(word: str, text: str) -> bool:
    return re.search(re.escape(word), text) is not None
`,
  });
  const WRONG = ["one_line", "ascii_only", "literal_braces", "very_end", "other_folding", "empty_groups", "longest"];

  it("is tried with what engines do differently, which finds wrong ports that nothing else finds", async () => {
    const s = await python.readSignature(root, { file: "find.py", symbol: "find" });
    const { pairs, ...others } = await python.harvestDictionary!(root, s);
    expect(new Set(pairs!.map((p) => p.param))).toEqual(new Set([0]));
    expect(pairs!.length).toBeGreaterThan(35);
    expect(await differing(python, root, s, inputs(s, { ...others, pairs }), ["right", ...WRONG])).toEqual(WRONG);
    expect(await differing(python, root, s, inputs(s, others), WRONG)).toEqual([]);
  });

  it("is found through a helper, and is not a word that is only looked for", async () => {
    const pairs = async (symbol: string): Promise<InputDictionary["pairs"]> => (await python.harvestDictionary!(root, await python.readSignature(root, { file: "find.py", symbol }))).pairs;
    expect(new Set((await pairs("replaced"))!.map((p) => p.param))).toEqual(new Set([1]));
    expect(await pairs("word")).toBeUndefined();
  });

  it("is an invalid one only where the program answers that itself", async () => {
    const s = await python.readSignature(root, { file: "find.py", symbol: "safe" });
    const dictionary = await python.harvestDictionary!(root, s);
    expect(dictionary.pairs!.map((p) => p.text)).toContain("[b-a]");
    expect(await differing(python, root, s, inputs(s, dictionary), ["lenient"])).toEqual(["lenient"]);
    const plain = await python.harvestDictionary!(root, await python.readSignature(root, { file: "find.py", symbol: "find" }));
    expect(plain.pairs!.map((p) => p.text)).not.toContain("[b-a]");
    // The engine of the original knows every other one.
    const known = plain.pairs!.flatMap((p) => p.others.map((text) => [{ t: "str" as const, v: p.text }, { t: "str" as const, v: text }]));
    const find = await python.readSignature(root, { file: "find.py", symbol: "find" });
    const seen = await python.runCases!(root, find, known.map((args) => ({ origin: "generated" as const, args })), ENV);
    expect(known.filter((_, i) => seen[i]?.kind !== "return").map(([p]) => p!.v)).toEqual([]);
  });
});

describe("a pattern that a JavaScript function is given", () => {
  const root = project({
    "find.ts": `
export function find(text: string, pattern: string): (string | null)[] {
  return [...text.matchAll(new RegExp(pattern, "g"))].flatMap((m) => [...m].map((g) => g ?? null));
}
export function dotAll(text: string, pattern: string): (string | null)[] {
  return [...text.matchAll(new RegExp(pattern, "gs"))].flatMap((m) => [...m].map((g) => g ?? null));
}
export function count(text: string, pattern: string): (string | null)[] {
  return find(text, pattern.replace("{,", "{0,"));
}
export function first(text: string, what: string): string { return text.match(what)?.[0] ?? ""; }
`,
  });

  it("is tried with those that its own engine knows", async () => {
    const s = await node.readSignature(root, { file: "find.ts", symbol: "find" });
    const { pairs, ...others } = await node.harvestDictionary(root, s);
    expect(new Set(pairs!.map((p) => p.param))).toEqual(new Set([1]));
    expect(pairs!.some((p) => p.text.includes("(?i)") || p.text.includes("(?P<"))).toBe(false);
    expect(await differing(node, root, s, inputs(s, { ...others, pairs }), ["dotAll", "count"])).toEqual(["dotAll", "count"]);
    expect(await differing(node, root, s, inputs(s, others), ["dotAll", "count"])).toEqual([]);
    expect((await node.harvestDictionary(root, await node.readSignature(root, { file: "find.ts", symbol: "first" }))).pairs).toBeDefined();
  });
});
