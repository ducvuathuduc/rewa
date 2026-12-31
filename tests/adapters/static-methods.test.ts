// Static methods of TypeScript and JavaScript originals are functions `Class.method`.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { NodeSourceAdapter, NodeTargetAdapter } from "../../src/adapters/lang/node.js";
import type { CaseEnv } from "../../src/adapters/types.js";
import { float, list, str } from "../../src/engine/canonical.js";

const ENV: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const base = mkdtempSync(join(tmpdir(), "rewa-static-methods-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

function write(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) {
    const p = join(root, ...rel.split("/"));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, text, "utf-8");
  }
}

const POINT = `export class Point {
  constructor(public x: number, public y: number) {}
  static parse(text: string): string { return "point " + text.trim(); }
  static zero(): number { return 0; }
  norm(): number { return this.x * this.x + this.y * this.y; }
}
`;

describe("static methods of JavaScript and TypeScript originals", () => {
  it("lists TypeScript static methods as functions and keeps instance methods", async () => {
    const root = join(base, "ts");
    write(root, { "src/point.ts": POINT });
    const source = new NodeSourceAdapter({ methods: true });
    try {
      const units = await source.discoverUnits(root);
      expect(units.map((u) => u.symbol).sort()).toEqual(["Point.norm", "Point.parse", "Point.zero"]);
      const parse = await source.readSignature(root, { file: "src/point.ts", symbol: "Point.parse" });
      expect(parse.calls).toBeUndefined();
      expect(parse.params.map((p) => [p.name, p.type.t])).toEqual([["text", "str"]]);
      expect(parse.returns.t).toBe("str");
      const parseOut = await source.runCases!(root, parse, [{ origin: "generated", args: [str(" a ")] }], ENV);
      expect(parseOut[0]).toMatchObject({ kind: "return", value: str("point a") });
      const zero = await source.readSignature(root, { file: "src/point.ts", symbol: "Point.zero" });
      expect(zero.params).toEqual([]);
      const zeroOut = await source.runCases!(root, zero, [{ origin: "generated", args: [] }], ENV);
      expect(zeroOut[0]).toMatchObject({ kind: "return", value: { t: "float", v: "0" } });
      const norm = await source.readSignature(root, { file: "src/point.ts", symbol: "Point.norm" });
      expect(norm.calls).toBe(2);
      const normOut = await source.runCases!(root, norm, [{ origin: "generated", args: [float(3), float(4), list([])] }], ENV);
      expect(normOut[0]).toMatchObject({ kind: "return", value: { t: "float", v: "25" } });
    } finally {
      source.dispose();
    }
  }, 60_000);

  it("lists JavaScript static methods as functions", async () => {
    const root = join(base, "js");
    write(root, {
      "point.js": `class Point {
  constructor(x, y) { this.x = x; this.y = y }
  /** @param {string} text @returns {string} */
  static parse(text) { return "point " + text.trim() }
  norm() { return this.x * this.x + this.y * this.y }
}
module.exports = { Point };
`,
    });
    const source = new NodeSourceAdapter({ methods: true });
    try {
      const units = await source.discoverUnits(root);
      expect(units.map((u) => u.symbol).sort()).toEqual(["Point.norm", "Point.parse"]);
      const parse = await source.readSignature(root, { file: "point.js", symbol: "Point.parse" });
      expect(parse.calls).toBeUndefined();
      expect(parse.params.map((p) => p.name)).toEqual(["text"]);
      const out = await source.runCases!(root, parse, [{ origin: "generated", args: [str(" b ")] }], ENV);
      expect(out[0]).toMatchObject({ kind: "return", value: str("point b") });
    } finally {
      source.dispose();
    }
  }, 60_000);

  it("compares a port with the static method and fails a port without it", async () => {
    const root = join(base, "src2");
    write(root, { "src/point.ts": POINT });
    const withStatic = join(base, "port-with");
    const without = join(base, "port-without");
    write(withStatic, { "src/point.ts": POINT });
    write(without, { "src/point.ts": "export class Point {\n  constructor(public x: number, public y: number) {}\n  norm(): number { return this.x * this.x + this.y * this.y; }\n}\n" });
    const source = new NodeSourceAdapter({ methods: true });
    const target = new NodeTargetAdapter({ workDir: join(base, "work") });
    try {
      const parse = await source.readSignature(root, { file: "src/point.ts", symbol: "Point.parse" });
      const cs = { origin: "generated" as const, args: [str(" a ")] };
      expect((await target.build(withStatic)).exitCode).toBe(0);
      expect((await target.build(without)).exitCode).toBe(0);
      expect(await target.runCase(withStatic, parse, cs, ENV)).toMatchObject({ kind: "return", value: str("point a") });
      const missing = await target.runCase(without, parse, cs, ENV);
      expect(missing.kind).not.toBe("return");
      expect(missing.kind === "missing" && missing.reason).toContain("has no symbol Point.parse");
      const norm = await source.readSignature(root, { file: "src/point.ts", symbol: "Point.norm" });
      expect(await target.runCase(withStatic, norm, { origin: "generated", args: [float(3), float(4), list([])] }, ENV)).toMatchObject({
        kind: "return",
        value: { t: "float", v: "25" },
      });
    } finally {
      source.dispose();
      target.dispose();
    }
  }, 60_000);
});
