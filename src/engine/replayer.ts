// Replayer: runs the ported Unit over every recorded Case and hands the target
// Observations to the Differ (task 7.1; Requirements 5.1, 5.7, 5.9, 5.10, 6.4,
// 6.7; design "Parity_Engine stages / Replayer").
//
// One `replay` call handles one Unit, in this order:
//
// 1. Digest check. The digest in the metadata line is compared with the
//    SHA-256 of the entry lines before anything else runs, so a changed entry
//    is "trace tampered" whatever else it breaks (a changed origin would also
//    break the Case counts). Both digests go to the Audit_Log; no build runs
//    and no Case runs (Requirement 5.7).
// 2. Parse with the Trace_Codec. Any other malformation, or a Trace_File
//    recorded for a different Unit, is "trace error"; no build, no Case.
// 3. Build the port. A non-zero exit code is "build failed" with the exit
//    code and the last 50 lines of the build output; zero Cases run
//    (Requirement 5.9).
// 4. Each entry in file order. An "unrecordable" entry is not replayed and is
//    listed (Requirement 5.1). Every other entry runs under the Trace_File's
//    instant, seed and variables and under the entry's own zone and locale
//    (Requirement 6.4), twice, in two separate processes, as the Recorder does
//    (`observePairs`), with the 10 s limit per Case (Requirement 2.7). Two
//    runs that differ in any field give a Nondeterminism_Signal naming the
//    Case and the fields; the port fails, and replay goes on so every Case is
//    still compared (Requirement 6.7). An adapter that returns no Observation
//    gives `{ kind: "missing", reason }`, carried as the target Observation
//    (Requirement 5.10); the Differ counts it as an "outcome" Divergence.
// 5. The Differ (`compareCases`) compares the first target run of every
//    replayed entry with the recorded source Observation. Every Divergence is
//    returned, no cap (Requirements 5.3, 5.4).
//
// The Replayer writes no file. Its verdict is data for the Parity_Gate (task
// 10.1): `exitCode` is 0 only when at least one entry was replayed, the Differ
// found zero Divergences and no Nondeterminism_Signal was raised.
// Adapter errors (a bug in an adapter, not a Case outcome) propagate, as in
// the Recorder.
//
// Language-neutral by rule (Requirement 2.2): nothing here names a language.

import type { CaseEnv, SourceAdapter, TargetAdapter } from "../adapters/types.js";
import type { AuditLog } from "../audit.js";
import { type Canonical, hasHoles, hasUndefinedElement } from "./canonical.js";
import { type CaseComparison, type DifferOptions, compareCases, notForPort, pastTheEnd } from "./differ.js";
import { combinations } from "./pinned-env.js";
import { type NondeterminismSignal, caseBatch, observationDiff, observePairs } from "./recorder.js";
import { unitId } from "./run-config.js";
import { TRACE_FORMAT_VERSION, type TraceError, type TraceMeta, parseTrace, traceDigest } from "./trace-codec.js";
import type { Case, CaseOrigin, Divergence, Observation, ObservationView, TraceEntry, UnitSignature } from "./types.js";

/** Audit_Log `engine` field of every Replayer event. */
export const REPLAYER_ENGINE = "replayer";

/** Lines of build output kept on a failed build (Requirement 5.9). */
export const BUILD_TAIL_LINES = 50;

export interface ReplayOptions {
  /** Trace_File contents as read from disk (bytes) or already decoded. */
  trace: string | Uint8Array;
  /** Signature of the Unit; must name the Unit the Trace_File was recorded for. */
  signature: UnitSignature;
  adapter: TargetAdapter;
  /** Directory of the ported Unit, passed to `build` and `runCase`. */
  portDir: string;
  /** Differ options for the Unit (`differOptions(pair, config, unit)`). */
  differ: DifferOptions;
  /** The run's Audit_Log (`sandbox.audit`). */
  audit: Pick<AuditLog, "append">;
}

/** A recorded entry that was not replayed because the source could not observe it. */
export interface NotReplayedCase {
  origin: CaseOrigin;
  args: Canonical[];
  zone: string;
  locale: string;
  /** The Recorder's reason. */
  reason: string;
}

/** Replayed entry counts for one (zone, locale) combination (Requirement 6.4). */
export interface ReplayComboCount {
  zone: string;
  locale: string;
  real: number;
  generated: number;
}

export interface ReplayCounts {
  /** Replayed entries by origin. */
  real: number;
  generated: number;
  /** Entries recorded as unrecordable. */
  unrecordable: number;
  replayed: number;
  /** Equal to `unrecordable`: every unrecordable entry, and only those, is skipped. */
  notReplayed: number;
}

export type ReplayResult =
  | {
      status: "trace tampered";
      exitCode: 1;
      unit: string;
      expectedDigest: string;
      computedDigest: string;
      message: string;
    }
  | { status: "trace error"; exitCode: 1; unit: string; error?: TraceError; message: string }
  | {
      status: "build failed";
      exitCode: 1;
      unit: string;
      traceDigest: string;
      buildExitCode: number;
      /** Last 50 lines of the build output. */
      buildTail: string;
      /** Always 0 (Requirement 5.9). */
      casesRun: 0;
      message: string;
    }
  | {
      status: "replayed";
      /** 0 only with at least one replayed entry, zero Divergences and no Nondeterminism_Signal. */
      exitCode: 0 | 1;
      unit: string;
      meta: TraceMeta;
      traceDigest: string;
      buildExitCode: 0;
      /** One per replayed entry, in file order; `target` is the first of the two runs. */
      comparisons: CaseComparison[];
      /** Every Divergence, in entry order, no cap. */
      divergences: Divergence[];
      /** One per replayed entry whose two target runs differ. */
      nondeterminism: NondeterminismSignal[];
      notReplayed: NotReplayedCase[];
      counts: ReplayCounts;
      byCombo: ReplayComboCount[];
      /** Answers of the port in one process depend on the calls made there before them. */
      orderMatters?: true;
      /** Entries that count neither for nor against the port (`pastTheEnd`); not in `comparisons`. */
      pastTheEnd?: { stops: CaseComparison[]; goesOn: CaseComparison[] };
      /** Entries that the port could not be given (`notForPort`); not in `comparisons` either. */
      notForPort?: { noText: number; anotherType: CaseComparison[] };
    };

// ---------------------------------------------------------------------------
// Helpers

/** The last `n` lines of `output`; "\r\n" counts as one line end and a final line end adds no empty line. */
export function lastLines(output: string, n: number = BUILD_TAIL_LINES): string {
  const lines = output.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.slice(-n).join("\n");
}

function decodeText(input: string | Uint8Array): string | undefined {
  if (typeof input === "string") return input;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(input);
  } catch {
    return undefined;
  }
}

/**
 * The metadata digest and the digest computed over the entry lines, computed
 * the way the Trace_Codec does. Undefined when the file is too broken for a
 * digest comparison (not UTF-8, no metadata line, no digest string); the
 * parser then names the fault.
 */
export function digestPair(input: string | Uint8Array): { expected: string; computed: string } | undefined {
  const text = decodeText(input);
  if (text === undefined) return undefined;
  const lf = text.indexOf("\n");
  if (lf === -1) return undefined;
  let meta: unknown;
  try {
    meta = JSON.parse(text.slice(0, lf));
  } catch {
    return undefined;
  }
  if (typeof meta !== "object" || meta === null) return undefined;
  const expected = (meta as { digest?: unknown }).digest;
  if (typeof expected !== "string") return undefined;
  const lines = text.slice(lf + 1).split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return { expected, computed: traceDigest(lines) };
}

function caseText(args: readonly Canonical[]): string {
  const s = JSON.stringify(args);
  return s.length > 200 ? `${s.slice(0, 200)}...` : s;
}

type RecordedEntry = Extract<TraceEntry, { obs: Observation }>;

/** Reasons a recorded entry is not replayed; the Parity_Gate never reports parity while any remains. */
export const UNCOMPARED_REASONS: readonly string[] = [
  "trace format 1 cannot tell an array hole from undefined; record the source again",
  "the target language has no array holes; this case cannot be compared",
];

function isRecorded(e: TraceEntry): e is RecordedEntry {
  return "obs" in e;
}

// ---------------------------------------------------------------------------
// Replayer

/** Replays one Unit's Trace_File against the port. Writes no file. */
export async function replay(opts: ReplayOptions): Promise<ReplayResult> {
  const unit = unitId(opts.signature.unit);
  const audit = (detail: Record<string, unknown>): void => {
    opts.audit.append(REPLAYER_ENGINE, "verdict", { unit, stage: "replay", ...detail });
  };

  // 1. Digest before anything runs (Requirement 5.7).
  const digests = digestPair(opts.trace);
  if (digests !== undefined && digests.expected !== digests.computed) {
    audit({ verdict: "trace tampered", expectedDigest: digests.expected, computedDigest: digests.computed });
    return {
      status: "trace tampered",
      exitCode: 1,
      unit,
      expectedDigest: digests.expected,
      computedDigest: digests.computed,
      message: `${unit}: trace tampered: metadata digest ${digests.expected}, entries digest ${digests.computed}; no Case replayed`,
    };
  }

  // 2. Parse.
  const parsed = parseTrace(opts.trace);
  if (!parsed.ok) {
    audit({ verdict: "trace error", reason: parsed.error.reason, line: parsed.error.line });
    return { status: "trace error", exitCode: 1, unit, error: parsed.error, message: `${unit}: Trace_File rejected: ${parsed.error.message}` };
  }
  const { meta, entries } = parsed;
  if (meta.unit !== unit) {
    audit({ verdict: "trace error", reason: "unit mismatch", traceUnit: meta.unit });
    return { status: "trace error", exitCode: 1, unit, message: `${unit}: Trace_File was recorded for ${meta.unit}` };
  }

  if (opts.adapter.requiresCompleteTrace) {
    // Matching two hung processes would otherwise count as a mapped error.
    const timedOut = entries.some(e => isRecorded(e) && e.obs.kind === "throw" && e.obs.error.kind === "timeout");
    if (meta.counts.unrecordable > 0 || timedOut) {
      const issue = timedOut ? "a source timeout" : `${meta.counts.unrecordable} unrecordable case(s)`;
      const reason = `target requires a complete trace, found ${issue}`;
      audit({ verdict: "trace error", reason });
      return { status: "trace error", exitCode: 1, unit, message: `${unit}: ${reason}` };
    }
  }

  // 3. Build first (Requirement 5.9).
  const build = await opts.adapter.build(opts.portDir, opts.signature);
  if (build.exitCode !== 0) {
    const buildTail = lastLines(build.output);
    audit({ verdict: "build failed", buildExitCode: build.exitCode, digest: meta.digest });
    return {
      status: "build failed",
      exitCode: 1,
      unit,
      traceDigest: meta.digest,
      buildExitCode: build.exitCode,
      buildTail,
      casesRun: 0,
      message: `${unit}: build failed with exit code ${build.exitCode}; no Case replayed`,
    };
  }
  if (build.cannotCall !== undefined) {
    audit({ verdict: "trace error", reason: build.cannotCall });
    return { status: "trace error", exitCode: 1, unit, message: build.cannotCall };
  }

  // 4. Every entry under its own zone and locale, twice.
  const byCombo: ReplayComboCount[] = combinations(meta.env).map((c) => ({ zone: c.zone, locale: c.locale, real: 0, generated: 0 }));
  const comboOf = (zone: string, locale: string): ReplayComboCount => {
    let c = byCombo.find((x) => x.zone === zone && x.locale === locale);
    if (c === undefined) {
      c = { zone, locale, real: 0, generated: 0 };
      byCombo.push(c);
    }
    return c;
  };
  const all: CaseComparison[] = [];
  const nondeterminism: NondeterminismSignal[] = [];
  const notReplayed: NotReplayedCase[] = [];
  const jobs: { e: RecordedEntry; cs: Case; env: CaseEnv }[] = [];

  for (const e of entries) {
    if (!isRecorded(e)) {
      notReplayed.push({ origin: e.origin, args: e.args, zone: e.zone, locale: e.locale, reason: e.unrecordable.reason });
      continue;
    }
    const observed = [...e.args, ...(e.obs.kind === "return" ? [e.obs.value] : []), ...e.obs.mutated.map((m) => m.value)];
    // Format 1 Node traces wrote an array hole as undefined, so neither reading is safe.
    if (meta.v === TRACE_FORMAT_VERSION && meta.toolchain.name === "node" && observed.some(hasUndefinedElement)) {
      notReplayed.push({ origin: e.origin, args: e.args, zone: e.zone, locale: e.locale,
        reason: UNCOMPARED_REASONS[0] });
      continue;
    }
    if (!opts.adapter.supportsArrayHoles && observed.some(hasHoles)) {
      notReplayed.push({ origin: e.origin, args: e.args, zone: e.zone, locale: e.locale,
        reason: UNCOMPARED_REASONS[1] });
      continue;
    }
    const env: CaseEnv = { instant: meta.env.instant, zone: e.zone, locale: e.locale, seed: meta.env.seed, vars: { ...meta.env.vars } };
    const cs = { origin: e.origin, ...(e.seed !== undefined ? { seed: e.seed } : {}), args: e.args };
    jobs.push({ e, cs, env });
  }

  let orderMatters = false;
  const pairs = await observePairs(jobs, ({ cs, env }) => opts.adapter.runCase(opts.portDir, opts.signature, cs, env), {
    together: caseBatch(opts.adapter, opts.portDir, opts.signature),
    stopAtHang: true,
    orderMatters: () => (orderMatters = true),
  });
  for (let i = 0; i < jobs.length; i++) {
    const { e } = jobs[i];
    const pair = pairs[i];
    if (pair === undefined) {
      notReplayed.push({ origin: e.origin, args: e.args, zone: e.zone, locale: e.locale, reason: "not run: the port did not finish an earlier Case" });
      continue;
    }
    const [first, second] = pair;
    const fields = observationDiff(first, second);
    if (fields.length > 0) {
      nondeterminism.push({
        kind: "nondeterministic observation",
        unit,
        origin: e.origin,
        args: e.args,
        zone: e.zone,
        locale: e.locale,
        fields,
        first,
        second,
      });
    }
    all.push({ case: e.args, origin: e.origin, zone: e.zone, locale: e.locale, source: e.obs, target: first });
  }

  // 5. Differ.
  const comparisons: CaseComparison[] = [];
  const apart = { stops: [] as CaseComparison[], goesOn: [] as CaseComparison[] };
  const given: CaseComparison[] = [];
  const refused = { noText: 0, anotherType: [] as CaseComparison[] };
  for (const c of all) {
    const why = notForPort(c, opts.differ);
    if (why === undefined) given.push(c);
    else if (why === "no text") refused.noText++;
    else if (why === "another type") refused.anotherType.push(c);
  }
  for (const c of given) {
    const end = pastTheEnd(c, opts.differ);
    (end === undefined ? comparisons : end === "stops" ? apart.stops : apart.goesOn).push(c);
  }
  const divergences = compareCases(comparisons, opts.differ);
  for (const c of comparisons) comboOf(c.zone, c.locale)[c.origin]++;

  const counts: ReplayCounts = { real: 0, generated: 0, unrecordable: notReplayed.length, replayed: comparisons.length, notReplayed: notReplayed.length };
  for (const c of comparisons) counts[c.origin]++;
  const exitCode = counts.replayed > 0 && divergences.length === 0 && nondeterminism.length === 0 ? 0 : 1;

  audit({
    verdict: exitCode === 0 ? "replayed clean" : "replayed with failures",
    digest: meta.digest,
    counts,
    divergences: divergences.length,
    nondeterminism: nondeterminism.map((s) => ({ origin: s.origin, args: caseText(s.args), zone: s.zone, locale: s.locale, fields: s.fields })),
  });

  return {
    status: "replayed",
    exitCode,
    unit,
    meta,
    traceDigest: meta.digest,
    buildExitCode: 0,
    comparisons,
    divergences,
    nondeterminism,
    notReplayed,
    counts,
    byCombo,
    ...(orderMatters ? { orderMatters } : {}),
    ...(comparisons.length === given.length ? {} : { pastTheEnd: apart }),
    ...(given.length === all.length ? {} : { notForPort: refused }),
  };
}

/**
 * The compared Cases once more, all calls in one process on each side and in
 * the same order: what either side keeps between calls (a counter, a list that
 * is not cleared) shows only here, because every compared Case ran in a
 * process of its own. Undefined where an adapter cannot run Cases together.
 */
export async function replayInOneProcess(o: {
  comparisons: readonly CaseComparison[];
  source: SourceAdapter;
  repoRoot: string;
  target: TargetAdapter;
  portDir: string;
  signature: UnitSignature;
  env: TraceMeta["env"];
  differ: DifferOptions;
}): Promise<Divergence[] | undefined> {
  const source = caseBatch(o.source, o.repoRoot, o.signature);
  const target = caseBatch(o.target, o.portDir, o.signature);
  if (source === undefined || target === undefined) return undefined;
  const found: Divergence[] = [];
  for (const { zone, locale } of combinations(o.env)) {
    const calls = o.comparisons.filter((c) => c.zone === zone && c.locale === locale);
    const env: CaseEnv = { instant: o.env.instant, zone, locale, seed: o.env.seed, vars: { ...o.env.vars } };
    const jobs = calls.map((c) => ({ cs: { origin: c.origin, args: c.case }, env }));
    const [want, got] = [await source(jobs), await target(jobs)];
    calls.forEach((c, i) => {
      const [s, t] = [want[i], got[i]];
      if (s === undefined || s.kind === "missing" || t === undefined) return;
      const d = compareCases([{ ...c, source: s, target: t }], o.differ)[0];
      if (d !== undefined) found.push({ ...d, after: i });
    });
  }
  return found;
}
