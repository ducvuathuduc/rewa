// Fuzzer: Generated_Inputs from a Unit_Signature and a seed (task 9.1;
// Requirements 7.1, 7.2-7.6, 7.8, 7.9, 7.10; design "Fuzzer").
//
// Case order for one Unit (all Cases carry the run seed):
//   1. Edge Cases: for each parameter in order whose type has an Edge_Set, one
//      Case per Edge_Set value in Edge_Set order; the other parameters are
//      random values from that Case's stream. A list parameter gets one short
//      and one long list with repeated elements: an unstable sort only shows on
//      a list of more than 12 (Go) or 20 (Rust) elements.
//   2. Tuple Cases: when the signature has two or more parameters declared
//      `int`, the four tuples of Requirement 7.2 on the first two of them.
//   3. Related Cases, for code that compares two values or looks for one among
//      others: two parameters or two properties with the same value, an edge
//      value inside a list, and a known text with two of its parts swapped or
//      made equal (`1-5` gives `1-1`, `5-5` and `5-1`).
//   4. N random Cases, N = the case budget (default 200, 0 to 100,000). With a
//      dictionary, every other one of them takes its strings from it, as they
//      are or with a small edit: random code points alone rarely pass a parser,
//      and a Unit that throws on every Case shows nothing about its results.
//   5. A text with every ASCII sign in it, alone and once with each option: a
//      list of characters joined with a comma, or a sign that was not escaped,
//      shows only there. Counted as Related Cases.
//   6. With a second seed, a quarter as many random Cases again from it. The
//      engine takes that seed from the text of the port, so a changed port also
//      meets inputs that no earlier run showed.
//   7. With a dictionary, Cases made of what the program itself says, put where
//      its parameters meet, and once more N random ones from the same stock
//      (source-inputs.ts). What an earlier Case showed already is left out.
// For a method, most Cases start with constructor arguments that are known to
// make an object, those in the tests of the original among them.
// Case number k (0-based, over the whole list) draws from its own splitmix64
// stream, `new Prng(seed).derive(k)`, so a Case depends only on (seed,
// signature, k) and the list is identical on every machine (Requirement 7.9).
//
// Random integers are drawn inside the Type_Map's target integer range (and
// inside int64), so random Cases are representable; Edge_Set values are not
// adjusted. A Case holding a value the Type_Map cannot carry (a type mapped to
// "unsupported", or an integer outside the target range) is "unrepresentable":
// it is kept out of `cases()` (so neither the Recorder nor the Replayer runs
// it, and it never reaches the Target_Adapter), listed in the plan with the
// value and target type, and turned into an "unrepresentable" Divergence by
// `unrepresentableDivergences` (Requirement 7.8).
//
// Language-neutral by rule (Requirement 2.2): nothing here names a language.

import { type InputDictionary, type SourceAdapter, UNSUPPORTED, type TypeMapRow } from "../adapters/types.js";
import {
  type Canonical,
  bool,
  bytes,
  canonicalEquals,
  compareArgsSize,
  datetime,
  decimal,
  float,
  int,
  list,
  apart,
  entriesOf,
  nul,
  object,
  set,
  str,
  undef,
} from "./canonical.js";
import { INT_TUPLES, edgeValues, tupleParams } from "./edge-set.js";
import { intBoundsFromTypeMap } from "./numeric-policy.js";
import { allowed } from "./patterns.js";
import { ConfigError, type ConfigIssue, SEED_MAX, isValidSeed, showValue } from "./pinned-env.js";
import { Prng } from "./prng.js";
import type { CaseSource } from "./recorder.js";
import { CASE_BUDGET_MAX, CASE_BUDGET_MIN, DEFAULT_CASE_BUDGET } from "./run-config.js";
import { around, sourceInputs } from "./source-inputs.js";
import { encodeCanonical } from "./trace-codec.js";
import type { Case, CanonicalType, Divergence, FuzzSummary, UnitSignature, UnrepresentableInput } from "./types.js";

export interface FuzzerOptions {
  /** 0 to 4,294,967,295 (Requirement 7.10). */
  seed: number;
  /** Random Cases, 0 to 100,000; default 200 (Requirement 7.6). */
  caseBudget?: number;
  /** The Adapter_Pair's Type_Map; without one every value counts as representable. */
  typeMap?: readonly TypeMapRow[];
  /** Known text from the source side (`SourceAdapter.harvestDictionary`). */
  dictionary?: InputDictionary;
  /** Seed of the extra random Cases (see the header); none without it. */
  secondSeed?: number;
  /** Arguments the constructor of a method's object accepts, simplest first. */
  constructors?: readonly (readonly Canonical[])[];
  /** Why the original or the port has no value for a part of an input (`adapters/limits.ts`); such a Case is left out. */
  cannotHold?: (value: Canonical) => string | undefined;
  /** `AdapterPair.endlessInts`: random whole numbers stay so small that a list of them has a sum of 64 bits. */
  endlessInts?: true;
}

export type PlannedKind = "edge" | "tuple" | "related" | "random" | "source";

export interface PlannedCase {
  /** 0-based position in the full plan; also the key of the Case's PRNG stream. */
  index: number;
  kind: PlannedKind;
  /** Parameter position the value under test was put in ("edge" and most "related" Cases). */
  param?: number;
  case: Case;
  /** Set when the Case is not sent (Requirement 7.8). */
  unrepresentable?: UnrepresentableInput;
}

export interface FuzzPlan {
  summary: FuzzSummary;
  /** Every planned Case, in order. */
  planned: PlannedCase[];
  /** The Cases to record and replay: `planned` without the unrepresentable ones, in order. */
  cases: Case[];
  /** The unrepresentable Cases, in order. */
  unrepresentable: PlannedCase[];
  /** How many Cases one of the two languages has no value for, by reason; they are not planned. */
  leftOut?: ReadonlyMap<string, number>;
}

// ---------------------------------------------------------------------------
// Options (Requirement 7.10)

const neverSecret = (): boolean => false;

/** Issues with the seed and case budget, in the run configuration's wording; empty when valid. */
export function validateFuzzOptions(opts: { seed: unknown; caseBudget?: unknown }): ConfigIssue[] {
  const issues: ConfigIssue[] = [];
  const budget = opts.caseBudget ?? DEFAULT_CASE_BUDGET;
  if (typeof budget !== "number" || !Number.isInteger(budget) || budget < CASE_BUDGET_MIN || budget > CASE_BUDGET_MAX) {
    issues.push({
      field: "caseBudget",
      rule: `must be an integer from ${CASE_BUDGET_MIN} to ${CASE_BUDGET_MAX.toLocaleString("en-US")}`,
      ...showValue(budget, neverSecret),
    });
  }
  if (!isValidSeed(opts.seed)) {
    issues.push({ field: "fuzzSeed", rule: `must be an integer from 0 to ${SEED_MAX}`, ...showValue(opts.seed, neverSecret) });
  }
  return issues;
}

// ---------------------------------------------------------------------------
// Representability (Requirement 7.8)

const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
/** Too many digits for a float, and 255 of them still have a sum of 64 bits. */
const SUMMABLE = 1n << 55n;

function rowsByTag(typeMap: readonly TypeMapRow[] | undefined): Map<string, TypeMapRow> | undefined {
  return typeMap === undefined ? undefined : new Map(typeMap.map((r) => [r.canonical, r]));
}

function valueText(c: Canonical): string {
  const text = encodeCanonical(c);
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

function findUnrepresentable(
  c: Canonical,
  rows: Map<string, TypeMapRow>,
  path: string,
): Omit<UnrepresentableInput, "position" | "name"> | undefined {
  const row = rows.get(c.t);
  if (row === undefined || row.target === UNSUPPORTED) {
    return {
      path,
      canonicalType: c.t,
      valueText: valueText(c),
      targetType: UNSUPPORTED,
      rule: row === undefined ? `the Type_Map has no row for ${c.t}` : `the Type_Map maps ${c.t} to ${UNSUPPORTED}`,
    };
  }
  switch (c.t) {
    case "int": {
      const range = row.targetIntRange;
      if (range === undefined || range === "unbounded") return undefined;
      const v = BigInt(c.v);
      if (v < BigInt(range.min) || v > BigInt(range.max)) {
        return {
          path,
          canonicalType: "int",
          valueText: valueText(c),
          targetType: row.target,
          rule: `outside the ${row.target} range ${range.min} to ${range.max}`,
        };
      }
      return undefined;
    }
    case "list":
    case "set":
      for (let i = 0; i < c.v.length; i++) {
        const r = findUnrepresentable(c.v[i], rows, `${path}[${i}]`);
        if (r !== undefined) return r;
      }
      return undefined;
    case "map":
      for (let i = 0; i < c.v.length; i++) {
        const r = findUnrepresentable(c.v[i][0], rows, `${path}{${i}}.key`) ?? findUnrepresentable(c.v[i][1], rows, `${path}{${i}}.value`);
        if (r !== undefined) return r;
      }
      return undefined;
    default:
      return undefined;
  }
}

/** The first argument value the Type_Map cannot carry to the target, or undefined. */
export function unrepresentableInput(
  args: readonly Canonical[],
  signature: UnitSignature,
  typeMap: readonly TypeMapRow[] | undefined,
): UnrepresentableInput | undefined {
  const rows = rowsByTag(typeMap);
  if (rows === undefined) return undefined;
  for (let i = 0; i < args.length; i++) {
    const r = findUnrepresentable(args[i], rows, `args[${i}]`);
    if (r !== undefined) return { position: i, name: signature.params[i]?.name ?? `arg${i}`, ...r };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Random values

const MAX_COLLECTION = 4;
/** How many members a list, set or map may have at this depth: few further down, so that a tree has branches and stays small. */
const mostAt = (depth: number): number => (depth < 3 ? MAX_COLLECTION : depth < 6 ? 2 : 0);
/** Lengths of the two lists every list parameter gets. */
const EDGE_LISTS = [3, 24];
/** Words, names and separators: random text built from them looks like what programs split, join and rename. */
const WORDS = ["a", "to", "foo", "Bar", "BAZ", "x1", "\u00e9t\u00e9", "42", "3.14", "id", "HTTPServer", "some", "User"];
const SEPARATORS = [" ", "-", "_", ".", "/", ",", ", ", "  ", "\t", "\n", ":", ""];
const MAX_STRING = 12;
const MAX_BYTES = 12;
/** Edge values tried in one property of an object parameter. */
const FIELD_EDGES = 6;
/** Longest text and longest list made from the numbers of the program, and known texts tried on two lines. */
const LONGEST = { str: 5_000, list: 200 };
const LINES = 6;
/** Edge values tried inside a list; pairs of parameters or properties made equal; texts with changed parts. */
const LISTED_EDGES = 5;
const EQUAL_PAIRS = 6;
const PART_EDITS = 24;
/** Letters of both cases and digits around every ASCII sign: what a port splits, keeps, joins or escapes differently shows in one text. */
export const SIGNS = "aB1 c,D;e:F.g/H\\i-J_k|l&m=n+o*p?q!r(s)t[u]v{w}x<y>z\"A'B`C~D^E%F$G#H@I";
/** Cases per text with all signs: alone, and with one option each. */
const SIGN_CASES = 32;

/** The numbers a program is written with as values of a type: its limits, one below and one above. */
function limits(type: CanonicalType, numbers: readonly string[], max?: number): Canonical[] {
  if (type.t === "union") return type.of.flatMap((m) => limits(m, numbers, max));
  if (allowed(type) !== undefined) return [];
  if (type.t === "float") return around(numbers, max).map((n) => float(type.single ? Math.fround(n) : n));
  if (type.t === "int") return around(numbers.filter((s) => !s.includes(".")), max).filter((n) => Number.isSafeInteger(n) && (type.range === undefined || BigInt(n) >= BigInt(type.range.min) && BigInt(n) <= BigInt(type.range.max))).map((n) => int(BigInt(n)));
  if (type.t === "str") {
    const lengths = numbers.filter((s) => !s.includes(".") && Number(s) > 2 && Number(s) < LONGEST.str);
    // As long in characters, and longer in bytes or in UTF-16 units.
    const wide = lengths.slice(0, 8).flatMap((s) => ["\u00e9", "\u{1F600}"].map((c) => c.repeat(Number(s))));
    return [...around(lengths, max).map((n) => "a".repeat(n)), ...wide].map((s) => str(s));
  }
  return [];
}

/** Known text at the end of a line and on a second one, and with digits of another script: `^`, `$` and `\d` mean different things. */
const variants = (words: readonly string[]): string[] => words.filter((w) => w !== "" && w.length <= 64 && !w.includes("\n")).slice(0, LINES).flatMap((w) => [`${w}\n`, `x\n${w}`, w.replace(/\d/g, (d) => String.fromCharCode(0x660 + Number(d)))]);

/** Code point ranges for random strings, with weights; no surrogates. */
const CODE_POINT_POOLS: readonly { lo: number; hi: number; weight: number }[] = [
  { lo: 0x20, hi: 0x7e, weight: 6 }, // ASCII printable
  { lo: 0xc0, hi: 0x24f, weight: 1 }, // Latin-1 and Latin Extended
  { lo: 0x1ea0, hi: 0x1ef9, weight: 1 }, // Latin Extended Additional (precomposed Vietnamese)
  { lo: 0x300, hi: 0x36f, weight: 1 }, // combining marks
  { lo: 0x5d0, hi: 0x5ea, weight: 1 }, // Hebrew letters
  { lo: 0x4e00, hi: 0x9fff, weight: 1 }, // CJK
  { lo: 0x1f300, hi: 0x1faff, weight: 1 }, // emoji and symbols
];
const POOL_WEIGHT = CODE_POINT_POOLS.reduce((s, p) => s + p.weight, 0);

const ZONES: readonly string[] = ["UTC", "America/New_York", "Europe/Berlin", "Asia/Ho_Chi_Minh", "Asia/Tokyo"];
/** 1900-01-01T00:00:00Z and 2100-01-01T00:00:00Z. */
const DATETIME_MIN = -2208988800000n;
const DATETIME_MAX = 4102444800000n;

interface IntRangeBig {
  lo: bigint;
  hi: bigint;
}

function clampRange(lo: bigint, hi: bigint, outer: IntRangeBig): IntRangeBig {
  const l = lo > outer.lo ? lo : outer.lo;
  const h = hi < outer.hi ? hi : outer.hi;
  return l <= h ? { lo: l, hi: h } : outer;
}

class Generator {
  private readonly ints: IntRangeBig;

  constructor(typeMap: readonly TypeMapRow[] | undefined, endlessInts?: true) {
    const b = typeMap === undefined ? undefined : intBoundsFromTypeMap(typeMap);
    const widest = endlessInts === undefined ? { lo: INT64_MIN, hi: INT64_MAX } : { lo: -SUMMABLE, hi: SUMMABLE };
    this.ints = b === undefined ? widest : clampRange(b.min, b.max, widest);
  }

  /** Values the calls of one object share, by type: a key that no earlier call used shows nothing. */
  pool: Map<string, Canonical[]> | undefined;

  value(type: CanonicalType, rng: Prng, depth = 1, words?: readonly string[]): Canonical {
    if (this.pool === undefined || !COMPARED.has(type.t) || type.t === "list") return this.fresh(type, rng, depth, words);
    const key = JSON.stringify(type);
    const known = this.pool.get(key) ?? [];
    if (known.length > 0 && rng.chance(3, 4)) return rng.pick(known);
    const made = this.fresh(type, rng, depth, words);
    this.pool.set(key, [...known, made]);
    return made;
  }

  /** `words`: strings come from this list, as they are or edited. */
  private fresh(type: CanonicalType, rng: Prng, depth: number, words?: readonly string[]): Canonical {
    switch (type.t) {
      case "null":
        return nul;
      case "undefined":
        return undef;
      case "bool":
        return bool(type.values === undefined ? rng.nextBool() : type.values[0] === "true");
      case "int":
        if (type.values !== undefined) return int(rng.pick(type.values));
        return int(this.int(rng, type.range === undefined ? this.ints : clampRange(BigInt(type.range.min), BigInt(type.range.max), this.ints)));
      case "float":
        if (type.values !== undefined) return { t: "float", v: rng.pick(type.values) };
        return float(type.single ? Math.fround(this.float(rng)) : this.float(rng));
      case "decimal":
        return decimal(this.decimal(rng));
      case "str":
        if (allowed(type) !== undefined) return str(rng.pick(allowed(type)!));
        return str(words === undefined ? this.string(rng) : this.known(rng, words));
      case "bytes": {
        const n = rng.intIn(0, MAX_BYTES);
        const b = new Uint8Array(n);
        for (let i = 0; i < n; i++) b[i] = rng.intIn(0, 255);
        return bytes(b);
      }
      case "datetime": {
        const ms = rng.bigIntIn(DATETIME_MIN, DATETIME_MAX);
        return rng.nextBool() ? datetime(ms) : datetime(ms, rng.pick(ZONES));
      }
      case "list": {
        if (type.items !== undefined) return list(type.items.map((t) => this.value(t, rng, depth + 1, words)));
        const long = depth === 1 && rng.chance(1, 12);
        return this.listOf(type.of, long ? rng.intIn(MAX_COLLECTION, 30) : mostAt(depth) === 0 ? 0 : rng.intIn(0, mostAt(depth)), rng, depth, words);
      }
      case "set": {
        const n = mostAt(depth) === 0 ? 0 : rng.intIn(0, mostAt(depth));
        const out: Canonical[] = [];
        for (let i = 0; i < n; i++) {
          const v = this.value(type.of, rng, depth + 1, words);
          out.push(v);
        }
        return set(apart(out.map((v) => [v, v])).map(([v]) => v));
      }
      case "map": {
        if (type.fields !== undefined) {
          const present = type.fields.filter((f) => f.optional !== true || rng.chance(2, 3));
          return object(present.map((f) => [f.name, this.value(f.type, rng, depth + 1, words)]));
        }
        const n = mostAt(depth) === 0 ? 0 : rng.intIn(0, mostAt(depth));
        const out: [Canonical, Canonical][] = [];
        for (let i = 0; i < n; i++) {
          const k = this.value(type.key, rng, depth + 1, words);
          const v = this.value(type.value, rng, depth + 1, words);
          out.push([k, v]);
        }
        return entriesOf(apart(out), type);
      }
      case "union":
        if (type.of.length === 0) throw new TypeError("union type with no members");
        return this.value(rng.pick(type.of), rng, depth, words);
    }
  }

  /** `n` elements, some of them seen before in the same list: equal, or equal in all but one property. */
  listOf(of: CanonicalType, n: number, rng: Prng, depth = 1, words?: readonly string[]): Canonical {
    const out: Canonical[] = [];
    for (let i = 0; i < n; i++) {
      const next = this.value(of, rng, depth + 1, words);
      if (i === 0 || !rng.chance(1, 4)) {
        out.push(next);
        continue;
      }
      const old = rng.pick(out);
      const at = old.t === "map" && next.t === "map" && old.object === true && old.v.length > 1 ? rng.intIn(0, old.v.length) : 0;
      const change = next.t === "map" ? next.v[at] : undefined;
      const changed: Canonical = old.t === "map" && change !== undefined ? { ...old, v: old.v.map((e) => (canonicalEquals(e[0], change[0]) ? change : e)) } : old;
      // The tag of a circle with the sides of a rectangle is neither of them.
      out.push(of.t === "union" && !of.of.some((m) => holdsFields(changed, m) && onlyFields(changed, m)) ? old : changed);
    }
    // The first element comes back at the end, so a repeat is never only a neighbour.
    if (n > 2) out[n - 1] = out[0];
    return list(out);
  }

  private int(rng: Prng, within: IntRangeBig): bigint {
    const r = rng.intIn(0, 9);
    if (r < 4) {
      const s = clampRange(-100n, 100n, within);
      return rng.bigIntIn(s.lo, s.hi);
    }
    if (r < 7) {
      const s = clampRange(-2147483648n, 2147483647n, within);
      return rng.bigIntIn(s.lo, s.hi);
    }
    return rng.bigIntIn(within.lo, within.hi);
  }

  private float(rng: Prng): number {
    switch (rng.intIn(0, 3)) {
      case 0:
        return rng.intIn(-100, 100);
      case 1:
        return rng.intIn(-100_000, 100_000) / 100;
      case 2:
        return rng.nextDouble() * 2e6 - 1e6;
      default: {
        const dv = new DataView(new ArrayBuffer(8));
        dv.setBigUint64(0, rng.nextU64());
        const x = dv.getFloat64(0);
        return Number.isFinite(x) ? x : rng.nextDouble();
      }
    }
  }

  private decimal(rng: Prng): string {
    const sign = rng.chance(3, 10) ? "-" : "";
    const intDigits = rng.intIn(1, 6);
    let whole = String(rng.intIn(intDigits === 1 ? 0 : 1, 9));
    for (let i = 1; i < intDigits; i++) whole += String(rng.intIn(0, 9));
    let frac = "";
    if (rng.nextBool()) {
      const n = rng.intIn(1, 4);
      for (let i = 0; i < n; i++) frac += String(rng.intIn(0, 9));
    }
    // Zero has no sign in most decimal types.
    const minus = /[1-9]/.test(whole + frac) ? sign : "";
    return frac === "" ? `${minus}${whole}` : `${minus}${whole}.${frac}`;
  }

  /** A known string: unchanged in two of three draws, else with one edit by code point. */
  private known(rng: Prng, words: readonly string[]): string {
    const word = rng.pick(words);
    if (rng.intIn(0, 2) < 2) return word;
    const chars = Array.from(word);
    const at = rng.intIn(0, chars.length);
    switch (rng.intIn(0, 3)) {
      case 0:
        chars.splice(Math.min(at, Math.max(0, chars.length - 1)), 1);
        break;
      case 1:
        if (at < chars.length) chars.splice(at, 0, chars[at]);
        break;
      case 2: {
        // A character of another known string keeps the edit in the input's own alphabet.
        const other = Array.from(rng.pick(words));
        if (other.length > 0) chars.splice(at, rng.intIn(0, 1), rng.pick(other));
        break;
      }
      default:
        return chars.slice(0, at).join("") + rng.pick(words);
    }
    return chars.join("");
  }

  private string(rng: Prng): string {
    if (rng.chance(1, 3)) {
      const parts: string[] = [];
      for (let i = rng.intIn(1, 4); i > 0; i--) parts.push(rng.pick(WORDS), rng.pick(SEPARATORS));
      return parts.slice(rng.intIn(0, 3) === 0 ? 1 : 0, rng.intIn(0, 3) === 0 ? undefined : -1).join("");
    }
    const n = rng.intIn(0, MAX_STRING);
    let s = "";
    for (let i = 0; i < n; i++) {
      let w = rng.intIn(0, POOL_WEIGHT - 1);
      let pool = CODE_POINT_POOLS[0];
      for (const p of CODE_POINT_POOLS) {
        if (w < p.weight) {
          pool = p;
          break;
        }
        w -= p.weight;
      }
      s += String.fromCodePoint(rng.intIn(pool.lo, pool.hi));
    }
    return s;
  }
}

/** Whether an object has every property that a member of a union asks for, with the values it allows. */
export function holdsFields(value: Canonical, type: CanonicalType): boolean {
  if (value.t !== "map" || type.t !== "map" || type.fields === undefined) return value.t === type.t;
  const own = new Map(value.v.map(([k, v]) => [k.t === "str" ? k.v : "", v]));
  return type.fields.every((f) => {
    const v = own.get(f.name);
    if (v === undefined) return f.optional === true;
    const values = allowed(f.type);
    return values === undefined || !("v" in v) || values.includes(String(v.v));
  });
}

/** Whether an object has no property that a member of a union does not know: a typed port has no place for it. */
const onlyFields = (value: Canonical, type: CanonicalType): boolean => value.t !== "map" || type.t !== "map" || type.fields === undefined || value.v.every(([k]) => k.t === "str" && type.fields!.some((f) => f.name === k.v));

const isObject = (t: CanonicalType): boolean => (t.t === "map" && t.fields !== undefined) || (t.t === "union" && t.of.some(isObject));
const listsObjects = (t: CanonicalType): boolean => (t.t === "list" && isObject(t.of)) || (t.t === "union" && t.of.some(listsObjects));

/** Types whose values code compares with each other. */
const COMPARED: ReadonlySet<CanonicalType["t"]> = new Set(["int", "float", "decimal", "str", "datetime", "list"]);

/** Positions of two members of one comparable type, the first few pairs. */
function alike(types: readonly CanonicalType[]): [number, number][] {
  const texts = types.map((t) => (COMPARED.has(t.t) ? JSON.stringify(t) : undefined));
  return texts.flatMap((a, i) => texts.flatMap((b, j): [number, number][] => (j > i && a !== undefined && a === b ? [[i, j]] : []))).slice(0, EQUAL_PAIRS);
}

/** Some languages call a number and its own text equal, and others put one before the other. */
const isNumberOrText = (t: CanonicalType): boolean => t.t === "union" && t.of.some((m) => m.t === "str" && allowed(m) === undefined) && t.of.some((m) => m.t === "float" || m.t === "int");
const numberIn = (t: CanonicalType, n: string): Canonical | undefined => (t.t === "union" && t.of.some((m) => m.t === "float") ? float(Number(n)) : /^-?\d+$/.test(n) ? int(n) : undefined);

/** Known texts, one per shape, with two neighbouring parts of one kind made equal or swapped, and with a leading zero. Every text gets its turn. */
function partEdits(words: readonly string[]): string[] {
  const shapes = new Map(words.map((w) => [w.replace(/\d+/g, "0").replace(/\p{L}+/gu, "a"), w]));
  const edits = [...shapes.values()].map((word) => {
    const parts = word.split(/(\d+|\p{L}+)/u);
    return parts.flatMap((a, i): string[] => {
      const [between, b] = [parts[i + 1], parts[i + 2]];
      if (i % 2 === 0 || b === undefined || /^\d/.test(a) !== /^\d/.test(b)) return [];
      return [[a, a], [b, b], [b, a], ...(/^\d/.test(a) ? [[`0${a}`, b]] : [])].map(([x, y]) => [...parts.slice(0, i), x, between, y, ...parts.slice(i + 3)].join(""));
    });
  });
  const turns = Array.from({ length: Math.max(0, ...edits.map((e) => e.length)) }, (_, n) => edits.flatMap((e) => e.slice(n, n + 1))).flat();
  return [...new Set(turns)].filter((text) => !words.includes(text)).slice(0, PART_EDITS);
}

/** A parameter, or one property of an object parameter. */
interface Slot {
  param: number;
  type: CanonicalType;
  field?: string;
  shape?: Extract<CanonicalType, { t: "map" }>;
}

const membersOf = (type: CanonicalType): readonly CanonicalType[] => (type.t === "union" ? type.of : [type]);
const isText = (type: CanonicalType): boolean => type.t === "str" && allowed(type) === undefined;
const isTexts = (type: CanonicalType): boolean => type.t === "list" && type.items === undefined && isText(type.of);

const slotsOf = (params: readonly { type: CanonicalType }[]): Slot[] =>
  params.flatMap((p, param) =>
    membersOf(p.type).flatMap((type): Slot[] =>
      type.t === "map" && type.fields !== undefined ? type.fields.flatMap((f) => membersOf(f.type).map((t) => ({ param, type: t, field: f.name, shape: type }))) : [{ param, type }],
    ),
  );

/** Values of an option that change what a function does with the signs of a text. */
function optionsOf(type: CanonicalType): Canonical[] {
  if (type.t === "bool") return (type.values ?? ["true", "false"]).map((v) => bool(v === "true"));
  if (isTexts(type)) return [["-", "_"], ["$", "@"]].map((signs) => list(signs.map((s) => str(s))));
  if (type.t === "str") return (allowed(type)?.slice(0, 6) ?? ["-", ","]).map((s) => str(s));
  return [];
}

// ---------------------------------------------------------------------------
// Plan

/**
 * Every Case the Fuzzer generates for a signature, in order (see the header).
 * Throws `ConfigError` (exit code 1) on an invalid seed or case budget, before
 * any Case exists (Requirement 7.10).
 */
export function planCases(signature: UnitSignature, opts: FuzzerOptions): FuzzPlan {
  const issues = validateFuzzOptions(opts);
  if (issues.length > 0) throw new ConfigError(issues);
  const budget = opts.caseBudget ?? DEFAULT_CASE_BUDGET;
  const root = new Prng(opts.seed);
  const gen = new Generator(opts.typeMap, opts.endlessInts);
  const params = signature.params;
  const planned: PlannedCase[] = [];

  const dict = opts.dictionary;
  const words = params.map((_, i) => {
    const own = dict?.params[i] ?? [];
    const list = own.length > 0 ? own : (dict?.strings ?? []);
    return list.length > 0 ? list : undefined;
  });
  // Items such as events or rows mean something together only when some of their values are the same.
  const listed = params.some((p) => listsObjects(p.type));
  /** The same call on an object that the constructor is known to make: made-up arguments mostly show only its checks. */
  const onObject = (args: Canonical[], rng: Prng): Canonical[] => {
    const good = opts.constructors ?? [];
    if (good.length === 0 || !rng.chance(7, 8)) return args;
    const object = good[Math.min(rng.intIn(0, good.length - 1), rng.intIn(0, good.length - 1), rng.intIn(0, good.length - 1))]!;
    return [...object, ...args.slice(object.length)];
  };
  const base = (index: number, known = false, from = root): Canonical[] => {
    const rng = from.derive(index);
    const at = signature.calls;
    if (at === undefined) {
      gen.pool = listed && rng.chance(1, 2) ? new Map() : undefined;
      const args = params.map((p, i) => gen.value(p.type, rng, 1, known ? words[i] : undefined));
      gen.pool = undefined;
      return args;
    }
    gen.pool = new Map();
    const args = params.map((p, i) => (i === at && p.type.t === "list" ? gen.listOf(p.type.of, rng.chance(1, 8) ? rng.intIn(9, 30) : rng.intIn(0, 8), rng, 1, words[i]) : gen.value(p.type, rng, 1, known ? words[i] : undefined)));
    gen.pool = undefined;
    return onObject(args, rng);
  };
  /** The arguments as a call can pass them: one that is left out in front of a given one gets a value, or the later ones are left out too. */
  const passable = (args: Canonical[], param: number | undefined, rng: Prng): Canonical[] => {
    for (const [i, { leavesOutTo: last, type }] of params.entries()) {
      const later = last === undefined || args[i]?.t !== "undefined" ? [] : [...args.keys()].filter((k) => k > i && k <= last && args[k]!.t !== "undefined");
      if (later.length === 0) continue;
      const given = type.t === "union" ? { ...type, of: type.of.filter((m) => m.t !== "undefined") } : type;
      if (param !== i && (later.includes(param ?? -1) || rng.nextBool())) args[i] = gen.value(given, rng);
      else for (const k of later) args[k] = undef;
    }
    return args;
  };
  const add = (kind: PlannedKind, made: Canonical[], param?: number, seed = opts.seed): void => {
    const index = planned.length;
    const args = params.some((p) => p.leavesOutTo !== undefined) ? passable([...made], param, root.derive(2_000_003 + index)) : made;
    const pc: PlannedCase = { index, kind, ...(param === undefined ? {} : { param }), case: { origin: "generated", seed, args } };
    const u = unrepresentableInput(args, signature, opts.typeMap);
    if (u !== undefined) pc.unrepresentable = u;
    planned.push(pc);
  };

  params.forEach((p, i) => {
    const own = edgeValues(p.type);
    const text = own.some((e) => e.t === "str") && allowed(p.type) === undefined;
    const numbers = dict?.numbers ?? [];
    const more = [...(text ? [...(dict?.edges ?? []), ...(numbers.length > 0 || dict?.edges !== undefined ? variants(words[i] ?? []) : [])].map((s) => str(s)) : []), ...limits(p.type, numbers)]
      .filter((e, k, all) => !own.some((o) => canonicalEquals(o, e)) && all.findIndex((o) => canonicalEquals(o, e)) === k);
    for (const edge of [...own, ...more]) {
      const args = base(planned.length);
      args[i] = edge;
      add("edge", args, i);
    }
    const options = p.type.t === "union" ? p.type.of : [p.type];
    for (const shape of options) {
      if (shape.t === "list" && shape.items === undefined) {
        for (const n of [...EDGE_LISTS, ...around(numbers.filter((s) => !s.includes(".") && Number(s) > 2 && Number(s) < LONGEST.list), 6).filter((n) => !EDGE_LISTS.includes(n))]) {
          const args = base(planned.length);
          args[i] = gen.listOf(shape.of, n, root.derive(planned.length), 1, words[i]);
          add("edge", args, i);
        }
      }
      if (shape.t !== "map" || shape.fields === undefined) continue;
      for (const f of shape.fields) {
        for (const edge of [...edgeValues(f.type).slice(0, FIELD_EDGES), ...limits(f.type, numbers, 12)]) {
          const args = base(planned.length);
          const whole = gen.value(shape, root.derive(planned.length), 1, words[i]);
          const given = new Map(whole.t === "map" ? whole.v.map(([k, v]) => [(k as { v: string }).v, v]) : []).set(f.name, edge);
          // In the order of the declaration: a type of another language has no other one.
          args[i] = object(shape.fields.flatMap(({ name }): [string, Canonical][] => (given.has(name) ? [[name, given.get(name)!]] : [])));
          add("edge", args, i);
        }
      }
    }
  });
  const tp = tupleParams(params);
  let tupleCases = 0;
  if (tp !== undefined) {
    for (const [x, y] of INT_TUPLES) {
      const args = base(planned.length);
      args[tp[0]] = x;
      args[tp[1]] = y;
      add("tuple", args);
      tupleCases++;
    }
  }
  const edgeCases = planned.length;
  const related = (param: number, change: (args: Canonical[], rng: Prng) => void): void => {
    const args = base(planned.length);
    change(args, root.derive(planned.length));
    add("related", args, param);
  };
  for (const [i, j] of alike(params.map((p) => p.type))) related(j, (args) => (args[j] = args[i]));
  const loose = params.flatMap((p, i) => (isNumberOrText(p.type) ? [i] : [])).slice(0, 3);
  for (const a of loose) {
    for (const b of loose) {
      if (a === b) continue;
      for (const n of ["-1", "10", "1.5"]) related(b, (args) => { args[a] = str(n); args[b] = numberIn(params[b]!.type, n) ?? args[a]!; });
    }
  }
  /** Values with two equal parts, for every two parts of one type: of an object, of a tuple, and of either inside a list. */
  const twins = (type: CanonicalType, known: readonly string[] | undefined): ((rng: Prng) => Canonical)[] => {
    if (type.t !== "map" && type.t !== "list") return [];
    if (type.t === "list" && type.items === undefined) {
      return twins(type.of, known).map((make) => (rng) => list([gen.value(type.of, rng, 2, known), make(rng), gen.value(type.of, rng, 2, known)]));
    }
    const parts = type.t === "list" ? type.items! : (type.fields ?? []).map((f) => f.type);
    return alike(parts).map(([a, b]) => (rng) => {
      const same = gen.value(parts[a], rng, 2, known);
      const values = parts.map((t, k) => (k === a || k === b ? same : gen.value(t, rng, 2, known)));
      return type.t === "list" ? list(values) : object(values.map((v, k) => [type.fields![k].name, v]));
    });
  };
  params.forEach((p, i) => {
    for (const shape of p.type.t === "union" ? p.type.of : [p.type]) {
      if (shape.t === "list" && shape.items === undefined) {
        for (const edge of edgeValues(shape.of).slice(0, LISTED_EDGES)) {
          related(i, (args, rng) => {
            const [before, after] = [gen.value(shape.of, rng, 2, words[i]), gen.value(shape.of, rng, 2, words[i])];
            // NaN stays last: with it in the middle, how far a sort gets is up to its algorithm.
            args[i] = list(edge.t === "float" && edge.v === "nan" ? [before, edge] : [before, edge, after]);
          });
        }
      }
      for (const make of twins(shape, words[i])) related(i, (args, rng) => (args[i] = make(rng)));
      if (isText(shape)) {
        for (const text of partEdits(words[i] ?? [])) related(i, (args) => (args[i] = str(text)));
      }
    }
  });
  let relatedCases = planned.length - edgeCases;
  for (let n = 0; n < budget; n++) add("random", base(planned.length, n % 2 === 1));

  // After the random Cases, so those stay what they were.
  const before = planned.length;
  const slots = slotsOf(params);
  for (const text of slots.filter((s) => isText(s.type) || isTexts(s.type))) {
    const together = (s: Slot): boolean => s.param !== text.param || (s.shape !== undefined && s.shape === text.shape && s.field !== text.field);
    const options = slots.filter(together).flatMap((slot) => optionsOf(slot.type).map((value) => ({ slot, value })));
    const signs = { slot: text, value: isText(text.type) ? str(SIGNS) : list([str(SIGNS), str("-")]) };
    for (const option of [undefined, ...options].slice(0, SIGN_CASES)) {
      related(text.param, (args, rng) => {
        const placed = option === undefined ? [signs] : [signs, option];
        for (const { slot, value } of placed) {
          // Of an object, only what was placed and what it cannot do without: another option may hide this one.
          args[slot.param] = slot.shape === undefined ? value : object((slot.shape.fields ?? []).flatMap((f): [string, Canonical][] => {
            const own = placed.find((x) => x.slot.param === slot.param && x.slot.field === f.name);
            return own !== undefined ? [[f.name, own.value]] : f.optional === true ? [] : [[f.name, gen.value(f.type, rng, 2, words[slot.param])]];
          }));
        }
      });
    }
  }
  relatedCases += planned.length - before;
  const extra = opts.secondSeed === undefined ? 0 : Math.ceil(budget / 4);
  for (let n = 0; n < extra; n++) add("random", base(n, n % 2 === 1, new Prng(opts.secondSeed!)), undefined, opts.secondSeed);
  let sourceCases = 0;
  if (dict !== undefined) {
    const seen = new Set(planned.map((p) => JSON.stringify(p.case.args)));
    const first = planned.length;
    for (const row of sourceInputs(params, dict, budget, root, (n) => root.derive(first + n), (type, rng) => gen.value(type, rng, 2))) {
      const args = (row.param ?? params.length) < (signature.calls ?? 0) ? row.args : onObject(row.args, root.derive(3_000_017 + planned.length));
      const text = JSON.stringify(args);
      if (seen.has(text)) continue;
      seen.add(text);
      add("source", args, row.param);
      sourceCases++;
    }
  }

  const leftOut = new Map<string, number>();
  if (opts.cannotHold !== undefined) {
    const kept = planned.filter((p) => {
      const why = p.case.args.map(opts.cannotHold!).find((r) => r !== undefined);
      if (why !== undefined) leftOut.set(why, (leftOut.get(why) ?? 0) + 1);
      return why === undefined;
    });
    planned.splice(0, planned.length, ...kept);
  }
  const unrepresentable = planned.filter((p) => p.unrepresentable !== undefined);
  return {
    ...(leftOut.size > 0 ? { leftOut } : {}),
    summary: { seed: opts.seed, edgeCases, tupleCases, ...(relatedCases > 0 ? { relatedCases } : {}), randomCases: budget + extra, ...(sourceCases > 0 ? { sourceCases } : {}), unrepresentable: unrepresentable.length },
    planned,
    cases: planned.filter((p) => p.unrepresentable === undefined).map((p) => p.case),
    unrepresentable,
  };
}

/**
 * The Fuzzer as the Recorder's CaseSource. The seed and case budget are
 * checked when it is built, so an invalid value stops the run before any
 * adapter runs a Case (Requirement 7.10).
 */
export class Fuzzer implements CaseSource {
  readonly opts: Readonly<Required<Pick<FuzzerOptions, "seed" | "caseBudget">>> & Pick<FuzzerOptions, "typeMap">;

  constructor(opts: FuzzerOptions) {
    const issues = validateFuzzOptions(opts);
    if (issues.length > 0) throw new ConfigError(issues);
    this.opts = { seed: opts.seed, caseBudget: opts.caseBudget ?? DEFAULT_CASE_BUDGET, typeMap: opts.typeMap };
  }

  plan(signature: UnitSignature): FuzzPlan {
    return planCases(signature, this.opts);
  }

  /** The representable Cases, in plan order. */
  cases(signature: UnitSignature): Case[] {
    return this.plan(signature).cases;
  }
}

const PROBE_ENV = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };

/** Objects of the tests that are tried, and inputs for each parameter made from the words in them. */
const TEST_OBJECTS = 40;
const FROM_WORDS = 16;

/**
 * Arguments of the constructor that make an object: those in the tests of the original, the same with one of them
 * changed, and without any tests edge values. Most random ones only show the first check of the constructor.
 */
async function workingConstructors(source: PlanSource, repoRoot: string, signature: UnitSignature, { seed, endlessInts }: Pick<FuzzerOptions, "seed" | "endlessInts">): Promise<Canonical[][] | undefined> {
  const at = signature.calls;
  if (at === undefined || at === 0 || source.runCases === undefined) return undefined;
  const gen = new Generator(undefined, endlessInts);
  const rng = new Prng(seed);
  // The object alone, without a method: whatever a test calls on it.
  const alone: UnitSignature = { ...signature, unit: { ...signature.unit, symbol: signature.unit.symbol.replace(/[^.]*$/, "") }, params: signature.params.slice(0, at + 1) };
  const inTests = [...new Map((await source.harvestRealInputs(repoRoot, alone)).cases.map(({ args }) => [JSON.stringify(args.slice(0, at)), args.slice(0, at)])).values()].slice(0, TEST_OBJECTS);
  const words = (await source.harvestDictionary?.(repoRoot, alone))?.params ?? [];
  const takes = signature.params.slice(0, at);
  const changed = takes.flatMap((p, i) => {
    const values = [...edgeValues(p.type), ...Array.from({ length: 8 }, () => gen.value(p.type, rng)), ...((words[i]?.length ?? 0) === 0 ? [] : Array.from({ length: FROM_WORDS }, () => gen.value(p.type, rng, 1, words[i])))];
    return values.map((v) => {
      const others = inTests.length > 0 ? rng.pick(inTests) : takes.map((q) => edgeValues(q.type)[rng.intIn(0, 5)] ?? gen.value(q.type, rng));
      return others.map((other, k) => (k === i ? v : other));
    });
  });
  const own = signature.params.slice(at + 1).map((p) => gen.value(p.type, rng));
  const tries = [...inTests, ...changed].map((args) => [...args, list([]), ...own]);
  const seen = await source.runCases(repoRoot, signature, tries.map((args) => ({ origin: "generated" as const, args })), PROBE_ENV);
  // The list of calls holds what the object shows only when there is an object.
  const made = tries.filter((_, i) => { const o = seen[i]; return o !== undefined && o.kind !== "missing" && o.mutated.some((m) => m.position === at && m.value.t === "list" && m.value.v.length === 1); });
  return made.map((args) => args.slice(0, at)).sort(compareArgsSize);
}

type PlanSource = Pick<SourceAdapter, "harvestRealInputs" | "harvestDictionary" | "runCases">;

/** The plan for a Unit with the text its source side knows; every recording path uses this one. */
export async function planForSource(
  source: PlanSource,
  repoRoot: string,
  signature: UnitSignature,
  opts: Omit<FuzzerOptions, "dictionary">,
): Promise<FuzzPlan> {
  const fuzzer = new Fuzzer(opts);
  const dictionary = await source.harvestDictionary?.(repoRoot, signature);
  const constructors = await workingConstructors(source, repoRoot, signature, opts);
  return planCases(signature, { ...fuzzer.opts, dictionary, constructors, secondSeed: opts.secondSeed, cannotHold: opts.cannotHold, endlessInts: opts.endlessInts });
}

/**
 * One "unrepresentable" Divergence per unrepresentable Case and (zone, locale)
 * combination, in plan order, zone-major (Requirement 7.8). Neither side ran
 * the Case; both Observation views are `missing` with the reason, and
 * `detail.unrepresentable` names the value and the target type.
 */
export function unrepresentableDivergences(plan: FuzzPlan, combos: readonly { zone: string; locale: string }[]): Divergence[] {
  const out: Divergence[] = [];
  for (const pc of plan.unrepresentable) {
    const u = pc.unrepresentable!;
    const reason = `not sent: ${u.path} (${u.name}) = ${u.valueText} cannot be represented as target type ${u.targetType}: ${u.rule}`;
    for (const c of combos) {
      out.push({
        case: pc.case.args,
        origin: "generated",
        zone: c.zone,
        locale: c.locale,
        kind: "unrepresentable",
        fields: ["input"],
        source: { kind: "missing", reason },
        target: { kind: "missing", reason },
        detail: { unrepresentable: u },
      });
    }
  }
  return out;
}
