// Differ: compares each target Observation with the recorded source
// Observation (task 8.1; Requirements 5.2, 5.3, 5.10, 8, 9, 36.2; design "Differ").
//
// Compared fields (Requirement 5.2), with the names used in `Divergence.fields`:
//   "outcome"        return / throw / missing (no target Observation, Requirement 5.10)
//   "value"          returned Canonical_Value under the Numeric_Policy (both returned)
//   "error kind"     Error_Map target kind for the source kind vs the observed target kind (both threw)
//   "error message"  exact code points, only where message matching is set and the kinds match (Requirement 9.4)
//   "stdout"         code point by code point after each "\r\n" becomes "\n"; nothing else normalised
//   "mutated[<i>]"   post-call state of mutable argument i under the Numeric_Policy, whatever the outcomes
//
// One Case yields at most one Divergence (Requirement 9.6). Its kind is the
// first that applies in this order:
//   outcome -> unmapped error -> error kind -> error message
//   -> overflow -> type -> value (returned value) -> value (stdout) -> mutation
// and `fields` lists every compared field that differs, so nothing found is
// hidden by the choice of kind. The order after "error message" is this
// module's decision: a returned-value difference is reported by its most
// specific kind (see `./numeric-policy.ts`); a stdout-only difference has no
// kind of its own in the design's list, so it is a "value" Divergence with
// field "stdout"; mutation comes last. Requirement 36.2 asks for one "mutation"
// Divergence per differing argument, which conflicts with Requirement 9.6;
// this module keeps 9.6 and names every differing argument in `fields` and
// `detail.mutated` of the Case's one Divergence.
//
// Every Case is compared; there is no cap and no early stop (Requirements 5.3, 5.4).

import type { AdapterPair, ErrorMapRow } from "../adapters/types.js";
import { type Canonical, utf8, utf8Value } from "./canonical.js";
import { type NumericPolicy, type ValueDiff, diffValues, intBoundsFromTypeMap } from "./numeric-policy.js";
import { TIMEOUT_KIND } from "./child-runner.js";
import { type RunConfig, matchesMessages } from "./run-config.js";
import { encodeCanonical } from "./trace-codec.js";
import type { CaseOrigin, Divergence, DivergenceDetail, DivergenceKind, MutatedArg, Observation, ObservationView, ObservedError } from "./types.js";

export interface DifferOptions {
  /** The Adapter_Pair's Error_Map; source kinds match by exact type name (Requirement 9.5). */
  errorMap: readonly ErrorMapRow[];
  policy: NumericPolicy;
  /** Message matching set for the Unit in the run configuration (Requirement 9.4). */
  messageMatching: boolean;
  /** Whether the program's own source wrote this error message; such a message is compared without being asked for. */
  authored?: (message: string) => boolean;
  /** `AdapterPair.utf8Text`. */
  utf8Text?: true;
  /** `AdapterPair.endlessInts`. */
  endlessInts?: true;
  /** Nothing declares the type of at least one parameter (`UnitSignature.inferred`). */
  undeclared?: true;
}

/** Differ options for one Unit from its Adapter_Pair and the run configuration. */
export function differOptions(pair: Pick<AdapterPair, "typeMap" | "errorMap" | "utf8Text" | "endlessInts" | "nullIsMissing">, config: RunConfig, unit: string): DifferOptions {
  const t = config.floatTolerance[unit];
  const intBounds = intBoundsFromTypeMap(pair.typeMap);
  return {
    errorMap: pair.errorMap,
    policy: {
      ...(t === undefined ? {} : { tolerance: { kind: t.kind, value: t.value } }),
      ...(intBounds === undefined ? {} : { intBounds }),
      ...(pair.nullIsMissing === undefined ? {} : { nullIsMissing: pair.nullIsMissing }),
    },
    messageMatching: matchesMessages(config, unit),
    ...(pair.utf8Text === undefined ? {} : { utf8Text: pair.utf8Text }),
    ...(pair.endlessInts === undefined ? {} : { endlessInts: pair.endlessInts }),
  };
}

/** The Observation as a language with UTF-8 strings can give it; the same object when nothing changes. */
export function utf8Observation(o: Observation): Observation {
  if (!/\\ud[89a-f][0-9a-f]{2}/i.test(JSON.stringify(o))) return o;
  const rest = { stdout: utf8(o.stdout), mutated: o.mutated.map((m) => ({ ...m, value: utf8Value(m.value) })) };
  return o.kind === "return" ? { ...o, value: utf8Value(o.value), ...rest } : { ...o, error: { ...o.error, message: utf8(o.error.message) }, ...rest };
}

/** One replayed Case: the recorded source Observation and what the target gave. */
export interface CaseComparison {
  case: Canonical[];
  origin: CaseOrigin;
  zone: string;
  locale: string;
  source: Observation;
  target: ObservationView;
  shrunkFrom?: Canonical[];
}

/** Requirement 5.2: each "\r\n" becomes "\n"; no trimming and no other change. */
export function normalizeStdout(s: string): string {
  return s.replace(/\r\n/g, "\n");
}

type ErrorName = Pick<ObservedError, "kind" | "bases" | "own">;

/**
 * The row for an error of the original. A class of the standard library that
 * has none counts as the nearest class it extends: Date::Error is an
 * ArgumentError. A class of the program itself keeps its own name.
 */
const rowFor = (errorMap: readonly ErrorMapRow[], source: ErrorName): ErrorMapRow | undefined => {
  for (const name of [source.kind, ...(source.own === true ? [] : (source.bases ?? []))]) {
    const row = errorMap.find((r) => r.source === name);
    if (row !== undefined) return row;
  }
  return undefined;
};

/** Target kind the Error_Map gives for an error of the original, or undefined when unmapped. */
export const expectedTargetKind = (errorMap: readonly ErrorMapRow[], source: ErrorName): string | undefined => rowFor(errorMap, source)?.target;

/** What a runner calls a Rust panic. */
const PANIC_KIND = "panic";

/** An error by the name its author gave it: InvalidVersionError, InvalidVersionException and Go's ErrInvalidVersion are one. */
const authoredName = (kind: string): string => kind.replace(/^panic /, "").replace(/^Err(?=\p{Lu})/u, "").replace(/(?<=.)(?:Error|Exception)$/, "").toLowerCase();
export const sameKind = (a: string, b: string): boolean => authoredName(a) === authoredName(b);

/**
 * Whether a port may answer `target` where the original threw `source`: as
 * mapped, a class of its own that extends one of those, or its own class of the
 * same name. Two runs that REWA had to stop show nothing about each other, so a
 * time limit is not such a name.
 */
export function sameError(errorMap: readonly ErrorMapRow[], from: ErrorName, to: ErrorName): boolean {
  const { kind: source } = from;
  const { kind: target } = to;
  const row = rowFor(errorMap, from) ?? (source === TIMEOUT_KIND ? undefined : errorMap.find((r) => r.source === "*"));
  if ([target, ...(to.own === true ? (to.bases ?? []) : [])].some((name) => row?.target === name || row?.accepts?.includes(name) === true)) return true;
  // `*`: any error the port's author named, but not another one the original's language has, and not a crash.
  if (row?.accepts?.includes("*") === true && target !== PANIC_KIND && !errorMap.some((r) => r.source === target)) return true;
  return source !== TIMEOUT_KIND && (row === undefined || row.accepts !== undefined) && sameKind(source, target);
}

/** Trace_Codec text of a value (Requirement 8.9). */
function codecText(c: Canonical | undefined): string {
  if (c === undefined) return "none";
  try {
    return encodeCanonical(c);
  } catch {
    // Over a codec limit; still printable for the report.
    return JSON.stringify(c);
  }
}

function valueDetail(d: ValueDiff, policy: NumericPolicy): NonNullable<DivergenceDetail["value"]> {
  return {
    path: d.path,
    sourceType: d.source.t,
    targetType: d.target?.t ?? "none",
    sourceText: codecText(d.source),
    targetText: codecText(d.target),
    ...(d.kind === "overflow" && policy.intBounds !== undefined ? { targetIntType: policy.intBounds.targetType } : {}),
  };
}

function mutationDiffs(c: CaseComparison, source: Observation, target: Observation, policy: NumericPolicy): NonNullable<DivergenceDetail["mutated"]> {
  const byPos = (xs: readonly MutatedArg[]) => new Map(xs.map((m) => [m.position, m]));
  const src = byPos(source.mutated);
  const tgt = byPos(target.mutated);
  const positions = [...new Set([...src.keys(), ...tgt.keys()])].sort((a, b) => a - b);
  const out: NonNullable<DivergenceDetail["mutated"]> = [];
  for (const pos of positions) {
    const s = src.get(pos);
    const t = tgt.get(pos);
    const differs = s === undefined || t === undefined || diffValues(s.value, t.value, policy, `mutated[${pos}]`) !== undefined;
    if (!differs) continue;
    out.push({
      position: pos,
      name: (s ?? t)!.name,
      ...(c.case[pos] === undefined ? {} : { pre: c.case[pos] }),
      ...(s === undefined ? {} : { source: s.value }),
      ...(t === undefined ? {} : { target: t.value }),
    });
  }
  return out;
}

/** Two whole numbers below this size have a sum of 64 bits. */
const NEAR_THE_END = 1n << 62n;
/** More than anything a program counts, and the product of two such numbers has more than 64 bits. */
const HUGE = 1n << 53n;

const holdsInt = (v: Canonical, which: (n: bigint) => boolean): boolean => {
  if (v.t === "int") return which(BigInt(v.v));
  if (v.t === "list" || v.t === "set") return v.v.some((x) => holdsInt(x, which));
  return v.t === "map" && v.v.some(([k, x]) => holdsInt(k, which) || holdsInt(x, which));
};
const from = (size: bigint) => (n: bigint): boolean => n >= size || n <= -size;

/**
 * What a port does where only the end of its whole numbers keeps it from
 * answering like the original: it stops with an error, or it goes on with
 * another number. The first is all it can do. The second is a mistake, unless
 * the input itself was that large and REWA made it up. An input of a real call
 * counts in full.
 */
export function pastTheEnd(c: CaseComparison, opts: DifferOptions): "stops" | "goes on" | undefined {
  const bounds = opts.policy.intBounds;
  if (opts.endlessInts !== true || bounds === undefined || c.origin !== "generated" || c.target.kind === "missing") return undefined;
  const stops = c.target.kind === "throw" && (c.source.kind === "return" || /overflow/i.test(`${c.target.error.kind} ${c.target.error.message}`));
  // Two errors that differ have nothing to do with a size.
  if (c.target.kind === "throw" && !stops) return undefined;
  const answer = [...(c.source.kind === "return" ? [c.source.value] : []), ...c.source.mutated.map((m) => m.value)];
  const outside = answer.some((v) => holdsInt(v, (n) => n < bounds.min || n > bounds.max));
  if (!(outside && stops) && !c.case.some((v) => holdsInt(v, from(outside ? HUGE : NEAR_THE_END)))) return undefined;
  return difference(c, opts) === undefined ? undefined : stops ? "stops" : "goes on";
}

/** How a runner names a call made on the object before the one that counts. */
export const EARLIER_CALL = "a call before it";
/** How a runner says that a part of the port's type has no plain value, so nothing can be sent there. */
export const NO_VALUE = "REWA cannot make a value for";
/** How a runner says that a call gives something for which the port has no parameter. */
export const NO_PARAMETER = "the port has no parameter";

/**
 * Why the port could not be given an input that REWA made up, when that says
 * nothing against it. "no text": its type reads JSON, which has no NaN and no
 * infinity. "another type": nobody declared what the function takes, and what
 * REWA found out by calling the original is wider than what the port takes. The
 * same when a part of the port's type is no plain value (`NO_VALUE`).
 * "no step": a method called before the one that counts is not in the port, or
 * cannot be called there. That method has a result of its own.
 */
export function notForPort(c: CaseComparison, opts: DifferOptions): "no text" | "another type" | "no step" | undefined {
  if (c.target.kind !== "missing" || !c.target.reason.startsWith("input cannot be built")) return undefined;
  // Also in the tests of the original, whose calls REWA puts together in new ways.
  if (c.target.reason.startsWith(`input cannot be built: ${EARLIER_CALL}`)) return "no step";
  if (c.target.reason.includes(NO_VALUE)) return "another type";
  if (c.origin !== "generated") return undefined;
  if (/ reads JSON, which has no text for this /.test(c.target.reason)) return "no text";
  return opts.undeclared === true ? "another type" : undefined;
}

/** Compare one Case. Returns its one Divergence, or undefined when the Observations agree. */
export function compareCase(c: CaseComparison, opts: DifferOptions): Divergence | undefined {
  return pastTheEnd(c, opts) === undefined && notForPort(c, opts) === undefined ? difference(c, opts) : undefined;
}

function difference(c: CaseComparison, opts: DifferOptions): Divergence | undefined {
  const src = opts.utf8Text ? utf8Observation(c.source) : c.source;
  // An argument the port left alone comes back as it was sent, half a character included.
  const tgt = opts.utf8Text && c.target.kind !== "missing" ? utf8Observation(c.target) : c.target;
  const fields: string[] = [];
  const detail: DivergenceDetail = {};
  // Checks run in precedence order, so the first kind set is the one reported.
  const found: { kind?: DivergenceKind } = {};
  const hit = (field: string, k: DivergenceKind): void => {
    fields.push(field);
    found.kind ??= k;
  };

  // Outcome (Requirements 9.2, 5.10).
  if (tgt.kind === "missing" || tgt.kind !== src.kind) hit("outcome", "outcome");

  // Errors (Requirements 9.3-9.5).
  const expected = src.kind === "throw" ? expectedTargetKind(opts.errorMap, src.error) : undefined;
  if (src.kind === "throw" && tgt.kind === "throw") {
    if (!sameError(opts.errorMap, src.error, tgt.error)) hit("error kind", expected === undefined ? "unmapped error" : "error kind");
    else if (src.error.message !== tgt.error.message && (opts.messageMatching || opts.authored?.(src.error.message))) hit("error message", "error message");
  }

  // Returned value (Requirements 8.1-8.5, 8.8).
  let valueDiff: ValueDiff | undefined;
  if (src.kind === "return" && tgt.kind === "return") {
    valueDiff = diffValues(src.value, tgt.value, opts.policy, "value");
    if (valueDiff !== undefined) hit("value", valueDiff.kind);
  }

  if (tgt.kind !== "missing") {
    // Stdout (Requirement 5.2).
    if (normalizeStdout(src.stdout) !== normalizeStdout(tgt.stdout)) hit("stdout", "value");
    // Mutable-argument post-call state (Requirement 36.2).
    const mutated = mutationDiffs(c, src, tgt, opts.policy);
    for (const m of mutated) hit(`mutated[${m.position}]`, "mutation");
    if (mutated.length > 0) detail.mutated = mutated;
  }

  const kind = found.kind;
  if (kind === undefined) return undefined;

  if (src.kind === "throw" || tgt.kind !== "return") {
    // Requirement 9.7 (also given whenever either side threw or the target is missing).
    detail.error = {
      sourceKind: src.kind === "throw" ? src.error.kind : "none",
      expectedTargetKind: expected ?? "none",
      targetOutcome: tgt.kind,
      targetKind: tgt.kind === "throw" ? tgt.error.kind : "none",
      ...(src.kind === "throw" ? { sourceMessage: src.error.message } : {}),
      ...(tgt.kind === "throw" ? { targetMessage: tgt.error.message } : {}),
    };
  }
  if (valueDiff !== undefined) detail.value = valueDetail(valueDiff, opts.policy);

  return {
    case: c.case,
    origin: c.origin,
    zone: c.zone,
    locale: c.locale,
    kind,
    fields,
    source: c.source,
    target: tgt,
    ...(c.shrunkFrom === undefined ? {} : { shrunkFrom: c.shrunkFrom }),
    detail,
  };
}

/** Compare every Case (Requirement 5.3) and return every Divergence in Case order, no cap (Requirement 5.4). */
export function compareCases(cases: Iterable<CaseComparison>, opts: DifferOptions): Divergence[] {
  const out: Divergence[] = [];
  for (const c of cases) {
    const d = compareCase(c, opts);
    if (d !== undefined) out.push(d);
  }
  return out;
}
