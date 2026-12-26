// Progress of a running gate: phase lines in a log, one changing line on a
// terminal, and rising values with a total over MCP.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineRunResult } from "../../src/engine/engine-run.js";
import { callProgress } from "../../src/mcp/server.js";
import { gateProgressMessage } from "../../src/mcp/tools.js";
import { type GateProgress, trackGate } from "../../src/port-project/package-gate.js";
import { progressLine } from "../../src/toolkit-cli/gate-progress.js";

const same = { status: "verdict", report: { divergenceCount: 0 } } as unknown as EngineRunResult;
const differs = { status: "verdict", report: { divergenceCount: 2 } } as unknown as EngineRunResult;

/** Four functions: two match, one differs, one cannot be read. Two workers build. */
function play(tell: (p: GateProgress) => void, ok = true): void {
  const t = trackGate(4, tell);
  t.compared(undefined);
  t.building();
  t.building();
  t.built(ok, 2_140);
  t.compared(same);
  t.built(ok, 9_000);
  t.compared(differs);
  t.compared(same);
}

describe("progress line", () => {
  it("prints one line per phase in a pipe", () => {
    let out = "";
    const line = progressLine((t) => (out += t), false);
    play(line.tell);
    line.end();
    expect(out).toBe("Building the port ... ok, 2.1 s\nComparing 4 functions ...\n");
  });

  it("says that the port does not build and compares nothing", () => {
    let out = "";
    play(progressLine((t) => (out += t), false).tell, false);
    expect(out).toBe("Building the port ... failed, 2.1 s\n");
  });

  it("changes one line on a terminal and clears it at the end", () => {
    const out: string[] = [];
    const line = progressLine((t) => out.push(t), true);
    play(line.tell);
    line.end();
    expect(out.every((t) => t.startsWith("\r\u001b[K") && !t.includes("\n"))).toBe(true);
    expect(out.map((t) => t.slice(4))).toEqual([
      "Running the original ...", "Building the port ...", "Comparing 1 of 4 ...", "Comparing 2 of 4 ...",
      "Comparing 3 of 4 ... 1 differs so far", "Comparing 4 of 4 ... 1 differs so far", "",
    ]);
  });
});

describe("MCP progress", () => {
  afterEach(() => void vi.useRealTimers());

  it("words each step", () => {
    const said: string[] = [];
    play((p) => said.push(gateProgressMessage(p)));
    expect([...new Set(said)]).toEqual([
      "running the original, 4 functions", "building the port", "compared 1 of 4", "compared 2 of 4", "compared 3 of 4, 1 differs", "compared 4 of 4, 1 differs",
    ]);
    expect(gateProgressMessage({ phase: "compare", done: 24, total: 60, differ: 3 })).toBe("compared 24 of 60, 3 differ");
    expect(gateProgressMessage({ phase: "build", built: { ok: false, ms: 1 }, done: 0, total: 2, differ: 0 })).toBe("the port does not build");
  });

  it("always rises, also in a quiet interval before and between two functions", () => {
    vi.useFakeTimers();
    const sent: { progress: number; total?: number; message: string }[] = [];
    const p = callProgress("gate", (s) => sent.push(s), 5_000);
    vi.advanceTimersByTime(10_000);
    play((g) => p.told({ type: "progress", progress: g.done, total: g.total, message: gateProgressMessage(g) }));
    p.told({ type: "progress", progress: 3, total: 4, message: "late" });
    p.stop();
    vi.advanceTimersByTime(60_000);
    expect(sent[0]).toEqual({ progress: 0.001, message: "gate running for 5 s" });
    expect(sent.every((s, i) => i === 0 || s.progress > sent[i - 1]!.progress)).toBe(true);
    expect(sent.at(-2)).toEqual({ progress: 4, total: 4, message: "compared 4 of 4, 1 differs" });
  });

  it("repeats the last step while one function takes long", () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    const p = callProgress("gate", (s) => sent.push(s), 5_000);
    p.told({ type: "progress", progress: 24, total: 60, message: "compared 24 of 60, 3 differ" });
    vi.advanceTimersByTime(10_000);
    p.stop();
    expect(sent.slice(1)).toEqual([
      { progress: 24.001, total: 60, message: "compared 24 of 60, 3 differ (5 s)" },
      { progress: 24.002, total: 60, message: "compared 24 of 60, 3 differ (10 s)" },
    ]);
  });

  it("counts seconds for a tool that does not report its own steps", () => {
    vi.useFakeTimers();
    const sent: unknown[] = [];
    const p = callProgress("app_replay", (s) => sent.push(s), 5_000);
    vi.advanceTimersByTime(10_000);
    p.stop();
    expect(sent).toEqual([{ progress: 5, message: "app_replay running for 5 s" }, { progress: 10, message: "app_replay running for 10 s" }]);
  });
});
