// Recorder: records what the original Unit returns, throws and prints
// (task 6.1; Requirements 3.1, 3.2, 3.4, 3.6-3.10, 6.4, 6.6; design
// "Parity_Engine stages / Recorder").
//
// One `record` call handles one Unit:
//
// 1. Read the Unit_Signature, then parse the user fixture file when one is
//    given. A fixture error stops the run before any Case runs (Requirement 3.9).
// 2. Real_Inputs, in read order: the adapter's harvest of literal test calls,
//    then the fixture Cases. A Real_Input whose arguments equal (canonicalEquals)
//    an earlier one is dropped; the first read is kept (Requirement 3.4). The
//    harvest's count of skipped non-literal calls is reported.
// 3. Generated_Inputs, in the order the CaseSource yields them (the Fuzzer,
//    task 9.1, under the case budget of Requirement 7.6). They are not deduped.
// 4. Every Case runs once per (zone, locale) of the Pinned_Environment cross
//    product, zone-major (Requirement 6.4). Each run is done twice, in two
//    separate processes (`observePairs`). An adapter with `runCases` runs a list
//    of Cases per process: one process takes them in order, one backwards, and a
//    sample is repeated in processes of its own. Any difference there, or a Case
//    such a process cannot finish, falls back to a process per Case. Any
//    field that differs between the two runs is a Nondeterminism_Signal: the run
//    stops, writes no Trace_File and sends the Unit to the Refuse_Path
//    (Requirement 6.6). When both runs give no Observation the entry is
//    "unrecordable" with the adapter's reason (Requirement 3.7).
// 5. Zero recorded entries (no Cases, or every one unrecordable) ends the run
//    with "no recordable cases", a non-zero exit code and no Trace_File
//    (Requirement 3.10).
// 6. Otherwise the Trace_File is printed with the Trace_Codec (key values
//    redacted, Requirement 32.7) and written through the Sandbox, which the
//    Guard confines to the sandbox output directory (Requirement 3.8). The
//    Recorder itself writes nothing else; the source checkout is only read.
//
// Output is a function of its inputs only (Requirement 3.6): no time stamps,
// no run ids and no host paths go into the Trace_File.
//
// Language-neutral by rule (Requirement 2.2): nothing here names a language.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { CaseEnv, SourceAdapter } from "../adapters/types.js";
import { currentKeyValues } from "../config.js";
import { type Canonical, canonicalEquals } from "./canonical.js";
import { isRuntimeLimit, sortedTables } from "../adapters/limits.js";
import { TIMEOUT_KIND } from "./child-runner.js";
import { type FixtureFileError, fixtureEvidence, parseFixtureFile } from "./fixture-file.js";
import { inParallel } from "./parallel.js";
import { SEED_MAX, combinations } from "./pinned-env.js";
import { unitId } from "./run-config.js";
import { GuardBlockedError, type Sandbox } from "./sandbox.js";
import { type Toolchain, type TraceCounts, TraceCodecError, countEntries, parseTrace, printTrace, traceDigest, TRACE_FORMAT_HOLES, TRACE_LIMITS } from "./trace-codec.js";
import type { Case, CaseOrigin, MutatedArg, ObservationView, PinnedEnv, TraceEntry, UnitRef, UnitSignature } from "./types.js";

/** Audit_Log `engine` field of every Recorder event. */
export const RECORDER_ENGINE = "recorder";

/** Generated_Inputs for a Unit: the Fuzzer (task 9.1) or any other producer. */
export interface CaseSource {
  cases(signature: UnitSignature): Iterable<Case> | AsyncIterable<Case>;
}

/** A CaseSource that yields the given Cases (tests, or Cases generated elsewhere). */
export function staticCaseSource(cases: Iterable<Case> | AsyncIterable<Case>): CaseSource {
  return { cases: () => cases };
}

export interface RecordOptions {
  /** Source checkout root, passed to the adapter; never written. */
  repoRoot: string;
  unit: UnitRef;
  adapter: SourceAdapter;
  /** Validated Pinned_Environment (`resolveRunConfig`). */
  env: PinnedEnv;
  /** Fuzzer seed recorded in the Trace_File metadata. */
  seed: number;
  /** Source repository commit recorded in the Trace_File metadata. */
  commit: string;
  /** Source toolchain name and version (from the registry's version query). */
  toolchain: Toolchain;
  /** The run's sandbox; the only place the Trace_File is written. */
  sandbox: Sandbox;
  /** Generated_Inputs; none when absent. Non-"generated" origins are recorded as "generated". */
  generated?: CaseSource | Iterable<Case> | AsyncIterable<Case>;
  /** User fixture file; parsed before any Case runs. `path` is used in messages only. */
  fixture?: { path: string; text: string | Uint8Array };
  /** Trace_File path relative to the sandbox output directory. Default `traceFileName(unit)`. */
  tracePath?: string;
  /** Key values to redact; default `currentKeyValues()`. */
  keyValues?: readonly string[];
  /** `AdapterPair.sortedTables`. */
  sortedTables?: true;
  /** `AdapterPair.sameRandom`. */
  sameRandom?: true;
}

/** A Case the source could not observe (Requirement 3.7). */
export interface UnrecordableCase {
  origin: CaseOrigin;
  args: Canonical[];
  zone: string;
  locale: string;
  reason: string;
}

/** Recorded Case counts for one (zone, locale) combination (Requirement 6.4). */
export interface ComboCount {
  zone: string;
  locale: string;
  real: number;
  generated: number;
}

/** Two runs of one Case gave different Observations (Requirement 6.6). */
export interface NondeterminismSignal {
  kind: "nondeterministic observation";
  unit: string;
  origin: CaseOrigin;
  args: Canonical[];
  zone: string;
  locale: string;
  /** Observation fields that differ between the two runs. */
  fields: string[];
  first: ObservationView;
  second: ObservationView;
}

interface Summary {
  unit: string;
  /** Non-literal test calls skipped while harvesting (Requirement 3.4). */
  skippedRealInputs: number;
  /** Real_Inputs dropped as equal to an earlier one. */
  duplicateRealInputs: number;
  /** Runs of Generated_Inputs the source did not answer in time; they are not in the Trace_File. */
  unansweredGenerated: number;
  /** Runs of Generated_Inputs whose answer is too large to keep; they are not in the Trace_File. */
  oversizedGenerated: number;
  /** Answers of the source in one process depend on the calls made there before them. */
  orderMatters?: true;
}

export type RecordResult =
  | (Summary & {
      status: "recorded";
      exitCode: 0;
      /** Absolute path of the written Trace_File. */
      tracePath: string;
      text: string;
      digest: string;
      entries: TraceEntry[];
      counts: TraceCounts;
      byCombo: ComboCount[];
      unrecordable: UnrecordableCase[];
    })
  | (Summary & { status: "fixture error"; exitCode: 1; error: FixtureFileError & { path: string }; message: string })
  | (Summary & { status: "nondeterminism"; exitCode: 1; signal: NondeterminismSignal; message: string })
  | (Summary & { status: "no recordable cases"; exitCode: 1; unrecordable: UnrecordableCase[]; message: string })
  | (Summary & { status: "trace error"; exitCode: 1; message: string })
  | (Summary & { status: "guard blocked"; exitCode: 1; ruleId: string; message: string });

// ---------------------------------------------------------------------------
// Helpers

/** Default Trace_File name for a Unit: a readable, file-name-safe form plus a short hash of the Unit id. */
export function traceFileName(unit: UnitRef): string {
  const id = unitId(unit);
  const safe = id.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._-]+/, "").slice(0, 120) || "unit";
  const hash = createHash("sha256").update(id, "utf8").digest("hex").slice(0, 12);
  return `traces/${safe}-${hash}.trace`;
}

function argsEqual(a: readonly Canonical[], b: readonly Canonical[]): boolean {
  return a.length === b.length && a.every((x, i) => canonicalEquals(x, b[i]));
}

/** Whether a name of a property is a whole number that counts as a place in a list. */
const isPlace = (name: Canonical): boolean => name.t === "str" && /^(?:0|[1-9]\d{0,9})$/.test(name.v) && Number(name.v) < 2 ** 32 - 1;

/**
 * Some languages list the properties whose names are whole numbers first, whatever order they were given in. Both
 * sides get an object in that order, so that no port has to know it.
 */
export function numbersFirst(v: Canonical): Canonical {
  if (v.t === "list" || v.t === "set") return { ...v, v: v.v.map(numbersFirst) };
  if (v.t !== "map") return v;
  const entries = v.v.map(([k, x]): [Canonical, Canonical] => [k, numbersFirst(x)]);
  if (v.object !== true || !entries.some(([k]) => isPlace(k))) return { ...v, v: entries };
  const places = entries.filter(([k]) => isPlace(k)).sort(([a], [b]) => Number((a as { v: string }).v) - Number((b as { v: string }).v));
  return { ...v, v: [...places, ...entries.filter(([k]) => !isPlace(k))] };
}

/** Real_Inputs with later duplicates dropped; the first read is kept. */
export function dedupeRealInputs(cases: readonly Case[]): { cases: Case[]; dropped: number } {
  const kept: Case[] = [];
  let dropped = 0;
  for (const c of cases) {
    if (kept.some((k) => argsEqual(k.args, c.args))) dropped++;
    else kept.push(c);
  }
  return { cases: kept, dropped };
}

function mutatedEqual(a: readonly MutatedArg[], b: readonly MutatedArg[]): boolean {
  return a.length === b.length && a.every((m, i) => m.position === b[i].position && m.name === b[i].name && canonicalEquals(m.value, b[i].value));
}

/**
 * The Observation fields that differ between two runs of the same Case, in a
 * fixed order; empty when the runs agree. Comparison is exact: no Numeric_Policy,
 * no stdout normalisation. Two `missing` results agree whatever their reasons.
 */
export function observationDiff(a: ObservationView, b: ObservationView): string[] {
  if (a.kind !== b.kind) return ["outcome kind"];
  if (a.kind === "missing" || b.kind === "missing") return [];
  const fields: string[] = [];
  if (a.kind === "return" && b.kind === "return") {
    if (!canonicalEquals(a.value, b.value)) fields.push("value");
  } else if (a.kind === "throw" && b.kind === "throw") {
    if (a.error.kind !== b.error.kind) fields.push("error kind");
    if (a.error.mappedKind !== b.error.mappedKind) fields.push("mapped error kind");
    if (a.error.message !== b.error.message) fields.push("error message");
  }
  if (a.stdout !== b.stdout) fields.push("stdout");
  if (!mutatedEqual(a.mutated, b.mutated)) fields.push("mutated");
  return fields;
}

async function collect(src: Iterable<Case> | AsyncIterable<Case>): Promise<Case[]> {
  const out: Case[] = [];
  for await (const c of src) out.push(c);
  return out;
}

function isCaseSource(x: unknown): x is CaseSource {
  return typeof x === "object" && x !== null && typeof (x as CaseSource).cases === "function";
}

function caseText(args: readonly Canonical[]): string {
  const s = JSON.stringify(args);
  return s.length > 200 ? `${s.slice(0, 200)}...` : s;
}

type ObservedPair = [first: ObservationView, second: ObservationView];

const unstable = ([a, b]: ObservedPair): boolean => observationDiff(a, b).length > 0;
const timedOut = (o: ObservationView): boolean => o.kind === "throw" && o.error.kind === TIMEOUT_KIND;

/** One Case under one zone and locale. */
export interface CaseRun {
  cs: Case;
  env: CaseEnv;
}

/** Runs jobs that share a zone and a locale in one process, in the given order; undefined where a job needs its own. */
type RunTogether<J> = (jobs: readonly J[]) => Promise<(ObservationView | undefined)[]>;

export interface PairOptions<J> {
  together?: RunTogether<J>;
  /** End at the first job confirmed unstable. */
  untilUnstable?: boolean;
  /** Jobs nobody asked for: one that does not finish is left out instead of run again. */
  optional?: (job: J) => boolean;
  /** Once a job hangs even with the machine to itself, the jobs without an answer are left out. */
  stopAtHang?: boolean;
  /** Told when answers in one process depend on the calls made there before them. */
  orderMatters?: () => void;
  /** The job as its second run gets it; the same one when absent. */
  second?: (job: J) => J;
}

/** An input that REWA made up is worth no more time of the original, and the port then has ten times as long. A call of a test that needs longer still gets it, in a process of its own. */
const GENERATED_LIMITS = { answerMs: 1_000, lostMs: 10_000, totalMs: 15_000 };
/** Below this many jobs, a process for each costs less than the check of a shared one. */
const MIN_TOGETHER = 10;
/** Jobs repeated in processes of their own to confirm the shared ones. */
const SAMPLE = 6;

/**
 * Runs all jobs in two processes, one in order and one backwards, and repeats
 * a sample in processes of their own. A Unit whose result depends on the calls
 * before it gives different answers in the two orders; undefined then, and the
 * caller runs every job by itself. Jobs a shared process could not finish are
 * run by `observePairs`.
 */
async function observeTogether<J extends CaseRun>(
  jobs: readonly J[],
  run: (job: J) => Promise<ObservationView>,
  together: RunTogether<J>,
  { optional, stopAtHang, orderMatters, second: otherwise = (job) => job }: PairOptions<J>,
): Promise<(ObservedPair | undefined)[] | undefined> {
  if (jobs.length < MIN_TOGETHER) return undefined;
  const groups = new Map<string, number[]>();
  jobs.forEach((job, i) => {
    const key = `${job.env.zone}|${job.env.locale}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  const seen: (ObservationView | undefined)[][] = jobs.map(() => []);
  const ask = async (orders: readonly { ids: number[]; extra: boolean }[], as: (job: J) => J): Promise<void> => {
    const answers = await inParallel(orders, ({ ids }) => together(ids.map((i) => as(jobs[i]))));
    orders.forEach(({ ids, extra }, n) => ids.forEach((i, k) => {
      if (!(extra && k === 0)) seen[i].push(answers[n][k]);
    }));
  };
  await ask([...groups.values()].map((ids) => ({ ids, extra: false })), (job) => job);
  await ask([...groups.values()].flatMap((ids) => {
    // Without the jobs that got no answer: a job that hangs would cost its time again.
    const back = ids.filter((i) => seen[i][0] !== undefined).reverse();
    // One extra call when the count is odd: no job may keep the parity of its position, or a toggle would look stable.
    const extra = back.length % 2 === 1;
    return back.length === 0 ? [] : [{ ids: extra ? [back[0], ...back] : back, extra }];
  }), otherwise);

  const pairs: (ObservedPair | undefined)[] = jobs.map(() => undefined);
  let alone: number[] = [];
  const silent: number[] = [];
  // Optional jobs the shared process never answered: a process that ended early
  // leaves every Case after it unanswered, so try them one by one instead of
  // dropping them all. A confirmed hang stops the rest.
  const retry: number[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const [first, second] = seen[i];
    if (first === undefined && second === undefined) {
      if (!optional?.(jobs[i])) silent.push(i);
      else retry.push(i);
    } else if (first === undefined || second === undefined) alone.push(i);
    else if (unstable([first, second])) return void orderMatters?.();
    else pairs[i] = [first, second];
  }
  const done = [...pairs.keys()].filter((i) => pairs[i] !== undefined);
  const sample = [...new Set(Array.from({ length: SAMPLE }, (_, k) => done[Math.floor((k * (done.length - 1)) / (SAMPLE - 1))]))].filter((i) => i !== undefined);
  const checks = await inParallel(sample, (i) => run(jobs[i]));
  if (checks.some((o, k) => unstable([o, pairs[sample[k]]![0]]))) return void orderMatters?.();
  if (stopAtHang && silent.length > 0) {
    const last = await run(jobs[silent[0]]);
    if (timedOut(last)) pairs[silent[0]] = [last, last];
  }
  if (silent.length > 0 && pairs[silent[0]] === undefined) alone = [...alone, ...silent].sort((a, b) => a - b);
  const rest = await observePairs(alone.map((i) => jobs[i]), run, { optional, stopAtHang, second: otherwise });
  alone.forEach((i, k) => (pairs[i] = rest[k]));
  if (retry.length > 0) {
    // The same time as the shared process gave them: a generated input is worth no more.
    const quick = retry.map((i) => ({ ...jobs[i], env: { ...jobs[i].env, limits: GENERATED_LIMITS } }));
    const tried = await observePairs(quick, run, { optional, stopAtHang: true, second: otherwise });
    retry.forEach((i, k) => {
      const pair = tried[k];
      pairs[i] = pair !== undefined && !timedOut(pair[0]) ? pair : undefined;
    });
  }
  return pairs;
}

/**
 * Runs every job twice (Requirement 6.6), together when the adapter can, else
 * several at a time in processes of their own, and returns the two Observations
 * of each in job order. A job that looks unstable or timed out
 * is run again with no other job beside it, so a busy machine never decides an
 * outcome. When that makes it stable, the jobs disturb each other (a shared
 * file, for example) and all of them run again one by one. An entry is
 * undefined for a job that was left out (`optional`, `stopAtHang`): a Unit that
 * loops forever would otherwise cost its time limit on every one of them.
 */
export async function observePairs<J extends CaseRun>(
  jobs: readonly J[],
  run: (job: J) => Promise<ObservationView>,
  opts: PairOptions<J> = {},
): Promise<(ObservedPair | undefined)[]> {
  const { together, untilUnstable = false, optional, stopAtHang = false, orderMatters, second = (job: J) => job } = opts;
  const quick = together === undefined ? undefined : await observeTogether(jobs, run, together, { optional, stopAtHang, orderMatters, second });
  if (quick !== undefined) return quick;
  const alone = async (job: J, before?: ObservationView): Promise<ObservedPair> => {
    const first = await run(job);
    return before !== undefined && timedOut(before) && timedOut(first) ? [before, first] : [first, await run(second(job))];
  };
  let late = 0;
  const flat = await inParallel(jobs.flatMap((job) => [job, second(job)]), async (job) => {
    if (stopAtHang && late >= 2) return undefined;
    const seen = await run(job);
    if (timedOut(seen)) late++;
    return seen;
  });
  const pairs = jobs.map((_, i): ObservedPair | undefined => {
    const [first, second] = [flat[2 * i], flat[2 * i + 1]];
    return first === undefined || second === undefined ? undefined : [first, second];
  });
  let hangs = false;
  for (let i = 0; i < jobs.length; i++) {
    const seen = pairs[i];
    const suspect = seen !== undefined && unstable(seen);
    if (!suspect) {
      // Without a confirmed hang the machine was only busy, and a job left out for it runs after all.
      if (seen !== undefined && !timedOut(seen[0]) || stopAtHang && hangs) continue;
      if (seen !== undefined && optional?.(jobs[i])) {
        pairs[i] = undefined;
        continue;
      }
    }
    const again = await alone(jobs[i], suspect ? undefined : seen?.[0]);
    pairs[i] = again;
    hangs ||= timedOut(again[0]) && timedOut(again[1]);
    if (unstable(again)) {
      if (untilUnstable) return pairs.slice(0, i + 1);
    } else if (suspect) {
      const calm: ObservedPair[] = [];
      for (const job of jobs) {
        calm.push(await alone(job));
        if (untilUnstable && unstable(calm[calm.length - 1])) break;
      }
      return calm;
    }
  }
  return pairs;
}

/** The adapter's `runCases` for jobs that share a zone and a locale; undefined when it has none. */
export function caseBatch(adapter: Pick<SourceAdapter, "runCases">, root: string, signature: UnitSignature, limits?: CaseEnv["limits"]): RunTogether<CaseRun> | undefined {
  if (adapter.runCases === undefined) return undefined;
  return (jobs) => adapter.runCases!(root, signature, jobs.map((j) => j.cs), limits === undefined ? jobs[0].env : { ...jobs[0].env, limits });
}

/** The Trace entry of one Case under one (zone, locale), or the Nondeterminism_Signal when its two runs differ. */
function traceEntry(
  [first, second]: ObservedPair,
  cs: Case,
  env: CaseEnv,
  id: string,
): { entry: TraceEntry } | { signal: NondeterminismSignal; message: string } {
  const fields = observationDiff(first, second);
  if (fields.length > 0) {
    const signal: NondeterminismSignal = {
      kind: "nondeterministic observation",
      unit: id,
      origin: cs.origin,
      args: cs.args,
      zone: env.zone,
      locale: env.locale,
      fields,
      first,
      second,
    };
    const message =
      `Nondeterminism_Signal: ${id}: two runs of ${cs.origin} Case ${caseText(cs.args)} under ${env.zone} / ${env.locale} ` +
      `differ in ${fields.join(", ")}; no Trace_File written, Unit refused`;
    return { signal, message };
  }
  const head = { origin: cs.origin, ...(cs.seed !== undefined ? { seed: cs.seed } : {}), zone: env.zone, locale: env.locale, args: cs.args };
  return { entry: first.kind === "missing" ? { ...head, unrecordable: { reason: first.reason } } : { ...head, obs: first } };
}

// ---------------------------------------------------------------------------
// Recorder

/**
 * Records one Unit. Never writes outside the sandbox output directory; writes
 * the Trace_File only when every Case agreed with itself and at least one Case
 * was recorded. Adapter errors (a bug in an adapter, not a Case outcome) propagate.
 */
export async function record(opts: RecordOptions): Promise<RecordResult> {
  const id = unitId(opts.unit);
  const summary: Summary = { unit: id, skippedRealInputs: 0, duplicateRealInputs: 0, unansweredGenerated: 0, oversizedGenerated: 0 };
  const audit = (type: "refusal" | "verdict", detail: Record<string, unknown>): void => {
    opts.sandbox.audit.append(RECORDER_ENGINE, type, { unit: id, ...detail });
  };

  const evidence = opts.fixture === undefined ? undefined : fixtureEvidence(opts.fixture.text);
  const signature = await opts.adapter.readSignature(opts.repoRoot, opts.unit, evidence, true);

  // 1. Fixture file first: an error stops the run before any Case runs.
  let fixtureCases: Case[] = [];
  if (opts.fixture !== undefined) {
    const parsed = parseFixtureFile(opts.fixture.text, signature);
    if (!parsed.ok) {
      const message = `${opts.fixture.path}:${parsed.error.line}: ${parsed.error.message}`;
      audit("refusal", { reason: "fixture error", path: opts.fixture.path, line: parsed.error.line, error: parsed.error.reason });
      return { ...summary, status: "fixture error", exitCode: 1, error: { ...parsed.error, path: opts.fixture.path }, message };
    }
    fixtureCases = parsed.cases;
  }

  // 2. Real_Inputs in read order, deduped.
  const harvest = await opts.adapter.harvestRealInputs(opts.repoRoot, signature);
  summary.skippedRealInputs = harvest.skipped;
  const passed = (c: Case): Case => ({ ...c, args: c.args.map((a, i) => numbersFirst(opts.sortedTables === true ? sortedTables(a, signature.params[i]?.type) : a)) });
  const realRead: Case[] = [...harvest.cases, ...fixtureCases].map((c) => ({ ...passed(c), origin: "real" }));
  const real = dedupeRealInputs(realRead);
  summary.duplicateRealInputs = real.dropped;

  // 3. Generated_Inputs in the order produced.
  const src = opts.generated === undefined ? [] : isCaseSource(opts.generated) ? opts.generated.cases(signature) : opts.generated;
  const generated: Case[] = (await collect(src)).map((c) => ({ ...passed(c), origin: "generated" }));

  // 4. Every Case x (zone, locale), each run twice.
  const combos: CaseEnv[] = combinations(opts.env);
  const entries: TraceEntry[] = [];
  const unrecordable: UnrecordableCase[] = [];
  const byCombo: ComboCount[] = combos.map((c) => ({ zone: c.zone, locale: c.locale, real: 0, generated: 0 }));

  let bytes = 0;
  const jobs = [...real.cases, ...generated].flatMap((cs) => combos.map((env, ci) => ({ cs, env, ci })));
  const pairs = await observePairs(jobs, ({ cs, env }) => opts.adapter.runCase(opts.repoRoot, signature, cs, env), {
    together: caseBatch(opts.adapter, opts.repoRoot, signature, GENERATED_LIMITS),
    untilUnstable: true,
    optional: ({ cs }) => cs.origin === "generated",
    orderMatters: () => (summary.orderMatters = true),
    // A runner starts random numbers from the seed: with another one, an answer that shows them is another one too.
    ...(opts.sameRandom === true ? {} : { second: (job: (typeof jobs)[number]) => ({ ...job, env: { ...job.env, seed: (job.env.seed + 1) % (SEED_MAX + 1) } }) }),
  });
  for (let i = 0; i < pairs.length; i++) {
    const { cs, env, ci } = jobs[i];
    const pair = pairs[i];
    if (pair === undefined || (cs.origin === "generated" && (pair[0].kind === "throw" && isRuntimeLimit(pair[0].error)))) {
      summary.unansweredGenerated++;
      continue;
    }
    const run = traceEntry(pair, cs, env, id);
    if (cs.origin === "generated" && "entry" in run) {
      // One huge answer, such as a text padded to a million characters, must not keep the others from being compared.
      const size = Buffer.byteLength(JSON.stringify(run.entry), "utf8");
      if (size > TRACE_LIMITS.lineBytes / 2 || bytes + size > TRACE_LIMITS.fileBytes / 2) {
        summary.oversizedGenerated++;
        continue;
      }
      bytes += size;
    }
    if ("signal" in run) {
      audit("refusal", { reason: "nondeterminism", origin: cs.origin, args: cs.args, zone: env.zone, locale: env.locale, fields: run.signal.fields });
      return { ...summary, status: "nondeterminism", exitCode: 1, signal: run.signal, message: run.message };
    }
    entries.push(run.entry);
    if ("unrecordable" in run.entry) {
      unrecordable.push({ origin: cs.origin, args: cs.args, zone: env.zone, locale: env.locale, reason: run.entry.unrecordable.reason });
    } else {
      byCombo[ci][cs.origin]++;
    }
  }

  // 5. Zero recorded Cases: refuse, no Trace_File.
  const recorded = entries.length - unrecordable.length;
  if (recorded === 0) {
    const why = entries.length > 0 ? `all ${entries.length} Case run(s) unrecordable`
      : summary.unansweredGenerated > 0 ? `the source did not answer any of the ${summary.unansweredGenerated} generated Case run(s) in time` : summary.oversizedGenerated > 0 ? `the answers to all ${summary.oversizedGenerated} generated Case run(s) are too large to keep` : "no test calls it with plain values and no input could be made for it";
    const message = `${id}: no recordable cases (${why}); no Trace_File written`;
    audit("refusal", { reason: "no recordable cases", cases: entries.length, unrecordable: unrecordable.length });
    return { ...summary, status: "no recordable cases", exitCode: 1, unrecordable, message };
  }

  // 6. Print and write through the Sandbox.
  let text: string;
  try {
    text = printTrace(
      { commit: opts.commit, unit: id, env: opts.env, seed: opts.seed, toolchain: opts.toolchain },
      entries,
      // Every harness marks array holes, so an undefined element is a real undefined.
      { keyValues: opts.keyValues ?? currentKeyValues(), arrayHoles: true },
    );
  } catch (e) {
    if (!(e instanceof TraceCodecError)) throw e;
    const message = `${id}: Trace_File not written: ${e.message}`;
    audit("refusal", { reason: "trace error", error: e.reason, limit: e.limit });
    return { ...summary, status: "trace error", exitCode: 1, message };
  }
  const lf = text.indexOf("\n");
  const entryLines = text.slice(lf + 1).split("\n").slice(0, -1);
  const digest = traceDigest(entryLines);

  let tracePath: string;
  try {
    tracePath = opts.sandbox.writeFile(opts.tracePath ?? traceFileName(opts.unit), text, RECORDER_ENGINE);
  } catch (e) {
    if (!(e instanceof GuardBlockedError)) throw e;
    return { ...summary, status: "guard blocked", exitCode: 1, ruleId: e.ruleId, message: `${id}: Trace_File not written: ${e.message}` };
  }
  const counts: TraceCounts = { real: 0, generated: 0, unrecordable: unrecordable.length };
  for (const e of entries) if ("obs" in e) counts[e.origin]++;
  audit("verdict", { stage: "record", status: "recorded", digest, counts, skippedRealInputs: summary.skippedRealInputs });
  return { ...summary, status: "recorded", exitCode: 0, tracePath, text, digest, entries, counts, byCombo, unrecordable };
}

// ---------------------------------------------------------------------------
// Appending Generated_Inputs to an existing Trace_File (Requirement 7.7)

export interface AppendOptions {
  /** Source checkout root, passed to the adapter; never written. */
  repoRoot: string;
  adapter: SourceAdapter;
  signature: UnitSignature;
  /** The run's sandbox; the Trace_File is read from and written back through it. */
  sandbox: Sandbox;
  /** Trace_File path, relative to the sandbox output directory or absolute. */
  tracePath: string;
  /** Cases to record, as Generated_Inputs; a Case without a seed gets the Trace_File's seed. */
  cases: readonly Case[];
  /** Key values to redact; default `currentKeyValues()`. */
  keyValues?: readonly string[];
}

export type AppendResult =
  | {
      status: "recorded";
      exitCode: 0;
      unit: string;
      /** Absolute path of the rewritten Trace_File. */
      tracePath: string;
      text: string;
      /** Digest before and after the append. */
      previousDigest: string;
      digest: string;
      /** The new entries, one per Case per (zone, locale), in order. */
      appended: TraceEntry[];
      entries: TraceEntry[];
      counts: TraceCounts;
    }
  | { status: "trace error"; exitCode: 1; unit: string; message: string }
  | { status: "nondeterminism"; exitCode: 1; unit: string; signal: NondeterminismSignal; message: string }
  | { status: "guard blocked"; exitCode: 1; unit: string; ruleId: string; message: string };

/**
 * Records more Generated_Inputs (the Fuzzer's shrunk Cases) into a Unit's
 * existing Trace_File: parses and verifies it, runs each Case under every
 * (zone, locale) of the recorded Pinned_Environment twice, appends the entries
 * after the existing ones, recomputes counts and digest, and rewrites the file
 * through the Sandbox. On a Nondeterminism_Signal, a Trace_File that fails to
 * parse, or a Guard block, the file is left unchanged.
 */
export async function appendCases(opts: AppendOptions): Promise<AppendResult> {
  const id = unitId(opts.signature.unit);
  const audit = (type: "refusal" | "verdict", detail: Record<string, unknown>): void => {
    opts.sandbox.audit.append(RECORDER_ENGINE, type, { unit: id, ...detail });
  };
  const abs = opts.sandbox.resolvePath(opts.tracePath);
  let raw: Buffer;
  try {
    raw = readFileSync(abs);
  } catch (e) {
    const message = `${id}: Trace_File not readable: ${(e as Error).message}`;
    audit("refusal", { reason: "trace error", stage: "append" });
    return { status: "trace error", exitCode: 1, unit: id, message };
  }
  const parsed = parseTrace(raw);
  if (!parsed.ok) {
    audit("refusal", { reason: "trace error", stage: "append", error: parsed.error.reason, line: parsed.error.line });
    return { status: "trace error", exitCode: 1, unit: id, message: `${id}: Trace_File not appended: ${parsed.error.message}` };
  }
  const { meta } = parsed;
  if (meta.unit !== id) {
    const message = `${id}: Trace_File belongs to Unit ${meta.unit}; not appended`;
    audit("refusal", { reason: "trace error", stage: "append", traceUnit: meta.unit });
    return { status: "trace error", exitCode: 1, unit: id, message };
  }

  const appended: TraceEntry[] = [];
  const jobs = opts.cases.flatMap((c) => {
    const cs: Case = { origin: "generated", seed: c.seed ?? meta.seed, args: c.args };
    return combinations(meta.env).map((env) => ({ cs, env }));
  });
  const pairs = await observePairs(jobs, ({ cs, env }) => opts.adapter.runCase(opts.repoRoot, opts.signature, cs, env), {
    together: caseBatch(opts.adapter, opts.repoRoot, opts.signature),
    untilUnstable: true,
  });
  for (let i = 0; i < pairs.length; i++) {
    const { cs, env } = jobs[i];
    const run = traceEntry(pairs[i]!, cs, env, id);
    if ("signal" in run) {
      audit("refusal", { reason: "nondeterminism", stage: "append", origin: cs.origin, args: cs.args, zone: env.zone, locale: env.locale, fields: run.signal.fields });
      return { status: "nondeterminism", exitCode: 1, unit: id, signal: run.signal, message: run.message };
    }
    appended.push(run.entry);
  }

  const entries = [...parsed.entries, ...appended];
  let text: string;
  try {
    text = printTrace(
      { commit: meta.commit, unit: meta.unit, env: meta.env, seed: meta.seed, toolchain: meta.toolchain },
      entries,
      // Appending to a format 1 trace keeps it format 1: its old entries may have lost holes.
      { keyValues: opts.keyValues ?? currentKeyValues(), arrayHoles: meta.v === TRACE_FORMAT_HOLES },
    );
  } catch (e) {
    if (!(e instanceof TraceCodecError)) throw e;
    audit("refusal", { reason: "trace error", stage: "append", error: e.reason, limit: e.limit });
    return { status: "trace error", exitCode: 1, unit: id, message: `${id}: Trace_File not appended: ${e.message}` };
  }
  const lf = text.indexOf("\n");
  const digest = traceDigest(text.slice(lf + 1).split("\n").slice(0, -1));
  let tracePath: string;
  try {
    tracePath = opts.sandbox.writeFile(abs, text, RECORDER_ENGINE);
  } catch (e) {
    if (!(e instanceof GuardBlockedError)) throw e;
    return { status: "guard blocked", exitCode: 1, unit: id, ruleId: e.ruleId, message: `${id}: Trace_File not appended: ${e.message}` };
  }
  const counts = countEntries(entries);
  audit("verdict", { stage: "append", status: "recorded", previousDigest: meta.digest, digest, appended: appended.length, counts });
  return { status: "recorded", exitCode: 0, unit: id, tracePath, text, previousDigest: meta.digest, digest, appended, entries, counts };
}
