/** Single-function results show the differing calls: up to 3 examples in the MCP answer and in the CLI printer. */
import { describe, expect, it } from "vitest";
import { type Canonical, int } from "../../src/engine/canonical.js";
import type { EngineRunResult } from "../../src/engine/engine-run.js";
import type { Sandbox } from "../../src/engine/sandbox.js";
import type { Divergence, ParityReport } from "../../src/engine/types.js";
import { engineResult } from "../../src/mcp/tools.js";
import { gateExamples } from "../../src/port-project/package-gate.js";
import type { CommandContext } from "../../src/toolkit-cli/command.js";
import { printEngineResult } from "../../src/toolkit-cli/shared.js";

const returns = (value: Canonical) => ({ kind: "return" as const, value, stdout: "", mutated: [] });

const differs = (n: number): Divergence => ({
  case: [int(n)],
  origin: "generated",
  zone: "UTC",
  locale: "en-US",
  kind: "value",
  fields: ["value"],
  source: returns(int(n)),
  target: returns(int(n + 10)),
});

function report(divergences: Divergence[]): ParityReport {
  return {
    unit: "src/a.ts#f",
    pair: "typescript->rust",
    verdict: divergences.length === 0 ? "parity" : "failed",
    ...(divergences.length === 0 ? {} : { failingCheck: "divergence" as const }),
    reason: divergences.length === 0 ? "0 Divergences" : `${divergences.length} Divergences`,
    counts: { real: 0, generated: 10, unrecordable: 0, replayed: 10, notReplayed: 0 },
    replayedByOrigin: { real: 0, generated: 10 },
    byCombo: [{ zone: "UTC", locale: "en-US", real: 0, generated: 10, replayed: 10 }],
    numericPolicy: { kind: "exact" },
    numericPolicyText: "exact",
    seed: 1,
    traceDigest: "digest",
    skippedRealInputs: 0,
    duplicateRealInputs: 0,
    unrecordable: [],
    notReplayed: [],
    nondeterminism: [],
    stubHits: [],
    divergences,
    divergenceCount: divergences.length,
    context: "no SIE",
    notes: [],
  };
}

function run(divergences: Divergence[]): EngineRunResult {
  const rep = report(divergences);
  return {
    status: "verdict",
    unit: rep.unit,
    verdict: rep.verdict,
    ...(rep.failingCheck === undefined ? {} : { failingCheck: rep.failingCheck }),
    exitCode: rep.verdict === "parity" ? 0 : 1,
    report: rep,
    files: { reportJson: "/runs/f.parity.json", reportMarkdown: "/runs/f.parity.md", costLedger: "/runs/cost.json" },
    message: "",
  };
}

const four = [1, 2, 3, 4].map(differs);

describe("single-function results show the differing calls", () => {
  it("gateExamples gives at most 3 calls, short ones first", () => {
    expect(gateExamples(report(four), true)).toEqual([
      { call: "f(1n)", original: "returns 1n", port: "returns 11n" },
      { call: "f(2n)", original: "returns 2n", port: "returns 12n" },
      { call: "f(3n)", original: "returns 3n", port: "returns 13n" },
    ]);
    expect(gateExamples(report([]), true)).toEqual([]);
  });

  it("the MCP result carries examples only when there are divergences", () => {
    const failed = engineResult(run(four));
    expect(failed.examples).toEqual([
      { call: "f(1n)", original: "returns 1n", port: "returns 11n" },
      { call: "f(2n)", original: "returns 2n", port: "returns 12n" },
      { call: "f(3n)", original: "returns 3n", port: "returns 13n" },
    ]);
    expect(failed).toMatchObject({ status: "ok", verdict: "failed", divergenceCount: 4 });
    const passed = engineResult(run([]));
    expect(passed).not.toHaveProperty("examples");
  });

  it("the CLI prints the differing calls only when there are divergences", () => {
    const out = (r: EngineRunResult): string => {
      let text = "";
      const ctx = { io: { out: (t: string) => (text += t), err: (t: string) => (text += t) }, product: { cliName: "twinport" } } as unknown as CommandContext;
      const sandbox = { audit: { filePath: "/runs/audit.log" } } as unknown as Sandbox;
      printEngineResult(ctx, "gate", r, sandbox);
      return text;
    };
    const failed = out(run(four));
    expect(failed).toContain(
      "divergences: 4\n    f(1n)   original returns 1n, port returns 11n\n    f(2n)   original returns 2n, port returns 12n\n    f(3n)   original returns 3n, port returns 13n\nreport: /runs/f.parity.json\n",
    );
    expect(failed).not.toContain("f(4n)");
    const passed = out(run([]));
    expect(passed).toContain("divergences: 0\nreport: /runs/f.parity.json\n");
    expect(passed).not.toContain("original returns");
  });
});
