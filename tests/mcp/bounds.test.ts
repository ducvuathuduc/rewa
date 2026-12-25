// Bounded tool results (W09): a result larger than 24 KiB is cut to valid
// JSON that fits, lists each cut under `truncated`, points to the full data
// with `next`, and structuredContent equals the text.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RESULT_TEXT_LIMIT, boundResult } from "../../src/mcp/bounds.js";
import { createTwinportMcp } from "../../src/mcp/server.js";

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rewa-mcp-bounds-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const divergences = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ case: [{ t: "num", v: i }], kind: "value", source: { kind: "return", value: { t: "str", v: "x".repeat(100) } }, target: { kind: "return", value: { t: "str", v: "y".repeat(100) } } }));

describe("boundResult", () => {
  it("leaves a small result unchanged", () => {
    const small = { status: "ok", tool: "gate", divergenceCount: 1 };
    expect(boundResult(small)).toBe(small);
  });

  it("cuts a 200 KB result to valid JSON under 24 KiB with truncated and next", () => {
    const big = { status: "ok", tool: "gate", reportPath: "/runs/r/reports/u.parity.json", divergences: divergences(800), log: "z".repeat(40_000) };
    expect(JSON.stringify(big).length).toBeGreaterThan(200_000);
    const out = boundResult(big) as Record<string, unknown>;
    const text = JSON.stringify(out);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(RESULT_TEXT_LIMIT);
    expect(JSON.parse(text)).toEqual(out);
    expect(out).toMatchObject({ status: "ok", tool: "gate", next: { tool: "parity_report", arguments: { reportPath: big.reportPath } } });
    const cuts = out.truncated as { field: string; total: number; shown: number }[];
    expect(cuts.find((c) => c.field === "divergences")).toMatchObject({ total: 800 });
    expect((out.divergences as unknown[]).length).toBe(cuts.find((c) => c.field === "divergences")!.shown);
    expect(out.divergences).toEqual(big.divergences.slice(0, (out.divergences as unknown[]).length));
  });
});

describe("handleCall bounds", () => {
  it("returns a 200 KB parity report within 24 KiB, with structuredContent equal to the text", async () => {
    const reportPath = join(dir, "big.parity.json");
    writeFileSync(reportPath, JSON.stringify({ verdict: "failed", divergenceCount: 900, divergences: divergences(900) }));
    const mcp = createTwinportMcp({ approved: false, cwd: dir, runsDir: join(dir, "runs"), keyValues: [], log: () => {} });
    try {
      const r = await mcp.handleCall("parity_report", { reportPath });
      const text = (r.content[0] as { text: string }).text;
      expect(Buffer.byteLength(text)).toBeLessThanOrEqual(RESULT_TEXT_LIMIT);
      expect(JSON.parse(text)).toEqual(r.structuredContent);
      expect(r.structuredContent).toMatchObject({ status: "ok", tool: "parity_report", report: { verdict: "failed", divergenceCount: 900 } });
      expect((r.structuredContent!.truncated as { field: string }[]).map((c) => c.field)).toContain("report.divergences");
    } finally {
      await mcp.close();
    }
  });
});
