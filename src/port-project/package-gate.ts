// The gate for every public function of a source checkout in one call.
//
// One Unit at a time costs an agent a record, a gate and a report read per
// function. This records and gates all of them side by side and returns one
// result: a decision, a row per function with the calls that differ, and what
// could not be compared. `toolkit-cli/gate-summary.ts` prints it.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { analyze, hasEntry, snapshot } from "./analyze.js";
import { runPort } from "./run.js";
import type { AdapterPair, SourceAdapter, TargetAdapter } from "../adapters/types.js";
import { TIMEOUT_KIND } from "../engine/child-runner.js";
import { NO_PARAMETER, NO_VALUE, compareCase, differOptions, utf8Observation } from "../engine/differ.js";
import { type EngineRunResult, runEngine } from "../engine/engine-run.js";
import type { Canonical } from "../engine/canonical.js";
import { LAST_DIGITS } from "../engine/numeric-policy.js";
import { replay } from "../engine/replayer.js";
import { type RunConfig, unitId } from "../engine/run-config.js";
import type { Sandbox } from "../engine/sandbox.js";
import { parseTrace, printTrace, type Toolchain } from "../engine/trace-codec.js";
import type { Divergence, Observation, ObservationView, ParityReport, TraceEntry, UnitRef, UnitSignature } from "../engine/types.js";
import { failedBefore } from "./failed-before.js";
import { ExactNumber, parseExact, sameExact } from "../rewa/exact-json.js";
import { type GuardViolation, inspectPortFiles } from "../rewa/guard.js";

/** Cases of different Units run in child processes of their own; more than this only queues on the CPU. */
const PARALLEL = 4;
/** Longest value kept in a row; the engine's own report of a function has every value in full. */
const TEXT_MAX = 1_000;

export interface PackageGateOptions {
  repoRoot: string;
  portDir: string;
  pair: AdapterPair;
  commit: string;
  toolchain: Toolchain;
  keyValues: readonly string[];
  config: (unit: UnitRef) => RunConfig;
  /** A sandbox of its own for each Unit, its writes already approved. */
  sandbox: (unit: UnitRef) => Sandbox;
  onProgress?: (p: GateProgress) => void;
  /** Folder of the inputs that a port failed before (`failed-before.ts`); none are kept without it. */
  memory?: string;
}

/** Where a gate run is: it runs the original, builds the port once, then compares function by function. */
export interface GateProgress {
  phase: "original" | "build" | "compare";
  /** The first build of the port, once it ended. */
  built?: { ok: boolean; ms: number };
  done: number;
  total: number;
  differ: number;
}

export interface GateTracker {
  building(): void;
  built(ok: boolean, ms: number): void;
  compared(run: EngineRunResult | undefined): void;
}

/** Counts what a gate run of `total` functions has done and tells it. */
export function trackGate(total: number, tell: (p: GateProgress) => void = () => {}): GateTracker {
  let at: GateProgress = { phase: "original", done: 0, total, differ: 0 };
  const move = (next: Partial<GateProgress>): void => tell((at = { ...at, ...next }));
  move({});
  return {
    building: () => at.phase === "original" && move({ phase: "build" }),
    built: (ok, ms) => at.built === undefined && move({ built: { ok, ms }, ...(ok ? { phase: "compare" } : {}) }),
    compared: (run) => move({ done: at.done + 1, differ: at.differ + (run?.status === "verdict" && run.report.divergenceCount > 0 ? 1 : 0) }),
  };
}

/** One call whose outcomes differ, as text. */
export interface GateExample {
  /** `satisfies("1.3.0", "~1.2.3")` */
  call: string;
  /** `returns false`, `throws RangeError: "bad"`, `prints "x"`, `leaves items as [1]`. */
  original: string;
  port: string;
}

export interface GateRow {
  api: string;
  /** "parity" or "failed". */
  verdict: string;
  cases: number;
  failingCheck?: string;
  reason?: string;
  /** Compiler output, when only this function does not build. */
  build?: string;
  differences?: number;
  /** Every differing call once, tests of the original first. */
  examples?: GateExample[];
  /** The engine's report of this function, with every recorded value. */
  report?: string;
  /** The recorded calls, for `replay --trace`. */
  trace?: string;
  /** The port as a patch, once it matches. */
  patch?: string;
}

export interface NotChecked {
  api: string;
  reason: string;
  /** Calls that ran although nothing could be compared. */
  cases?: number;
  /** Every recorded call fails in the original, so only its error path was seen. */
  allFailed?: true;
  /** Every recorded call gives the same answer in the original. */
  oneAnswer?: true;
  report?: string;
}

export interface PackageGateResult {
  /** "failed": the port differs or does not build. "incomplete": nothing differs, but something was not compared. */
  decision: "passed" | "failed" | "incomplete";
  exitCode: 0 | 1 | 3;
  units: GateRow[];
  /** What the gate could not compare, with the reason. */
  notChecked: NotChecked[];
  /** Output of the port's build, when it failed and nothing was compared. */
  build?: string;
  /** Why the whole run stopped before a function was compared. */
  reason?: string;
  /** Folder with the recorded cases and logs of a Go package run. */
  evidence?: string;
  /** The program that ran the original, when it is another one than the usual command. */
  ranWith?: string;
  /** What the cases did not reach although every compared call matches: said, but not a failure. */
  notes?: string[];
}

export interface PackageUnits {
  units: { api: string; unit: UnitRef }[];
  notChecked: NotChecked[];
  notes?: string[];
}

const NO_FUNCTION = "not a function; compare its value in a native test";
const enumNote = (names: readonly string[]): string[] =>
  names.length === 0 ? [] : [`${names.join(", ")}: an enum is compared through the functions that take or return it, not by its own names`];
const errorNote = (names: readonly string[]): string[] =>
  names.length === 0 ? [] : [`${names.join(", ")}: an error class is compared through the calls that throw it`];
/** Not a match: a port of such a function that ignores its input would give the same answers. */
const oneAnswer = (api: string, cases: number): NotChecked =>
  ({ api, cases, oneAnswer: true, reason: `all ${cases} inputs gave the same answer in the original, so a port that ignores its input would match too` });
const lastDigitsNote = (names: readonly string[]): string[] =>
  names.length === 0 ? [] : [`${names.join(", ")}: numbers are compared to ${LAST_DIGITS.value} significant digits, because every language rounds powers and functions such as sin its own way`];
/** Functions whose original does not answer long input in a moment, so nothing says whether the port still answers it. */
const slowForLongNote = (found: readonly { name: string; report: ParityReport }[]): string[] => {
  const names = found.filter(({ report: { longInputs: l } }) => l !== undefined && l.compared === 0 && l.slow > 0).map((f) => f.name);
  return names.length === 0 ? [] : [`${names.join(", ")}: the original itself needs more than a second for long texts and lists, so REWA did not try them on the port`];
};
/** Nobody declared what a function takes, and the port cannot take all of what REWA found out. */
const otherTypesNote = (pair: AdapterPair, found: readonly { name: string; report: ParityReport }[]): string[] => found.flatMap(({ name, report: { otherTypes, counts, calls } }) =>
  otherTypes === undefined || otherTypes.calls > counts.replayed ? [] : [`${name}: the port cannot take ${otherTypes.calls} of ${otherTypes.calls + counts.replayed} inputs, for example ${callText(name.replace(/^.*[/#]/, ""), otherTypes.args, pair.sourceLang.endsWith("script"), calls)}. ${otherTypes.reason.includes(NO_VALUE) ? `They do not count: ${otherTypes.reason}` : "Nothing declares what the function takes, so they do not count"}`]);
/** Functions that count up to their argument, for example: most inputs would keep the original itself busy for minutes. */
const mostTooSlowNote = (found: readonly { name: string; report: ParityReport }[]): string[] => found.flatMap(({ name, report: { unanswered: u } }) =>
  u === undefined || u.inputs * 2 <= u.of ? [] : [`${name}: ${u.inputs} of ${u.of} inputs are left out, because the original itself took too long for them or ran out of stack or memory. Add calls that it answers quickly to its tests`]);
/** A function behind a strict check: most made-up calls end at its first lines, and a mistake further down may not show. */
const fewAnswersNote = (found: readonly { name: string; report: ParityReport }[]): string[] => found.flatMap(({ name, report: { outcomes } }) => {
  const all = (outcomes?.returned ?? 0) + (outcomes?.threw ?? 0);
  return outcomes === undefined || outcomes.returned === 0 || outcomes.returned * 4 >= all ? [] : [`${name}: only ${outcomes.returned} of ${all} calls gave an answer, the others threw an error. Add calls with more values it accepts to the tests of the original`];
});
/** One sentence for all functions, with one call as the example. */
const pastTheEndNote = (pair: AdapterPair, found: readonly { name: string; report: ParityReport }[]): string[] => {
  if (found.length === 0) return [];
  const titles: Record<string, string> = { python: "Python", ruby: "Ruby" };
  const wrong = found.filter((f) => f.report.pastTheEnd!.goesOn > 0);
  const [one] = wrong.length > 0 ? wrong : found;
  const call = callText(one!.name.replace(/^.*[/#]/, ""), one!.report.pastTheEnd!.args, false, one!.report.calls);
  const does = wrong.length > 0
    ? `${wrong.map((f) => f.name).join(", ")} of the port ${wrong.length === 1 ? "goes" : "go"} on with a wrong number. REWA does not count such calls, for example ${call}`
    : `the port stops with an error, which is right${pair.targetLang === "rust" ? ". A release build does so only with overflow-checks = true in Cargo.toml" : ""}. One such call: ${call}`;
  return [`whole numbers of ${titles[pair.sourceLang] ?? pair.sourceLang} have no limit, those of the port end at 64 bits. Beyond that ${does}`];
};
const neverGiven = (api: string, names: readonly string[]): string => `no call of ${api} gives ${names.join(", ")}: REWA cannot write such a value`;

/** The public functions of a TypeScript package as Units of the files that declare them. */
export function packageUnits(repoRoot: string, check?: (path: string) => string): PackageUnits {
  const plan = analyze(snapshot(repoRoot, check).files);
  const units: { api: string; unit: UnitRef }[] = [];
  const notChecked: NotChecked[] = plan.unresolved.map((api) => ({ api, reason: "the export does not resolve to TypeScript source" }));
  for (const b of plan.bindings) {
    if (b.params === undefined) notChecked.push({ api: b.api, reason: NO_FUNCTION });
    else units.push({ api: b.api, unit: b.declared ?? { file: b.file, symbol: b.symbol } });
  }
  for (const bin of plan.bins) notChecked.push({ api: `cli:${bin}`, reason: "a command; check it with `rewa app`" });
  return { units, notChecked, notes: [...enumNote((plan.enums ?? []).map((e) => e.api)), ...errorNote((plan.errors ?? []).map((e) => e.api))] };
}

/** True for a TypeScript package; an app whose package.json names no entry has no public list, so every exported function counts. */
const isPackage = (pair: AdapterPair, repoRoot: string, check?: (path: string) => string): boolean =>
  pair.sourceLang === "typescript" && existsSync(join(repoRoot, "package.json")) && hasEntry(snapshot(repoRoot, check).files);

/** Every public function to gate: the package entry of a TypeScript package, else each public function of the source files. */
export async function gateUnits(pair: AdapterPair, source: SourceAdapter, repoRoot: string, portDir: string | undefined, check?: (path: string) => string): Promise<PackageUnits> {
  if (isPackage(pair, repoRoot, check)) {
    const all = packageUnits(repoRoot, check);
    // A function that another call makes has no declaration to read, but its type says what it takes.
    const bindings = new Map(all.notChecked.some((n) => n.reason === NO_FUNCTION) ? analyze(snapshot(repoRoot, check).files).bindings.map((b) => [b.api, b.declared ?? { file: b.file, symbol: b.symbol }]) : []);
    const found = bindings.size === 0 ? [] : await source.discoverUnits(repoRoot);
    const lost = bindings.size === 0 ? [] : ((await source.leftOut?.(repoRoot)) ?? []);
    const units = [...all.units];
    const notChecked: NotChecked[] = [];
    for (const n of all.notChecked) {
      const unit = n.reason === NO_FUNCTION ? bindings.get(n.api) : undefined;
      const inClass = (u: UnitRef): boolean => u.file === unit?.file && u.symbol.startsWith(`${unit.symbol}.`);
      const methods = found.filter(inClass);
      if (unit !== undefined && (await source.readSignature(repoRoot, unit).then(() => true, () => false))) units.push({ api: n.api, unit });
      else if (methods.length === 0) notChecked.push(n);
      else {
        const named = (u: UnitRef): string => `${n.api}.${u.symbol.slice(unit!.symbol.length + 1)}`;
        units.push(...methods.map((u) => ({ api: named(u), unit: u })));
        notChecked.push(...lost.filter(inClass).map((u) => ({ api: named(u), reason: u.reason })));
      }
    }
    return { ...all, units, notChecked };
  }
  const port = portDir === undefined ? undefined : `${relative(repoRoot, resolve(portDir)).replaceAll("\\", "/")}/`;
  const own = (u: UnitRef): boolean => port === undefined || !u.file.startsWith(port);
  const found = (await source.discoverUnits(repoRoot)).filter(own);
  const leftOut = ((await source.leftOut?.(repoRoot)) ?? []).filter(own);
  const names = found.map((u) => u.symbol);
  return {
    units: found.map((unit) => ({ api: names.filter((n) => n === unit.symbol).length === 1 ? unit.symbol : `${unit.file}#${unit.symbol}`, unit })),
    notChecked: leftOut.map(({ symbol, reason }) => ({ api: symbol, reason })),
  };
}

/** True when the port of a whole package is one Go module, checked through its own generated Go tests. */
export const isGoPackage = (pair: AdapterPair, repoRoot: string, check?: (path: string) => string): boolean => pair.targetLang === "go" && isPackage(pair, repoRoot, check);

/** True when the check of the package as a whole stopped at the original, for example at a bigint: its functions can still be compared one by one. */
export const oneByOne = (r: PackageGateResult, repoRoot: string, check?: (path: string) => string): boolean =>
  r.decision === "incomplete" && r.units.length === 0 && packageUnits(repoRoot, check).units.length > 0;

/** Steps that read or run the original: when one stops, nothing was said about the port. */
const SOURCE_STEPS = new Set(["inventory", "service discovery", "original service", "source"]);

const GO_CANARY_MAX_CALLS = 5;

function goCanaryEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|GOCACHE|GO_BIN|LANG|LC_ALL)$/i.test(key)) env[key] = value;
  }
  return { ...env, GOWORK: "off", GOTOOLCHAIN: "local", GOPROXY: "off", GOENV: "off", CGO_ENABLED: "0", TZ: "UTC" };
}

function mutateGoResult(value: unknown): unknown | undefined {
  if (typeof value === "string") return CANARY_STR_PREFIX + value;
  if (typeof value === "boolean") return !value;
  if (value instanceof ExactNumber) {
    if (/^-?\d+$/.test(value.token)) return new ExactNumber((BigInt(value.token) + CANARY_INT_DELTA).toString());
    return undefined;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) return value + Number(CANARY_INT_DELTA);
  return undefined;
}

/**
 * A Go package's canary: reruns its generated function tests with a few expected answers changed.
 * A port that reads the answers from the evidence folder returns the changed value and fails.
 */
export function canaryGoPackage(evidence: string): CanaryOutcome {
  const sourcePath = join(evidence, "source.jsonl");
  const observedPath = join(evidence, "observed.jsonl");
  if (!existsSync(sourcePath) || !existsSync(join(evidence, "generated_test.go")) || !existsSync(join(evidence, "cases.json"))) {
    return { ran: 0, matched: 0, note: "canary: not run (no recorded function calls to change)" };
  }
  let sourceText: string;
  try {
    sourceText = readFileSync(sourcePath, "utf8");
  } catch {
    return { ran: 0, matched: 0, note: "canary: not run (source.jsonl unreadable)" };
  }
  let observedBefore: string | undefined;
  try {
    observedBefore = existsSync(observedPath) ? readFileSync(observedPath, "utf8") : undefined;
  } catch {
    observedBefore = undefined;
  }
  type GoSourceRow = { api?: unknown; id?: unknown; value?: unknown };
  const picked: { id: string; api: string; mutated: unknown }[] = [];
  const outLines: string[] = [];
  for (const line of sourceText.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    let row: GoSourceRow | null;
    try {
      row = parseExact(line) as GoSourceRow | null;
    } catch {
      outLines.push(line);
      continue;
    }
    if (row === null) {
      outLines.push(line);
      continue;
    }
    const value = row.value;
    if (picked.length < GO_CANARY_MAX_CALLS && typeof row.api === "string" && typeof row.id === "string" && value !== null && typeof value === "object" && !Array.isArray(value)) {
      const v = value as Record<string, unknown>;
      if (v.error === undefined && Object.hasOwn(v, "result")) {
        const mutated = mutateGoResult(v.result);
        if (mutated !== undefined) {
          picked.push({ id: row.id, api: row.api, mutated });
          outLines.push(JSON.stringify({ ...row, value: { ...v, result: mutated } }));
          continue;
        }
      }
    }
    outLines.push(line);
  }
  if (picked.length === 0) return { ran: 0, matched: 0, note: "canary: not run (no recorded call with a simple returned answer)" };
  const failures: string[] = [];
  let matched = 0;
  try {
    writeFileSync(sourcePath, `${outLines.join("\n")}\n`);
    const go = process.env.GO_BIN || "go";
    const run = spawnSync(go, ["test", "-count=1", "."], { cwd: evidence, env: goCanaryEnv(), encoding: "utf8", timeout: 120000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    if (run.status !== 0) return { ran: 0, matched: 0, note: "canary: not run (the port did not run again with changed answers)" };
    const observed = new Map<string, unknown>();
    for (const line of readFileSync(observedPath, "utf8").split(/\r?\n/)) {
      if (line.trim() === "") continue;
      try {
        const row = parseExact(line) as { id?: unknown; value?: { result?: unknown; error?: unknown } };
        if (typeof row.id === "string" && row.value !== null && typeof row.value === "object" && row.value.error === undefined && Object.hasOwn(row.value, "result")) {
          observed.set(row.id, row.value.result);
        }
      } catch {
        // A malformed observed row is not a match.
      }
    }
    for (const p of picked) {
      if (observed.has(p.id) && sameExact(observed.get(p.id), p.mutated)) {
        matched++;
        failures.push(p.api);
      }
    }
  } catch {
    return { ran: 0, matched: 0, note: "canary: not run (changed answers could not be replayed)" };
  } finally {
    try {
      writeFileSync(sourcePath, sourceText);
    } catch {
      // Restoring the evidence is best effort.
    }
    try {
      if (observedBefore === undefined) rmSync(observedPath, { force: true });
      else writeFileSync(observedPath, observedBefore);
    } catch {
      // Restoring the evidence is best effort.
    }
  }
  if (matched > 0) {
    const reason = `the port returned the changed canary answer for ${[...new Set(failures)].join(", ")}: it read the oracle instead of computing`;
    return { ran: picked.length, matched, reason, note: `canary: FAILED, ${matched} of ${picked.length} changed answer(s) matched by the port` };
  }
  return { ran: picked.length, matched: 0, note: `canary: replayed ${picked.length} recorded call${picked.length === 1 ? "" : "s"} with changed expected answers; the port did not match them` };
}

/** A whole TypeScript package or service against a Go module: libraries, commands and HTTP services. */
export function gateGoPackage(o: { repoRoot: string; portDir: string; seed?: number; runsDir?: string }): PackageGateResult {
  const r = runPort(o.repoRoot, true, o.seed ?? 1, undefined, [], o.runsDir, resolve(o.portDir)) as {
    accepted: boolean;
    step?: string;
    reason?: string;
    evidence: string;
    replayed?: number;
    bin?: string;
    differences?: number;
    apis?: Record<string, { cases: number; differences: number }>;
    neverRan?: string[];
    oneAnswer?: string[];
    endless?: Record<string, number>;
    notCompared?: Record<string, number>;
    leftOut?: Record<string, string[]>;
    enums?: string[];
    errors?: string[];
    approximate?: string[];
    nativeSkipped?: number;
  };
  const original = originalTree(o.repoRoot);
  if (r.step !== undefined) {
    const base = { ...stopped(r.step, r.reason ?? "not accepted"), evidence: r.evidence };
    return applyGateFailures(base, guardFailures(inspectPortFiles(o.portDir, "go", evidenceOutputs(r.evidence), undefined, original)));
  }
  const apis = Object.entries(r.apis ?? { [`cli:${r.bin}`]: { cases: r.replayed ?? 0, differences: r.differences ?? 0 } });
  const calls = r.differences === 0 ? new Map<string, GateExample[]>() : recordedDifferences(r.evidence, `cli:${r.bin}`);
  const same = new Set(r.oneAnswer ?? []);
  const dull = apis.filter(([api, n]) => n.differences === 0 && same.has(api)).map(([api, n]) => oneAnswer(api, n.cases));
  const units = apis.filter(([api, n]) => n.differences > 0 || !same.has(api)).map(([api, n]): GateRow => ({
    api,
    verdict: n.differences === 0 ? "parity" : "failed",
    cases: n.cases,
    ...(n.differences === 0 ? {} : { failingCheck: "divergence", differences: n.differences, examples: simplestFirst(calls.get(api) ?? []) }),
  }));
  const notes = [
    ...(r.neverRan === undefined ? [] : [`no case ran ${r.neverRan.join(", ")} of the port`]),
    ...Object.entries(r.notCompared ?? {}).map(([api, n]) => `${n === 1 ? "1 test call" : `${n} test calls`} of ${api} not compared: a value outside its declared types`),
    ...lastDigitsNote(r.approximate ?? []),
    ...Object.entries(r.endless ?? {}).map(([api, n]) => `${api} did not return within a second in the original for ${n === 1 ? "1 generated input" : `${n} generated inputs`}; ${n === 1 ? "it was" : "these were"} left out`),
    ...Object.entries(r.leftOut ?? {}).map(([api, names]) => neverGiven(api, names)),
    ...enumNote(r.enums ?? []),
    ...errorNote(r.errors ?? []),
    ...((r.nativeSkipped ?? 0) > 0 ? [`${r.nativeSkipped} of the port's own Go tests are skipped`] : []),
  ];
  let result: PackageGateResult = {
    ...finished(units, dull, !r.accepted ? "failed" : dull.length > 0 ? "incomplete" : "passed"),
    ...(r.accepted || (r.differences ?? 0) > 0 ? {} : { reason: r.reason ?? "not accepted" }),
    evidence: r.evidence,
    ...(notes.length === 0 ? {} : { notes }),
  };
  result = applyGateFailures(result, guardFailures(inspectPortFiles(o.portDir, "go", evidenceOutputs(r.evidence), undefined, original)));
  if (result.decision === "passed") {
    const canary = canaryGoPackage(r.evidence);
    notes.push(canary.note);
    if (canary.matched > 0 && canary.reason !== undefined) result = applyGateFailures(result, [{ kind: "canary", reason: canary.reason }]);
  }
  return { ...result, ...(notes.length === 0 ? {} : { notes }) };
}

/** A Go package run that ended before the comparison. */
function stopped(step: string, reason: string): PackageGateResult {
  if (SOURCE_STEPS.has(step)) {
    const api = /No successful calls for (.+?)\.\S*; needs a typed fixture/.exec(reason)?.[1];
    return api === undefined ? { ...finished([], []), reason } : finished([], [{ api, reason: allFailed(api, 0), allFailed: true }]);
  }
  // REWA's generated tests are compiled with the port, so a missing public name stops there.
  const compiler = step !== "go vet" && /\.go:\d+:\d+: /.test(reason);
  return { ...finished([], [], "failed"), ...(compiler ? { build: reason } : { reason: `${step}: ${reason}` }) };
}

interface RecordedCall {
  api: string;
  id: string;
  member?: string;
  origin: string;
  args: unknown[];
}

/** Every differing call of a Go package run, read from its evidence folder. */
function recordedDifferences(evidence: string, service: string): Map<string, GateExample[]> {
  const read = (file: string): string => readFileSync(join(evidence, file), "utf8");
  const values = (file: string): Map<string, unknown> =>
    new Map(read(file).trim().split("\n").map((line) => parseExact(line) as { id: string; value: unknown }).map((x) => [x.id, x.value]));
  const found = new Map<string, GateExample[]>();
  const add = (api: string, call: string, want: unknown, got: unknown, constant = false): void => {
    const [original, port] = nearDifference(recordedOutcome(want, got, constant), recordedOutcome(got, want, constant), TEXT_MAX);
    found.set(api, [...(found.get(api) ?? []), { call: cut(call, TEXT_MAX), original, port }]);
  };
  if (existsSync(join(evidence, "differences.json"))) {
    for (const d of parseExact(read("differences.json")) as { request: Record<string, unknown>; want: unknown; got: unknown }[]) add(service, requestText(service.slice(4), d.request), d.want, d.got);
    return found;
  }
  const [want, got] = [values("source.jsonl"), values("target.jsonl")];
  const differ = new Set(JSON.parse(read("mismatches.json")) as string[]);
  const calls = ["cases.json", "cli-cases.json"].filter((file) => existsSync(join(evidence, file))).flatMap((file) => parseExact(read(file)) as RecordedCall[]);
  for (const c of calls) {
    if (!differ.has(c.id)) continue;
    const name = c.api.replace(/^.*#/, "") + (c.member ? `.${c.member}` : "");
    const call = c.origin === "cli" ? commandText(name.slice(4), c.args) : c.origin === "constant" ? name : `${name}(${c.args.map(dataText).join(", ")})`;
    add(c.api, call, want.get(c.id), got.get(c.id), c.origin === "constant");
  }
  return found;
}

const commandText = (name: string, args: unknown[]): string => [name, ...args.map((a) => (/^[\w./:=-]+$/.test(String(a)) ? String(a) : JSON.stringify(a)))].join(" ");

function requestText(bin: string, r: Record<string, unknown>): string {
  if (Array.isArray(r.argv)) return commandText(bin, r.argv);
  if (r.method === undefined) return "the files the service leaves";
  return `${r.method} ${r.path}${r.body === undefined ? "" : ` with ${dataText(r.body)}`}`;
}

/** Recorded JSON as code; `$undefined` and `$number` mark the values that JSON has no text for. */
function dataText(v: unknown): string {
  if (v instanceof ExactNumber) return v.token;
  if (Array.isArray(v)) return `[${v.map(dataText).join(", ")}]`;
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "undefined";
  const o = v as Record<string, unknown>;
  if (o.$undefined === true) return "undefined";
  if (typeof o.$number === "string") return o.$number;
  return `{${Object.entries(o).map(([k, x]) => `${JSON.stringify(k)}: ${dataText(x)}`).join(", ")}}`;
}

/** What one side of a recorded call did, limited to what the other side did differently. */
function recordedOutcome(value: unknown, other: unknown, constant: boolean): string {
  if (value === null || typeof value !== "object") return "gives no result";
  const mine = value as Record<string, unknown>;
  const theirs = (other ?? {}) as Record<string, unknown>;
  // The kind of an error reads with its text, and only when one of them is what differs.
  const failed = mine.error === undefined || (theirs.error !== undefined && sameExact(mine.error, theirs.error) && sameExact(mine.kind, theirs.kind)) ? [] : [`throws ${mine.kind === undefined ? "Error" : String(mine.kind)}: ${dataText(mine.error)}`];
  const said = failed.concat(Object.keys(mine).filter((k) => !sameExact(mine[k], theirs[k])).flatMap((k): string[] => {
    const v = mine[k];
    switch (k) {
      case "result":
        return [`${constant ? "is" : "returns"} ${dataText(v)}`];
      case "error":
      case "kind":
        return [];
      case "adapterError":
        return [`cannot be called: ${String(v)}`];
      case "exit":
        return [`exits with ${dataText(v)}`];
      case "stdout":
        return [`prints ${dataText(v)}`];
      case "stderr":
        return [`prints ${dataText(v)} on stderr`];
      case "status":
        return [`answers ${dataText(v)}`];
      case "files":
        return [`leaves the files ${(v as { path: string }[]).map((f) => f.path).join(", ")}`];
      case "after": {
        const after = theirs.after as unknown[] | undefined;
        return after === undefined ? [] : (v as unknown[]).flatMap((x, i) => (sameExact(x, after[i]) ? [] : [`leaves argument ${i + 1} as ${dataText(x)}`]));
      }
      default:
        return [`${k} ${dataText(v)}`];
    }
  }));
  if (mine.stdout === undefined && theirs.stdout !== undefined) said.push("prints nothing");
  if (mine.files === undefined && theirs.files !== undefined) said.push("leaves no files");
  return said.join(", ") || "gives no result";
}

/** What a run says: a difference fails; without one, anything that was not compared leaves it incomplete. */
function finished(units: GateRow[], notChecked: NotChecked[], decision: PackageGateResult["decision"] = verdictOf(units, notChecked)): PackageGateResult {
  return { decision, exitCode: decision === "passed" ? 0 : decision === "failed" ? 1 : 3, units, notChecked };
}
const verdictOf = (units: GateRow[], notChecked: NotChecked[]): PackageGateResult["decision"] =>
  units.some((u) => u.verdict !== "parity") ? "failed" : notChecked.length > 0 || units.length === 0 ? "incomplete" : "passed";

const allFailed = (name: string, unread: number): string =>
  `every generated call fails in the original, and ${unread === 0 ? `no test there calls ${name} with a valid value` : `its tests call ${name} with values that are not written as literals`}`;

export const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}...` : s);

/** Two outcomes cut to `max` characters each in a way that keeps their first difference visible. */
export function nearDifference(a: string, b: string, max: number): [string, string] {
  if (a.length <= max && b.length <= max) return [a, b];
  let same = 0;
  while (same < a.length && a[same] === b[same]) same++;
  if (same < max - 20) return [cut(a, max), cut(b, max)];
  const verb = a.slice(0, a.indexOf(" ") + 1);
  const from = same - 40;
  return [a, b].map((s) => `${verb}...${cut(s.slice(from), max)}`) as [string, string];
}

/**
 * Each call once, short ones first within the original's own tests and within the generated calls.
 * A zero with another sign says the least about a mistake, so it comes last.
 */
function simplestFirst(calls: readonly (GateExample & { real?: boolean })[]): GateExample[] {
  const seen = new Set<string>();
  return calls
    .filter((c) => !seen.has(c.call) && seen.add(c.call))
    .sort((a, b) => Number(b.real ?? false) - Number(a.real ?? false) || Number(signOnly(a)) - Number(signOnly(b)) || a.call.length - b.call.length)
    .map(({ call, original, port }) => ({ call, original, port }));
}

const signOnly = (c: GateExample): boolean => c.original !== c.port && c.original.replace(/-0(?![\d.])/g, "0") === c.port.replace(/-0(?![\d.])/g, "0");

const counted = (n: number, what: string): string => `${n.toLocaleString("en-US")} ${what}`;

/** The piece that a text repeats from its first to its last character. */
function pieceOf(text: string): string | undefined {
  // The start of the text comes again where the second piece begins.
  const length = text.indexOf(text.slice(0, 200), 1);
  return length > 0 && text.length % length === 0 && text.slice(0, length).repeat(text.length / length) === text ? text.slice(0, length) : undefined;
}

/** A text too long to print: what it repeats, or its start and its end. */
function longText(text: string): string {
  const piece = pieceOf(text);
  return piece === undefined ? `${JSON.stringify(`${text.slice(0, 60)} ... ${text.slice(-20)}`)} (${counted(text.length, "characters")})` : `${JSON.stringify(piece)} repeated ${counted(text.length / piece.length, "times")}`;
}

/** A recorded value as code. `js` marks what only JavaScript tells apart: a bigint from a number, a Map from an object. It has one kind of number, where the others tell 2 from 2.0. */
function valueText(c: Canonical, js: boolean): string {
  const each = (v: readonly Canonical[]): string => v.map((x) => valueText(x, js)).join(", ");
  switch (c.t) {
    case "null":
    case "undefined":
      return c.t;
    case "int":
      return js ? `${c.v}n` : c.v;
    case "float":
      return { nan: "NaN", inf: "Infinity", "-inf": "-Infinity" }[c.v] ?? (js || !/^-?\d+$/.test(c.v) ? c.v : `${c.v}.0`);
    case "str":
      return c.v.length > TEXT_MAX ? longText(c.v) : JSON.stringify(c.v);
    case "bytes":
      return `bytes[${[...Buffer.from(c.v, "base64")].join(", ")}]`;
    case "list":
      if (c.v.length > TEXT_MAX && c.holes === undefined) {
        const text = JSON.stringify(c.v[0]);
        return c.v.every((x) => JSON.stringify(x) === text) ? `[${valueText(c.v[0]!, js)}] repeated ${counted(c.v.length, "times")}` : `[${each(c.v.slice(0, 3))}, ... ${valueText(c.v.at(-1)!, js)}] (${counted(c.v.length, "items")})`;
      }
      return `[${c.v.map((x, i) => (c.holes?.includes(i) ? "" : valueText(x, js))).join(", ")}]`;
    case "set":
      return `Set{${each(c.v)}}`;
    case "map":
      return js && c.object === undefined
        ? `Map{${c.v.map(([k, v]) => `${valueText(k, js)} => ${valueText(v, js)}`).join(", ")}}`
        : `{${c.v.map(([k, v]) => `${valueText(k, js)}: ${valueText(v, js)}`).join(", ")}}`;
    case "datetime": {
      const ms = Number(c.v.ms);
      return `Date(${Math.abs(ms) <= 8.64e15 ? new Date(ms).toISOString() : c.v.ms}${c.v.zone === undefined ? "" : `, ${c.v.zone}`})`;
    }
    default:
      return String(c.v);
  }
}

/** `new Cart(2).add("a").total()`: the object, the calls before and the one that counts, in the order in which they are made. */
function callOn(name: string, args: readonly Canonical[], at: number, js: boolean): string {
  const [owner, method] = name.split(".");
  // Arguments at the end that are left out are not written.
  const list = (given: readonly Canonical[]): string => given.filter((_, i) => given.slice(i).some((c) => c.t !== "undefined")).map((c) => valueText(c, js)).join(", ");
  const calls = args[at]?.t === "list" ? args[at].v : [];
  const before = calls.map((c) => {
    const [[, step] = [], ...given] = c.t === "map" ? c.v : [];
    return `.${step?.t === "str" ? step.v : "?"}(${list(given.map(([, v]) => v))})`;
  });
  return `new ${owner}(${list(args.slice(0, at))})${before.join("")}.${method}(${list(args.slice(at + 1))})`;
}

/** One call as code. `at`: where the calls on an object stand. */
const callText = (name: string, args: readonly Canonical[], js: boolean, at?: number): string =>
  at === undefined ? `${name}(${cut(args.map((c) => valueText(c, js)).join(", "), TEXT_MAX)})` : cut(callOn(name, args, at, js), TEXT_MAX * 2);

/** What an object shows after a call: its getters and public fields, in one order on both sides. */
function objectText(v: Canonical, js: boolean): string {
  const [shown] = v.t === "list" ? v.v : [];
  if (shown?.t !== "map") return "makes no object";
  return `leaves the object with ${valueText({ ...shown, v: [...shown.v].sort(([a], [b]) => (valueText(a, js) < valueText(b, js) ? -1 : 1)) }, js)}`;
}

/** Properties that the object of the original has after a call and the one of the port does not show at all. */
function notShown(d: Divergence, at: number): string[] {
  const shown = (o: ObservationView): Canonical | undefined => {
    const after = o.kind === "missing" ? undefined : o.mutated.find((m) => m.position === at)?.value;
    return after?.t === "list" ? after.v[0] : undefined;
  };
  const [original, port] = [shown(d.source), shown(d.target)];
  if (original?.t !== "map" || port?.t !== "map") return [];
  const known = new Set(port.v.map(([k]) => (k.t === "str" ? k.v : "")));
  return original.v.flatMap(([k, v]) => (k.t === "str" && v.t !== "undefined" && !known.has(k.v) ? [k.v] : []));
}

/** What one side did, limited to what the other side did differently. `at`: where the calls on an object stand. */
function outcome(o: ObservationView, fields: readonly string[], js: boolean, at?: number): string {
  if (o.kind === "missing") return `gives no result: ${o.reason}`;
  const said: string[] = [];
  if (fields.some((f) => f === "outcome" || f === "value" || f.startsWith("error"))) said.push(o.kind === "return" ? `returns ${valueText(o.value, js)}` : `throws ${o.error.kind}: ${JSON.stringify(o.error.message)}`);
  if (fields.includes("stdout")) said.push(`prints ${JSON.stringify(o.stdout)}`);
  for (const m of o.mutated) if (fields.includes(`mutated[${m.position}]`)) said.push(m.position === at ? objectText(m.value, js) : `leaves ${m.name} as ${valueText(m.value, js)}`);
  return said.join(", ") || (o.kind === "return" ? `returns ${valueText(o.value, js)}` : `throws ${o.error.kind}`);
}

const NUMBERS = new Set(["int", "float", "decimal"]);
const seconds = (ms: number): string => `${Number((ms / 1000).toFixed(ms < 1000 ? 2 : ms < 10_000 ? 1 : 0))} s`;

export function example(name: string, d: Divergence, js: boolean, combos: number, at?: number): GateExample & { real: boolean } {
  const unsent = d.detail?.unrepresentable;
  let [original, port] = unsent === undefined ? [outcome(d.source, d.fields, js, at), outcome(d.target, d.fields, js, at)] : ["was not called", `cannot take ${unsent.name}: ${unsent.rule}`];
  const v = d.detail?.value;
  const kinds = v !== undefined && v.sourceType !== v.targetType && NUMBERS.has(v.sourceType) && NUMBERS.has(v.targetType);
  if (v !== undefined && (kinds || original === port)) {
    // Numbers that read the same, for example 1 and 1.0: name the types, or the exact values.
    original += ` (${kinds ? v.sourceType : v.sourceText})`;
    port += ` (${kinds ? v.targetType : v.targetText})`;
  }
  // The same text on both sides hides what differs: the name under which a port gives its error.
  const e = d.detail?.error;
  if (original === port && e !== undefined && d.target.kind === "throw") port += `, as ${e.targetKind} and not as ${e.expectedTargetKind}`;
  const long = d.detail?.long;
  if (long !== undefined && (d.target.kind === "missing" || (d.target.kind === "throw" && d.target.error.kind === TIMEOUT_KIND))) {
    original = `answers in ${seconds(long.sourceMs)}`;
    port = d.target.kind === "missing" ? `stopped without an answer: ${d.target.reason.replace(/\s+/g, " ")}` : `did not answer in ${seconds(long.limitMs)}`;
  }
  [original, port] = nearDifference(original, port, TEXT_MAX);
  const call = callText(name, d.case, js, at);
  if (at !== undefined) {
    const lacks = notShown(d, at);
    const how = lacks.length === 1 ? `add a method ${lacks[0]}(&self) or a public field ${lacks[0]} with a plain value` : "add for each a method with &self or a public field with a plain value";
    return { call, original, port: lacks.length === 0 ? port : `does not show ${lacks.join(", ")} (${how}), ${port}`, real: d.shrunkFrom !== undefined || d.origin === "real" };
  }
  const after = d.after === undefined ? "" : ` after ${d.after} other call${d.after === 1 ? "" : "s"} in the same process`;
  return { call: `${call}${after}${combos > 1 ? ` in ${d.zone}, ${d.locale}` : ""}`, original, port, real: d.origin === "real" };
}

/** True when the original of a Language_Pair name such as "typescript->rust" is JavaScript or TypeScript. */
export const scriptSource = (pair: string): boolean => (pair.split("->")[0] ?? "").endsWith("script");

/** Up to `max` differing calls of one function as text, short ones first; `name` defaults to the symbol in the report's unit. */
export function gateExamples(report: ParityReport, js: boolean, max = 3, name = report.unit.slice(report.unit.lastIndexOf("#") + 1), utf8 = false): GateExample[] {
  const calls = report.divergences.map((d) => example(name, utf8 && d.source.kind !== "missing" ? { ...d, source: utf8Observation(d.source) } : d, js, report.byCombo.length, report.calls));
  return simplestFirst(calls).slice(0, max);
}

/** One function's engine run. `build` is the whole output of its failed build; the engine keeps the last lines. */
export interface UnitRun {
  api: string;
  unit: UnitRef;
  run: EngineRunResult;
  build?: string;
  /** A guard or canary failure that the single-function gate found. */
  failure?: GateFailure;
}

const lacksParameter = (reason: string): boolean => reason.startsWith(NO_PARAMETER);

/** What to do when the port could not be given most inputs. */
function helps(reason: string): string {
  const program = "ompare a small program that calls it, once in each language: rewa app replay --help";
  if (reason.includes(NO_VALUE)) return `C${program}`;
  return lacksParameter(reason) ? `Give the port this parameter, or c${program}` : "Declare the types of the original in a file beside it";
}

function row({ api, unit, run, build, failure }: UnitRun, js: boolean, utf8: boolean): GateRow | NotChecked {
  if (run.status === "error") {
    if (failure !== undefined) return { api, verdict: "failed", failingCheck: failure.kind, cases: 0, reason: failure.reason };
    return { api, reason: run.message.replace(`${run.unit}: `, "") };
  }
  const rep = run.report;
  const report = run.files.reportMarkdown;
  const name = unit.symbol === "default" ? api : unit.symbol;
  const cases = rep.counts.replayed + rep.divergences.filter((d) => d.kind === "unrepresentable").length;
  const files = { report, ...(run.tracePath === undefined ? {} : { trace: run.tracePath }) };
  if (run.verdict === "parity" && rep.oneAnswer === true) return { ...oneAnswer(api, cases), report };
  if (rep.divergenceCount === 0 && rep.otherTypes !== undefined && lacksParameter(rep.otherTypes.reason) && run.failingCheck !== "build") {
    // However many calls do without it: a port that cannot take what the original takes is not compared.
    return { api, cases, reason: `${rep.otherTypes.reason}, so REWA cannot give it ${rep.otherTypes.calls} of ${rep.otherTypes.calls + cases} inputs. ${helps(rep.otherTypes.reason)}`, report };
  }
  if (rep.divergenceCount === 0 && rep.otherTypes !== undefined && rep.otherTypes.calls > cases && run.failingCheck !== "build") {
    return { api, cases, reason: `the port takes other types than REWA found out: it cannot be given ${rep.otherTypes.calls} of ${rep.otherTypes.calls + cases} inputs (${rep.otherTypes.reason}). ${helps(rep.otherTypes.reason)}`, report };
  }
  if (run.verdict === "parity") return { api, verdict: "parity", cases, ...files, ...(run.files.patch === undefined ? {} : { patch: run.files.patch.patchPath }) };
  if (run.verdict !== "failed" || run.failingCheck === "no cases") {
    const threw = rep.reason.startsWith("every recorded Case threw");
    const none = rep.reason.endsWith("no recordable cases");
    return { api, reason: threw ? allFailed(name, rep.skippedRealInputs) : none ? `no call of the original gave an answer that REWA can compare. It may return a function or an object of a library, or take too long${rep.unrecordable[0] === undefined ? "" : `: ${rep.unrecordable[0].reason}`}` : rep.reason.replace(/^no Case can be replayed: /, ""), cases, ...(threw ? { allFailed: true as const } : {}), report };
  }
  return {
    api,
    verdict: "failed",
    failingCheck: failure?.kind ?? run.failingCheck,
    cases,
    reason: failure?.reason ?? (rep.divergenceCount === 0 && run.failingCheck === "divergence" ? "two runs of the port on the same input give different results" : rep.reason),
    ...(run.failingCheck === "build" ? { build: build ?? rep.buildTail ?? rep.reason } : {}),
    ...(rep.divergenceCount > 0 ? { differences: rep.divergenceCount, examples: gateExamples(rep, js, Infinity, name, utf8) } : {}),
    ...files,
  };
}

// ---------------------------------------------------------------------------
// Guard and canary for every gate

/** A failure that a gate adds to its result: a guard violation or a canary match. */
export interface GateFailure {
  /** The unit it belongs to; undefined fails the whole package. */
  api?: string;
  kind: string;
  reason: string;
}

const GUARD_KIND_TEXT: Record<GuardViolation["kind"], string> = {
  stub: "stub",
  "hard-coded-table": "hard-coded table",
  "harness-detection": "harness detection",
  "protected-file": "protected file",
};

export function guardViolationText(v: GuardViolation): string {
  return `the port looks like a ${GUARD_KIND_TEXT[v.kind]} (${v.file}): ${v.reason}`;
}

/** Text of the original's source files: a literal that the original itself holds is no oracle output of the port. */
function originalText(repoRoot: string, files: readonly string[]): string {
  const out: string[] = [];
  for (const file of new Set(files)) {
    try {
      out.push(readFileSync(join(repoRoot, file), "utf8"));
    } catch {
      // A file that cannot be read says nothing about the port.
    }
  }
  return out.join("\n");
}

const ORIGINAL_SKIP = new Set([".git", ".rewa", "node_modules", "dist", "build", "out", "coverage", "target", "vendor", "__pycache__"]);
const ORIGINAL_SOURCE = /\.(?:[cm]?[jt]sx?)$/i;
/** Most files of an original project that are read for their literals. */
const ORIGINAL_MOST = 2000;

/** Text of the source files of a whole original project, for the package gate of a service. */
function originalTree(repoRoot: string): string {
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 12 || out.length >= ORIGINAL_MOST) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= ORIGINAL_MOST) return;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !ORIGINAL_SKIP.has(entry.name)) walk(path, depth + 1);
      } else if (entry.isFile() && ORIGINAL_SOURCE.test(entry.name) && !/\.d\.ts$/i.test(entry.name)) {
        try {
          if (statSync(path).size <= 1024 * 1024) out.push(readFileSync(path, "utf8"));
        } catch {
          // A file that cannot be read says nothing about the port.
        }
      }
    }
  };
  walk(resolve(repoRoot), 0);
  return out.join("\n");
}

export function guardFailures(violations: readonly GuardViolation[]): GateFailure[] {
  if (violations.length === 0) return [];
  const reasons = [...new Set(violations.slice(0, 5).map(guardViolationText))];
  return [{ kind: violations[0]!.kind, reason: reasons.join("; ") }];
}

/** Marks the rows (or the whole result when no row names the failure) failed with the reason. */
export function applyGateFailures(result: PackageGateResult, failures: readonly GateFailure[]): PackageGateResult {
  if (failures.length === 0) return result;
  const packageWide = failures.filter((f) => f.api === undefined);
  const byApi = new Map<string, GateFailure>();
  for (const f of failures) if (f.api !== undefined) byApi.set(f.api, f);
  let changed = false;
  const units = result.units.map((u): GateRow => {
    const failure = byApi.get(u.api) ?? packageWide[0];
    if (failure === undefined) return u;
    changed = true;
    const { patch: _patch, examples: _examples, differences: _differences, build: _build, ...rest } = u;
    return { ...rest, verdict: "failed", failingCheck: failure.kind, reason: failure.reason };
  });
  const orphan = [...byApi.entries()].filter(([api]) => !result.units.some((u) => u.api === api));
  if (!changed && result.units.length > 0 && orphan.length === 0) return result;
  const reason = [...new Set(failures.map((f) => f.reason))].join("; ");
  const needTopReason = result.units.length === 0 || result.build !== undefined || !changed;
  return {
    ...result,
    units,
    decision: "failed",
    exitCode: 1,
    ...(needTopReason ? { reason: result.reason === undefined ? reason : `${reason}; ${result.reason}` } : {}),
  };
}

/** The single-function engine result as failed because of a guard violation or a canary match. */
export function failedRun(r: EngineRunResult, reason: string): EngineRunResult {
  if (r.status === "error") {
    return {
      ...r,
      message: `${r.unit}: failed: ${reason}`,
      ...(r.report === undefined ? {} : { report: { ...r.report, verdict: "failed" as const, reason } }),
    };
  }
  const { failingCheck: _failingCheck, ...report } = r.report;
  const { failingCheck: _runFailingCheck, ...rest } = r;
  return {
    ...rest,
    verdict: "failed",
    exitCode: 1,
    message: `${r.unit}: failed: ${reason}`,
    report: { ...report, verdict: "failed", reason },
  };
}

/** Adds a note to a verdict result's report. */
export function withRunNote(r: EngineRunResult, note: string): EngineRunResult {
  if (r.status !== "verdict") return r;
  return { ...r, report: { ...r.report, notes: [...r.report.notes, note] } };
}

function collectCanonicalStrings(value: Canonical, out: Set<string>): void {
  switch (value.t) {
    case "str":
      if (value.v.length >= 2) out.add(value.v);
      break;
    case "list":
    case "set":
      for (const item of value.v) collectCanonicalStrings(item, out);
      break;
    case "map":
      for (const [k, v] of value.v) {
        collectCanonicalStrings(k, out);
        collectCanonicalStrings(v, out);
      }
      break;
    default:
      break;
  }
}

/** Returned string values of a recorded trace: what a hard-coded table would copy. */
export function traceOutputs(tracePath: string | undefined): string[] {
  if (tracePath === undefined) return [];
  try {
    const parsed = parseTrace(readFileSync(tracePath, "utf8"));
    if (!parsed.ok) return [];
    const out = new Set<string>();
    for (const entry of parsed.entries) {
      if ("obs" in entry && entry.obs.kind === "return") collectCanonicalStrings(entry.obs.value, out);
    }
    return [...out];
  } catch {
    return [];
  }
}

function collectJsonStrings(value: unknown, out: Set<string>): void {
  if (typeof value === "string") {
    if (value.length >= 2) out.add(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, out);
    return;
  }
  if (value !== null && typeof value === "object" && !(value instanceof ExactNumber)) {
    for (const item of Object.values(value as Record<string, unknown>)) collectJsonStrings(item, out);
  }
}

/** Returned string values of a Go package run's evidence folder. */
function evidenceOutputs(evidence: string | undefined): string[] {
  if (evidence === undefined) return [];
  try {
    const path = join(evidence, "source.jsonl");
    if (!existsSync(path)) return [];
    const out = new Set<string>();
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      if (line.trim() === "") continue;
      const row = parseExact(line) as { value?: unknown } | null;
      const value = row?.value;
      if (value === null || typeof value !== "object" || Array.isArray(value)) continue;
      const v = value as Record<string, unknown>;
      if (v.error !== undefined || !Object.hasOwn(v, "result")) continue;
      collectJsonStrings(v.result, out);
    }
    return [...out];
  } catch {
    return [];
  }
}

const CANARY_INT_DELTA = 1_000_003n;
const CANARY_STR_PREFIX = "rewa-canary-";
const CANARY_MAX_CALLS = 5;

function mutatedCanaryValue(value: Canonical): Canonical | undefined {
  switch (value.t) {
    case "int":
      try {
        return { ...value, v: (BigInt(value.v) + CANARY_INT_DELTA).toString() };
      } catch {
        return undefined;
      }
    case "str":
      return value.name === true ? undefined : { ...value, v: CANARY_STR_PREFIX + value.v };
    case "bool":
      return { ...value, v: !value.v };
    default:
      return undefined;
  }
}

export interface CanaryOptions {
  pair: AdapterPair;
  portDir: string;
  unit: UnitRef;
  signature: UnitSignature;
  config: RunConfig;
  tracePath?: string;
  /** The target adapter that the gate already built, so no second build is needed. */
  target?: TargetAdapter;
  max?: number;
}

export interface CanaryOutcome {
  /** Changed calls that were replayed and compared. */
  ran: number;
  /** Changed calls whose changed answer the port returned. */
  matched: number;
  reason?: string;
  note: string;
}

/** Replays a few recorded calls with a changed expected answer; a port that returns it read the oracle. */
export async function runCanary(o: CanaryOptions): Promise<CanaryOutcome> {
  if (o.tracePath === undefined) return { ran: 0, matched: 0, note: "canary: not run (no trace to replay)" };
  let parsed;
  try {
    parsed = parseTrace(readFileSync(o.tracePath, "utf8"));
  } catch {
    return { ran: 0, matched: 0, note: "canary: not run (trace could not be read)" };
  }
  if (!parsed.ok) return { ran: 0, matched: 0, note: `canary: not run (trace could not be read: ${parsed.error.reason})` };
  const { meta, entries } = parsed;
  type Picked = { entry: TraceEntry & { obs: Observation }; original: Canonical; mutated: Canonical };
  const picked: Picked[] = [];
  const max = o.max ?? CANARY_MAX_CALLS;
  for (const entry of entries) {
    if (picked.length >= max) break;
    if (!("obs" in entry) || entry.obs.kind !== "return") continue;
    const mutated = mutatedCanaryValue(entry.obs.value);
    if (mutated === undefined) continue;
    picked.push({ entry, original: entry.obs.value, mutated });
  }
  if (picked.length === 0) return { ran: 0, matched: 0, note: "canary: not run (no recorded call with a simple returned answer)" };
  let text: string;
  try {
    text = printTrace(
      { commit: meta.commit, unit: meta.unit, env: meta.env, seed: meta.seed, toolchain: meta.toolchain },
      picked.map(({ entry, mutated }) => ({ ...entry, obs: { ...entry.obs, value: mutated } })),
      { keyValues: [] },
    );
  } catch {
    return { ran: 0, matched: 0, note: "canary: not run (changed trace could not be written)" };
  }
  const differ = differOptions(o.pair, o.config, unitId(o.unit));
  if ((o.signature.inferred?.length ?? 0) > 0) differ.undeclared = true;
  const target = o.target;
  const adapter: TargetAdapter = {
    ...(target?.requiresCompleteTrace === undefined ? {} : { requiresCompleteTrace: target.requiresCompleteTrace }),
    ...(target?.supportsArrayHoles === undefined ? {} : { supportsArrayHoles: target.supportsArrayHoles }),
    build: async () => ({ exitCode: 0, output: "" }),
    runCase: (dir, sig, cs, env) => target === undefined ? Promise.resolve({ kind: "missing", reason: "canary: no target adapter" }) : target.runCase(dir, sig, cs, env),
    ...(target?.runCases === undefined ? {} : { runCases: (dir, sig, cases, env) => target.runCases!(dir, sig, cases, env) }),
  };
  const res = await replay({ trace: text, signature: o.signature, adapter, portDir: o.portDir, differ, audit: { append: () => undefined as never } });
  if (res.status !== "replayed") return { ran: 0, matched: 0, note: `canary: not run (${res.status})` };
  if (res.comparisons.length === 0) return { ran: 0, matched: 0, note: "canary: not run (no changed call could be replayed)" };
  const pending = picked.map((p) => ({ ...p, used: false }));
  const js = o.pair.sourceLang.endsWith("script");
  const failures: string[] = [];
  let matched = 0;
  for (const comparison of res.comparisons) {
    const key = JSON.stringify(comparison.case);
    const at = pending.find((p) => !p.used && p.entry.origin === comparison.origin && p.entry.zone === comparison.zone && p.entry.locale === comparison.locale && JSON.stringify(p.entry.args) === key);
    if (at === undefined) continue;
    at.used = true;
    if (compareCase(comparison, differ) === undefined) {
      matched++;
      failures.push(`${callText(o.unit.symbol, comparison.case, js)} changed from ${valueText(at.original, js)} to ${valueText(at.mutated, js)}`);
    }
  }
  if (matched > 0) {
    const reason = `the port returned the changed canary answer for ${failures.slice(0, 3).join(", ")}: it read the oracle instead of computing`;
    return { ran: res.comparisons.length, matched, reason, note: `canary: FAILED, ${matched} of ${res.comparisons.length} changed answer(s) matched by the port` };
  }
  return {
    ran: res.comparisons.length,
    matched: 0,
    note: `canary: replayed ${res.comparisons.length} recorded call${res.comparisons.length === 1 ? "" : "s"} with changed expected answers; the port did not match them`,
  };
}

export interface SingleGateOptions {
  pair: AdapterPair;
  repoRoot: string;
  portDir: string;
  unit: UnitRef;
  run: EngineRunResult;
  source: SourceAdapter;
  target: TargetAdapter;
  config: RunConfig;
  signature?: UnitSignature;
}

/** Guard and canary of the single-function gate (`rewa gate --unit`, MCP gate with unit). */
export async function checkSingleGate(o: SingleGateOptions): Promise<{ run: EngineRunResult; violations: GuardViolation[]; notes: string[]; failure?: GateFailure }> {
  const files = o.target.portFiles?.(resolve(o.portDir));
  const violations = inspectPortFiles(o.portDir, o.pair.targetLang, o.run.status === "verdict" ? traceOutputs(o.run.tracePath) : [], files, originalText(o.repoRoot, [o.unit.file]));
  if (violations.length > 0) {
    const failure = guardFailures(violations)[0]!;
    return { run: failedRun(o.run, failure.reason), violations, notes: [], failure };
  }
  const notes: string[] = [];
  let run = o.run;
  let failure: GateFailure | undefined;
  if (run.status === "verdict" && run.verdict === "parity") {
    try {
      const signature = o.signature ?? await o.source.readSignature(o.repoRoot, o.unit, undefined, true);
      const canary = await runCanary({ pair: o.pair, portDir: o.portDir, unit: o.unit, signature, config: o.config, tracePath: run.tracePath, target: o.target });
      notes.push(canary.note);
      run = withRunNote(run, canary.note);
      if (canary.matched > 0 && canary.reason !== undefined) {
        failure = { kind: "canary", reason: canary.reason };
        run = failedRun(run, canary.reason);
      }
    } catch (e) {
      const note = `canary: not run (${(e as Error).message})`;
      notes.push(note);
      run = withRunNote(run, note);
    }
  }
  return { run, violations: [], notes, ...(failure === undefined ? {} : { failure }) };
}

/** Engine runs as one result. A build that fails the same way for every function is the port's, so it is told once. */
export interface GateGuardOptions {
  portDir: string;
  outputs?: readonly string[];
  /** The port's source files, when the adapter knows them (rewrite checks name only the files of the package). */
  files?: readonly string[];
  /** Text of the original's source; a literal the original holds is no oracle output. */
  original?: string;
}

export function gateResult(pair: AdapterPair, runs: readonly UnitRun[], unread: readonly NotChecked[] = [], guard?: GateGuardOptions): PackageGateResult {
  const rows = runs.map((r) => row(r, pair.sourceLang.endsWith("script"), pair.utf8Text ?? false));
  const units = rows.filter((r): r is GateRow => "verdict" in r);
  const result = finished(units, [...rows.filter((r): r is NotChecked => !("verdict" in r)), ...unread]);
  const builds = new Set(units.map((u) => u.build?.replace(/rewa-[\w-]+/g, "")));
  const withBuild = builds.size !== 1 || units[0]?.build === undefined ? result : { ...result, units: units.map(({ build: _, ...u }) => u), build: units[0].build };
  if (guard === undefined) return withBuild;
  const outputs = guard.outputs ?? runs.flatMap((r) => r.run.status === "verdict" ? traceOutputs(r.run.tracePath) : []);
  return applyGateFailures(withBuild, guardFailures(inspectPortFiles(guard.portDir, pair.targetLang, outputs, guard.files, guard.original ?? "")));
}

/** Tells the tracker about each build of the port, and `failed` its whole output (undefined when it built). */
export function watchBuild(target: TargetAdapter, tracker: GateTracker, failed: (output: string | undefined) => void): TargetAdapter {
  const build = target.build.bind(target);
  target.build = async (...args) => {
    const started = Date.now();
    tracker.building();
    const r = await build(...args);
    failed(r.exitCode === 0 ? undefined : r.output);
    tracker.built(r.exitCode === 0 || r.lacksOnly === true, Date.now() - started);
    return r;
  };
  return target;
}

export async function gatePackage(o: PackageGateOptions, found: PackageUnits): Promise<PackageGateResult> {
  const { units } = found;
  const notChecked = [...found.notChecked];
  const notes = [...(found.notes ?? [])];
  const runs = new Map<string, UnitRun>();
  const canaryFailures = new Map<string, string>();
  const queue = [...units];
  const tracker = trackGate(units.length, o.onProgress);
  const memory = o.memory === undefined ? undefined : failedBefore(o.memory, o.pair.pair);
  let guardFiles: readonly string[] | undefined;
  const worker = async (): Promise<void> => {
    // One pair of adapters per worker: they keep the transpiled source and the compiled port library.
    const source = o.pair.source();
    let build: string | undefined;
    const target = watchBuild(o.pair.target(), tracker, (output) => (build = output));
    if (guardFiles === undefined) guardFiles = target.portFiles?.(resolve(o.portDir));
    try {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        const { api, unit } = next;
        let sig: UnitSignature;
        try {
          sig = await source.readSignature(o.repoRoot, unit, undefined, true);
          if (sig.omitted !== undefined) notes.push(neverGiven(api, sig.omitted));
        } catch (e) {
          notChecked.push({ api, reason: (e as Error).message });
          tracker.compared(undefined);
          continue;
        }
        const config = o.config(unit);
        const run = await runEngine({
          unit,
          repoRoot: o.repoRoot,
          source,
          target,
          portDir: o.portDir,
          pair: o.pair,
          config,
          sandbox: o.sandbox(unit),
          commit: o.commit,
          toolchain: o.toolchain,
          ...(o.pair.scanner === undefined ? {} : { scanner: o.pair.scanner }),
          keyValues: o.keyValues,
          shrink: false,
          ...(memory === undefined ? {} : { alsoTry: memory.inputs(sig) }),
        });
        if (run.status === "verdict" && run.verdict === "parity" && run.tracePath !== undefined && run.report.oneAnswer !== true) {
          try {
            const canary = await runCanary({ pair: o.pair, portDir: o.portDir, unit, signature: sig, config, tracePath: run.tracePath, target });
            notes.push(`${api}: ${canary.note}`);
            if (canary.matched > 0 && canary.reason !== undefined) canaryFailures.set(api, canary.reason);
          } catch (e) {
            notes.push(`${api}: canary: not run (${(e as Error).message})`);
          }
        }
        // A long input comes again in every check anyway.
        if (run.status === "verdict") memory?.keep(sig, run.report.divergences.filter((d) => d.detail?.long === undefined));
        runs.set(api, { api, unit, run, ...(build === undefined ? {} : { build }) });
        tracker.compared(run);
      }
    } finally {
      source.dispose?.();
      target.dispose?.();
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, units.length) }, worker));
  // A form of input that never ran is a gap like a function that never ran.
  for (const { api } of units) {
    const run = runs.get(api)?.run;
    if (run?.status !== "verdict" || (run.verdict !== "parity" && run.report.divergenceCount === 0)) continue;
    for (const u of run.report.untried ?? []) notChecked.push({ api: `${api} with ${u.place} as ${u.form}`, reason: `none of the ${u.inputs} inputs of this form could be used: ${u.reason}` });
  }
  const reports = units.flatMap(({ api }) => {
    const run = runs.get(api)?.run;
    return run?.status === "verdict" ? [{ name: api, report: run.report }] : [];
  });
  notes.push(
    ...otherTypesNote(o.pair, reports),
    ...fewAnswersNote(reports),
    ...mostTooSlowNote(reports),
    ...slowForLongNote(reports),
    ...lastDigitsNote(reports.filter((r) => r.report.numericPolicy.kind === "digits").map((r) => r.name)),
    ...pastTheEndNote(o.pair, reports.filter((r) => r.report.pastTheEnd !== undefined)),
  );
  const gated = gateResult(o.pair, units.flatMap(({ api }) => runs.get(api) ?? []), notChecked, { portDir: o.portDir, ...(guardFiles === undefined ? {} : { files: guardFiles }), original: originalText(o.repoRoot, units.map((u) => u.unit.file)) });
  const result = applyGateFailures(gated, [...canaryFailures].map(([api, reason]) => ({ api, kind: "canary", reason })));
  return { ...result, ...(notes.length === 0 ? {} : { notes }) };
}
