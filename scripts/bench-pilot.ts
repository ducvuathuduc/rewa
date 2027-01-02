/**
 * Pilot runner for the real-project benchmark on the StepCode CLI.
 *
 * Usage (from the repository root):
 *   npm run build:scripts
 *   node dist-scripts/scripts/bench-pilot.js [--manifest <file>] [--tasks <id,id>]
 *     [--repetitions <n>] [--token-cap <n>] [--approval <file>] [--allow-dirty] [--dry-run]
 *
 * The runner loads and validates the owner approval and its price table,
 * refuses a passed deadline, validates the project manifest, refuses a dirty
 * working tree unless `--allow-dirty` is given, seals each task's hidden
 * checks into the vault, and runs `runProjectBenchmark` with the StepCode
 * driver. Before every run it checks the Run-count cap and the measured token
 * cap against the append-only ledger at `<manifest folder>/ledger.jsonl`.
 * Arm order alternates by task position and repetition. Each finished run is
 * appended to the ledger and printed on one line; a paired summary follows.
 *
 * `--dry-run` uses the stub StepCode program and the tiny-local manifest and
 * makes no model call.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  approvalMatches, effectiveApproval, loadOwnerApproval, loadPriceTable,
  type ModelPrice, type OwnerApproval,
} from "../src/bench/approval.js";
import type { Arm } from "../src/bench/codex-driver.js";
import { benchPaths, fileDigest, type BenchPaths } from "../src/bench/held-out.js";
import { sealTrace } from "../src/bench/held-out-vault.js";
import {
  runProjectBenchmark, type ProjectHiddenCheckResult, type ProjectHiddenContext,
} from "../src/bench/project-harness.js";
import {
  formatProjectError, hiddenCheckDigestProblem, validateProjectManifest, type ProjectTask,
} from "../src/bench/project-task.js";
import type { RunRecord } from "../src/bench/run-record.js";
import { realStepHome, resolveStepCommand, type StepCommand } from "../src/bench/step-driver.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DEFAULT_TOKEN_CAP = 4_500_000_000;
const USAGE =
  "usage: bench-pilot [--manifest <file>] [--tasks <id,id>] [--repetitions <n>] [--iteration <n>]\n" +
  "                   [--token-cap <n>] [--approval <file>] [--bench-home <dir>] [--allow-dirty] [--dry-run]";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------------------
// Working tree

export interface WorkingTreeState {
  commit: string;
  dirty: string[];
}

/** The current commit and the porcelain status lines of `root`. */
export function readWorkingTree(root: string): WorkingTreeState {
  const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 120_000 });
  if (status.status !== 0) throw new Error(`git status failed in ${root}: ${(status.stderr || status.error?.message || "").trim().slice(0, 200)}`);
  const dirty = (status.stdout || "").split(/\r?\n/).filter((line) => line.trim() !== "").map((line) => line.trim());
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", windowsHide: true, timeout: 120_000 });
  if (head.status !== 0) throw new Error(`git rev-parse HEAD failed in ${root}: ${(head.stderr || head.error?.message || "").trim().slice(0, 200)}`);
  const commit = (head.stdout || "").trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`HEAD of ${root} is not a full commit id`);
  return { commit, dirty };
}

/** Refuses a dirty working tree unless `allowDirty` is set; returns the tree state. */
export function assertCleanWorkingTree(root: string, allowDirty: boolean): WorkingTreeState {
  const state = readWorkingTree(root);
  if (!allowDirty && state.dirty.length > 0) {
    throw new Error(`working tree is dirty (${state.dirty.length} path(s)); commit or stash them, or pass --allow-dirty`);
  }
  return state;
}

// ---------------------------------------------------------------------------
// Caps

export interface PilotRunLike {
  runId: string;
  taskId: string;
  arm: Arm;
  repetition: number;
  started: boolean;
  status: "completed" | "failed";
  reason?: string;
  timedOut?: boolean;
  durationMs?: number;
  returnedModel?: string;
  stepUsage?: { totalTokens?: number | string };
  score?: { atParity?: boolean; reason?: string } | null;
  scoreError?: string;
}

export type CapBlockReason = "run-count cap" | "token cap" | "token usage not reported";

export interface CapLimits {
  runCountCap: number | null;
  tokenCap: number;
}

export type CapCheck = { ok: true } | { ok: false; reason: CapBlockReason; detail: string };

/** The total tokens a run reported, or undefined when the figure is missing
 *  ("not reported" is never treated as zero). */
export function totalTokensOf(record: Pick<PilotRunLike, "stepUsage">): number | undefined {
  const v = record.stepUsage?.totalTokens;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/** Checks the Run-count cap and the measured token cap before the next run. */
export function checkPilotCaps(records: readonly PilotRunLike[], limits: CapLimits): CapCheck {
  const started = records.filter((r) => r.started === true);
  if (limits.runCountCap !== null && started.length >= limits.runCountCap) {
    return { ok: false, reason: "run-count cap", detail: `${started.length} started run(s) reached the cap of ${limits.runCountCap}` };
  }
  let total = 0;
  for (const record of started) {
    const tokens = totalTokensOf(record);
    if (tokens === undefined) return { ok: false, reason: "token usage not reported", detail: `run ${record.runId} has no reported total tokens` };
    total += tokens;
  }
  if (total >= limits.tokenCap) {
    return { ok: false, reason: "token cap", detail: `${total} measured token(s) reached the cap of ${limits.tokenCap}` };
  }
  return { ok: true };
}

export class PilotCapStop extends Error {
  constructor(readonly reason: CapBlockReason, detail: string) {
    super(`${reason}: ${detail}`);
    this.name = "PilotCapStop";
  }
}

// ---------------------------------------------------------------------------
// Ledger, run lines and paired summary

export function readPilotLedger(path: string): RunRecord[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as RunRecord);
}

function tokenText(tokens: number | undefined): string {
  return tokens === undefined ? "not reported" : String(tokens);
}

export function formatRunLine(record: PilotRunLike): string {
  const tokens = totalTokensOf(record);
  const parity = record.score !== undefined && record.score !== null
    ? (record.score.atParity ? "at parity" : "not at parity")
    : record.scoreError !== undefined ? "score error" : "not scored";
  const duration = typeof record.durationMs === "number" ? `${(record.durationMs / 1000).toFixed(1)}s` : "?";
  return `${record.taskId} ${record.arm} rep ${record.repetition}: ${record.status}${record.reason ? ` (${record.reason})` : ""}${record.timedOut ? " TIMEOUT" : ""} tokens ${tokenText(tokens)} duration ${duration} ${parity}`;
}

export interface PilotSummaryRow {
  taskId: string;
  arm: Arm;
  runs: number;
  completed: number;
  failed: number;
  timeouts: number;
  tokens: number | "not reported";
  atParity: number;
}

export interface PilotSummary {
  runs: number;
  completed: number;
  failed: number;
  timeouts: number;
  tokens: number | "not reported";
  paired: number;
  baselineAtParity: number;
  toolkitAtParity: number;
  failureReasons: Record<string, number>;
  rows: PilotSummaryRow[];
}

export function summarizePilot(records: readonly PilotRunLike[]): PilotSummary {
  const failureReasons: Record<string, number> = {};
  let completed = 0;
  let failed = 0;
  let timeouts = 0;
  for (const record of records) {
    if (record.status === "completed") completed++;
    else {
      failed++;
      const reason = record.reason ?? "failed";
      failureReasons[reason] = (failureReasons[reason] ?? 0) + 1;
    }
    if (record.timedOut === true) timeouts++;
  }
  const started = records.filter((r) => r.started === true);
  let tokens: number | "not reported" = 0;
  for (const record of started) {
    const t = totalTokensOf(record);
    if (t === undefined) {
      tokens = "not reported";
      break;
    }
    tokens += t;
  }
  const rows: PilotSummaryRow[] = [];
  const rowByKey = new Map<string, PilotSummaryRow>();
  for (const record of records) {
    const key = `${record.taskId}\u0000${record.arm}`;
    let row = rowByKey.get(key);
    if (row === undefined) {
      row = { taskId: record.taskId, arm: record.arm, runs: 0, completed: 0, failed: 0, timeouts: 0, tokens: 0, atParity: 0 };
      rowByKey.set(key, row);
      rows.push(row);
    }
    row.runs++;
    if (record.status === "completed") row.completed++;
    else row.failed++;
    if (record.timedOut === true) row.timeouts++;
    if (record.score?.atParity === true) row.atParity++;
    if (record.started === true) {
      const t = totalTokensOf(record);
      if (t === undefined) row.tokens = "not reported";
      else if (row.tokens !== "not reported") row.tokens += t;
    }
  }
  const cells = new Map<string, { baseline?: PilotRunLike; toolkit?: PilotRunLike }>();
  for (const record of records) {
    const key = `${record.taskId}\u0000${record.repetition}`;
    const cell = cells.get(key) ?? {};
    cell[record.arm] = record;
    cells.set(key, cell);
  }
  let paired = 0;
  let baselineAtParity = 0;
  let toolkitAtParity = 0;
  for (const cell of cells.values()) {
    if (cell.baseline === undefined || cell.toolkit === undefined) continue;
    paired++;
    if (cell.baseline.score?.atParity === true) baselineAtParity++;
    if (cell.toolkit.score?.atParity === true) toolkitAtParity++;
  }
  return { runs: records.length, completed, failed, timeouts, tokens, paired, baselineAtParity, toolkitAtParity, failureReasons, rows };
}

export function formatPilotSummary(records: readonly PilotRunLike[], stopped?: string): string[] {
  const s = summarizePilot(records);
  const lines = [
    `Pilot summary: ${s.runs} run(s), ${s.completed} completed, ${s.failed} failed, ${s.timeouts} timeout(s), tokens ${s.tokens === "not reported" ? "not reported" : s.tokens}`,
    `Paired: ${s.paired} pair(s); baseline at parity ${s.baselineAtParity}/${s.paired}, toolkit at parity ${s.toolkitAtParity}/${s.paired}`,
  ];
  const reasons = Object.entries(s.failureReasons).sort(([a], [b]) => a.localeCompare(b));
  if (reasons.length > 0) lines.push(`Failures: ${reasons.map(([reason, n]) => `${reason} ${n}`).join(", ")}`);
  for (const row of s.rows) {
    lines.push(`  ${row.taskId} ${row.arm}: ${row.runs} run(s), ${row.completed} completed, ${row.failed} failed, ${row.timeouts} timeout(s), tokens ${row.tokens === "not reported" ? "not reported" : row.tokens}, at parity ${row.atParity}`);
  }
  if (stopped !== undefined) lines.push(`Stopped: ${stopped}`);
  return lines;
}

/** Arm order of one task cell: alternates by task position and repetition. */
export function pilotArmOrder(position: number, repetition: number): [Arm, Arm] {
  return (position + repetition - 1) % 2 === 0 ? ["baseline", "toolkit"] : ["toolkit", "baseline"];
}

// ---------------------------------------------------------------------------
// Hidden checks

const TINY_HIDDEN_RUNNER = `import importlib.util, json, sys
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

function findPython(): { command: string; prefixArgs: string[] } {
  const configured = (process.env.PYTHON ?? process.env.REWA_PYTHON ?? "").trim();
  const candidates: { command: string; prefixArgs: string[] }[] = [];
  if (configured !== "") candidates.push({ command: configured, prefixArgs: [] });
  candidates.push({ command: "python", prefixArgs: [] }, { command: "py", prefixArgs: ["-3"] }, { command: "python3", prefixArgs: [] });
  for (const candidate of candidates) {
    const r = spawnSync(candidate.command, [...candidate.prefixArgs, "-c", "import sys; print(sys.version_info[0])"], {
      encoding: "utf8", windowsHide: true, timeout: 30_000,
    });
    if (r.status === 0 && (r.stdout ?? "").trim() === "3") return candidate;
  }
  throw new Error("Python 3 was not found for the hidden checks (set PYTHON or REWA_PYTHON)");
}

/** The folder of a pilot task's hidden checks: the cases, one `original.*` adapter and one `port.*` adapter. */
function pilotHiddenDir(root: string, taskId: string): string | undefined {
  const dir = join(root, "bench", "real-projects", "hidden", taskId);
  if (!existsSync(join(dir, "hidden-checks.json"))) return undefined;
  const names = readdirSync(dir);
  const has = (prefix: string): boolean => names.some((name) => name.startsWith(`${prefix}.`));
  return has("original") && has("port") ? dir : undefined;
}

interface HiddenRunOptions {
  root: string;
  manifestPath: string;
  hiddenDirs: ReadonlyMap<string, string>;
  dryRun: boolean;
}

function parseHiddenReport(stdout: string, taskId: string): { passed: number; total: number } {
  let report: unknown;
  try {
    report = JSON.parse(stdout);
  } catch {
    throw new Error(`hidden runner printed no JSON for ${taskId}`);
  }
  if (!isRecord(report) || typeof report.passed !== "number" || typeof report.total !== "number") {
    throw new Error(`hidden runner report is invalid for ${taskId}`);
  }
  if (isRecord(report.original) && report.original.ok === false) throw new Error(`hidden check original failed for ${taskId}`);
  return { passed: report.passed, total: report.total };
}

function runHiddenChecks(task: ProjectTask, ctx: ProjectHiddenContext, o: HiddenRunOptions): ProjectHiddenCheckResult {
  const pilotDir = o.hiddenDirs.get(task.id);
  const work = mkdtempSync(join(dirname(ctx.hiddenFile), "hidden-run-"));
  try {
    if (pilotDir !== undefined) {
      const runnerDir = join(o.root, "bench", "real-projects", "hidden");
      cpSync(join(runnerDir, "run.mjs"), join(work, "run.mjs"));
      const taskDir = join(work, task.id);
      mkdirSync(taskDir, { recursive: true });
      for (const name of readdirSync(pilotDir)) {
        if (/^(original|port)\./.test(name)) cpSync(join(pilotDir, name), join(taskDir, name));
      }
      writeFileSync(join(taskDir, "hidden-checks.json"), readFileSync(ctx.hiddenFile), { mode: 0o600 });
      const r = spawnSync(process.execPath, [
        join(work, "run.mjs"), "--task", o.manifestPath, "--id", task.id,
        "--source", ctx.snapshot, "--port", ctx.portDir,
      ], { encoding: "utf8", windowsHide: true, timeout: 30 * 60 * 1000, maxBuffer: 32 * 1024 * 1024 });
      if (r.error) throw new Error(`hidden runner could not run for ${task.id}: ${r.error.message}`);
      return parseHiddenReport(r.stdout ?? "", task.id);
    }
    if (!o.dryRun) throw new Error(`${task.id}: hidden checks are missing`);
    const runner = join(work, "run_hidden.py");
    writeFileSync(runner, TINY_HIDDEN_RUNNER, "utf8");
    const python = findPython();
    const r = spawnSync(python.command, [...python.prefixArgs, runner, ctx.portDir, ctx.hiddenFile], {
      encoding: "utf8", windowsHide: true, timeout: 5 * 60 * 1000,
    });
    if (r.status !== 0) throw new Error(`hidden runner failed for ${task.id}`);
    return parseHiddenReport((r.stdout ?? "").trim(), task.id);
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

// ---------------------------------------------------------------------------
// Pilot options and run

export interface PilotOptions {
  /** Repository root; default the checkout holding this script. */
  root?: string;
  manifestPath?: string;
  approvalPath?: string;
  tasks?: readonly string[];
  repetitions?: number;
  tokenCap?: number;
  /** Iteration number recorded with each run. Runs of earlier iterations stay in the ledger and are not repeated. Default: 1. */
  iteration?: number;
  /** Private bench home of this process. Give each parallel runner its own, or the second one is refused by the lock. */
  benchHome?: string;
  allowDirty?: boolean;
  dryRun?: boolean;
  paths?: BenchPaths;
  agentRoot?: string;
  step?: StepCommand;
  stepRealHome?: string;
  mcpEntry?: string;
  source?: (task: ProjectTask) => string;
  now?: () => Date;
  log?: (line: string) => void;
}

export interface PilotResult {
  records: RunRecord[];
  ledgerPath: string;
  manifestPath: string;
  commit: string;
  stopped?: string;
  summary: string[];
}

export async function runPilot(o: PilotOptions = {}): Promise<PilotResult> {
  const root = resolve(o.root ?? REPO_ROOT);
  const log = o.log ?? ((line: string) => console.log(line));
  const dryRun = o.dryRun === true;
  const now = o.now ?? (() => new Date());

  const approvalPath = resolve(o.approvalPath ?? join(root, "bench", "owner-approval.json"));
  const approval: OwnerApproval = loadOwnerApproval(approvalPath);
  const active = effectiveApproval(approval);
  if (now().getTime() >= Date.parse(active.mergeGateDeadline)) {
    throw new Error(`owner approval deadline passed (${active.mergeGateDeadline})`);
  }
  const config = {
    codingAgent: "step",
    version: approval.codingAgent.version,
    model: approval.model,
    reasoningEffort: approval.reasoningEffort,
  };
  const mismatch = approvalMatches(approval, config);
  if (mismatch.length > 0) throw new Error(`owner approval does not match the pilot: ${mismatch.join("; ")}`);
  const priceTable = loadPriceTable(resolve(root, approval.priceTable));
  const price: ModelPrice | undefined = priceTable.models[approval.model];

  const manifestPath = resolve(o.manifestPath ?? join(root, "bench", "real-projects", dryRun ? "tiny-local/project.json" : "pilot/projects.json"));
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (e) {
    throw new Error(`manifest ${manifestPath} is unreadable: ${messageOf(e)}`);
  }
  const validated = validateProjectManifest(manifest);
  if (!validated.ok) throw new Error(validated.errors.map(formatProjectError).join("\n"));
  let tasks = validated.tasks;
  if (o.tasks !== undefined) {
    const wanted = new Set(o.tasks);
    const unknown = [...wanted].filter((id) => !tasks.some((task) => task.id === id));
    if (unknown.length > 0) throw new Error(`unknown task id(s): ${unknown.join(", ")}`);
    tasks = tasks.filter((task) => wanted.has(task.id));
  }
  if (tasks.length === 0) throw new Error("no project tasks selected");

  const tree = assertCleanWorkingTree(root, o.allowDirty === true);
  const repetitions = o.repetitions ?? 1;
  if (!Number.isSafeInteger(repetitions) || repetitions < 1) throw new Error("repetitions must be a positive whole number");
  const tokenCap = o.tokenCap ?? DEFAULT_TOKEN_CAP;
  if (!Number.isSafeInteger(tokenCap) || tokenCap < 0) throw new Error("token cap must be a non-negative whole number");
  const runCountCap = typeof approval.spendingCap.runCountCap === "number" ? approval.spendingCap.runCountCap : null;

  const ledgerPath = join(dirname(manifestPath), "ledger.jsonl");
  const tempDirs: string[] = [];
  const makeTemp = (prefix: string): string => {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  let paths: BenchPaths;
  let agentRoot = o.agentRoot;
  let stepRealHomePath = o.stepRealHome;
  let mcpEntry = o.mcpEntry;
  let source = o.source;
  if (dryRun) {
    paths = o.paths ?? benchPaths(join(makeTemp("rewa-pilot-bench-"), "bench-home"));
    if (agentRoot === undefined) agentRoot = join(makeTemp("rewa-pilot-agents-"), "agents");
    if (stepRealHomePath === undefined) {
      stepRealHomePath = join(makeTemp("rewa-pilot-home-"), "real-step");
      mkdirSync(stepRealHomePath, { recursive: true });
      writeFileSync(join(stepRealHomePath, "auth.json"), JSON.stringify({ dryRun: true }), "utf8");
    }
    if (mcpEntry === undefined) mcpEntry = join(root, "bench", "real-projects", "stub-mcp.mjs");
    if (source === undefined) source = () => join(root, "bench", "real-projects", "tiny-local", "source");
  } else {
    // One bench home per process: its lock lets one runner use the records, so parallel tasks need separate homes.
    paths = o.paths ?? (o.benchHome === undefined ? benchPaths() : benchPaths(resolve(o.benchHome)));
  }
  const step: StepCommand = o.step ?? (dryRun
    ? { command: process.execPath, prefixArgs: [join(root, "bench", "real-projects", "stub-step.mjs")] }
    : resolveStepCommand());
  const stepHome = stepRealHomePath ?? realStepHome();

  try {
    // Seal the hidden checks into the vault before any agent process starts.
    const key = randomBytes(32);
    const hiddenDirs = new Map<string, string>();
    for (const task of tasks) {
      const pilotDir = pilotHiddenDir(root, task.id);
      let bytes: Buffer;
      if (pilotDir !== undefined) {
        bytes = readFileSync(join(pilotDir, "hidden-checks.json"));
        hiddenDirs.set(task.id, pilotDir);
      } else if (dryRun) {
        const sibling = join(dirname(manifestPath), "hidden-checks.json");
        if (!existsSync(sibling)) throw new Error(`${task.id}: hidden checks are missing at ${sibling}`);
        bytes = readFileSync(sibling);
      } else {
        throw new Error(`${task.id}: hidden checks are missing at ${join(root, "bench", "real-projects", "hidden", task.id)}`);
      }
      const problem = hiddenCheckDigestProblem(task, bytes);
      if (problem !== undefined) throw new Error(`${task.id}: ${problem}`);
      sealTrace(paths, task.id, bytes, key);
    }
    const taskSetDigest = fileDigest(readFileSync(manifestPath));
    const hiddenChecks = (task: ProjectTask, ctx: ProjectHiddenContext): ProjectHiddenCheckResult =>
      runHiddenChecks(task, ctx, { root, manifestPath, hiddenDirs, dryRun });

    const appended = new Set<string>();
    const onRecord = (record: RunRecord): void => {
      if (appended.has(record.runId)) return;
      if (record.score === undefined && record.scoreError === undefined) return;
      appended.add(record.runId);
      appendFileSync(ledgerPath, JSON.stringify(record) + "\n", "utf8");
      log(formatRunLine(record));
    };
    const beforeStart = (): void => {
      const check = checkPilotCaps(readPilotLedger(ledgerPath), { runCountCap, tokenCap });
      if (!check.ok) throw new PilotCapStop(check.reason, check.detail);
    };

    let stopped: string | undefined;
    for (let position = 0; position < tasks.length && stopped === undefined; position++) {
      const task = tasks[position]!;
      for (let repetition = 1; repetition <= repetitions && stopped === undefined; repetition++) {
        for (const arm of pilotArmOrder(position, repetition)) {
          const check = checkPilotCaps(readPilotLedger(ledgerPath), { runCountCap, tokenCap });
          if (!check.ok) {
            stopped = `${check.reason}: ${check.detail}`;
            log(`stopped: ${stopped}`);
            break;
          }
          try {
            await runProjectBenchmark({
              driver: "step",
              repoRoot: root,
              tasks: [task],
              taskSetDigest,
              toolkitCommit: tree.commit,
              config,
              approval,
              price,
              iteration: o.iteration ?? 1,
              repetitions: repetition,
              arms: [arm],
              paths,
              ...(agentRoot === undefined ? {} : { agentRoot }),
              ...(o.now === undefined ? {} : { now: o.now }),
              ...(stepHome === "" ? {} : { stepRealHome: stepHome }),
              ...(mcpEntry === undefined ? {} : { mcpEntry }),
              ...(source === undefined ? {} : { source }),
              step,
              hiddenChecks,
              vaultKey: key,
              beforeStart,
              onRecord,
            });
          } catch (error) {
            if (error instanceof PilotCapStop) {
              stopped = error.message;
              log(`stopped: ${stopped}`);
              break;
            }
            throw error;
          }
        }
      }
    }

    const selected = new Set(tasks.map((task) => task.id));
    const records = readPilotLedger(ledgerPath).filter((record) => selected.has(record.taskId));
    const summary = formatPilotSummary(records, stopped);
    for (const line of summary) log(line);
    return {
      records, ledgerPath, manifestPath, commit: tree.commit, summary,
      ...(stopped === undefined ? {} : { stopped }),
    };
  } finally {
    for (const dir of tempDirs) {
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
      } catch {
        /* best effort */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Command line

export interface PilotCliArgs {
  manifest?: string;
  approval?: string;
  tasks?: string[];
  repetitions?: number;
  tokenCap?: number;
  iteration?: number;
  benchHome?: string;
  allowDirty: boolean;
  dryRun: boolean;
  help: boolean;
}

function wholeNumber(text: string, flag: string): number {
  if (!/^\d+$/.test(text.trim())) throw new Error(`${flag} needs a whole number`);
  const n = Number(text.trim());
  if (!Number.isSafeInteger(n)) throw new Error(`${flag} is too large`);
  return n;
}

export function parsePilotArgs(argv: readonly string[]): PilotCliArgs {
  const out: PilotCliArgs = { allowDirty: false, dryRun: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const value = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${arg} needs a value`);
      return v;
    };
    if (arg === "--manifest") out.manifest = value();
    else if (arg === "--approval") out.approval = value();
    else if (arg === "--tasks") {
      const list = value().split(",").map((s) => s.trim()).filter((s) => s !== "");
      if (list.length === 0) throw new Error("--tasks needs at least one task id");
      out.tasks = list;
    } else if (arg === "--repetitions") out.repetitions = wholeNumber(value(), "--repetitions");
    else if (arg === "--iteration") out.iteration = wholeNumber(value(), "--iteration");
    else if (arg === "--bench-home") out.benchHome = value();
    else if (arg === "--token-cap") out.tokenCap = wholeNumber(value(), "--token-cap");
    else if (arg === "--allow-dirty") out.allowDirty = true;
    else if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return out;
}

async function main(argv: readonly string[]): Promise<number> {
  let args: PilotCliArgs;
  try {
    args = parsePilotArgs(argv);
  } catch (e) {
    process.stderr.write(`bench-pilot: ${messageOf(e)}\n${USAGE}\n`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    await runPilot({
      ...(args.manifest === undefined ? {} : { manifestPath: args.manifest }),
      ...(args.approval === undefined ? {} : { approvalPath: args.approval }),
      ...(args.tasks === undefined ? {} : { tasks: args.tasks }),
      ...(args.repetitions === undefined ? {} : { repetitions: args.repetitions }),
      ...(args.iteration === undefined ? {} : { iteration: args.iteration }),
      ...(args.benchHome === undefined ? {} : { benchHome: args.benchHome }),
      ...(args.tokenCap === undefined ? {} : { tokenCap: args.tokenCap }),
      allowDirty: args.allowDirty,
      dryRun: args.dryRun,
    });
    return 0;
  } catch (e) {
    process.stderr.write(`bench-pilot: ${messageOf(e)}\n`);
    return 2;
  }
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).then((code) => {
    if (code !== 0) process.exitCode = code;
  });
}
