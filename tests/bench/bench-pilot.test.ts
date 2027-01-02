/**
 * Pilot runner tests: caps, dirty-tree refusal, arm order, ledger and the
 * paired summary, run with the stub StepCode program (no model call).
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  assertCleanWorkingTree, checkPilotCaps, formatPilotSummary, formatRunLine, parsePilotArgs, pilotArmOrder,
  readPilotLedger, readWorkingTree, runPilot, summarizePilot, totalTokensOf, type PilotRunLike,
} from "../../scripts/bench-pilot.js";

const ROOT = join(import.meta.dirname, "..", "..");
const TINY = join(ROOT, "bench", "real-projects", "tiny-local");

let tmp: string | undefined;
afterEach(() => {
  if (tmp !== undefined) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

function freshTmp(prefix: string): string {
  tmp = mkdtempSync(join(tmpdir(), prefix));
  return tmp;
}

function run(overrides: Partial<PilotRunLike> = {}): PilotRunLike {
  return {
    runId: "r1", taskId: "t1", arm: "baseline", repetition: 1, started: true,
    status: "completed", stepUsage: { totalTokens: 100 }, ...overrides,
  };
}

function tinyManifest(dir: string): string {
  mkdirSync(dir, { recursive: true });
  cpSync(join(TINY, "project.json"), join(dir, "project.json"));
  cpSync(join(TINY, "hidden-checks.json"), join(dir, "hidden-checks.json"));
  return join(dir, "project.json");
}

function tempApproval(dir: string, edit: (raw: Record<string, unknown>) => void): string {
  mkdirSync(dir, { recursive: true });
  const raw = JSON.parse(readFileSync(join(ROOT, "bench", "owner-approval.json"), "utf8")) as Record<string, unknown>;
  edit(raw);
  const file = join(dir, "owner-approval.json");
  writeFileSync(file, JSON.stringify(raw, null, 2) + "\n");
  return file;
}

describe("pilot caps", () => {
  it("blocks at the Run-count cap and ignores records that never started", () => {
    expect(checkPilotCaps([], { runCountCap: 1, tokenCap: 1_000_000 })).toEqual({ ok: true });
    expect(checkPilotCaps([run({ started: false })], { runCountCap: 1, tokenCap: 1_000_000 })).toEqual({ ok: true });
    const full = checkPilotCaps([run()], { runCountCap: 1, tokenCap: 1_000_000 });
    expect(full).toMatchObject({ ok: false, reason: "run-count cap" });
  });

  it("blocks at the measured token cap and never counts missing usage as zero", () => {
    const records = [run({ runId: "a", stepUsage: { totalTokens: 400 } }), run({ runId: "b", stepUsage: { totalTokens: 600 } })];
    expect(checkPilotCaps(records, { runCountCap: null, tokenCap: 1000 })).toMatchObject({ ok: false, reason: "token cap" });
    expect(checkPilotCaps(records, { runCountCap: null, tokenCap: 999 })).toMatchObject({ ok: false, reason: "token cap" });
    expect(checkPilotCaps(records, { runCountCap: null, tokenCap: 1001 })).toEqual({ ok: true });
    const missing = run({ runId: "c", stepUsage: { totalTokens: "not reported" } });
    expect(totalTokensOf(missing)).toBeUndefined();
    expect(totalTokensOf(run({ stepUsage: { totalTokens: 0 } }))).toBe(0);
    expect(checkPilotCaps([missing], { runCountCap: null, tokenCap: 1_000_000 })).toMatchObject({ ok: false, reason: "token usage not reported" });
    expect(checkPilotCaps([run({ runId: "d" }), missing], { runCountCap: null, tokenCap: 1_000_000 })).toMatchObject({ ok: false, reason: "token usage not reported" });
  });
});

describe("working tree refusal", () => {
  it("refuses a dirty tree unless allowed, and returns the commit", () => {
    const dir = freshTmp("pilot-git-");
    const git = (args: string[]) => spawnSync("git", args, { cwd: dir, encoding: "utf8", windowsHide: true });
    expect(git(["init", "-q"]).status).toBe(0);
    writeFileSync(join(dir, "a.txt"), "one\n");
    expect(git(["add", "a.txt"]).status).toBe(0);
    expect(git(["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "init"]).status).toBe(0);

    const clean = assertCleanWorkingTree(dir, false);
    expect(clean.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(clean.dirty).toEqual([]);
    expect(readWorkingTree(dir).commit).toBe(clean.commit);

    writeFileSync(join(dir, "a.txt"), "two\n");
    expect(() => assertCleanWorkingTree(dir, false)).toThrow(/dirty/);
    const allowed = assertCleanWorkingTree(dir, true);
    expect(allowed.commit).toBe(clean.commit);
    expect(allowed.dirty.length).toBeGreaterThan(0);
  });
});

describe("arm order and summary", () => {
  it("alternates the first arm by task position and repetition", () => {
    expect(pilotArmOrder(0, 1)).toEqual(["baseline", "toolkit"]);
    expect(pilotArmOrder(0, 2)).toEqual(["toolkit", "baseline"]);
    expect(pilotArmOrder(1, 1)).toEqual(["toolkit", "baseline"]);
    expect(pilotArmOrder(1, 2)).toEqual(["baseline", "toolkit"]);
  });

  it("summarizes completed, failed, timed-out and unpaired runs with parity", () => {
    const records: PilotRunLike[] = [
      run({ runId: "b1", arm: "baseline", repetition: 1, score: { atParity: false } }),
      run({ runId: "t1", arm: "toolkit", repetition: 1, stepUsage: { totalTokens: 250 }, score: { atParity: true } }),
      run({ runId: "b2", arm: "baseline", repetition: 2, status: "failed", reason: "wall-time limit", timedOut: true, stepUsage: { totalTokens: "not reported" } }),
    ];
    const s = summarizePilot(records);
    expect(s).toMatchObject({ runs: 3, completed: 2, failed: 1, timeouts: 1, tokens: "not reported", paired: 1, baselineAtParity: 0, toolkitAtParity: 1 });
    expect(s.failureReasons).toEqual({ "wall-time limit": 1 });
    expect(formatRunLine(records[2]!)).toContain("TIMEOUT");
    expect(formatRunLine(records[2]!)).toContain("wall-time limit");
    expect(formatRunLine(records[2]!)).toContain("tokens not reported");
    const lines = formatPilotSummary(records, "token cap: 100 reached");
    const text = lines.join("\n");
    expect(text).toContain("3 run(s), 2 completed, 1 failed, 1 timeout(s)");
    expect(text).toContain("tokens not reported");
    expect(text).toContain("Paired: 1 pair(s); baseline at parity 0/1, toolkit at parity 1/1");
    expect(text).toContain("wall-time limit 1");
    expect(text).toContain("Stopped: token cap: 100 reached");
  });

  it("parses the command line options", () => {
    expect(parsePilotArgs(["--dry-run", "--allow-dirty", "--tasks", "a, b", "--repetitions", "2", "--token-cap", "10", "--manifest", "m.json"])).toEqual({
      dryRun: true, allowDirty: true, tasks: ["a", "b"], repetitions: 2, tokenCap: 10, manifest: "m.json", help: false,
    });
    expect(() => parsePilotArgs(["--repetitions", "x"])).toThrow(/whole number/);
    expect(() => parsePilotArgs(["--nope"])).toThrow(/unknown option/);
  });
});

describe("runPilot with the stub StepCode", () => {
  it("runs two repetitions in alternating arm order, appends the ledger and prints lines and a summary", async () => {
    const dir = freshTmp("pilot-e2e-");
    const manifestPath = tinyManifest(join(dir, "manifest"));
    const ledgerPath = join(dir, "manifest", "ledger.jsonl");
    const sentinel = JSON.stringify({ runId: "old", taskId: "old-task", arm: "baseline", repetition: 1, started: false, status: "failed" });
    writeFileSync(ledgerPath, sentinel + "\n");
    const lines: string[] = [];
    const result = await runPilot({
      root: ROOT, dryRun: true, allowDirty: true, manifestPath, tasks: ["tiny-slug-py"], repetitions: 2,
      log: (line) => lines.push(line),
    });
    expect(result.stopped).toBeUndefined();
    expect(result.ledgerPath).toBe(ledgerPath);
    expect(result.commit).toMatch(/^[0-9a-f]{40}$/);
    // The existing record is untouched and one record per run is appended.
    const rawLines = readFileSync(ledgerPath, "utf8").split(/\r?\n/).filter(Boolean);
    expect(rawLines[0]).toBe(sentinel);
    expect(rawLines).toHaveLength(5);
    const records = readPilotLedger(ledgerPath).slice(1);
    expect(records.map((r) => r.arm)).toEqual(["baseline", "toolkit", "toolkit", "baseline"]);
    expect(records.map((r) => r.repetition)).toEqual([1, 1, 2, 2]);
    for (const record of records) {
      expect(record.agent).toBe("step");
      expect(record.status).toBe("completed");
      expect(record.requestedModel).toBe("step-5");
      expect(record.returnedModel).toBe("step-5");
      expect(record.stepUsage?.totalTokens).toBe(1350);
      expect(record.started).toBe(true);
    }
    const baseline = records.filter((r) => r.arm === "baseline");
    const toolkit = records.filter((r) => r.arm === "toolkit");
    expect(baseline.every((r) => r.score?.atParity === false)).toBe(true);
    expect(toolkit.every((r) => r.score?.atParity === true)).toBe(true);
    expect(toolkit.every((r) => (r.rewaSkillLoads ?? 0) > 0)).toBe(true);
    expect(toolkit.every((r) => (r.rewaToolCalls ?? 0) >= 1)).toBe(true);
    expect(baseline.every((r) => (r.rewaSkillLoads ?? 0) === 0 && (r.rewaToolCalls ?? 0) === 0)).toBe(true);
    // One line per new run plus the paired summary.
    expect(lines.filter((l) => / rep \d+: /.test(l))).toHaveLength(4);
    const summary = lines.slice(-4).join("\n");
    expect(summary).toContain("Pilot summary: 4 run(s), 4 completed, 0 failed, 0 timeout(s)");
    expect(summary).toContain("Paired: 2 pair(s); baseline at parity 0/2, toolkit at parity 2/2");
  }, 180_000);

  it("stops before the next run when the token cap is reached", async () => {
    const dir = freshTmp("pilot-token-cap-");
    const manifestPath = tinyManifest(join(dir, "manifest"));
    const lines: string[] = [];
    const result = await runPilot({
      root: ROOT, dryRun: true, allowDirty: true, manifestPath, tasks: ["tiny-slug-py"], tokenCap: 1000,
      log: (line) => lines.push(line),
    });
    expect(result.records).toHaveLength(1);
    expect(result.records[0]!.arm).toBe("baseline");
    expect(result.stopped).toContain("token cap");
    expect(lines.join("\n")).toContain("Stopped: token cap");
    expect(readPilotLedger(result.ledgerPath)).toHaveLength(1);
  }, 120_000);

  it("stops at the approval Run-count cap", async () => {
    const dir = freshTmp("pilot-count-cap-");
    const manifestPath = tinyManifest(join(dir, "manifest"));
    const approvalPath = tempApproval(join(dir, "approval"), (raw) => {
      const cap = raw.spendingCap as Record<string, unknown>;
      cap.runCountCap = 1;
    });
    const result = await runPilot({
      root: ROOT, dryRun: true, allowDirty: true, manifestPath, approvalPath, tasks: ["tiny-slug-py"],
      log: () => {},
    });
    expect(result.records).toHaveLength(1);
    expect(result.stopped).toContain("run-count cap");
  }, 120_000);

  it("refuses a passed deadline, an invalid approval and an unknown task before any run", async () => {
    const dir = freshTmp("pilot-refuse-");
    const manifestPath = tinyManifest(join(dir, "manifest"));
    const expired = tempApproval(join(dir, "expired"), (raw) => {
      raw.mergeGateDeadline = "2026-12-01T00:00:00Z";
      raw.projectDeadlineUtc = "2026-12-02T00:00:00Z";
      raw.amendmentLimitUtc = "2026-12-03T00:00:00Z";
    });
    await expect(runPilot({
      root: ROOT, dryRun: true, allowDirty: true, manifestPath, approvalPath: expired, log: () => {},
    })).rejects.toThrow(/deadline passed/);
    const invalid = join(dir, "invalid.json");
    writeFileSync(invalid, JSON.stringify({ schemaVersion: 1 }) + "\n");
    await expect(runPilot({
      root: ROOT, dryRun: true, allowDirty: true, manifestPath, approvalPath: invalid, log: () => {},
    })).rejects.toThrow(/invalid/);
    await expect(runPilot({
      root: ROOT, dryRun: true, allowDirty: true, manifestPath, tasks: ["nope"], log: () => {},
    })).rejects.toThrow(/unknown task/);
    expect(existsSync(join(dir, "manifest", "ledger.jsonl"))).toBe(false);
  });
});
