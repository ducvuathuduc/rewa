import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { ArmEntry } from "./arm-check.js";
import type { ModelPrice } from "./approval.js";
import { NOT_REPORTED, type CodexRunResult, type CodexUsage, type NotReported } from "./codex-driver.js";
import type { ScoreRecord } from "./scorer.js";
import type { StepUsage } from "./step-driver.js";
import type { SplitName } from "./task-set.js";

/** One project-level gate report saved with a project run. */
export interface ProjectGateReport {
  /** Where the report came from: the rewrite check report or an MCP gate session. */
  source: "rewrite-check" | "mcp-gate";
  /** Path of the saved copy, relative to the run directory. */
  file: string;
  /** SHA-256 of the report file bytes. */
  digest: string;
  /** Verdict the report states, when it states one. */
  decision?: string;
  /** Divergences the report states, when it states a count. */
  divergenceCount?: number;
  /** Failed parts of a rewrite report, when it lists parts. */
  failedParts?: number;
}

/** Project-level results of one run: hidden checks and the task's build and test commands. */
export interface ProjectRunDetails {
  hiddenChecks: { passed: number; total: number };
  build: "passed" | "failed" | "not run";
  buildExitCode?: number;
  test: "passed" | "failed" | "not run";
  testExitCode?: number;
  /** StepCode runs: REWA skill activity entries in the run's event stream. */
  rewaSkillLoads?: number;
  /** StepCode runs: REWA MCP tool calls recorded by the shim's logs. */
  rewaToolCalls?: number;
}

/** Files saved under the run's directory for a project run. */
export interface RunArtifacts {
  finalMessage?: string;
  gateReports?: string;
  hiddenChecks?: string;
  mcpInvocations?: string;
}

export interface RunRecord extends Omit<CodexRunResult, "reason" | "agent"> {
  agent: "codex" | "step";
  reason?: string;
  started: boolean;
  agentVersion: string;
  taskSetDigest: string;
  toolkitCommit: string;
  iteration: number;
  pair: string;
  split?: SplitName;
  repetition: number;
  promptDigest: string;
  snapshotDigest: string;
  tokenBudget: "not enforced";
  wallLimitMs: number;
  inventory: readonly ArmEntry[];
  differences?: string[];
  scorerVersion: string;
  score?: ScoreRecord;
  /** Why scoring failed after its retries; the run then has no score. */
  scoreError?: string;
  /** Operator note on the record (for example why a smoke run was relabelled). */
  note?: string;
  /** Project tasks: hidden check and command results. */
  project?: ProjectRunDetails;
  /** Project tasks: project-level gate reports saved with the run. */
  projectGateReports?: readonly ProjectGateReport[];
  /** Project tasks: files saved under the run directory. */
  artifacts?: RunArtifacts;
  /** StepCode runs: usage fields the CLI reported, kept apart. */
  stepUsage?: StepUsage;
  /** StepCode runs: skill names the run reported as discovered. */
  discoveredSkills?: string[];
  /** StepCode runs: REWA skill activity entries in the event stream. */
  rewaSkillLoads?: number;
  /** StepCode runs: REWA MCP tool calls recorded by the shim's logs. */
  rewaToolCalls?: number;
  /** StepCode runs: number of JSON events by type. */
  eventCounts?: Record<string, number>;
  cost: RunCost;
}

interface RunCost {
  label: "estimated";
  usd: number | NotReported;
  usage: CodexUsage;
}

export function estimatedCost(result: Pick<CodexRunResult, "usage" | "otherUsage">, price: ModelPrice | undefined): RunCost {
  const usage = result.usage;
  const absent: RunCost = { label: "estimated", usd: NOT_REPORTED, usage };
  if (price?.label !== "estimated" || price.inputPerMTok === null || price.outputPerMTok === null) return absent;
  const input = usage.input_tokens;
  const output = usage.output_tokens;
  const cached = usage.cached_input_tokens;
  if (input === NOT_REPORTED || output === NOT_REPORTED || cached === NOT_REPORTED || cached > input) return absent;
  if (cached > 0 && price.cachedInputPerMTok === null) return absent;
  const written = result.otherUsage.cache_write_input_tokens ?? 0;
  if (written > 0 && price.cacheWrite30mPerMTok == null) return absent;
  const usd = ((input - cached) * price.inputPerMTok + cached * (price.cachedInputPerMTok ?? 0)
    + written * (price.cacheWrite30mPerMTok ?? 0) + output * price.outputPerMTok) / 1_000_000;
  return { label: "estimated", usd, usage };
}

export function readRunRecords(path: string): RunRecord[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split(/\r?\n/).filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as RunRecord);
}

/** Reserve a started run before the agent call. Completion replaces only that reservation. */
export function saveRunRecord(path: string, record: RunRecord): void {
  const previous = readRunRecords(path);
  const pos = previous.findIndex((r) => r.runId === record.runId);
  if (pos < 0) previous.push(record);
  else previous[pos] = record;
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, previous.map((r) => JSON.stringify(r) + "\n").join(""), { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
