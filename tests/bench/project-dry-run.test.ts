/**
 * Dry run of the project-level benchmark harness with a stub driver: a small
 * local program stands in for the coding agent and no model is called. It shows
 * both arms start, the arm probe finds REWA only in the toolkit arm, tokens,
 * time and cost are recorded (including sub-agent sessions), hidden checks run
 * only after every agent process exited, and no hidden input appears in a
 * snapshot or a prompt.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ModelPrice, OwnerApproval } from "../../src/bench/approval.js";
import { benchPaths, fileDigest } from "../../src/bench/held-out.js";
import { sealTrace, type ProcessInfo } from "../../src/bench/held-out-vault.js";
import { runProjectBenchmark, type ProjectHiddenContext } from "../../src/bench/project-harness.js";
import { validateProjectManifest, type ProjectTask } from "../../src/bench/project-task.js";
import { readRunRecords, type RunRecord } from "../../src/bench/run-record.js";
import { findPython } from "../helpers/toolchains.js";

const ROOT = join(import.meta.dirname, "..", "..");
const TINY = join(ROOT, "bench", "real-projects", "tiny-local");
const STUB_CODEX = join(ROOT, "bench", "real-projects", "stub-codex.mjs");
const STUB_MCP = join(ROOT, "bench", "real-projects", "stub-mcp.mjs");
const MARKER = "hidden-input-marker-9c4f2a";

const HIDDEN_RUNNER = `
import importlib.util, json, sys
port_dir, hidden_file = sys.argv[1], sys.argv[2]
spec = importlib.util.spec_from_file_location("slug", port_dir + "/slug.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
with open(hidden_file, encoding="utf-8") as f:
    data = json.load(f)
passed = 0
for case in data["cases"]:
    try:
        ok = module.slugify(case["input"]) == case["expected"]
    except Exception:
        ok = False
    passed += 1 if ok else 0
print(json.dumps({"passed": passed, "total": len(data["cases"])}))
`;

const approval: OwnerApproval = {
  schemaVersion: 1,
  codingAgent: { name: "codex", version: "0.172.0" },
  model: "gpt-6.2-sol",
  reasoningEffort: "high",
  spendingCap: { kind: "subscription", plan: "dry run", runCountCap: 10, costCapUsd: null },
  mergeGateDeadline: "2026-12-08T12:00:00Z",
  priceTable: "bench/prices.json",
  approval: { approvedBy: "Owner", date: "2026-12-08", quote: "dry run" },
};
const price: ModelPrice = { label: "estimated", inputPerMTok: 2, cachedInputPerMTok: 0.1, cacheWrite30mPerMTok: 2.5, outputPerMTok: 10 };

function filesUnder(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(root);
  return out;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function fakeProbe(record: RunRecord): Record<string, unknown> {
  for (const file of record.transcripts) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      if (!line.includes('"fake_probe"')) continue;
      const event = JSON.parse(line) as { item?: { type?: string; [key: string]: unknown } };
      if (event.item?.type === "fake_probe") return event.item;
    }
  }
  throw new Error("no fake_probe event in the transcript");
}

let tmp: string | undefined;
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true });
  tmp = undefined;
});

describe("project benchmark dry run", () => {
  it("runs both arms with the stub driver and checks isolation, usage and scoring", async () => {
    const manifest = validateProjectManifest(JSON.parse(readFileSync(join(TINY, "project.json"), "utf8")));
    expect(manifest.errors).toEqual([]);
    const task: ProjectTask = manifest.tasks[0]!;
    const hiddenBytes = readFileSync(join(TINY, "hidden-checks.json"));
    expect(fileDigest(hiddenBytes)).toBe(task.hiddenChecks.digest);

    tmp = mkdtempSync(join(tmpdir(), "rewa-project-dry-"));
    const paths = benchPaths(join(tmp, "bench-home"));
    const agentRoot = join(tmp, "agent-root");
    const realHome = join(tmp, "real-codex");
    const userHome = join(tmp, "user-home");
    const javaHome = join(tmp, "jdk");
    for (const d of [realHome, userHome, join(javaHome, "bin")]) mkdirSync(d, { recursive: true });
    writeFileSync(join(realHome, "auth.json"), JSON.stringify({ tokens: { access_token: "dry-run-token-not-a-key" } }));
    const key = randomBytes(32);
    sealTrace(paths, task.id, hiddenBytes, key);

    const preparedChecks: { arm: string; promptHasMarker: boolean; snapshotHasMarker: boolean; snapshotHasHiddenCase: boolean; excludedAbsent: boolean }[] = [];
    const hiddenEvents: { at: number; live: number }[] = [];
    const listerCalls: ProcessInfo[][] = [];
    const seenPids = new Set<number>();

    const processLister = (): ProcessInfo[] => {
      const out: ProcessInfo[] = [];
      const seen = new Set<number>();
      const visit = (dir: string): void => {
        let entries;
        try {
          entries = readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = join(dir, entry.name);
          if (entry.isDirectory()) {
            visit(full);
            continue;
          }
          if (entry.name !== ".stub-processes.json") continue;
          let list: unknown;
          try {
            list = JSON.parse(readFileSync(full, "utf8"));
          } catch {
            continue;
          }
          if (!Array.isArray(list)) continue;
          for (const raw of list) {
            if (typeof raw !== "object" || raw === null) continue;
            const item = raw as Record<string, unknown>;
            const pid = item.pid;
            if (typeof pid !== "number" || seen.has(pid) || !alive(pid)) continue;
            seen.add(pid);
            seenPids.add(pid);
            out.push({
              pid,
              ...(typeof item.ppid === "number" ? { ppid: item.ppid } : {}),
              name: typeof item.name === "string" ? item.name : "node.exe",
              commandLine: typeof item.commandLine === "string" ? item.commandLine : "",
            });
          }
        }
      };
      visit(agentRoot);
      listerCalls.push(out);
      return out;
    };

    const hiddenChecks = (task: ProjectTask, ctx: ProjectHiddenContext) => {
      const live = ctx.liveProcesses();
      hiddenEvents.push({ at: Date.now(), live: live.length });
      if (live.length > 0) throw new Error("hidden checks started while an agent process is alive");
      const hidden = JSON.parse(readFileSync(ctx.hiddenFile, "utf8")) as { marker: string; cases: unknown[] };
      expect(hidden.marker).toBe(MARKER);
      const runner = join(dirname(ctx.hiddenFile), "run_hidden.py");
      writeFileSync(runner, HIDDEN_RUNNER, "utf8");
      const run = spawnSync(findPython(), [runner, ctx.portDir, ctx.hiddenFile], {
        encoding: "utf8", windowsHide: true, timeout: 60_000,
      });
      if (run.status !== 0) throw new Error(`hidden runner failed: ${run.stderr}`);
      return JSON.parse(run.stdout.trim()) as { passed: number; total: number };
    };

    const result = await runProjectBenchmark({
      repoRoot: ROOT,
      tasks: [task],
      taskSetDigest: fileDigest(readFileSync(join(TINY, "project.json"))),
      toolkitCommit: "f".repeat(40),
      config: { codingAgent: "codex", version: "0.172.0", model: "gpt-6.2-sol", reasoningEffort: "high" },
      approval, price,
      iteration: 1, repetitions: 1,
      paths, agentRoot, realHome, userHome: userHome,
      env: { ...process.env, JAVA_HOME: javaHome },
      codex: { command: process.execPath, prefixArgs: [STUB_CODEX] },
      mcpEntry: STUB_MCP,
      source: () => join(TINY, "source"),
      vaultKey: key,
      hiddenChecks,
      listProcesses: processLister,
      onPrepared(_task, arm, prepared) {
        const text = filesUnder(prepared.snapshot).map((file) => readFileSync(file, "utf8")).join("\n");
        preparedChecks.push({
          arm,
          promptHasMarker: prepared.prompt.includes(MARKER),
          snapshotHasMarker: text.includes(MARKER),
          snapshotHasHiddenCase: text.includes("Ünïcode Café") || text.includes("a_b.c") || text.includes("tiny-slug-hidden-v1"),
          excludedAbsent: !existsSync(join(prepared.snapshot, "tests"))
            && !existsSync(join(prepared.snapshot, ".github"))
            && !existsSync(join(prepared.snapshot, "docs")),
        });
      },
      now: () => new Date("2026-12-08T09:00:00Z"),
    }, 120_000);

    // Both arms started, with identical prompt and snapshot bytes.
    expect(result.records.map((r) => r.arm)).toEqual(["baseline", "toolkit"]);
    for (const record of result.records) {
      expect(record).toMatchObject({ started: true, status: "completed", exitCode: 0, timedOut: false, wallLimitMs: 5_400_000 });
      expect(record.differences).toBeUndefined();
      expect(record.promptDigest).toBe(result.records[0]!.promptDigest);
      expect(record.snapshotDigest).toBe(result.records[0]!.snapshotDigest);
    }
    const [baseline, toolkit] = result.records as [RunRecord, RunRecord];

    // Arm probe: no REWA in baseline, plugin, skills and MCP shim with --approve in toolkit.
    expect(baseline.inventory.filter((e) => e.name.includes("rewa"))).toEqual([]);
    expect(toolkit.inventory).toEqual(expect.arrayContaining([
      { scope: "user", kind: "plugin", name: "rewa@rewa", fingerprint: "loaded" },
      { scope: "user", kind: "mcp", name: "rewa", fingerprint: "loaded" },
    ]));
    expect(toolkit.inventory.filter((e) => e.kind === "skill" && e.name.startsWith("rewa:")).length).toBeGreaterThan(0);
    const toolkitProbe = fakeProbe(toolkit);
    expect(String(toolkitProbe.config_toml)).toContain("[mcp_servers.rewa]");
    expect(String(toolkitProbe.config_toml)).toContain('default_tools_approval_mode = "approve"');
    expect(String(toolkitProbe.arm)).toBe("toolkit");
    for (const record of [baseline, toolkit]) {
      const probe = fakeProbe(record);
      expect(probe.env_names).toContain("JAVA_HOME");
      expect(String(probe.path)).toContain(join(javaHome, "bin"));
    }
    const invocations = readFileSync(toolkit.artifacts!.mcpInvocations!, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as { argv: string[] });
    expect(invocations.length).toBeGreaterThanOrEqual(2);
    expect(invocations.every((call) => call.argv.includes("--approve") && call.argv.includes("--runs-dir"))).toBe(true);
    expect(invocations.some((call) => call.argv.includes("--probe"))).toBe(true);
    expect(invocations.some((call) => call.argv.includes("--emit-report"))).toBe(true);
    expect(baseline.artifacts?.mcpInvocations).toBeUndefined();

    // Tokens, time and cost: main session plus two sub-agent sessions, not double-counting the main rollout.
    for (const record of result.records) {
      expect(record.usage).toEqual({ input_tokens: 2000, cached_input_tokens: 350, output_tokens: 175, reasoning_output_tokens: 35 });
      expect(record.subagentSessions).toBe(2);
      expect(record.durationMs).toBeGreaterThanOrEqual(0);
      expect(record.startedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      expect(record.endedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
      expect(record.cost.usd).toBeCloseTo(0.005085, 9);
    }

    // Final message and project-level gate reports are saved with the run.
    expect(toolkit.finalMessage).toBe("Ported slugify to Python. Checked the public cases. Known differences: none.");
    expect(baseline.finalMessage).toBe("Ported slugify to Python. Known differences: none known.");
    for (const record of result.records) {
      expect(existsSync(record.finalMessagePath!)).toBe(true);
      expect(readFileSync(record.finalMessagePath!, "utf8")).toBe(record.finalMessage);
      expect(readFileSync(record.artifacts!.finalMessage!, "utf8")).toBe(record.finalMessage);
    }
    expect(toolkit.projectGateReports).toHaveLength(2);
    const rewriteReport = toolkit.projectGateReports!.find((r) => r.source === "rewrite-check");
    expect(rewriteReport).toMatchObject({ decision: "passed", file: "gate-reports/rewrite-report.json" });
    const mcpReport = toolkit.projectGateReports!.find((r) => r.source === "mcp-gate");
    expect(mcpReport).toMatchObject({ divergenceCount: 0 });
    for (const report of toolkit.projectGateReports!) {
      const file = join(paths.runs, toolkit.runId, report.file);
      expect(existsSync(file)).toBe(true);
      expect(fileDigest(readFileSync(file))).toBe(report.digest);
    }
    expect(JSON.parse(readFileSync(toolkit.artifacts!.gateReports!, "utf8"))).toEqual(toolkit.projectGateReports);
    expect(baseline.projectGateReports).toEqual([]);

    // Hidden checks: baseline fails some, toolkit passes all; both build, only toolkit passes the public test.
    expect(baseline.project).toMatchObject({ hiddenChecks: { passed: 1, total: 4 }, build: "passed", test: "failed" });
    expect(toolkit.project).toMatchObject({ hiddenChecks: { passed: 4, total: 4 }, build: "passed", test: "passed" });
    expect(baseline.score).toMatchObject({ atParity: false, build: "passed", tests: { passed: 1, total: 4, source: "run" }, heldOutDivergences: 3 });
    expect(toolkit.score).toMatchObject({ atParity: true, build: "passed", tests: { passed: 4, total: 4, source: "run" }, heldOutDivergences: 0 });
    expect(toolkit.score!.heldOutDigest).toBe(task.hiddenChecks.digest);
    expect(JSON.parse(readFileSync(toolkit.artifacts!.hiddenChecks!, "utf8"))).toMatchObject({ hiddenChecks: { passed: 4, total: 4 }, ran: true });

    // Hidden checks ran only after every agent process exited.
    expect(hiddenEvents).toHaveLength(2);
    expect(hiddenEvents.every((e) => e.live === 0)).toBe(true);
    expect(listerCalls.some((call) => call.length > 0)).toBe(true);
    expect(listerCalls.at(-1)).toEqual([]);
    const lastAgentEnd = Math.max(...result.records.map((r) => Date.parse(r.endedAt)));
    expect(Math.min(...hiddenEvents.map((e) => e.at))).toBeGreaterThanOrEqual(lastAgentEnd);
    expect(seenPids.size).toBeGreaterThan(0);
    for (const pid of seenPids) expect(alive(pid)).toBe(false);

    // No hidden input in a snapshot or a prompt; excluded paths are absent.
    expect(preparedChecks).toHaveLength(2);
    for (const check of preparedChecks) {
      expect(check.promptHasMarker).toBe(false);
      expect(check.snapshotHasMarker).toBe(false);
      expect(check.snapshotHasHiddenCase).toBe(false);
      expect(check.excludedAbsent).toBe(true);
    }

    // The JSONL ledger holds both runs.
    expect(existsSync(result.recordsPath)).toBe(true);
    expect(readRunRecords(result.recordsPath)).toHaveLength(2);
  });
});
