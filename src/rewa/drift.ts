// `rewa drift`: does a recorded trace still describe the source? Records the
// source again on exactly the inputs, zones and locales of the trace, under the
// trace's pinned environment, and lists each recorded case whose answer
// changed (old and new). With a candidate it also checks the candidate against
// the old and the new recording and names the verdict.
//
// Verdicts after Go Anything internal/drift/drift.go @ 7c8b43b and Rust
// Anything src/drift.rs @ 54160af (MIT); here they apply to a function trace.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeCanonical, parseTrace } from "../engine/trace-codec.js";
import { observationDiff } from "../engine/recorder.js";
import type { Observation, TraceEntry } from "../engine/types.js";
import { readGitCommit } from "../mcp/tools.js";

export const DRIFT_SCHEMA = "rewa.drift/1";

export class DriftUsageError extends Error {}

export interface ChangedCase {
  input: string;
  zone: string;
  locale: string;
  fields: string[];
  recorded: string;
  now: string;
}

export type CandidateVerdict =
  | "candidate matches both"
  | "source changed, candidate still old"
  | "candidate follows the changed source"
  | "source and candidate both differ"
  | "candidate regression";

export interface DriftResult {
  schema: typeof DRIFT_SCHEMA;
  /** passed: every recorded answer is the same; failed: a case changed or the candidate regressed; incomplete: the source could not be recorded again. */
  decision: "passed" | "failed" | "incomplete";
  exitCode: 0 | 1 | 3;
  reason?: string;
  unit: string;
  /** Recorded cases compared. */
  cases: number;
  changed: ChangedCase[];
  /** Recorded cases the source could not observe again (nondeterministic or refused now). */
  unrecorded: number;
  /** The trace's source commit and the checkout's HEAD now. */
  commit: { recorded: string; now: string; changed: boolean };
  candidate?: { old: string; new: string; verdict: CandidateVerdict };
  /** The new recording, when --out was given. */
  newTrace?: string;
  ms: number;
}

export interface DriftOptions {
  pair: string;
  unit: string;
  repo: string;
  trace: string;
  candidate?: string;
  out?: string;
  cwd: string;
  log?: (line: string) => void;
}

function cliArgv(): string[] {
  const self = fileURLToPath(import.meta.url);
  return [...process.execArgv, fileURLToPath(new URL(self.endsWith(".ts") ? "../rewa-cli.ts" : "../rewa-cli.js", import.meta.url))];
}

function rewa(args: string[], cwd: string): { code: number | null; out: string; err: string } {
  const r = spawnSync(process.execPath, [...cliArgv(), ...args], { cwd, encoding: "utf8", timeout: 900_000, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

const caseKey = (e: Pick<TraceEntry, "zone" | "locale" | "args">): string => `${e.zone}\u0000${e.locale}\u0000${e.args.map(encodeCanonical).join(",")}`;

function show(o: Observation): string {
  const text = o.kind === "return" ? `returns ${encodeCanonical(o.value)}` : `throws ${o.error.kind}${o.error.message ? `: ${o.error.message}` : ""}`;
  const out = o.stdout ? ` (stdout ${JSON.stringify(o.stdout.length > 80 ? o.stdout.slice(0, 80) + "..." : o.stdout)})` : "";
  return (text.length > 300 ? text.slice(0, 300) + "..." : text) + out;
}

const verdictOf = (old: string, now: string, sourceChanged: boolean): CandidateVerdict => {
  const passOld = old === "passed";
  const passNew = now === "passed";
  if (!sourceChanged) return passOld ? "candidate matches both" : "candidate regression";
  if (passOld && !passNew) return "source changed, candidate still old";
  if (passNew && !passOld) return "candidate follows the changed source";
  if (passNew && passOld) return "candidate matches both";
  return "source and candidate both differ";
};

export function runDrift(o: DriftOptions): DriftResult {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const parsed = parseTrace(readFileSync(o.trace));
  if (!parsed.ok) throw new DriftUsageError(`--trace ${o.trace} is not a valid Trace_File`);
  const meta = parsed.meta;
  const recorded = parsed.entries.filter((e): e is Extract<TraceEntry, { obs: Observation }> => "obs" in e);
  const nowCommit = readGitCommit(o.repo);
  const commit = { recorded: meta.commit, now: nowCommit, changed: meta.commit !== nowCommit };
  const base = { schema: DRIFT_SCHEMA, unit: meta.unit, cases: recorded.length, commit } as const;
  if (recorded.length === 0) return { ...base, decision: "incomplete", exitCode: 3, reason: "the trace holds no recorded case", changed: [], unrecorded: 0, ms: Date.now() - started };

  const work = mkdtempSync(join(tmpdir(), "rewa-drift-"));
  try {
    const seen = new Set<string>();
    const lines: string[] = [];
    for (const e of recorded) {
      const args = e.args.map(encodeCanonical).join(",");
      if (seen.has(args)) continue;
      seen.add(args);
      lines.push(`{"args":[${args}]}`);
    }
    writeFileSync(join(work, "fixture.jsonl"), lines.join("\n") + "\n");
    const env = meta.env as unknown as Record<string, unknown>;
    const pinned = Object.fromEntries(["instant", "zones", "locales", "seed", "vars"].filter((k) => env[k] !== undefined).map((k) => [k, env[k]]));
    writeFileSync(join(work, "config.json"), JSON.stringify({ pinned, caseBudget: 0, fuzzSeed: meta.seed }));
    const rec = rewa(["record", "--pair", o.pair, "--unit", o.unit, "--repo", o.repo, "--fixture", join(work, "fixture.jsonl"), "--config", join(work, "config.json"), "--runs-dir", join(work, "runs"), "--approve"], o.cwd);
    const newTrace = /trace: (.+\.trace)/.exec(rec.out + rec.err)?.[1]?.trim();
    if (rec.code !== 0 || newTrace === undefined) {
      return { ...base, decision: "incomplete", exitCode: 3, reason: `recording the source again failed (exit ${rec.code}): ${(rec.out + rec.err).trim().split(/\r?\n/).slice(-1)[0]?.slice(0, 300) ?? ""}`, changed: [], unrecorded: recorded.length, ms: Date.now() - started };
    }
    log(`recorded again: ${newTrace}`);
    const again = parseTrace(readFileSync(newTrace));
    if (!again.ok) return { ...base, decision: "incomplete", exitCode: 3, reason: "the new recording is not a valid Trace_File", changed: [], unrecorded: recorded.length, ms: Date.now() - started };
    const now = new Map(again.entries.map((e) => [caseKey(e), e] as const));
    const changed: ChangedCase[] = [];
    let unrecorded = 0;
    for (const e of recorded) {
      const n = now.get(caseKey(e));
      if (n === undefined || !("obs" in n)) {
        unrecorded++;
        continue;
      }
      const fields = observationDiff(e.obs, n.obs);
      if (fields.length > 0) changed.push({ input: e.args.map(encodeCanonical).join(", "), zone: e.zone, locale: e.locale, fields, recorded: show(e.obs), now: show(n.obs) });
    }
    let out: string | undefined;
    if (o.out !== undefined) {
      mkdirSync(dirname(o.out), { recursive: true });
      copyFileSync(newTrace, o.out);
      out = o.out;
    }
    let candidate: DriftResult["candidate"];
    if (o.candidate !== undefined) {
      const status = (trace: string, name: string): string => {
        const r = rewa(["check", "--pair", o.pair, "--unit", o.unit, "--repo", o.repo, "--trace", trace, "--candidate", o.candidate!, "--runs-dir", join(work, name), "--json"], o.cwd);
        try {
          return String((JSON.parse(r.out) as { status?: unknown }).status ?? `exit ${r.code}`);
        } catch {
          return `exit ${r.code}`;
        }
      };
      const old = status(o.trace, "check-old");
      const fresh = status(newTrace, "check-new");
      candidate = { old, new: fresh, verdict: verdictOf(old, fresh, changed.length > 0) };
      log(`candidate: ${old} on the old recording, ${fresh} on the new one`);
    }
    const regressed = candidate !== undefined && candidate.verdict !== "candidate matches both" && candidate.verdict !== "candidate follows the changed source";
    const decision = changed.length > 0 || regressed ? "failed" : unrecorded > 0 ? "incomplete" : "passed";
    return {
      ...base,
      decision, exitCode: decision === "passed" ? 0 : decision === "failed" ? 1 : 3,
      ...(decision === "incomplete" ? { reason: `${unrecorded} recorded case(s) could not be observed again` } : {}),
      changed, unrecorded, ...(candidate ? { candidate } : {}), ...(out ? { newTrace: out } : {}), ms: Date.now() - started,
    };
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
