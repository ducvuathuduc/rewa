/**
 * Node adapter (task 12.1; Requirements 2.1, 3.3, 3.4).
 *
 * Tiny fixture projects written to a temp directory: a TypeScript source, a
 * JavaScript source typed with JSDoc, and TypeScript ports (one that builds,
 * one with a type error). Units run through the real harness/node/runner.mjs.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  NodeSourceAdapter,
  NodeTargetAdapter,
  SignatureCache,
  SignatureError,
  isTestPath,
  nodeMaxOldSpaceMb,
  nodeToolchain,
  retag,
  tscToolchain,
} from "../../src/adapters/lang/node.js";
import type { CaseEnv } from "../../src/adapters/types.js";
import { type Canonical, float, int, str } from "../../src/engine/canonical.js";
import type { CanonicalType, UnitSignature } from "../../src/engine/types.js";

const ENV: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };

let base: string;
let tsRoot: string;
let jsRoot: string;
let portOk: string;
let portBad: string;
let work: string;

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, ...rel.split("/"));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text, "utf-8");
  }
}

/** Every file under `root` with its mtime, to prove a checkout is left unchanged. */
function snapshot(root: string): string[] {
  const out: string[] = [];
  const visit = (d: string): void => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      const st = statSync(p);
      if (st.isDirectory()) visit(p);
      else out.push(`${relative(root, p)}:${st.size}:${st.mtimeMs}`);
    }
  };
  visit(root);
  return out;
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "twinport-node-adapter-"));
  tsRoot = join(base, "ts-src");
  jsRoot = join(base, "js-src");
  portOk = join(base, "port-ok");
  portBad = join(base, "port-bad");
  work = join(base, "work");

  write(tsRoot, {
    "src/util.ts": "export const twice = (n: number): number => n * 2;\n",
    "src/math.ts": [
      'import { twice } from "./util.js";',
      "export function add(a: number, b: number): number { return a + b; }",
      "export function half(n: bigint): bigint { return n / 2n; }",
      'export function greet(name: string, loud?: boolean): string { console.log("hi " + name); return loud ? name.toUpperCase() : name; }',
      "export async function later(x: number): Promise<number> { return twice(x); }",
      'export function boom(s: string): never { throw new RangeError("bad " + s); }',
      "export const scale = (xs: number[], k: number): number[] => xs.map((x) => x * k);",
      "function hidden(): number { return 1; }",
      "export const VERSION = 3;",
      "export function bag(o: { a: number }): number { return o.a + hidden(); }",
      "",
    ].join("\n"),
    "src/index.ts": 'export { add } from "./math.js";\n',
    "test/math.test.ts": [
      'import { add, greet as hello } from "../src/math.js";',
      "const x = 4;",
      "add(1, 2);",
      "add(0.5, -3);",
      "add(x, 1);",
      'hello("an");',
      'hello("bo", true);',
      "",
    ].join("\n"),
    "src/__tests__/m.spec.ts": [
      'import * as m from "../math";',
      "m.add(2, 2);",
      "m.add(...[1, 2]);",
      "m.scale([1, 2.5], 2);",
      "",
    ].join("\n"),
  });

  write(jsRoot, {
    "lib/calc.js": [
      "/**",
      " * @param {number[]} xs",
      " * @returns {number}",
      " */",
      "export function sum(xs) { return xs.reduce((a, b) => a + b, 0); }",
      "/**",
      " * @param {string} s",
      " * @returns {Map<string, number>}",
      " */",
      "export function counts(s) { const m = new Map(); for (const c of s) m.set(c, (m.get(c) ?? 0) + 1); return m; }",
      "export function noDoc(x) { return x; }",
      "",
    ].join("\n"),
    "__tests__/calc.test.js": [
      'import { sum, counts } from "../lib/calc.js";',
      "sum([1, 2.5]);",
      "sum(new Set([1]));",
      'counts("aab");',
      "counts(String(1));",
      "",
    ].join("\n"),
  });

  write(portOk, {
    "math.ts": [
      "export function add(a: number, b: number): number { return a + b; }",
      "export function half(n: bigint): bigint { return n / 2n; }",
      "",
    ].join("\n"),
  });
  write(portBad, { "math.ts": 'export function add(a: number, b: number): number { const s: number = "x"; return a + b + s; }\n' });
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

const sigOf = (file: string, symbol: string, params: Array<[string, CanonicalType]>, returns: CanonicalType): UnitSignature => ({
  unit: { file, symbol },
  params: params.map(([name, type]) => ({ name, type })),
  returns,
});

describe("TypeScript source", () => {
  it("discovers exported functions declared in each file, skipping tests, constants and re-exports", async () => {
    const a = new NodeSourceAdapter();
    const units = await a.discoverUnits(tsRoot);
    expect(units).toEqual([
      { file: "src/math.ts", symbol: "add" },
      { file: "src/math.ts", symbol: "bag" },
      { file: "src/math.ts", symbol: "boom" },
      { file: "src/math.ts", symbol: "greet" },
      { file: "src/math.ts", symbol: "half" },
      { file: "src/math.ts", symbol: "later" },
      { file: "src/math.ts", symbol: "scale" },
      { file: "src/util.ts", symbol: "twice" },
    ]);
  });

  it("reads signatures with the compiler API", async () => {
    const a = new NodeSourceAdapter();
    expect(await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "add" })).toEqual(
      { ...sigOf("src/math.ts", "add", [["a", { t: "float" }], ["b", { t: "float" }]], { t: "float" }), access: "named" },
    );
    expect((await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "half" })).returns).toEqual({ t: "int" });
    const greet = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "greet" });
    expect(greet.params[1]).toEqual({ name: "loud", type: { t: "union", of: [{ t: "undefined" }, { t: "bool" }] } });
    expect((await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "later" })).returns).toEqual({ t: "float" });
    expect((await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "scale" })).params[0].type).toEqual({ t: "list", of: { t: "float" } });
    const bag = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "bag" });
    expect(bag.params[0].type).toEqual({ t: "map", key: { t: "str" }, value: { t: "float" }, object: true, fields: [{ name: "a", type: { t: "float" } }] });
    await expect(a.readSignature(tsRoot, { file: "src/math.ts", symbol: "nope" })).rejects.toThrow(/exports no function nope/);
  });

  it("harvests all-literal calls from test files and counts the rest as skipped", async () => {
    const a = new NodeSourceAdapter();
    const add = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "add" });
    const r = await a.harvestRealInputs(tsRoot, add);
    // src/__tests__/m.spec.ts sorts before test/math.test.ts.
    expect(r.cases.map((c) => c.args)).toEqual([
      [float(2), float(2)],
      [float(1), float(2)],
      [float(0.5), float(-3)],
      [float(4), float(1)], // add(x, 1) with const x = 4
    ]);
    expect(r.cases.every((c) => c.origin === "real")).toBe(true);
    expect(r.skipped).toBe(1);

    const greet = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "greet" });
    const g = await a.harvestRealInputs(tsRoot, greet);
    expect(g.cases.map((c) => c.args)).toEqual([
      [str("an"), { t: "undefined" }],
      [str("bo"), { t: "bool", v: true }],
    ]);
    expect(g.skipped).toBe(0);
  });

  it("reports what the call did to a list with NaN and to values it needs as bigint", async () => {
    const a = new NodeSourceAdapter({ workDir: work });
    const root = join(base, "changes");
    write(root, {
      "index.ts": [
        "export function rotate(xs: number[]): void { xs.push(xs.shift()!); }",
        "export function bump(xs: bigint[]): void { xs.forEach((x, i) => { xs[i] = x + 1n; }); }",
        "export function tick(row: { id: bigint; seen: string[] }): bigint { row.seen.push(`${row.id}`); return row.id * 2n; }",
        "",
      ].join("\n"),
    });
    const after = async (symbol: string, arg: Canonical): Promise<unknown> => {
      const sig = await a.readSignature(root, { file: "index.ts", symbol });
      const o = await a.runCase(root, { ...sig, params: sig.params.map((p) => ({ ...p, mutable: true })) }, { origin: "generated", args: [arg] }, ENV);
      return o.kind === "return" ? { value: o.value, argument: o.mutated[0]!.value } : o;
    };
    try {
      expect(await after("rotate", { t: "list", v: [float(1.5), float(NaN)] })).toMatchObject({ argument: { t: "list", v: [float(NaN), float(1.5)] } });
      expect(await after("bump", { t: "list", v: [int(1), int(2)] })).toMatchObject({ argument: { t: "list", v: [int(2), int(3)] } });
      const row = (seen: Canonical[]): Canonical => ({ t: "map", v: [[str("id"), int(7)], [str("seen"), { t: "list", v: seen }]], object: true });
      expect(await after("tick", row([]))).toMatchObject({ value: int(14), argument: row([str("7")]) });
    } finally {
      a.dispose();
    }
  });

  it("runs Cases through the Node runner, retags numbers and leaves the checkout unchanged", async () => {
    const a = new NodeSourceAdapter({ workDir: work });
    const before = snapshot(tsRoot);
    try {
      const add = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "add" });
      expect(await a.runCase(tsRoot, add, { origin: "real", args: [float(1), float(2)] }, ENV)).toEqual({
        kind: "return",
        value: float(3),
        stdout: "",
        mutated: [],
      });
      const half = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "half" });
      expect(await a.runCase(tsRoot, half, { origin: "generated", args: [int(5)] }, ENV)).toMatchObject({ kind: "return", value: int(2) });
      const greet = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "greet" });
      expect(await a.runCase(tsRoot, greet, { origin: "real", args: [str("an"), { t: "bool", v: true }] }, ENV)).toEqual({
        kind: "return",
        value: str("AN"),
        stdout: "hi an\n",
        mutated: [],
      });
      const later = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "later" });
      expect(await a.runCase(tsRoot, later, { origin: "generated", args: [float(4)] }, ENV)).toMatchObject({ kind: "return", value: float(8) });
      const boom = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "boom" });
      expect(await a.runCase(tsRoot, boom, { origin: "generated", args: [str("z")] }, ENV)).toMatchObject({
        kind: "throw",
        error: { kind: "RangeError", message: "bad z" },
      });
      const scale = await a.readSignature(tsRoot, { file: "src/math.ts", symbol: "scale" });
      expect(await a.runCase(tsRoot, scale, { origin: "real", args: [{ t: "list", v: [float(1), float(2.5)] }, float(2)] }, ENV)).toMatchObject({
        kind: "return",
        value: { t: "list", v: [float(2), float(5)] },
      });
    } finally {
      a.dispose();
    }
    expect(snapshot(tsRoot)).toEqual(before);
  });
});

describe("JavaScript source with JSDoc", () => {
  it("reads JSDoc types, harvests literal calls and runs a Case", async () => {
    const a = new NodeSourceAdapter({ workDir: work });
    try {
      expect(await a.discoverUnits(jsRoot)).toEqual([
        { file: "lib/calc.js", symbol: "counts" },
        { file: "lib/calc.js", symbol: "noDoc" },
        { file: "lib/calc.js", symbol: "sum" },
      ]);
      const sum = await a.readSignature(jsRoot, { file: "lib/calc.js", symbol: "sum" });
      expect(sum).toEqual({ ...sigOf("lib/calc.js", "sum", [["xs", { t: "list", of: { t: "float" } }]], { t: "float" }), access: "named" });
      const counts = await a.readSignature(jsRoot, { file: "lib/calc.js", symbol: "counts" });
      expect(counts.returns).toEqual({ t: "map", key: { t: "str" }, value: { t: "float" } });
      await expect(a.readSignature(jsRoot, { file: "lib/calc.js", symbol: "noDoc" })).rejects.toThrow(/JSDoc/);

      const h = await a.harvestRealInputs(jsRoot, sum);
      expect(h.cases.map((c) => c.args)).toEqual([[{ t: "list", v: [float(1), float(2.5)] }], [{ t: "set", v: [float(1)] }]]);
      expect(h.skipped).toBe(0);
      const hc = await a.harvestRealInputs(jsRoot, counts);
      expect(hc.cases.map((c) => c.args)).toEqual([[str("aab")]]);
      expect(hc.skipped).toBe(1);

      expect(await a.runCase(jsRoot, sum, h.cases[0], ENV)).toMatchObject({ kind: "return", value: float(3.5) });
      expect(await a.runCase(jsRoot, counts, hc.cases[0], ENV)).toMatchObject({
        kind: "return",
        value: { t: "map", v: [[str("a"), float(2)], [str("b"), float(1)]] },
      });
    } finally {
      a.dispose();
    }
  });
});

describe("TypeScript target", () => {
  const addSig = sigOf("src/math.ts", "add", [["a", { t: "float" }], ["b", { t: "float" }]], { t: "float" });

  it("builds a port with tsc --noEmit and runs Cases against it", async () => {
    const t = new NodeTargetAdapter({ workDir: work });
    try {
      const b = await t.build(portOk);
      expect(b.exitCode, b.output).toBe(0);
      expect(await t.runCase(portOk, addSig, { origin: "real", args: [float(1), float(2)] }, ENV)).toMatchObject({ kind: "return", value: float(3) });
      // A Python int parameter typed int in the signature stays int.
      const halfSig = sigOf("src/math.py", "half", [["n", { t: "int" }]], { t: "int" });
      expect(await t.runCase(portOk, halfSig, { origin: "generated", args: [int(9)] }, ENV)).toMatchObject({ kind: "return", value: int(4) });
    } finally {
      t.dispose();
    }
  });

  it("reports a failing build with the tsc diagnostics", async () => {
    const t = new NodeTargetAdapter({ workDir: work });
    const b = await t.build(portBad);
    expect(b.exitCode).not.toBe(0);
    expect(b.output).toMatch(/TS2322/);
  });

  it("names a missing port file", async () => {
    const t = new NodeTargetAdapter({ workDir: work });
    const empty = join(base, "port-empty");
    mkdirSync(empty, { recursive: true });
    expect(await t.runCase(empty, addSig, { origin: "real", args: [float(1), float(2)] }, ENV)).toMatchObject({ kind: "missing" });
  });
});

describe("toolchains and helpers", () => {
  it("declares node and tsc as absolute executables that answer a version query without a shell", () => {
    for (const tc of [nodeToolchain("source"), tscToolchain("target")]) {
      expect(tc.versionQuery.command).toBe(process.execPath);
      const r = spawnSync(tc.versionQuery.command, tc.versionQuery.args, { shell: false, encoding: "utf-8" });
      expect(r.status, tc.name).toBe(0);
      expect(r.stdout).toMatch(/\d+\.\d+\.\d+/);
    }
  });

  it("classifies test paths", () => {
    expect(["a.test.ts", "x/a.spec.js", "test/a.ts", "src/__tests__/b.js", "fn/test.ts", "tests/c.mjs"].every(isTestPath)).toBe(true);
    expect(["src/a.ts", "src/testing.ts", "contest/a.ts"].some(isTestPath)).toBe(false);
  });

  it("retags int as float where only float is declared, at any depth", () => {
    fc.assert(
      fc.property(fc.maxSafeInteger(), (n) => {
        const v: Canonical = { t: "list", v: [int(n)] };
        expect(retag(v, { t: "list", of: { t: "float" } })).toEqual({ t: "list", v: [float(n)] });
        // Declared int, or both, leaves the value alone.
        expect(retag(int(n), { t: "int" })).toEqual(int(n));
        expect(retag(int(n), { t: "union", of: [{ t: "int" }, { t: "float" }] })).toEqual(int(n));
        // An integral float where only int is declared becomes int.
        expect(retag(float(n), { t: "int" })).toEqual(int(n));
      }),
    );
    expect(retag(float(0.5), { t: "int" })).toEqual(float(0.5));
    expect(retag(float(NaN), { t: "int" })).toEqual(float(NaN));
  });

  it("keeps an int that a binary64 cannot hold exactly instead of rounding it to a float", () => {
    expect(retag({ t: "int", v: "9007199254740993" }, { t: "float" })).toEqual({ t: "int", v: "9007199254740993" });
    expect(retag({ t: "int", v: "9007199254740992" }, { t: "float" })).toEqual({ t: "float", v: "9007199254740992" });
    const huge = "1" + "0".repeat(400);
    expect(retag({ t: "int", v: huge }, { t: "float" })).toEqual({ t: "int", v: huge });
    expect(retag({ t: "list", v: [{ t: "int", v: "-9007199254740993" }] }, { t: "list", of: { t: "float" } })).toEqual({
      t: "list",
      v: [{ t: "int", v: "-9007199254740993" }],
    });
  });
});

// ---------------------------------------------------------------------------
// Unit shapes of real-world sources (task 22.5 follow-up; Requirements 2.1, 3.3, 3.4).
// Synthetic projects under tests/fixtures/node-patterns/, one per shape.

const PATTERNS = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "node-patterns");
const pattern = (name: string): string => join(PATTERNS, name);
const memberTags = (t: CanonicalType): string[] => (t.t === "union" ? t.of.map((m) => m.t) : [t.t]).sort();

describe("Node source: Unit shapes", () => {
  let patternWork: string;
  beforeAll(() => {
    patternWork = mkdtempSync(join(tmpdir(), "twinport-node-patterns-"));
  });
  afterAll(() => {
    rmSync(patternWork, { recursive: true, force: true });
  });
  const adapter = (): NodeSourceAdapter => new NodeSourceAdapter({ workDir: patternWork });

  it("omits a trailing optional parameter with no Canonical form and never passes it", async () => {
    const root = pattern("ts-options");
    const before = snapshot(root);
    const a = adapter();
    try {
      const sig = await a.readSignature(root, { file: "src/pad.ts", symbol: "pad" });
      expect(sig.params).toEqual([{ name: "s", type: { t: "str" } }]);
      expect(sig.omitted).toEqual(["options (a function has no form in another language)"]);
      expect(sig.inferred).toBeUndefined();
      const h = await a.harvestRealInputs(root, sig);
      expect(h.cases).toEqual([{ origin: "real", args: [str("a")] }]);
      expect(h.skipped).toBe(1);
      const obs = await a.runCase(root, sig, { origin: "real", args: [str("a")] }, ENV);
      expect(obs).toMatchObject({ kind: "return", value: str("...a") });
      // One in front of others keeps its place, and its default.
      const mid = await a.readSignature(root, { file: "src/bad.ts", symbol: "mid" });
      expect(mid.params).toEqual([{ name: "n", type: { t: "float" } }]);
      expect(await a.runCase(root, mid, { origin: "real", args: [float(3)] }, ENV)).toMatchObject({ kind: "return", value: float(3) });
    } finally {
      a.dispose();
    }
    expect(snapshot(root)).toEqual(before);
  });

  it("reads an untyped options object from the object a test passes", async () => {
    const root = pattern("js-options");
    const a = adapter();
    try {
      const sig = await a.readSignature(root, { file: "index.js", symbol: "label" });
      expect(sig.params[0]).toEqual({ name: "n", type: { t: "float" } });
      // One call of the test leaves the options out.
      expect(sig.params[1]).toMatchObject({ name: "options", type: { t: "union", of: [{ t: "map", object: true, fields: [{ name: "plus", type: { t: "bool" } }] }, { t: "undefined" }] } });
      expect(sig.inferred).toEqual(["n", "options"]);
      const h = await a.harvestRealInputs(root, sig);
      expect(h.cases.map((c) => c.args.length)).toContain(2);
      const plus = h.cases.find((c) => c.args.length === 2 && c.args[1].t === "map")!;
      expect(await a.runCase(root, sig, plus, ENV)).toMatchObject({ kind: "return", value: str("+2") });
    } finally {
      a.dispose();
    }
  });

  it("infers an unknown parameter from test-call values and fixture evidence", async () => {
    const root = pattern("ts-unknown");
    const a = adapter();
    try {
      const sig = await a.readSignature(root, { file: "src/check.ts", symbol: "isNumberLike" });
      expect(memberTags(sig.params[0].type)).toEqual(["float", "null", "str"]);
      expect(sig.inferred).toEqual(["v"]);
      const withDate = await a.readSignature(root, { file: "src/check.ts", symbol: "isNumberLike" }, [
        { origin: "real", args: [{ t: "datetime", v: { ms: "0" } }] },
      ]);
      expect(memberTags(withDate.params[0].type)).toEqual(["datetime", "float", "null", "str"]);
      const obs = await a.runCase(root, withDate, { origin: "real", args: [{ t: "datetime", v: { ms: "0" } }] }, ENV);
      expect(obs).toMatchObject({ kind: "return", value: { t: "bool", v: true } });
      expect(await a.runCase(root, withDate, { origin: "real", args: [float(Number.NaN)] }, ENV)).toMatchObject({ kind: "return", value: { t: "bool", v: false } });
      await expect(a.readSignature(root, { file: "src/check.ts", symbol: "untouched" })).rejects.toThrow(/nothing in the code or its tests shows what/);
    } finally {
      a.dispose();
    }
  });

  it("counts a non-literal new Date(...) test-call argument as datetime evidence only", async () => {
    const root = pattern("ts-unknown-date");
    const a = adapter();
    try {
      const sig = await a.readSignature(root, { file: "src/valid.ts", symbol: "looksValid" });
      expect(memberTags(sig.params[0].type)).toEqual(["datetime", "float", "null"]);
      expect(sig.inferred).toEqual(["v"]);
      const h = await a.harvestRealInputs(root, sig);
      expect(h.cases).toEqual([
        { origin: "real", args: [float(Number.NaN)] },
        { origin: "real", args: [{ t: "null" }] },
      ]);
      expect(h.skipped).toBe(2);
      const obs = await a.runCase(root, sig, { origin: "real", args: [{ t: "datetime", v: { ms: "0" } }] }, ENV);
      expect(obs).toMatchObject({ kind: "return", value: { t: "bool", v: true } });
    } finally {
      a.dispose();
    }
  });

  it("runs a top-level function a CommonJS module does not export, when the Unit names it", async () => {
    const root = pattern("cjs-hidden");
    const before = snapshot(root);
    const a = adapter();
    try {
      const sig = await a.readSignature(root, { file: "index.js", symbol: "toLen" });
      expect(sig.params).toEqual([{ name: "s", type: { t: "str" } }]);
      expect(sig.returns).toEqual({ t: "float" });
      expect(await a.runCase(root, sig, { origin: "real", args: [str("abcd")] }, ENV)).toMatchObject({ kind: "return", value: float(4) });
    } finally {
      a.dispose();
    }
    expect(snapshot(root)).toEqual(before);
  });

  it("resolves a default export by its function name and keeps a bigint an int", async () => {
    const root = pattern("esm-default");
    const a = adapter();
    try {
      const sig = await a.readSignature(root, { file: "index.js", symbol: "twice" });
      expect(sig.params[0].type).toEqual({ t: "float" });
      expect(sig.inferred).toEqual(["n"]);
      // The checker reads the return as number | bigint, so an integral number comes back as an int.
      expect(memberTags(sig.returns)).toEqual(["float", "int"]);
      const h = await a.harvestRealInputs(root, sig);
      expect(h.cases.map((c) => c.args)).toEqual([[float(3)], [float(-0.5)]]);
      expect(await a.runCase(root, sig, { origin: "real", args: [float(3)] }, ENV)).toMatchObject({ kind: "return", value: int(6) });
      expect(await a.runCase(root, sig, { origin: "real", args: [float(-0.5)] }, ENV)).toMatchObject({ kind: "return", value: int(-1) });
      const both = await a.readSignature(root, { file: "index.js", symbol: "twice" }, [{ origin: "real", args: [int(5)] }]);
      expect(memberTags(both.params[0].type)).toEqual(["float", "int"]);
      expect(await a.runCase(root, both, { origin: "real", args: [int(5)] }, ENV)).toMatchObject({ kind: "return", value: int(10) });
      expect(await a.runCase(root, both, { origin: "real", args: [float(5)] }, ENV)).toMatchObject({ kind: "return", value: { t: "int", v: "10" } });
    } finally {
      a.dispose();
    }
  });

  it("resolves module.exports = name and exports.name = function in CommonJS files", async () => {
    const root = pattern("cjs-module-exports");
    const a = adapter();
    try {
      const sig = await a.readSignature(root, { file: "whole.js", symbol: "toWhole" }, [
        { origin: "real", args: [str("5.6")] },
        { origin: "real", args: [float(-5.6)] },
      ]);
      expect(memberTags(sig.params[0].type)).toEqual(["float", "str"]);
      expect(await a.runCase(root, sig, { origin: "real", args: [str("5.6")] }, ENV)).toMatchObject({ kind: "return", value: float(5) });
      expect(await a.runCase(root, sig, { origin: "real", args: [float(-5.6)] }, ENV)).toMatchObject({ kind: "return", value: float(-5) });
      const half = await a.readSignature(root, { file: "named.js", symbol: "half" });
      expect(half.params).toEqual([{ name: "n", type: { t: "float" } }]);
      expect(await a.runCase(root, half, { origin: "real", args: [float(3)] }, ENV)).toMatchObject({ kind: "return", value: float(1.5) });
    } finally {
      a.dispose();
    }
  });

  it("runs an ES module whose relative imports are extensionless or name a directory", async () => {
    const root = pattern("esm-extensionless");
    const a = adapter();
    try {
      const sig = await a.readSignature(root, { file: "lib/main.js", symbol: "sum" });
      expect(sig.params.map((p) => p.type)).toEqual([{ t: "float" }, { t: "float" }]);
      const h = await a.harvestRealInputs(root, sig);
      expect(h.cases).toEqual([{ origin: "real", args: [float(1), float(2)] }]);
      expect(await a.runCase(root, sig, h.cases[0], ENV)).toMatchObject({ kind: "return", value: float(13) });
    } finally {
      a.dispose();
    }
  });
});

describe("literal types", () => {
  const FILE = "types.ts";
  let root: string;
  beforeAll(() => {
    root = join(base, "literals");
    write(root, {
      [FILE]: [
        'type Id = string & { readonly __brand: "Id" };',
        "type Named = { name: string } & { size?: 4 | 8 };",
        'type Shape = { kind: "circle"; r: number } | { kind: "box"; w: number };',
        "type Flag = { on: true; level: number } | { on: false };",
        'export function order(way: "asc" | "desc", width: 4 | 8 = 4): string { return way + width; }',
        'export function wide(way: "asc" | string): string { return way; }',
        "export function yes(only: true): boolean { return only; }",
        "export function id(value: Id): string { return value; }",
        "export function named(value: Named): string { return value.name; }",
        "export function shape(value: Shape): string { return value.kind; }",
        "export function flag(value: Flag): boolean { return value.on; }",
        "export function each(xs: number[], fn: (x: number) => void, ...more: string[]): void { xs.forEach(fn); more.length = 0; }",
        "",
      ].join("\n"),
    });
  });
  const params = async (symbol: string): Promise<CanonicalType[]> => (await new NodeSourceAdapter().readSignature(root, { file: FILE, symbol })).params.map((p) => p.type);
  const fieldsOf = (t: CanonicalType): Record<string, CanonicalType> => Object.fromEntries((t.t === "map" ? t.fields ?? [] : []).map((f) => [f.name, f.type]));

  it("are the only values a parameter takes", async () => {
    expect(await params("order")).toEqual([
      { t: "str", values: ["asc", "desc"] },
      { t: "union", of: [{ t: "undefined" }, { t: "float", values: ["4", "8"] }] },
    ]);
    expect(await params("wide")).toEqual([{ t: "str" }]);
    expect(await params("yes")).toEqual([{ t: "bool", values: ["true"] }]);
  });

  it("read a branded text as a text and an intersection as one object", async () => {
    expect(await params("id")).toEqual([{ t: "str" }]);
    expect(fieldsOf((await params("named"))[0])).toEqual({ name: { t: "str" }, size: { t: "float", values: ["4", "8"] } });
  });

  it("keep the tag of each member of a union, a text or a boolean", async () => {
    const members = async (symbol: string, tag: string): Promise<unknown[]> => {
      const [t] = await params(symbol);
      return (t.t === "union" ? t.of : []).map((m) => ({ tag: fieldsOf(m)[tag], others: Object.keys(fieldsOf(m)).filter((k) => k !== tag) }));
    };
    expect(await members("shape", "kind")).toEqual(expect.arrayContaining([
      { tag: { t: "str", values: ["circle"] }, others: ["r"] },
      { tag: { t: "str", values: ["box"] }, others: ["w"] },
    ]));
    expect(await members("flag", "on")).toEqual(expect.arrayContaining([
      { tag: { t: "bool", values: ["true"] }, others: ["level"] },
      { tag: { t: "bool", values: ["false"] }, others: [] },
    ]));
  });

  it("are read parameter by parameter, a function as one without a form", () => {
    expect(new SignatureCache().parameters(join(root, FILE), "each")).toEqual([
      { name: "xs", optional: false, rest: false, callback: false, form: { t: "list", of: { t: "float" } } },
      { name: "fn", optional: false, rest: false, callback: true },
      { name: "more", optional: false, rest: true, callback: false, form: { t: "list", of: { t: "str" } } },
    ]);
    expect(new SignatureCache().parameters(join(root, FILE), "Shape")).toBeUndefined();
  });
});

describe("signature reading over many Unit files", () => {
  it("reads the same signatures after the per-file Program cache evicts (bounded cache, shared parsed files)", async () => {
    const root = mkdtempSync(join(tmpdir(), "twinport-many-units-"));
    try {
      const files: Record<string, string> = { "src/shared.ts": "export const base = 10;\n" };
      for (let i = 0; i < 9; i++) files[`src/f${i}.ts`] = `import { base } from "./shared.ts";\nexport function f${i}(n: number, s: string): number { return n + base + s.length + ${i}; }\n`;
      write(root, files);
      const src = new NodeSourceAdapter();
      try {
        const units = await src.discoverUnits(root);
        expect(units.map((u) => u.symbol).sort()).toEqual(Array.from({ length: 9 }, (_, i) => `f${i}`));
        const first = await src.readSignature(root, { file: "src/f0.ts", symbol: "f0" });
        for (const u of units) await src.readSignature(root, u);
        const again = new NodeSourceAdapter();
        try {
          expect(await again.readSignature(root, { file: "src/f0.ts", symbol: "f0" })).toEqual(first);
        } finally {
          again.dispose();
        }
        expect(first.params.map((p) => p.type)).toEqual([{ t: "float" }, { t: "str" }]);
      } finally {
        src.dispose();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("the heap limit of a Node runner", () => {
  it("is 2 GB by default, and an environment variable changes it", () => {
    expect(nodeMaxOldSpaceMb({})).toBe(2048);
    expect(nodeMaxOldSpaceMb({ REWA_NODE_MAX_OLD_SPACE_MB: "512" })).toBe(512);
    for (const bad of ["", "0", "-1", "1.5", "64", "lots", "999999999"]) expect(nodeMaxOldSpaceMb({ REWA_NODE_MAX_OLD_SPACE_MB: bad })).toBe(2048);
  });
});
