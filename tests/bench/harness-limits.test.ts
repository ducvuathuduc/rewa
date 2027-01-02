import { describe, expect, it, vi } from "vitest";
import type { ModelPrice, OwnerApproval } from "../../src/bench/approval.js";
import type { CodexRunResult, RunCodexOptions } from "../../src/bench/codex-driver.js";
import { runBenchmark, type HarnessOptions } from "../../src/bench/harness.js";
import type { RunRecord } from "../../src/bench/run-record.js";
import type { BenchmarkTask } from "../../src/bench/task-set.js";

const now = () => new Date("2026-12-08T09:00:00Z");
const price: ModelPrice = { label: "estimated", inputPerMTok: 1, cachedInputPerMTok: 1, outputPerMTok: 1 };
const subscription: OwnerApproval = {
  schemaVersion: 1,
  codingAgent: { name: "codex", version: "0.172.0" },
  model: "test-model",
  reasoningEffort: "high",
  spendingCap: { kind: "subscription", plan: "test plan", runCountCap: 20, costCapUsd: null },
  mergeGateDeadline: "2026-12-08T12:00:00Z",
  priceTable: "bench/prices.json",
  approval: { approvedBy: "Owner", date: "2026-12-08", quote: "approved" },
};
const costCap: OwnerApproval = {
  ...subscription,
  spendingCap: { kind: "cost", plan: null, runCountCap: null, costCapUsd: 10 },
};
const task = (id: string, wallLimitMs?: number): BenchmarkTask & { wallLimitMs?: number } => ({
  id, pair: "typescript->go", repo: "https://example.com/unit", commit: "0".repeat(40),
  file: "unit.ts", symbol: "example", spdx: "MIT", tags: [],
  ...(wallLimitMs === undefined ? {} : { wallLimitMs }),
});
const toolkit = [
  { scope: "user", kind: "plugin", name: "rewa@rewa" },
  { scope: "user", kind: "mcp", name: "rewa" },
] as const;

function completed(o: RunCodexOptions): CodexRunResult {
  return {
    runId: o.runId!, taskId: o.taskId, arm: o.arm, agent: "codex",
    requestedModel: o.model, returnedModel: o.model, reasoningEffort: o.reasoningEffort,
    startedAt: "2026-12-08T09:00:00Z", endedAt: "2026-12-08T09:00:01Z", durationMs: 1000,
    exitCode: 0, signal: null, status: "completed", timedOut: false,
    usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 1000, reasoning_output_tokens: 0 },
    otherUsage: {}, turnsCompleted: 1, errorEvents: 0, transcripts: [], redactionFindings: [], authSync: "unchanged", args: [],
  };
}

function timedOutWithoutUsage(o: RunCodexOptions): CodexRunResult {
  return {
    ...completed(o),
    exitCode: null, status: "failed", reason: "wall-time limit", timedOut: true, durationMs: 1200,
    usage: { input_tokens: "not reported", cached_input_tokens: "not reported", output_tokens: "not reported", reasoning_output_tokens: "not reported" },
    turnsCompleted: 0,
  };
}

function setup(run: (o: RunCodexOptions) => Promise<CodexRunResult>, tasks: HarnessOptions["tasks"]) {
  const records = new Map<string, RunRecord>();
  const options: HarnessOptions = {
    config: { codingAgent: "codex", version: "0.172.0", model: "test-model", reasoningEffort: "high" },
    approval: subscription, price, tasks, taskSetDigest: "1".repeat(64),
    toolkitCommit: "2".repeat(40), iteration: 1, repetitions: 1, now,
    toolkitEntries: toolkit,
    prepare: (t, arm) => ({
      prompt: t.id, snapshot: `/fake/${arm}`, snapshotDigest: "snapshot",
      inventory: arm === "toolkit" ? toolkit : [],
      armHome: { arm, codexHome: `/fake/home/${arm}`, realHome: "/fake/real", authDigest: "" },
    }),
    run: vi.fn(run),
    save: (record) => { records.set(record.runId, record); },
    previous: () => [...records.values()],
  };
  return { options, records };
}

describe("per-task wall limit", () => {
  it("passes the task's limit to the driver and the record, and keeps the default for other tasks", async () => {
    const f = setup(async (o) => completed(o), [task("project", 5_400_000), task("unit")]);
    const result = await runBenchmark(f.options);
    const calls = (f.options.run as ReturnType<typeof vi.fn>).mock.calls.map(([o]) => [o.taskId, o.wallLimitMs] as const);
    expect(calls).toEqual([["project", 5_400_000], ["project", 5_400_000], ["unit", 1_200_000], ["unit", 1_200_000]]);
    expect(result.records.map((r) => [r.taskId, r.wallLimitMs])).toEqual([
      ["project", 5_400_000], ["project", 5_400_000], ["unit", 1_200_000], ["unit", 1_200_000],
    ]);
  });
});

describe("cost cap with an unreported cost", () => {
  it("stops without throwing when a run timed out before reporting usage", async () => {
    const f = setup(async (o) => timedOutWithoutUsage(o), [task("first", 5_400_000)]);
    const result = await runBenchmark({ ...f.options, approval: costCap });
    expect(result.stopped).toBe("cost cap");
    expect(result.records).toHaveLength(1);
    expect(result.records[0]).toMatchObject({ arm: "baseline", started: true, timedOut: true, reason: "wall-time limit" });
    expect(result.records[0]!.cost.usd).toBe("not reported");
    expect(f.options.run).toHaveBeenCalledTimes(1);
  });

  it("stops after a later timed-out run when the earlier arm reported its cost", async () => {
    let call = 0;
    const f = setup(async (o) => (++call === 1 ? completed(o) : timedOutWithoutUsage(o)), [task("first", 5_400_000)]);
    const result = await runBenchmark({ ...f.options, approval: costCap });
    expect(result.stopped).toBe("cost cap");
    expect(result.records).toHaveLength(2);
    expect(result.records[1]).toMatchObject({ arm: "toolkit", timedOut: true, cost: { usd: "not reported" } });
  });

  it("still refuses a cost cap when a completed run has no reported cost", async () => {
    const f = setup(async (o) => ({
      ...completed(o),
      usage: { input_tokens: "not reported", cached_input_tokens: "not reported", output_tokens: "not reported", reasoning_output_tokens: "not reported" },
      turnsCompleted: 0,
    }), [task("first")]);
    await expect(runBenchmark({ ...f.options, approval: costCap })).rejects.toThrow(/cost cap cannot be checked/);
  });
});
