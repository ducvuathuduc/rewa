// Long inputs: a port can give every right answer and still hang for minutes on
// a text that the original answers at once, because its loop starts again at
// each place, or end there with a full stack. Whoever can send it such a text
// can stop it.
//
// Once everything else matches, a function is called with texts and lists of
// about 100,000 characters or values, made from an input that the original
// answered. The original goes first and has little time: only what it answers
// quickly is given to the port. The port gets a multiple of that time and never
// less than ten seconds. What looks slow, broken or different is called once more
// with nothing beside it, first on the original and then on the port, and only
// that second answer counts: a busy computer never fails a port.
//
// Speed itself is not compared. Neither is what a language or its library
// decides for such a size: an error that the original did not write itself, and
// whole numbers past the end of those of the port.
//
// Language-neutral by rule (Requirement 2.2): nothing here names a language.

import { resolve } from "node:path";
import { authoredMessages } from "../adapters/authored.js";
import { isRuntimeLimit } from "../adapters/limits.js";
import type { CaseEnv, InputDictionary, SourceAdapter, TargetAdapter } from "../adapters/types.js";
import { type Canonical, float, int, list, str } from "./canonical.js";
import { TIMEOUT_KIND } from "./child-runner.js";
import { type CaseComparison, type DifferOptions, compareCase } from "./differ.js";
import { holdsFields } from "./fuzzer.js";
import { allowed } from "./patterns.js";
import type { Case, CanonicalType, Divergence, Observation, ObservationView, UnitSignature } from "./types.js";

/** Characters of a long text, and values in a long list. */
const SIZE = 100_000;
const MOST = { calls: 12, found: 3, piece: 200, separators: 2 };
/** The time of the original for each long call, and for all that it does not answer. */
const ORIGINAL = { answerMs: 1_000, lostMs: 3_000 };
/** A port that needs longer for one call gets the time below, in a process of its own. */
const PORT = { answerMs: 5_000, lostMs: 1 };
/** The port may take this many times as long as the original, and never less than `leastMs`. */
const PATIENCE = { times: 40, leastMs: 10_000 };
/** After this time no other call is repeated: what is left counts neither for nor against the port. */
const REPEATS_MS = 10_000;

/** A text or a list inside the arguments of a call that the original answered. */
interface Place {
  args: readonly Canonical[];
  path: readonly string[];
  type: CanonicalType;
  value: Canonical;
}

const isEmpty = (v: Canonical): boolean => v.t === "null" || v.t === "undefined" || ("v" in v && (v.v === false || v.v === "" || v.v === "0" || (Array.isArray(v.v) && v.v.length === 0)));

/** Calls that got far first: an answer before an error, one that says something, and one from the tests of the original. */
const telling = (c: CaseComparison): number => (c.source.kind === "return" ? (isEmpty(c.source.value) ? 2 : 0) : 4) + (c.origin === "real" ? 0 : 1);

/** Every parameter, and every property of an object, that holds a free text or a list, each in the most telling call. The calls of an object are left out. */
function placesOf(signature: UnitSignature, comparisons: readonly CaseComparison[]): Place[] {
  const found = new Map<string, Place>();
  const visit = (args: readonly Canonical[], value: Canonical, type: CanonicalType, path: readonly string[]): void => {
    const t = type.t === "union" ? type.of.find((m) => holdsFields(value, m)) : type;
    if (t === undefined || t.t !== value.t) return;
    if (value.t === "map" && t.t === "map") {
      for (const [k, v] of value.v) {
        const field = t.fields?.find((f) => k.t === "str" && f.name === k.v);
        if (field !== undefined) visit(args, v, field.type, [...path, field.name]);
      }
      return;
    }
    if (!(value.t === "str" && allowed(t) === undefined) && !(value.t === "list" && t.t === "list" && t.items === undefined)) return;
    const key = JSON.stringify([...path, value.t]);
    if (!found.has(key) || (isEmpty(found.get(key)!.value) && !isEmpty(value))) found.set(key, { args, path, type: t, value });
  };
  const sizes = new Map(comparisons.map((c) => [c, JSON.stringify(c.case).length]));
  for (const c of [...comparisons].sort((a, b) => telling(a) - telling(b) || sizes.get(a)! - sizes.get(b)!)) {
    c.case.forEach((v, i) => i !== signature.calls && signature.params[i] !== undefined && visit(c.case, v, signature.params[i].type, [String(i)]));
  }
  return [...found.values()];
}

/** The arguments of the call around a place, with another value there. */
function placed({ args, path }: Place, made: Canonical): Canonical[] {
  const inside = (v: Canonical, [name, ...rest]: readonly string[]): Canonical =>
    name === undefined ? made : v.t !== "map" ? v : { ...v, v: v.v.map(([k, x]): [Canonical, Canonical] => [k, k.t === "str" && k.v === name ? inside(x, rest) : x]) };
  return args.map((v, i) => (String(i) === path[0] ? inside(v, path.slice(1)) : v));
}

/** Number `n` of a row of texts like this one: 1.2.3 gives 1.2.0, 1.2.1 and so on. */
const numberedText = (text: string, n: number): string => (/\d/.test(text) ? text.replace(/\d+(?=\D*$)/, String(n)) : `${text}${n}`);

/** One piece again and again, and pieces that all differ with a separator between them. */
function longTexts(text: string, separators: readonly string[]): Canonical[] {
  const known = text.length > MOST.piece ? "" : text;
  const row = (between: string): string => {
    let out = numberedText(known, 0);
    for (let n = 1; out.length < SIZE; n++) out += between + numberedText(known, n);
    return out;
  };
  const again = (piece: string): string => piece.repeat(Math.floor(SIZE / piece.length));
  const [own = ","] = separators;
  return [again("0"), ...(known === "" ? [] : [again(known)]), row(" "), row(own), again(" "), again("a"), ...separators.map(again)].map(str);
}

/** Number `n` of a row of values like this one, where its type allows another one. Whole numbers only: rounding many others adds up, and depends on the order. */
function numbered(value: Canonical, type: CanonicalType, n: number): Canonical {
  const t = type.t === "union" ? type.of.find((m) => holdsFields(value, m)) : type;
  if (t === undefined || allowed(t) !== undefined) return value;
  if (value.t === "str") return str(numberedText(value.v, n));
  if (value.t === "float") return float(n);
  if (value.t === "int") return t.t === "int" && t.range !== undefined && BigInt(n) > BigInt(t.range.max) ? value : int(n);
  if (value.t !== "map" || t.t !== "map" || t.fields === undefined) return value;
  return { ...value, v: value.v.map(([k, v]): [Canonical, Canonical] => [k, numbered(v, t.fields!.find((f) => k.t === "str" && f.name === k.v)?.type ?? t.value, n)]) };
}

/** Items that all differ, and fewer that are all the same: a list costs far more to send than a text. */
function longLists(items: readonly Canonical[], of: CanonicalType): Canonical[] {
  const [first] = items;
  if (first === undefined) return [];
  const single = first.t !== "list" && first.t !== "set" && first.t !== "map" && !(first.t === "str" && first.v.length > MOST.piece);
  // The program of a typed language needs long to build objects, so there are fewer of them.
  const length = single ? SIZE : Math.max(1, Math.floor(SIZE / (JSON.stringify(first).length / 6)));
  const same = first.t === "float" ? float(Math.trunc(Number(first.v)) || 1) : first;
  return [list(Array.from({ length }, (_, n) => numbered(first, of, n))), list(Array.from({ length: Math.ceil(length / 5) }, () => same))];
}

/** Short texts without letters and digits that the program names, those of the function itself first. */
const separatorsOf = (dictionary: InputDictionary | undefined): string[] =>
  [...new Set([...(dictionary?.near?.strings ?? []), ...(dictionary?.strings ?? [])])].filter((s) => /^[^\p{L}\p{N}\s]{1,2}$/u.test(s)).slice(0, MOST.separators);

/** The long calls of a function, those of every place in turn. */
export function longCalls(signature: UnitSignature, comparisons: readonly CaseComparison[], dictionary: InputDictionary | undefined): Canonical[][] {
  const separators = separatorsOf(dictionary);
  const rows = placesOf(signature, comparisons).map((place) => {
    const made = place.value.t === "str" ? longTexts(place.value.v, separators) : longLists(place.value.t === "list" ? place.value.v : [], place.type.t === "list" ? place.type.of : place.type);
    return made.map((value) => (): Canonical[] => placed(place, value));
  });
  const turns = Array.from({ length: Math.max(0, ...rows.map((r) => r.length)) }, (_, n) => rows.flatMap((r) => r.slice(n, n + 1))).flat();
  return turns.slice(0, MOST.calls).map((make) => make());
}

export interface LongInputs {
  /** Calls that the original answered quickly, and those that it did not. */
  compared: number;
  slow: number;
  divergences: Divergence[];
}

export interface LongInputsOptions {
  signature: UnitSignature;
  source: SourceAdapter;
  repoRoot: string;
  target: TargetAdapter;
  portDir: string;
  /** What was compared before, without a difference. */
  comparisons: readonly CaseComparison[];
  dictionary: InputDictionary | undefined;
  env: CaseEnv;
  differ: DifferOptions;
}

const timed = async <T>(run: () => Promise<T>): Promise<[T, number]> => {
  const started = Date.now();
  return [await run(), Date.now() - started];
};

/** Calls the original and then the port with long inputs (see the header). Undefined when there is nothing to make them from. */
export async function compareLongInputs(o: LongInputsOptions): Promise<LongInputs | undefined> {
  const { signature, source, target, env } = o;
  if (source.runCases === undefined || target.runCases === undefined) return undefined;
  const calls = longCalls(signature, o.comparisons, o.dictionary);
  if (calls.length === 0) return undefined;
  const asCase = (args: Canonical[]): Case => ({ origin: "generated", args });
  // A short call first, so that the start of the program is not counted as the time of a long one.
  const together = (first: Canonical[], rest: readonly Canonical[][]): Case[] => [first, ...rest].map(asCase);
  const short = [...o.comparisons].sort((a, b) => telling(a) - telling(b))[0]!.case;
  const seen = (await source.runCases(o.repoRoot, signature, together(short, calls), { ...env, limits: ORIGINAL })).slice(1);
  const quick = calls.flatMap((args, i) => (answered(seen[i]) ? [{ args, source: seen[i] as Observation }] : []));
  const result: LongInputs = { compared: quick.length, slow: seen.filter((x) => x === undefined).length, divergences: [] };
  if (quick.length === 0) return result;
  const got = (await target.runCases(o.portDir, signature, together(short, quick.map((q) => q.args)), { ...env, limits: PORT })).slice(1);

  let authored = o.differ.authored;
  const differs = (args: Canonical[], want: Observation, have: ObservationView): Divergence | undefined => {
    // A value that a type of the port cannot be made of says nothing about its size.
    if (have.kind === "missing" && !have.reason.startsWith("child exited")) return undefined;
    const ended = have.kind === "missing" || (have.kind === "throw" && (have.error.kind === TIMEOUT_KIND || isRuntimeLimit(have.error)));
    if (!ended && want.kind === "throw" && want.error.own !== true && !(authored ??= authoredMessages(resolve(o.repoRoot), signature.unit.file))(want.error.message)) return undefined;
    if (!ended && pastEnd(want, o.differ)) return undefined;
    return compareCase({ case: args, origin: "generated", zone: env.zone, locale: env.locale, source: want, target: have }, o.differ);
  };
  const end = Date.now() + REPEATS_MS;
  for (const [i, { args, source: want }] of quick.entries()) {
    const have = got[i];
    if (have !== undefined && differs(args, want, have) === undefined) continue;
    if (Date.now() > end || result.divergences.length >= MOST.found) break;
    const [again, sourceMs] = await timed(() => source.runCase(o.repoRoot, signature, asCase(args), env));
    if (!answered(again)) continue;
    const limitMs = Math.max(PATIENCE.leastMs, sourceMs * PATIENCE.times);
    const alone = await target.runCase(o.portDir, signature, asCase(args), { ...env, limits: { answerMs: limitMs, lostMs: 0 } });
    const found = differs(args, again, alone);
    if (found === undefined) continue;
    result.divergences.push({ ...found, detail: { ...found.detail, long: { sourceMs, limitMs } } });
    if (alone.kind === "throw" && alone.error.kind === TIMEOUT_KIND) break;
  }
  return result;
}

/** Whether an answer of the original is one, and not the end of its time, its stack or its memory. */
const answered = (o: ObservationView | undefined): o is Observation => o !== undefined && o.kind !== "missing" && !(o.kind === "throw" && (o.error.kind === TIMEOUT_KIND || isRuntimeLimit(o.error)));

/** Whether an answer holds a whole number that the port has no place for. */
function pastEnd(o: Observation, { policy }: DifferOptions): boolean {
  const bounds = policy.intBounds;
  const holds = (v: Canonical): boolean =>
    v.t === "int" ? BigInt(v.v) < bounds!.min || BigInt(v.v) > bounds!.max : v.t === "list" || v.t === "set" ? v.v.some(holds) : v.t === "map" && v.v.some(([k, x]) => holds(k) || holds(x));
  return bounds !== undefined && [...(o.kind === "return" ? [o.value] : []), ...o.mutated.map((m) => m.value)].some(holds);
}
