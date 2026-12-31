// Inputs made of what a program itself says: the texts it looks for, the limits
// it compares with, the patterns it reads by and the signs it splits at, put
// where its parameters meet. Random values seldom get past the first `if` of
// real code, and a port that is wrong behind it would look right.
//
// For one signature, in this order:
//   1. Texts and numbers: each known one once at every place that takes it.
//   2. Combinations: every limit and text of the function itself with every
//      other one while they are few, and rows in which any two parameters or
//      properties meet with any two of their known values. A fault that needs a
//      combination mostly needs one of two values: the limit of 50 seats, but
//      only for "team".
//   3. Meetings: the value of one parameter inside another one. The name that is
//      in the list: first with everything beside it empty or zero, last, twice,
//      and in a sorted list; the index that is the length.
//   4. Orders: one list for every text and number that can be sorted by. Its
//      values come in another order by UTF-16 unit, by byte, by letter, as text
//      and as number, so a port that sorts its own way always shows.
//   5. Days: where a program reads dates, those at which date code goes wrong,
//      also with a number of days or months to add.
//   6. Widths: words outside ASCII with a number that is exactly as long as
//      some of them, counted in characters and in UTF-16 units.
//   7. Random rows from the same stock, a third of them with a meeting.
// Before all of them: each text that decides about the others, with the texts that come with it.
//
// Language-neutral by rule (Requirement 2.2): nothing here names a language.

import type { InputDictionary } from "../adapters/types.js";
import { type Canonical, apart, bool, bytes, canonicalEquals, datetime, decimal, entriesOf, float, int, list, nul, object, parseFloatText, set, str, undef } from "./canonical.js";
import { allowed, matching } from "./patterns.js";
import type { Prng } from "./prng.js";
import type { CanonicalType, ParamSignature } from "./types.js";

export interface SourceCase {
  /** The parameter the value under test was put in, when it is one. */
  param?: number;
  args: Canonical[];
}

/** Rows each part may have, so that a function with many parameters stays fast. */
const MOST = { texts: 110, textsInside: 24, numbers: 48, all: 160, pairs: 120, meetings: 12, equals: 6, lengths: 6, orders: 12, days: 160, widths: 3 };
const MAX_DEPTH = 5;
const NUMBERS = 40;

/** Both sides of every number and the number itself, one step of its last digit apart. */
export function around(numbers: readonly string[], max = NUMBERS): number[] {
  return [...new Set(numbers.slice(0, max).flatMap((s) => {
    const digits = s.split(".")[1]?.length ?? 0;
    const step = 10 ** -digits;
    return [Number(s) - step, Number(s), Number(s) + step].map((n) => Number(n.toFixed(digits)));
  }))];
}

const LIMIT_NUMBER = String.raw`(-?\d+(?:\.\d+)?)`;
const LIMIT_WORDS = String.raw`(?:\s+[A-Za-z]+){0,2}\s*[:=]?\s*`;
/** Ways documentation states a limit: "between 1 and 50", "at most 100", "max 100", "must be <= 100", "range 1..10", "1 to 50". */
const LIMIT_PATTERNS: readonly RegExp[] = [
  new RegExp(String.raw`\bbetween\s+${LIMIT_NUMBER}\s+and\s+${LIMIT_NUMBER}\b`, "gi"),
  new RegExp(String.raw`\bfrom\s+${LIMIT_NUMBER}\s+(?:to|through)\s+${LIMIT_NUMBER}\b`, "gi"),
  new RegExp(String.raw`\brange(?:\s+(?:of|is|from))?\s+${LIMIT_NUMBER}\s*(?:\.\.|to|through|[-–—])\s*${LIMIT_NUMBER}\b`, "gi"),
  new RegExp(String.raw`(?<![\w.-])${LIMIT_NUMBER}\s*(?:\.\.|to|through)\s*${LIMIT_NUMBER}\b`, "gi"),
  new RegExp(String.raw`\b(?:at\s+most|up\s+to|no\s+(?:more|larger|bigger|greater|higher)\s+than|not\s+more\s+than|(?:cannot|can't|must\s+not|should\s+not|does\s+not|may\s+not)\s+(?:exceed|be\s+(?:more|larger|bigger|greater|higher)\s+than)|max(?:imum)?)${LIMIT_WORDS}${LIMIT_NUMBER}\b`, "gi"),
  new RegExp(String.raw`\b(?:at\s+least|no\s+(?:less|fewer|smaller|lower)\s+than|not\s+less\s+than|(?:must\s+not|should\s+not|cannot|can't)\s+be\s+(?:less|fewer|smaller|lower)\s+than|min(?:imum)?)${LIMIT_WORDS}${LIMIT_NUMBER}\b`, "gi"),
  new RegExp(String.raw`\b(?:must|should|may|can)\s+(?:not\s+)?be\s*(<=|>=|≤|≥|<|>)\s*${LIMIT_NUMBER}\b`, "gi"),
  new RegExp(String.raw`\b(?:must|should)\s+be\s+(?:less|fewer|smaller|lower)\s+than\s+${LIMIT_NUMBER}\b`, "gi"),
  new RegExp(String.raw`\b(?:must|should)\s+be\s+(?:greater|more|larger|bigger|higher)\s+than\s+${LIMIT_NUMBER}\b`, "gi"),
];

/** The numbers that documentation, comments or error messages state as limits. */
export function documentedLimits(text: string): number[] {
  const out = new Set<number>();
  for (const re of LIMIT_PATTERNS) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      for (const g of m.slice(1)) {
        if (g === undefined || !/^-?\d+(?:\.\d+)?$/.test(g)) continue;
        const n = Number(g);
        if (Number.isFinite(n) && Math.abs(n) <= 1e12) out.add(n);
      }
    }
  }
  return [...out].sort((a, b) => a - b).slice(0, 40);
}

/** Each documented limit and its neighbours: N-1, N and N+1, with the step of its last digit. */
export function documentedBoundaries(text: string): number[] {
  const out = new Set<number>();
  for (const n of documentedLimits(text)) {
    const digits = (String(n).split(".")[1] ?? "").length;
    const step = 10 ** -digits;
    for (const v of [n - step, n, n + step]) out.add(Number(v.toFixed(digits)));
  }
  return [...out].sort((a, b) => a - b).slice(0, 80);
}

// ---------------------------------------------------------------------------
// The stock

interface Stock {
  /** What the function itself names: its texts, and both sides of its numbers. */
  own: readonly string[];
  limits: readonly number[];
  /** Groups of values; each group is drawn from as often as the others. */
  texts: (readonly string[])[];
  numbers: (readonly number[])[];
  /** `DAYS` in the form of the dates that the program reads; none when it reads no date. */
  days: readonly string[];
}

/** Words that are longer in bytes or in UTF-16 units than in characters, so that a width breaks them elsewhere. */
const WIDE = ["cr\u00e8me br\u00fbl\u00e9e \u00e0 la carte", "na\u00efve \u{1F600} caf\u00e9", "\u65e5\u672c \u8a9e\u306e \u9577\u3044 \u30c6\u30ad\u30b9\u30c8"];
/** Texts of the kinds programs read, for a program that takes them apart without a pattern of its own. */
const TYPICAL = [
  "2024-02-29", "2023-12-31", "2024-01-01T00:00:00Z", "12:30", "23:59:59", "user@example.com", "https://example.com/a/b?c=1&d=2#e", "192.168.0.1", "1,234.56", "#ffaa00",
  "a,b,c", ...WIDE.slice(0, 2), "key=value", "  two  words  ", "line one\nline two\n", "\uff01", "\u{1F600}", "\ufeffab\u0085", "\u0130", "\u0391\u03a3", "e\u0301", "",
];
const SMALL = [0, 1, 2, 3, -1, 10];
/** Years without a leap day, weeks that belong to another year, ends of months, days that do not exist, and the first and the last year. */
const DAYS = [
  "1900-01-31", "2024-12-30", "2023-02-30", "2024-01-31", "2021-01-03", "2000-02-29", "1900-02-29", "2100-02-29", "2023-04-31", "2020-12-31", "2023-02-29", "2023-12-31",
  "2021-01-01", "2016-01-01", "2024-02-29", "2024-03-31", "1970-01-01", "1899-12-31", "0001-01-01", "9999-12-31", "2023-13-01", "2023-00-10", "2023-01-00", "2023-01-32",
];
/** Days or months that are added to one. */
const STEPS = [1, -1, 12, -12];

/** Lengths of a text and of its first words. */
function lengthsOf(text: string): number[] {
  const ends = [...text.matchAll(/ |$/g)].map((m) => text.slice(0, m.index));
  return [...new Set(ends.flatMap((t) => [[...t].length, t.length]))];
}

/** Ways to write a day like a text that holds one: 31.01.2024 may also begin with the month. */
function formsOf(text: string): ((year: string, month: string, day: string) => string)[] {
  const [all, , sign] = /^(\d{4})([-/.])\d{2}\2\d{2}(?!\d)/.exec(text) ?? [];
  if (all !== undefined) return [(y, m, d) => [y, m, d].join(sign) + text.slice(all.length)];
  const [turned, , other] = /^(\d{1,2})([-/.])\d{1,2}\2\d{4}(?!\d)/.exec(text) ?? [];
  if (turned !== undefined) return [(y, m, d) => [d, m, y].join(other) + text.slice(turned.length), (y, m, d) => [m, d, y].join(other) + text.slice(turned.length)];
  if (/^\d{4}-\d{2}$/.test(text)) return [(y, m) => `${y}-${m}`];
  return /^(?:1\d|20)\d{2}(?:0\d|1[0-2])(?:[0-2]\d|3[01])$/.test(text) ? [(y, m, d) => y + m + d] : [];
}

/** `DAYS` in up to three of the forms that these texts have. */
function daysLike(texts: readonly string[]): string[] {
  const forms = new Map<string, (y: string, m: string, d: string) => string>();
  for (const t of texts) for (const f of formsOf(t)) if (forms.size < 3) forms.set(f("2001", "02", "03"), f);
  return [...new Set([...forms.values()].flatMap((f) => DAYS.map((day) => f(...(day.split("-") as [string, string, string])))))];
}
/** See part 4 at the head of this file. */
const ORDER = { texts: ["b", "B", "a", "\uff01", "\u{1F642}", "10", "9", "\u00e9", "e", "_"], numbers: [10, 9, 100, 1e21, 0.5, 1, -1, -10] };

/** Halves a rounding meets, before and after a scale: 2.5, 0.125 for two decimals, and below zero. */
const halves = (scales: readonly number[]): number[] => [...new Set(scales.flatMap((s) => [0, 1, 2, 12, 267].flatMap((k) => [(k + 0.5) / s, -(k + 0.5) / s])))];

const BRACKETS = ["(]", "([)]", "([]{})", "(()", "())", ")(", "{[}]", "()", "[]{}", "a(b)c", "<a>"];

/** Texts with the separators, brackets, units and commands of a program in the places where a reader of such texts goes wrong. */
function madeOf(own: readonly string[], rng: Prng): string[] {
  const short = [...new Set(own.filter((t) => t !== "" && [...t].length <= 2))].slice(0, 12);
  const signs = short.filter((t) => !/[\p{L}\d]/u.test(t)).slice(0, 8);
  const words = own.filter((t) => /^[\p{L}\d_-]{3,24}$/u.test(t)).slice(0, 6);
  if (short.length === 0) return [];
  const out = signs.filter((s) => "()[]{}<>".includes(s)).length > 1 ? [...BRACKETS] : [];
  for (const s of signs) out.push(...[`a${s}b`, `a${s}`, `${s}b`, `a${s}${s}b`, `a${s}b${s}c`, `a${s}b${s}${s}`, `1${s}2${s}10`, `1${s}10`, `1${s}2${s}0`]);
  for (const o of signs.slice(0, 3)) {
    for (const i of signs.slice(0, 3)) if (o !== i) out.push(`a${i}1${o}b${i}2`, `a${i}1${i}2${o}b`, `a${i}1${o}a${i}2`, `a${i}1${o}${o}b${i}`);
    for (const w of words) out.push(`${w}${o}a`, `${w}${o}a${o}b`, `a${o}${w}`);
  }
  const atoms = ["a", "b", "1", "30", ...words];
  for (let n = 0; n < 32; n++) {
    let row = "";
    for (let k = rng.intIn(1, 8); k > 0; k--) row += rng.chance(1, 3) ? rng.pick(atoms) : rng.pick(short);
    out.push(row);
  }
  return [...new Set(out)];
}

function stockOf(d: InputDictionary, param: number, rng: Prng): Stock {
  const near: NonNullable<InputDictionary["near"]> = d.near !== undefined && d.near.strings.length + d.near.numbers.length + d.near.patterns.length > 0 ? d.near : { strings: d.strings, numbers: d.numbers ?? [], patterns: [] };
  const own = near.strings.filter((s) => !near.patterns.includes(s)).slice(0, 40);
  const fits = near.patterns.slice(0, 8).flatMap((p) => {
    const texts = Array.from({ length: 20 }, (_, n) => matching(p, rng, n < 12 ? n : undefined));
    return [...texts, `x ${texts[0]}`, `${texts[1]} ${texts[2]}`, `${texts[3]}${texts[3]}`];
  });
  // What a pattern finds may be the sign a text is split at.
  const found = fits.filter((t) => t !== "" && [...t].length <= 2 && !/[\p{L}\d]/u.test(t));
  const counts = near.numbers.slice(0, 8).flatMap((n) => (n.includes(".") ? [n] : [String(Number(n) - 1), n, String(Number(n) + 1)]));
  const far = [...new Set([...(d.params[param] ?? []), ...d.strings])].filter((s) => !own.includes(s)).slice(0, 60);
  const days = daysLike([...own, ...far, ...fits]);
  const texts = [own, near.lookedFor ?? [], fits, days, madeOf([...own, ...found], rng), counts, far, TYPICAL].map((g) => [...new Set(g)]).filter((g) => g.length > 0);
  const scales = [1, 10, 100, ...[...near.numbers, ...(d.numbers ?? [])].map(Number).filter((n) => /^10+$/.test(String(n)) && n > 100 && n <= 1e9)];
  const others = (d.numbers ?? []).filter((n) => !near.numbers.includes(n));
  // Limits the function's texts state in words, next to the numbers written as literals.
  const documented = documentedBoundaries([...near.strings, ...d.strings].join("\n"));
  const limits = [...new Set([...around(near.numbers), ...documented])];
  const numbers = [limits, halves(scales), SMALL, around(others, 20)].filter((g) => g.length > 0);
  return { own, limits, texts, numbers, days };
}

/** One of every group in turn, so that a limit leaves none of them out. */
function inTurn<T>(groups: readonly (readonly T[])[], max: number): T[] {
  const out = new Set<T>();
  for (let n = 0; out.size < max && groups.some((g) => n < g.length); n++) for (const g of groups) if (n < g.length && out.size < max) out.add(g[n]!);
  return [...out];
}

// ---------------------------------------------------------------------------
// Places

/** Where a scalar stands in the arguments: `0:.items;[].price;`. Every step ends in a sign, so that no path starts another one by chance. */
interface Place {
  path: string;
  param: number;
  type: CanonicalType;
  /** Inside a list, a set or a map. */
  within: boolean;
}

const SCALARS: ReadonlySet<CanonicalType["t"]> = new Set(["str", "int", "float", "decimal", "datetime"]);
const valuesOf = allowed;

function placesOf(type: CanonicalType, param: number, path = `${param}:`, within = false, depth = 0): Place[] {
  if (depth > 4) return [];
  switch (type.t) {
    case "union":
      return type.of.flatMap((m, i) => placesOf(m, param, `${path}|${i};`, within, depth));
    case "map":
      if (type.fields !== undefined) return type.fields.flatMap((f) => placesOf(f.type, param, `${path}.${f.name};`, within, depth + 1));
      return [...placesOf(type.key, param, `${path}{k}`, true, depth + 1), ...placesOf(type.value, param, `${path}{v}`, true, depth + 1)];
    case "list":
      return type.items === undefined ? placesOf(type.of, param, `${path}[]`, true, depth + 1) : type.items.flatMap((t, i) => placesOf(t, param, `${path}#${i};`, within, depth + 1));
    case "set":
      return placesOf(type.of, param, `${path}[]`, true, depth + 1);
    default:
      return SCALARS.has(type.t) ? [{ path, param, type, within }] : [];
  }
}

interface Slot {
  path: string;
  /** The most telling first. */
  values: Canonical[];
  /** How many of them the function itself names, with one it does not. */
  own: number;
}

/** How a row is filled around what was placed: which item of a list it is, and whether the rest is drawn or empty. */
interface How {
  item: "alone" | "first" | "last" | "twice" | "sorted";
  empty: boolean;
  /** One item for each of these, in place of the value placed inside the innermost list or map. */
  each?: readonly Canonical[];
}

const NONE: ReadonlyMap<string, Canonical> = new Map();
const DRAWN: How = { item: "last", empty: false };

/** The value a type starts with: zero, nothing, false. */
function emptyOf(type: CanonicalType, rng: Prng): Canonical {
  const [first] = valuesOf(type) ?? [];
  switch (type.t) {
    case "null":
      return nul;
    case "undefined":
      return undef;
    case "bool":
      return bool(first === "true");
    case "int":
      return int(first ?? (type.range !== undefined && BigInt(type.range.min) > 0n ? type.range.min : 0));
    case "float":
      return first === undefined ? float(0) : { t: "float", v: first };
    case "decimal":
      return decimal("0");
    case "str":
      return str(first ?? "");
    case "bytes":
      return bytes(new Uint8Array());
    case "datetime":
      return datetime(0);
    case "list":
      return list(type.items?.map((t) => emptyOf(t, rng)) ?? []);
    case "set":
      return set([]);
    case "map":
      return type.fields === undefined ? entriesOf([], type) : object(type.fields.filter((f) => f.optional !== true).map((f) => [f.name, emptyOf(f.type, rng)]));
    case "union":
      return emptyOf(rng.pick(type.of), rng);
  }
}

const hasNaN = (c: Canonical): boolean => (c.t === "float" ? c.v === "nan" : c.t === "list" || c.t === "set" ? c.v.some(hasNaN) : c.t === "map" ? c.v.some(([k, v]) => hasNaN(k) || hasNaN(v)) : false);
/** NaN stays last: with it in the middle, how far a sort gets is up to its algorithm. */
const nanLast = (items: Canonical[]): Canonical[] => [...items.filter((x) => !hasNaN(x)), ...items.filter(hasNaN).slice(0, 1)];

function inOrder(a: Canonical, b: Canonical): number {
  if (a.t === "str" && b.t === "str") return a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
  const [x, y] = [a, b].map((c) => ("v" in c && typeof c.v === "string" ? (parseFloatText(c.v) ?? Number(c.v)) : 0)) as [number, number];
  return x - y;
}

/** The same letters in the other case. */
const otherCase = (s: string): string => (s === s.toLowerCase() ? s.toUpperCase() : s.toLowerCase());

// ---------------------------------------------------------------------------
// Rows

class Rows {
  private readonly stocks: Stock[];

  constructor(
    private readonly params: readonly ParamSignature[],
    dictionary: InputDictionary,
    root: Prng,
    /** A random value of a type, with no regard to the program. */
    private readonly random: (type: CanonicalType, rng: Prng) => Canonical,
  ) {
    this.stocks = params.map((_, i) => stockOf(dictionary, i, root.derive(1_000_003 + i)));
  }

  /** One row of arguments with what was placed, and the rest from the stock. */
  row(rng: Prng, placed = NONE, how = DRAWN): Canonical[] {
    return this.params.map((p, i) => this.make(p.type, `${i}:`, 1, i, rng, placed, how));
  }

  private make(type: CanonicalType, path: string, depth: number, param: number, rng: Prng, placed: ReadonlyMap<string, Canonical>, how: How): Canonical {
    const given = placed.get(path);
    if (given !== undefined) return given;
    const holds = (at: string): boolean => {
      for (const p of placed.keys()) if (p.startsWith(at)) return true;
      return false;
    };
    const inside = holds(path);
    if (!inside && how.empty) return emptyOf(type, rng);
    const make = (t: CanonicalType, at: string, d = depth + 1): Canonical => this.make(t, at, d, param, rng, placed, how);
    const draw = (t: CanonicalType): Canonical => this.make(t, "", depth + 1, param, rng, NONE, DRAWN);
    // The values of `how.each`, one after the other at the only place there is, when `at` is the innermost list or map around it.
    const each = <V>(at: string, item: (made: (t: CanonicalType) => Canonical) => V): V[] | undefined => {
      const [only] = placed.keys();
      if (how.each === undefined || only === undefined || !only.startsWith(at) || /\[\]|\{[kv]\}/.test(only.slice(at.length))) return undefined;
      return how.each.map((v) => item((t) => this.make(t, at, depth + 1, param, rng, new Map([[only, v]]), DRAWN)));
    };
    switch (type.t) {
      case "union": {
        const at = inside ? type.of.findIndex((_, i) => holds(`${path}|${i};`)) : rng.intIn(0, type.of.length - 1);
        return make(type.of[at]!, `${path}|${at};`, depth);
      }
      case "list": {
        if (type.items !== undefined) return list(type.items.map((t, i) => make(t, `${path}#${i};`)));
        if (!holds(`${path}[]`)) return list(this.items(type.of, this.size(rng, depth), rng, draw));
        const row = each(`${path}[]`, (made) => made(type.of));
        if (row !== undefined) return list(row);
        const hit = (): Canonical => make(type.of, `${path}[]`);
        const other = (): Canonical => draw(type.of);
        const items = { alone: () => [hit()], first: () => [hit(), other(), other()], last: () => [other(), other(), hit()], twice: () => [other(), hit(), other(), hit()], sorted: () => [other(), other(), hit(), other()].sort(inOrder) }[how.item]();
        return list(nanLast(items));
      }
      case "set": {
        const row = each(`${path}[]`, (made) => made(type.of));
        if (row !== undefined) return set(row);
        const found = holds(`${path}[]`) ? [make(type.of, `${path}[]`)] : [];
        const more = Array.from({ length: this.size(rng, depth) }, () => draw(type.of));
        return set(apart([...found, ...more].map((x) => [x, x])).map(([x]) => x));
      }
      case "map": {
        if (type.fields !== undefined) {
          return object(type.fields.flatMap((f): [string, Canonical][] => {
            const at = `${path}.${f.name};`;
            const own = placed.get(at);
            const left = own !== undefined ? own.t === "undefined" : !holds(at) && (how.empty || rng.chance(1, 3));
            return f.optional === true && left ? [] : [[f.name, make(f.type, at)]];
          }));
        }
        const row = each(`${path}{k}`, (made): [Canonical, Canonical] => [made(type.key), draw(type.value)]) ?? each(`${path}{v}`, (made): [Canonical, Canonical] => [draw(type.key), made(type.value)]);
        if (row !== undefined) return entriesOf(apart(row), type);
        const found: [Canonical, Canonical][] = inside ? [[holds(`${path}{k}`) ? make(type.key, `${path}{k}`) : draw(type.key), holds(`${path}{v}`) || how.empty ? make(type.value, `${path}{v}`) : draw(type.value)]] : [];
        const more: [Canonical, Canonical][] = [];
        for (let n = inside ? 2 : this.size(rng, depth); n > 0; n--) {
          // The same value under another key: what comes first or last then decides.
          const before = [...found, ...more];
          more.push([draw(type.key), before.length > 0 && rng.chance(1, 3) ? rng.pick(before)[1] : draw(type.value)]);
        }
        const all = how.item === "first" ? [...found, ...more] : [...more.filter(([k]) => !found.some(([x]) => canonicalEquals(x, k))), ...found];
        const once = apart(all);
        // Sorted by value, a NaN among others leaves the order to the algorithm.
        const ordered = once.filter(([, v]) => !hasNaN(v));
        return entriesOf(once.length < 2 ? once : ordered.length > 0 ? ordered : once.slice(0, 1), type);
      }
      default:
        return this.scalar(type, param, rng);
    }
  }

  private size(rng: Prng, depth: number): number {
    return depth >= MAX_DEPTH ? 0 : rng.pick(depth === 1 ? [0, 1, 1, 2, 3, 3, 4, 6] : [0, 1, 2, 2, 3]);
  }

  /** Items of a list, some of them seen before in it: equal, equal in all but one property, or in the other case. */
  private items(of: CanonicalType, n: number, rng: Prng, draw: (type: CanonicalType) => Canonical): Canonical[] {
    const out: { from: CanonicalType; item: Canonical }[] = [];
    for (let i = 0; i < n; i++) {
      const from = of.t === "union" ? rng.pick(of.of) : of;
      const next = draw(from);
      const old = i > 0 && rng.chance(1, 3) ? rng.pick(out) : undefined;
      if (old === undefined) out.push({ from, item: next });
      else if (old.item.t === "str" && rng.nextBool()) out.push({ from: old.from, item: valuesOf(old.from) === undefined ? str(otherCase(old.item.v)) : old.item });
      else if (old.item.t === "map" && next.t === "map" && old.from === from && old.item.object === true && next.v.length > 0 && rng.chance(3, 4)) {
        const [key, value] = rng.pick(next.v);
        out.push({ from, item: { ...old.item, v: old.item.v.map((e): [Canonical, Canonical] => (canonicalEquals(e[0], key) ? [key, value] : e)) } });
      } else out.push(old);
    }
    return nanLast(out.map((x) => x.item));
  }

  scalar(type: CanonicalType, param: number, rng: Prng): Canonical {
    if (valuesOf(type) !== undefined) return this.random(type, rng);
    const { texts, numbers } = this.stocks[param]!;
    const number = (): number => rng.pick(rng.pick(numbers));
    switch (type.t) {
      case "str": {
        const text = rng.pick(rng.pick(texts));
        if (!rng.chance(1, 6)) return str(text);
        return str(rng.pick([otherCase(text), `${text} `, ` ${text}`, text.slice(1), text.slice(0, -1), text + text, `${text}x`]));
      }
      case "float":
        return rng.chance(1, 6) ? this.random(type, rng) : rng.chance(1, 20) ? { t: "float", v: rng.pick(["nan", "inf", "-inf", "-0"]) } : numberAs(type, number()) ?? this.random(type, rng);
      case "decimal":
      case "int":
        return (rng.chance(1, 6) ? undefined : numberAs(type, number())) ?? this.random(type, rng);
      case "bytes":
        return rng.nextBool() ? this.random(type, rng) : bytes(Buffer.from(rng.pick(rng.pick(texts)), "utf8"));
      default:
        return this.random(type, rng);
    }
  }

  days(param: number): readonly string[] {
    return this.stocks[param]!.days;
  }

  /** The known values of a place, each worth a row of its own. */
  known(type: CanonicalType, param: number, max: { texts: number; numbers: number }): Canonical[] {
    if (valuesOf(type) !== undefined) return [];
    const { texts, numbers } = this.stocks[param]!;
    if (type.t === "str") return inTurn(texts, max.texts).map((s) => str(s));
    if (type.t === "float" || type.t === "int" || type.t === "decimal") return inTurn(numbers, max.numbers).map((n) => numberAs(type, n)).filter((c): c is Canonical => c !== undefined);
    return [];
  }

  /**
   * Parameters and properties with the values that decide something. `member`:
   * which one of several object types a union stands for in these rows.
   */
  slots(type: CanonicalType, param: number, member: number, rng: Prng, path = `${param}:`, within = false, depth = 0): Slot[] {
    if (depth > 4) return [];
    const single = (t: CanonicalType): boolean => !["map", "list", "set"].includes(t.t);
    if (type.t === "union" && !type.of.every(single)) {
      const members = type.of.map((m, i) => ({ m, i })).filter(({ m }) => !single(m));
      const { m, i } = members[member % members.length]!;
      return this.slots(m, param, member, rng, `${path}|${i};`, within, depth);
    }
    if (type.t === "map") {
      return (type.fields ?? []).flatMap((f) => this.slots(f.type, param, member, rng, `${path}.${f.name};`, within, depth + 1).map((s) => (f.optional === true && s.path === `${path}.${f.name};` ? { ...s, values: [...s.values, undef] } : s)));
    }
    if (type.t === "list") {
      if (type.items !== undefined) return type.items.flatMap((t, i) => this.slots(t, param, member, rng, `${path}#${i};`, within, depth + 1));
      return within ? [] : this.slots(type.of, param, member, rng, `${path}[]`, true, depth + 1);
    }
    if (type.t === "set") return [];
    const parts = (type.t === "union" ? type.of : [type]).map((t) => this.deciding(t, param, rng));
    const values = [...parts.flatMap((p) => p.values.slice(0, p.own)), ...parts.flatMap((p) => p.values.slice(p.own))];
    return values.length < 2 ? [] : [{ path, values, own: parts.reduce((n, p) => n + p.own, 0) }];
  }

  private deciding(type: CanonicalType, param: number, rng: Prng): Omit<Slot, "path"> {
    const all = (values: Canonical[]): Omit<Slot, "path"> => ({ values, own: values.length });
    if (type.t === "null") return all([nul]);
    if (type.t === "undefined") return all([undef]);
    const fixed = valuesOf(type);
    if (fixed !== undefined) return all(fixed.slice(0, 10).map((v) => (type.t === "bool" ? bool(v === "true") : ({ t: type.t, v } as Canonical))));
    if (type.t === "bool") return all([bool(false), bool(true)]);
    const { own, texts, limits } = this.stocks[param]!;
    if (type.t === "str") {
      const named = own.slice(0, 6);
      return { values: [...new Set([...named, "a", ...inTurn(texts, 8), ""])].map((s) => str(s)), own: named.length + 1 };
    }
    if (type.t === "float" || type.t === "int" || type.t === "decimal") {
      const as = (numbers: readonly number[]): Canonical[] => numbers.map((n) => numberAs(type, n)).filter((c): c is Canonical => c !== undefined);
      const named = as(limits.slice(0, 9));
      const more = as([1, 0, 2, 0.5, -2.5]).filter((c) => !named.some((o) => canonicalEquals(o, c)));
      return { values: [...named, ...more], own: Math.max(1, named.length) };
    }
    return all([this.random(type, rng), this.random(type, rng)]);
  }

  /** A value two places can share, or undefined; for a text key that stands for a number, the number and its text. `twin`: a text in its other case. */
  shared(a: CanonicalType, b: CanonicalType, rng: Prng, param: number, twin: boolean): [Canonical, Canonical] | undefined {
    const [x, y] = [valuesOf(a), valuesOf(b)];
    if (a.t !== b.t) {
      if (b.t !== "str" || y !== undefined || x !== undefined || (a.t !== "float" && a.t !== "int")) return undefined;
      const n = Math.abs(Math.trunc(rng.pick(rng.pick(this.stocks[param]!.numbers))));
      return [numberAs(a, n) ?? int(1), str(String(n))];
    }
    const common = x !== undefined && y !== undefined ? x.filter((v) => y.includes(v)) : (x ?? y);
    if (common !== undefined) {
      if (common.length === 0) return undefined;
      const v = { t: a.t, v: rng.pick(common) } as Canonical;
      return [v, v];
    }
    for (let i = 0; ; i++) {
      const v = this.scalar(b, param, rng);
      if (i > 8 || !("v" in v) || (v.v !== "" && v.v !== "nan")) return [v, twin && v.t === "str" ? str(otherCase(v.v)) : v];
    }
  }
}

/** A number as a value of a type, or undefined when the type does not hold it. */
function numberAs(type: CanonicalType, n: number): Canonical | undefined {
  if (type.t === "float") return float(type.single ? Math.fround(n) : n);
  if (type.t === "decimal") return /^-?\d+(\.\d+)?$/.test(String(n)) && !Object.is(n, -0) ? decimal(String(n)) : undefined;
  if (type.t !== "int" || !Number.isSafeInteger(n)) return undefined;
  return type.range === undefined || (BigInt(n) >= BigInt(type.range.min) && BigInt(n) <= BigInt(type.range.max)) ? int(n) : undefined;
}

/** Every combination of positions in lists of these sizes; none when they are more than `max`. */
function combinations(sizes: readonly number[], max: number): number[][] {
  const all = sizes.reduce((n, s) => n * s, 1);
  if (all > max) return [];
  return Array.from({ length: all }, (_, n) => sizes.map((s) => {
    const at = n % s;
    n = Math.floor(n / s);
    return at;
  }));
}

/**
 * Rows of positions so that any two lists meet with any two of their items, the
 * first items of the lists first. Greedy: every row takes the items that meet
 * most often for the first time.
 */
export function pairwise(sizes: readonly number[], max: number, rng: Prng): number[][] {
  const every = combinations(sizes, max);
  if (every.length > 0) return every;
  const key = (i: number, a: number, j: number, b: number): string => (i < j ? `${i},${a},${j},${b}` : `${j},${b},${i},${a}`);
  const meetings: [number, number, number, number][] = [];
  sizes.forEach((s, i) => sizes.forEach((t, j) => { if (j > i) for (let a = 0; a < s; a++) for (let b = 0; b < t; b++) meetings.push([i, a, j, b]); }));
  meetings.sort((x, y) => x[1] + x[3] - y[1] - y[3]);
  const open = new Set(meetings.map((m) => key(...m)));
  const rows: number[][] = [];
  for (const start of meetings) {
    if (rows.length >= max) break;
    if (!open.has(key(...start))) continue;
    const row = new Map([[start[0], start[1]], [start[2], start[3]]]);
    for (const i of sizes.keys()) {
      if (row.has(i)) continue;
      const first = rng.intIn(0, sizes[i]! - 1);
      let best = { at: first, meets: -1 };
      for (let n = 0; n < sizes[i]!; n++) {
        const at = (first + n) % sizes[i]!;
        const meets = [...row].filter(([j, b]) => open.has(key(i, at, j, b))).length;
        if (meets > best.meets) best = { at, meets };
      }
      row.set(i, best.at);
    }
    for (const [i, a] of row) for (const [j, b] of row) if (i < j) open.delete(key(i, a, j, b));
    rows.push(sizes.map((_, i) => row.get(i)!));
  }
  return rows;
}

/** See the head of this file. `rngOf` gives row number n its own stream. */
export function sourceInputs(
  params: readonly ParamSignature[],
  dictionary: InputDictionary,
  budget: number,
  root: Prng,
  rngOf: (n: number) => Prng,
  random: (type: CanonicalType, rng: Prng) => Canonical,
): SourceCase[] {
  if (params.length === 0) return [];
  const rows = new Rows(params, dictionary, root, random);
  const out: SourceCase[] = [];
  const add = (param: number | undefined, make: (rng: Prng) => Canonical[]): void => {
    out.push({ ...(param === undefined ? {} : { param }), args: make(rngOf(out.length)) });
  };
  const places = params.flatMap((p, i) => placesOf(p.type, i));

  const anyText = places.filter((p) => p.type.t === "str" && valuesOf(p.type) === undefined);
  for (const { param, text, others } of dictionary.pairs ?? []) {
    const beside = anyText.filter((p) => p.param !== param);
    for (const other of beside.length === 0 ? [""] : others) {
      add(param, (rng) => rows.row(rng, new Map(anyText.map((p) => [p.path, str(p.param === param ? text : other)]))));
    }
  }
  for (const p of places) {
    const max = p.path.length > 4 ? MOST.textsInside : MOST.texts;
    for (const value of rows.known(p.type, p.param, { texts: max, numbers: p.within ? 24 : MOST.numbers })) {
      add(p.param, (rng) => rows.row(rng, new Map([[p.path, value]])));
    }
    if (out.length > 400) break;
  }

  // One round for every object type a union may stand for.
  const members = (type: CanonicalType): number => (type.t === "union" ? Math.max(1, type.of.filter((m) => ["map", "list"].includes(m.t)).length, ...type.of.map(members)) : type.t === "list" ? members(type.of) : type.t === "map" ? Math.max(1, ...(type.fields ?? []).map((f) => members(f.type))) : 1);
  const rounds = Math.min(4, Math.max(1, ...params.map((p) => members(p.type))));
  for (let round = 0; round < rounds; round++) {
    const slots = params.flatMap((p, i) => rows.slots(p.type, i, round, rngOf(out.length))).slice(0, 14);
    if (slots.length < 2 && rounds === 1 && slots.every((s) => !s.path.includes("[]"))) break;
    const own = combinations(slots.map((s) => s.own), Math.floor(MOST.all / rounds));
    for (const picked of [...own, ...pairwise(slots.map((s) => s.values.length), Math.floor(MOST.pairs / rounds), rngOf(out.length))]) {
      const placed = new Map(slots.map((s, i) => [s.path, s.values[picked[i]!]!]));
      add(undefined, (rng) => rows.row(rng, placed, { item: "alone", empty: false }));
    }
  }

  // The needle and the places it may be found at.
  const meetings: [Place, Place][] = [];
  const equals: [Place, Place][] = [];
  const joinable = (a: Place, b: Place): boolean => a.type.t === b.type.t || (b.path.endsWith("{k}") && b.type.t === "str" && (a.type.t === "float" || a.type.t === "int"));
  for (const a of places) {
    for (const b of places) {
      if (a === b || !joinable(a, b)) continue;
      if (b.within && (!a.within || a.param < b.param)) meetings.push([a, b]);
      else if (!a.within && !b.within && a.path < b.path) equals.push([a, b]);
    }
  }
  const meet = (a: Place, b: Place, how: How, twin = false) => (rng: Prng): Canonical[] => {
    const same = rows.shared(a.type, b.type, rng, b.param, twin);
    return rows.row(rng, same === undefined ? NONE : new Map([[a.path, same[0]], [b.path, same[1]]]), how);
  };
  for (const [a, b] of meetings.slice(0, MOST.meetings)) {
    const sorted: How[] = b.path.endsWith("[]") ? [{ item: "sorted", empty: false }, { item: "sorted", empty: false }] : [];
    for (const how of [{ item: "first", empty: true }, { item: "last", empty: false }, { item: "twice", empty: false }, ...sorted] satisfies How[]) add(a.param, meet(a, b, how));
    if (b.type.t === "str") add(a.param, meet(a, b, { item: "last", empty: false }, true));
  }
  for (const [a, b] of equals.slice(0, MOST.equals)) for (const twin of [false, true]) add(b.param, meet(a, b, DRAWN, twin));

  // A number that says how long the text or the list beside it is.
  const sized = params.flatMap((p, i) => sizedOf(p.type, `${i}:`).map((s) => ({ ...s, param: i })));
  const numbers = places.filter((p) => !p.within && (p.type.t === "float" || p.type.t === "int") && valuesOf(p.type) === undefined);
  for (const [s, n] of sized.flatMap((s) => numbers.map((n) => [s, n] as const)).slice(0, MOST.lengths)) {
    for (const more of [-1, 0, 1]) {
      add(n.param, (rng) => {
        const text = "abcdef".slice(0, rng.intIn(3, 6));
        const items = s.type.t === "str" ? [] : Array.from({ length: 3 }, () => rows.row(rng)[s.param]!).flatMap((v) => (v.t === "list" ? v.v : [])).slice(0, 5);
        const count = numberAs(n.type, (s.type.t === "str" ? text.length : items.length) + more);
        return rows.row(rng, new Map([[s.path, s.type.t === "str" ? str(text) : list(items)], ...(count === undefined ? [] : [[n.path, count] as const])]));
      });
    }
  }

  const free = places.filter((p) => p.type.t === "str" && valuesOf(p.type) === undefined);
  const dated = free.flatMap((p) => rows.days(p.param).map((day) => [p, day] as const));
  const added = numbers.slice(0, 2).flatMap((n) => STEPS.map((step) => [n, numberAs(n.type, step)] as const));
  for (const [i, [p, day]] of dated.slice(0, MOST.days).entries()) {
    // The days of a second date come in another order, so that both ends of a time span meet.
    const second = free.find((o) => o !== p && !o.within && rows.days(o.param).length > 0);
    const beside = second === undefined ? [] : [[second.path, str(rows.days(second.param)[(i * 7 + 3) % rows.days(second.param).length]!)] as const];
    for (const [n, step] of added.length === 0 ? [[undefined, undefined] as const] : added) {
      if (n !== undefined && step === undefined) continue;
      add(p.param, (rng) => rows.row(rng, new Map([[p.path, str(day)], ...beside, ...(n === undefined ? [] : [[n.path, step!] as const])])));
    }
  }
  const wide = sized.filter((s) => s.type.t === "str").flatMap((s) => numbers.map((n) => [s, n] as const)).slice(0, MOST.widths);
  for (const [s, n] of wide) {
    for (const text of WIDE) {
      for (const length of lengthsOf(text)) {
        const width = numberAs(n.type, length);
        if (width !== undefined) add(n.param, (rng) => rows.row(rng, new Map([[s.path, str(text)], [n.path, width]])));
      }
    }
  }

  const sortable = places.filter((p) => p.within && valuesOf(p.type) === undefined && (p.type.t === "str" || p.type.t === "float" || p.type.t === "int" || p.type.t === "decimal"));
  for (const p of sortable.slice(0, MOST.orders)) {
    const each = p.type.t === "str" ? ORDER.texts.map((s) => str(s)) : ORDER.numbers.map((n) => numberAs(p.type, n)).filter((c): c is Canonical => c !== undefined);
    if (each.length > 1) add(p.param, (rng) => rows.row(rng, new Map([[p.path, each[0]!]]), { item: "alone", empty: false, each }));
  }

  const hows: How[] = [{ item: "first", empty: false }, { item: "last", empty: false }, { item: "twice", empty: false }, { item: "alone", empty: false }];
  const all = [...meetings, ...equals];
  for (let n = 0; n < budget; n++) {
    add(undefined, (rng) => {
      if (all.length === 0 || !rng.chance(1, 3)) return rows.row(rng);
      const [a, b] = rng.pick(all);
      return meet(a, b, rng.pick(hows), rng.chance(1, 5))(rng);
    });
  }
  return out;
}

/** Texts and lists that are a parameter or a property of one. */
function sizedOf(type: CanonicalType, path: string, depth = 0): { path: string; type: CanonicalType }[] {
  if (type.t === "union") return type.of.flatMap((m, i) => sizedOf(m, `${path}|${i};`, depth));
  if (type.t === "map" && type.fields !== undefined && depth < 2) return type.fields.flatMap((f) => sizedOf(f.type, `${path}.${f.name};`, depth + 1));
  // A list below the top would need items of its own type; the rows above cover it.
  return (type.t === "str" && valuesOf(type) === undefined) || (type.t === "list" && type.items === undefined && depth === 0 && !path.includes("|")) ? [{ path, type }] : [];
}
