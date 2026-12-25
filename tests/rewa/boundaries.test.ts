// Boundary constants (`rewa coverage`): comparison literals from the
// TypeScript AST, their c-1/c/c+1 neighbors, gaps against recorded inputs and
// proposed fixture lines.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { boundaryGaps, comparisonConstants, proposedFixture, recordedNumbers } from "../../src/rewa/boundaries.js";
import { REWA } from "../../src/product.js";
import { REWA_COMMANDS, run } from "../../src/toolkit-cli.js";

const SOURCE = `export function inRange(ms: number): boolean {
  if (ms > 8640000000000000) return false;
  return ms >= -8_640_000_000_000_000;
}
function other(y: number) { return y < 3; }
`;

const root = mkdtempSync(join(tmpdir(), "rewa-boundaries-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("boundary constants", () => {
  it("finds the comparison literals of the named function only", () => {
    expect(comparisonConstants(SOURCE, "range.ts", "inRange")).toEqual([
      { value: 8640000000000000, line: 2, text: "ms > 8640000000000000", param: 0 },
      { value: -8640000000000000, line: 3, text: "ms >= -8_640_000_000_000_000", param: 0 },
    ]);
  });

  it("reports the neighbors no recorded case uses and proposes fixture lines for them", () => {
    const [upper] = comparisonConstants(SOURCE, "range.ts", "inRange");
    const recorded = recordedNumbers([{ t: "int", v: "8640000000000000" }, { t: "list", v: [{ t: "float", v: "nan" }] }]);
    const gaps = boundaryGaps([upper], recorded);
    expect(gaps.map((g) => g.missing)).toEqual([[8639999999999999, 8640000000000001]]);
    expect(proposedFixture(gaps, [-0], 1)).toEqual([
      '{"origin":"real","args":[{"t":"int","v":"8639999999999999"}]}',
      '{"origin":"real","args":[{"t":"int","v":"8640000000000001"}]}',
      '{"origin":"real","args":[{"t":"float","v":"-0"}]}',
    ]);
  });

  it("lists every boundary constant without a recorded case through rewa coverage", async () => {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "range.ts"), SOURCE);
    const contract = join(root, "contract.json");
    writeFileSync(contract, JSON.stringify({
      schema: "rewa.contract/1", id: "range", version: 1, job: "port", owner: { name: "t", may: [] },
      source: { repo: "src", commit: "0".repeat(40), language: "typescript" },
      target: { language: "go", toolchain: { name: "go", min: "1.21" } }, replaceSource: true,
      policy: { id: "p", version: 1, setOn: "2026-12-25", numeric: { mode: "exact", nanEqualsNan: true, signedZero: true, typeTagObservable: false }, errorMap: "pair-default", messages: "ignore", rationale: "test" },
      env: { zones: ["UTC"], locales: ["en-US"], clock: "fixed:2026-01-15T12:00:00.000Z", seed: 1 },
      obligations: [{ id: "RANGE-001", criticality: "required", surface: "function", entry: "range.ts#inRange", observe: ["outcome", "return.value"], oracle: null, check: "replay" }],
      exclude: [], deltas: [],
    }));
    let out = "";
    const fixture = join(root, "boundaries.jsonl");
    const code = await run(["coverage", "--contract", contract, "--fixture-out", fixture, "--json"], { out: (v) => { out += v; }, err: () => undefined }, REWA, undefined, { commands: REWA_COMMANDS, context: { cwd: root } });
    expect(code).toBe(0);
    const r = JSON.parse(out);
    expect(r).toMatchObject({ schema: "rewa.coverage/1", constants: 2, gaps: 2 });
    expect(r.entries[0].gaps[0].missing).toEqual([8639999999999999, 8640000000000000, 8640000000000001]);
    expect(r.entries[0].extras).toEqual(["9007199254740990", "9007199254740992", "-0", "NaN"]);
    expect(readFileSync(fixture, "utf8").trim().split("\n")).toHaveLength(10);
  });
});
