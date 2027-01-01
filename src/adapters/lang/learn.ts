// Types for code that declares none. What the tests pass is certain. For the
// rest, a list of what a value may be comes from how the program uses it
// (uses.ts); the original then decides, because REWA calls it with every
// candidate, beside the values of the tests, and keeps the one it can work
// with. Without that, a function such as `total(items)` would only be called
// with numbers and texts, fail the same way each time, and every port of it
// would look right.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { cacheFolder } from "../../temp.js";
import { basename, delimiter, dirname, isAbsolute, join as pathOf, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Canonical, bool, canonicalEquals, entriesOf, float, int, list, map, nul, object, str, undef } from "../../engine/canonical.js";
import { planCases } from "../../engine/fuzzer.js";
import { DEFAULT_INSTANT } from "../../engine/pinned-env.js";
import { Prng } from "../../engine/prng.js";
import type { Case, CanonicalType, ObjectField, ObservationView, UnitSignature } from "../../engine/types.js";
import type { CaseEnv, CaseResult } from "../types.js";
import { lookedFor } from "./literals.js";
import { typeShown } from "./node.js";
import { type Place, type Program, type Use, argumentsAt, formlessIn, join, noUse, parametersOf, useOf } from "./uses.js";

/** A value that nothing in the code declares. */
export const OPEN: CanonicalType = { t: "union", of: [{ t: "null" }, { t: "bool" }, { t: "int" }, { t: "float" }, { t: "str" }], open: true };

const inside = (t: CanonicalType): CanonicalType[] => (t.t === "union" ? t.of : t.t === "list" ? [t.of, ...(t.items ?? [])] : t.t === "set" ? [t.of] : t.t === "map" ? [t.key, t.value, ...(t.fields ?? []).map((f) => f.type)] : []);
/** Whether a type has a place that nothing declares. */
export const isOpen = (t: CanonicalType): boolean => (t.t === "union" && t.open === true) || inside(t).some(isOpen);

const isLeftOut = (t: { t: string }): boolean => t.t === "undefined";
/** Whether a call may do without a parameter of this type. */
export const mayBeLeftOut = (t: CanonicalType): boolean => t.t === "union" && t.of.some(isLeftOut);
/** The type of a parameter that a call may do without. */
export const orLeftOut = (t: CanonicalType): CanonicalType => (mayBeLeftOut(t) ? t : t.t === "union" ? { ...t, of: [...t.of, { t: "undefined" }] } : { t: "union", of: [t, { t: "undefined" }] });
/** The type of such a parameter when the call does give it. */
function whenGiven(t: CanonicalType): CanonicalType {
  if (t.t !== "union" || !mayBeLeftOut(t)) return t;
  const of = t.of.filter((m) => !isLeftOut(m));
  return of.length === 1 && t.open !== true ? of[0]! : { ...t, of };
}

/** The type with every open place as any plain value, for a signature nobody finds out more about. */
export function closed(t: CanonicalType): CanonicalType {
  if (t.t === "union") return { t: "union", of: t.of.map(closed) };
  if (t.t === "list") return { ...t, of: closed(t.of), ...(t.items === undefined ? {} : { items: t.items.map(closed) }) };
  if (t.t === "set") return { t: "set", of: closed(t.of) };
  if (t.t === "map") return { ...t, key: closed(t.key), value: closed(t.value), ...(t.fields === undefined ? {} : { fields: t.fields.map((f) => ({ ...f, type: closed(f.type) })) }) };
  return t;
}

/** Whether calling the original would say more about a signature. */
export const needsLearning = (s: UnitSignature): boolean => isOpen(s.returns) || s.params.some((p) => isOpen(p.type));

/** Marks what a runner lists as "any plain value". */
export function opened(t: CanonicalType): CanonicalType {
  if (t.t === "union") return JSON.stringify(t.of.map((m) => m.t).sort()) === JSON.stringify(OPEN_TAGS) ? OPEN : { ...t, of: t.of.map(opened) };
  if (t.t === "list") return { ...t, of: opened(t.of) };
  if (t.t === "set") return { t: "set", of: opened(t.of) };
  return t.t === "map" && t.fields === undefined ? { ...t, key: closed(t.key), value: opened(t.value) } : t;
}
const OPEN_TAGS = ["bool", "float", "int", "null", "str"];
const PLAIN: ReadonlySet<string> = new Set([...OPEN_TAGS, "undefined"]);

export interface Original {
  /** The text of the function and of what it uses; the function comes first. */
  text: string;
  /** The first name of the function in that text. */
  name: string;
  /** Calls in tests: what they pass is certain. A value that is not written out there is undefined. */
  calls: readonly (readonly (Canonical | undefined)[])[];
  /** The file beside the original in which a user can declare the types. */
  declareIn?: string;
  /** JavaScript: one kind of number, and records are objects however the code asks for a property. */
  script?: true;
  /** How a user writes the call, where that is not the symbol: `new Range`. */
  called?: string;
  run(signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(CaseResult | undefined)[]>;
}

/** Nothing REWA tried works, or nothing shows what a parameter is. */
export class NoTypeFound extends Error {}
/** REWA ran out of time: on a computer with less to do, it may find something. */
class TookTooLong extends NoTypeFound {}

/** REWA_LEARN: a result without a form ends the call and not the runner, which says what it was. */
const ENV: CaseEnv = { instant: DEFAULT_INSTANT, zone: "UTC", locale: "en-US", seed: 1, vars: { REWA_STRICT: "1", REWA_LEARN: "1" } };

/** For values that REWA made up: with some of them a function counts for hours. */
const TRYING: CaseEnv = { ...ENV, limits: { answerMs: 1_000, lostMs: 4_000 } };
/** After this time REWA tries nothing new for one function. */
const MOST_MS = 8_000;

type Scalar = "float" | "int" | "str" | "bool";
interface Option {
  type: Scalar | "list" | "map" | "record" | "known";
  /** Members of a list or a map. */
  of?: Choice;
  /** An object of JavaScript with any names. */
  object?: true;
  fields?: { name: string; symbol: boolean; optional: boolean; of: Choice }[];
  /** A type the code or its tests declare. */
  known?: CanonicalType;
  /** Values of that type that the tests pass; of a text, the samples and those with what the program looks for. */
  values?: readonly Canonical[];
}
/** The candidates for one place, the likeliest first. */
interface Choice {
  options: Option[];
  orNull: boolean;
  /** Nothing in the code speaks for one of the options. */
  blind?: true;
}
type Picks = ReadonlyMap<Choice, number>;

const SAMPLES: Record<Scalar, (turn: number) => Canonical> = {
  float: (i) => float([2.5, 7.25, 0.5, 12.75, 3.5][i % 5]!),
  int: (i) => int([3, 2, 5, 1, 8][i % 5]!),
  str: (i) => str(["Ada Lovelace", "12", "2024-03-15", "a-b_c d", "x@y.org"][i % 5]!),
  bool: (i) => bool(i % 2 === 0),
};
const USUAL_TEXTS = [0, 1, 2, 3, 4].map(SAMPLES.str);
const LEVELS = 3;
type Hint = Scalar | "list" | "map" | "null";

/** Names that people give to numbers, whole numbers and yes-or-no values when nothing else is known. */
const WHOLE = /^\$?(?:[ijkn]|n_\w+|num|count|counter|page|per_?page|limit|offset|index|idx|size|len|length|year|month|day|hour|minute|second|age|qty|quantity|id|\w+_id|width|height|depth|level|times|steps?|max_?len\w*|min_?len\w*|digits|places|precision|decimals|rank|position|pos|start|stop|end|port)$/i;
const YES_NO = /^\$?(?:is|has|should|can|with|include|allow|enable|use|force|ignore|show|skip|dry)(?:_\w*|[A-Z]\w*)?$|^\$?(?:reverse|strict|verbose|debug|ascending|descending|flag|enabled|active|recursive|inclusive)$/;
const WORDED = /^\$?(?:\w*_)?(?:name|text|title|str|string|label|word|path|url|email|key|slug|message|msg|line|content|html|sep|separator|delimiter|prefix|suffix|pattern|query|date|tag|code|lang|locale|currency|format|unit|char|body|description|city|country|address|phone|token|password|user_?name|file_?name|input|raw|s)$/i;

/** What a docstring or comment says: `:type items: list`, `items (list): …`, `@param items`. */
function told(text: string, name: string): Hint | undefined {
  const word = name.replace(/^\$/, "");
  const said = new RegExp(`:type\\s+${word}\\s*:\\s*([\\w. ]+)|:param\\s+(\\w+)\\s+${word}\\s*:|^\\s*${word}\\s*\\((\\w+)[^)\\n]*\\)\\s*:|^\\s*${word}\\s*:\\s*(\\w+)\\s*(?:,|$)`, "m").exec(text);
  const type = (said?.[1] ?? said?.[2] ?? said?.[3] ?? said?.[4])?.trim().toLowerCase();
  if (type === undefined) return undefined;
  if (/^(?:int|integer)/.test(type)) return "int";
  if (/^(?:float|number|numeric|double)/.test(type)) return "float";
  if (/^(?:str|string|text)/.test(type)) return "str";
  if (/^bool/.test(type)) return "bool";
  if (/^(?:list|array|sequence|tuple|iterable)/.test(type)) return "list";
  return /^(?:dict|hash|map|object)/.test(type) ? "map" : undefined;
}

/** What a parameter is when a call leaves it out. */
function given(value: string | undefined): Hint | undefined {
  if (value === undefined) return undefined;
  if (/^(?:null|nil|None|undefined)$/i.test(value)) return "null";
  if (/^(?:true|false)$/i.test(value)) return "bool";
  if (/^[-+]?\d[\d_]*$/.test(value)) return "int";
  if (/^[-+]?\d[\d_]*\.\d+$/.test(value)) return "float";
  if (/^[rbuf]?["'`]/.test(value)) return "str";
  if (/^(?:\[|\()/.test(value)) return "list";
  return /^\{/.test(value) ? "map" : undefined;
}

class Guesses {
  constructor(private readonly program: Program, private readonly texts: readonly Canonical[] = []) {}

  private uses(places: readonly Place[]): Use {
    const all = noUse();
    const seen = new Set<string>();
    for (const p of places) join(all, useOf(p, this.program, seen));
    return all;
  }

  /** Whether the code only asks if it is true: then it may be missing as well. */
  private onlyAsked(place: Place): boolean {
    const { signs, fields, items } = useOf(place, this.program);
    return signs.bool > 0 && fields.size + items.length === 0 && signs.number + signs.int + signs.text + signs.list + signs.map === 0;
  }

  /** A value of a test without the properties that the code never asks for. Where the code takes all of them, or it is not known what it takes, they stay. */
  asRead(v: Canonical, places: readonly Place[], names: ReadonlySet<string>): Canonical {
    if (places.length === 0 || (v.t !== "map" && v.t !== "list")) return v;
    const use = this.uses(places);
    if (v.t === "list") return { ...v, v: v.v.map((x) => this.asRead(x, use.items, names)) };
    if (use.handedOn === true || use.signs.map > 0 || use.items.length > 0) return v;
    return { ...v, v: v.v.filter(([k]) => k.t !== "str" || names.has(k.v)).map(([k, x]): [Canonical, Canonical] => [k, this.asRead(x, k.t === "str" && use.fields.has(k.v) ? [use.fields.get(k.v)!.place] : [], names)]) };
  }

  /** Everything a value may be. `declared` is what the code says about it, with open places inside. */
  choice(places: readonly Place[], name: string, level = 0, declared?: CanonicalType, hint?: Hint, from?: Use): Choice {
    const use = this.uses(places);
    for (const kind of Object.keys(use.signs) as (keyof Use["signs"])[]) use.signs[kind] += from?.members[kind] ?? 0;
    for (const c of from?.columns ?? []) if (!use.fields.has(c)) use.fields.set(c, { place: { expr: `["${c}"]`, scope: "" }, symbol: false, optional: false });
    const orNull = use.orNull || hint === "null";
    if (declared !== undefined && !isOpen(declared)) return { options: [{ type: "known", known: declared }], orNull: false };
    const { signs } = use;
    const word = name.replace(/^.*[[."':]+(?=\w)|["'\])]+$/g, "");
    const record = (): Option => ({ type: "record", fields: [...use.fields].map(([n, f]) => ({ name: n, symbol: f.symbol || this.program.script, optional: f.optional || this.onlyAsked(f.place), of: this.choice([f.place], n, level + 1, undefined, given(f.spare)) })) });
    const members = (type?: CanonicalType): Option => ({ type: "list", of: this.choice(use.items, word.replace(/s$/, ""), level + 1, type, given(use.spare), use) });
    const table = (type?: CanonicalType): Option => ({ type: "map", ...(this.program.script && use.keyed !== true ? { object: true as const } : {}), of: this.choice(use.items, "", level + 1, type, given(use.spare), use) });
    /** The declared type with what the use says about its open places. What the compiler made of the use (`open`) does not know which properties may be missing. */
    const fromUse = declared?.t === "union" && declared.open === true;
    const within = (t: CanonicalType): Option[] => {
      // `Object.hasOwn(x, "name")` takes any object; the names that the code reads say more.
      if (fromUse && t.t === "map" && t.fields === undefined && use.fields.size > 0) return [record(), { type: "known", known: t }];
      if (!isOpen(t)) return [{ type: "known", known: t }];
      if (t.t === "list" || t.t === "set") return [members(t.of)];
      if (t.t === "map" && t.fields !== undefined) {
        // `{ vip, orders }` as a parameter: each property is a variable of its own.
        const placesOf = (n: string): Place[] => [...places.map((p) => ({ expr: n, scope: p.scope })), ...(use.fields.has(n) ? [use.fields.get(n)!.place] : [])];
        return [{ type: "record", fields: t.fields.map((f) => ({ name: f.name, symbol: true, optional: f.optional === true || (fromUse && placesOf(f.name).some((p) => this.onlyAsked(p))), of: this.choice(placesOf(f.name), f.name, level + 1, f.type, given(use.fields.get(f.name)?.spare)) })) }];
      }
      return t.t === "map" ? (use.fields.size > 0 ? [record(), table(t.value)] : [table(t.value)]) : [];
    };
    if (declared !== undefined && (declared.t !== "union" || declared.open !== true)) {
      const options = (declared.t === "union" ? declared.of.filter((m) => m.t !== "null") : [declared]).flatMap(within);
      const rank = (o: Option): number => (o.type === "record" ? 4 : o.type === "map" ? signs.map * 2 : o.type === "list" ? signs.list * 2 + (use.items.length > 0 ? 3 : 0) : 1);
      return { options: options.sort((a, b) => rank(b) - rank(a)), orNull: declared.t === "union" && declared.of.some((m) => m.t === "null") };
    }

    const weight = new Map<Option["type"], number>();
    const add = (type: Option["type"], n: number): void => void weight.set(type, (weight.get(type) ?? 0) + n);
    // Whole numbers fit every port's integer type; a fractional one only where a float is asked for.
    add("float", signs.number + signs.int);
    add("int", signs.number * 2 + signs.int * 3 + (WHOLE.test(word) ? 1.5 : 0));
    add("str", signs.text * 2 + (WORDED.test(word) ? 1.5 : 0));
    add("bool", signs.bool + (YES_NO.test(word) ? 2.5 : 0));
    add("list", signs.list * 2 + (use.items.length > 0 ? 3 : 0) + (use.columns.length > 0 ? 3 : 0));
    add("map", signs.map * 2);
    add("record", use.fields.size > 0 ? 4 + use.fields.size : -1);
    if (hint !== undefined && hint !== "null") add(hint, hint === "float" ? signs.number * 2 + signs.int * 3 + 5 : hint === "int" ? signs.int * 3 + signs.number * 2 + 5 : 8);
    // Without any sign a number is the first guess: most functions that say nothing calculate, and whole numbers fit every port's integer type.
    const first: Option["type"][] = ["int", "float", "str", "bool", "list", "record", "map"];
    // What the code asks for fixed names is no table with any names: one without these names would seem to work.
    const walked = signs.map > 0 || use.items.length > 0 || use.keyed === true;
    // A function often refuses every other text, so a try mostly takes one of these.
    const compared = [...new Set(use.texts)];
    const texts = compared.length === 0 ? [] : [...Array(Math.max(12, compared.length)).keys()].map((i) => str(compared[i % compared.length]!));
    if (texts.length > 0) signs.text += 1;
    const order = first
      .filter((t) => (t !== "record" || use.fields.size > 0) && (t !== "map" || use.fields.size === 0 || walked) && (level < LEVELS || (t !== "list" && t !== "map" && t !== "record")))
      .sort((a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0) || first.indexOf(a) - first.indexOf(b));
    // What the compiler concluded from the use comes first.
    const likely = declared?.t === "union" && !declared.of.every((m) => PLAIN.has(m.t)) ? declared.of.filter((m) => m.t !== "null" && m.t !== "undefined").flatMap(within) : [];
    const other = order.map((t): Option => (t === "record" ? record() : t === "list" ? members() : t === "map" ? table() : t === "str" && texts.length + this.texts.length > 0 ? { type: t, values: [...texts, ...(this.texts.length > 0 ? this.texts : USUAL_TEXTS)] } : { type: t }));
    const blind = likely.length === 0 && [...weight.values()].every((n) => n <= 0);
    return { ...(blind ? { blind } : {}), options: [...likely, ...other.filter((o) => !likely.some((l) => l.type === o.type && l.type !== "known"))], orNull: orNull || (likely.length > 0 && declared?.t === "union" && declared.of.some((m) => m.t === "null")) };
  }
}

/** The places that are in use when these options are picked. */
function reached(choices: readonly Choice[], picks: Picks): Choice[] {
  const out: Choice[] = [];
  const visit = (c: Choice): void => {
    out.push(c);
    const o = c.options[picks.get(c) ?? 0]!;
    if (o.of !== undefined) visit(o.of);
    for (const f of o.fields ?? []) visit(f.of);
  };
  choices.forEach(visit);
  return out;
}

function typeOf(c: Choice, picks: Picks, nulls: ReadonlySet<Choice>, left: ReadonlySet<object>): CanonicalType {
  const o = c.options[picks.get(c) ?? 0]!;
  const type = ((): CanonicalType => {
    switch (o.type) {
      case "known": return o.known!;
      case "list": return { t: "list", of: typeOf(o.of!, picks, nulls, left) };
      case "map": return { t: "map", key: { t: "str" }, value: typeOf(o.of!, picks, nulls, left), ...(o.object ? { object: true as const } : {}) };
      case "record": {
        const fields = o.fields!.map((f): ObjectField => ({ name: f.name, type: typeOf(f.of, picks, nulls, left), ...(left.has(f) ? { optional: true as const } : {}) }));
        return { t: "map", key: { t: "str" }, value: oneOf(fields.map((f) => f.type)), ...(o.fields!.some((f) => f.symbol) ? { object: true as const } : {}), fields };
      }
      default: return { t: o.type };
    }
  })();
  return nulls.has(c) ? oneOf([type, { t: "null" }]) : type;
}

function oneOf(types: readonly CanonicalType[]): CanonicalType {
  const seen = new Map(types.flatMap((t) => (t.t === "union" ? t.of : [t])).map((t) => [JSON.stringify(t), t]));
  return seen.size === 1 ? [...seen.values()][0]! : { t: "union", of: [...seen.values()] };
}

/** One value of what is picked; `none` is the place that gets null, `out` the property that is left out. */
function valueOf(c: Choice, picks: Picks, turn: number, special: { none?: Choice; out?: object } = {}): Canonical {
  if (special.none === c) return nul;
  const o = c.options[picks.get(c) ?? 0]!;
  switch (o.type) {
    case "known": return o.values?.[turn % o.values.length] ?? sampleOf(o.known!, turn);
    case "list": return list([0, 1, 2].map((i) => valueOf(o.of!, picks, turn + i, special)));
    // The keys are texts that other parameters get as well, so that a look-up finds one.
    case "map": return entriesOf([0, 1].map((i): [Canonical, Canonical] => [SAMPLES.str(turn + i), valueOf(o.of!, picks, turn + i, special)]), o);
    case "record": {
      const entries = o.fields!.filter((f) => f !== special.out).map((f, i): [string, Canonical] => [f.name, valueOf(f.of, picks, turn + i, special)]);
      return o.fields!.some((f) => f.symbol) ? object(entries) : map(entries.map(([k, v]): [Canonical, Canonical] => [str(k), v]));
    }
    default: return o.values?.[turn % o.values.length] ?? SAMPLES[o.type](turn);
  }
}

/** A small value of a declared type. */
function sampleOf(type: CanonicalType, turn: number): Canonical {
  if ((type.t === "str" || type.t === "int") && type.values !== undefined) return type.t === "str" ? str(type.values[turn % type.values.length]!) : int(type.values[turn % type.values.length]!);
  if (type.t === "union") {
    const of = type.of.filter((m) => m.t !== "null" && m.t !== "undefined");
    return of.length === 0 ? nul : sampleOf(of[turn % of.length]!, turn);
  }
  if (type.t === "float" || type.t === "bool" || (type.t === "str" && type.like === undefined) || (type.t === "int" && type.range === undefined)) return SAMPLES[type.t](turn);
  if (type.t === "list") return list((type.items ?? [type.of, type.of, type.of]).map((t, i) => sampleOf(t, turn + i)));
  if (type.t === "map" && type.fields !== undefined) return entriesOf(type.fields.map((f, i): [Canonical, Canonical] => [str(f.name), sampleOf(f.type, turn + i)]), type);
  if (type.t === "map" && type.key.t === "str") return entriesOf([0, 1].map((i): [Canonical, Canonical] => [SAMPLES.str(turn + i), sampleOf(type.value, turn + i)]), type);
  const signature: UnitSignature = { unit: { file: "", symbol: "" }, params: [{ name: "x", type }], returns: { t: "null" } };
  const cases = planCases(signature, { seed: 7, caseBudget: 12 }).cases.slice(-12);
  return cases[turn % Math.max(1, cases.length)]?.args[0] ?? nul;
}

/** What an error says that no code of the program wrote: the value was of the wrong kind. */
const WRONG_KIND = /^(?:TypeError|AttributeError|NoMethodError|NameError|KeyError|LookupError|ArgumentCountError|ErrorException|UnboundLocalError|timeout|FloatDomainError|FrozenError|Error)$/;
const WRONG_MESSAGE = /^(?:comparison of|can't convert|no implicit conversion|undefined method|wrong number of arguments|invalid value for|bad value for range|Unsupported operand|unsupported operand|Cannot read prop|Cannot access offset)|is not (?:iterable|a function|subscriptable|callable)/;

/** Whether a call printed something or changed one of its arguments. */
const hadEffect = (o: Exclude<ObservationView, { kind: "missing" }>, args: readonly Canonical[]): boolean =>
  o.stdout !== "" || o.mutated.some((m) => args[m.position] !== undefined && !canonicalEquals(oneNumber(m.value), oneNumber(args[m.position]!)));
/** The signature with every argument watched for changes: a function that returns nothing may still do something. */
const watched = (s: UnitSignature): UnitSignature => ({ ...s, params: s.params.map((p) => ({ ...p, mutable: true })) });
/** The least that a call is worth when it gave an answer: a value, a printed text or a changed argument. */
const ANSWER = 0.8;

/** How well a call went, from 0 (it cannot work with such a value) to 1. */
function worth(o: ObservationView | undefined, args: readonly Canonical[]): number {
  if (o === undefined || o.kind === "missing") return 0;
  if (o.kind === "throw") return WRONG_KIND.test(o.error.kind.replace(/^.*[.:\\]/, "")) || WRONG_MESSAGE.test(o.error.message) ? 0 : /^IndexError|StopIteration/.test(o.error.kind) ? 0.2 : 0.3;
  const broken = (v: Canonical): boolean =>
    v.t === "undefined" || (v.t === "float" && v.v === "nan") || (v.t === "str" && /undefined|\bNaN\b|\[object |function|\bNone\b|<\w+ object at/.test(v.v)) || ((v.t === "list" || v.t === "set") && v.v.some(broken)) || (v.t === "map" && v.v.some(([k, x]) => !isDigest(k) && (broken(k) || broken(x))));
  if ((o.value.t === "null" || o.value.t === "undefined") && hadEffect(o, args)) return ANSWER;
  if (broken(o.value)) return 0.1;
  return o.value.t === "null" ? 0.5 : 1;
}

/** Calls of the tests that are run to see which of them work. */
const MOST_ROWS = 200;
type Row = readonly (Canonical | undefined)[];

/**
 * What the tests pass for each parameter. A kind of value that the original only ever refuses, where another kind gets
 * an answer, is there to show the refusal: no port in a language with types has to take it.
 */
function acceptedValues(rows: readonly Row[], went: ReadonlyMap<Row, number>, count: number): Canonical[][] {
  return [...Array(count).keys()].map((i) => {
    const best = new Map<string, number>();
    for (const r of rows) if (r[i] !== undefined && !isLeftOut(r[i])) best.set(r[i].t, Math.max(best.get(r[i].t) ?? 0, went.get(r) ?? 1));
    const answered = Math.max(0, ...best.values()) >= ANSWER;
    return rows.flatMap((r) => {
      const v = r[i];
      if (v === undefined || isLeftOut(v)) return [];
      return !answered || best.get(v.t)! >= (v.t === "null" ? 0.5 : ANSWER) ? [v] : [];
    });
  });
}

const TURNS = 3;
const TRIES = 420;
/** Texts with what the program looks for, beside the usual samples. */
const LONGER_TEXTS = 24;

/** Folders that hold no file of the program itself. */
const NOT_THE_PROGRAM = /^(?:\..*|node_modules|__pycache__|venv|env|site-packages|dist|build|out|coverage|runs)$/;

/** Names of what is in a folder of installed libraries, and when one came or went; empty without the folder. */
function installedIn(dir: string): string {
  try {
    return `${dir} ${statSync(dir).mtimeMs} ${readdirSync(dir).join()}`;
  } catch {
    return "";
  }
}

/** The folders in which this Python finds its libraries, as far as their place is usual. */
export function pythonLibraries(python: string): string {
  const names = process.platform === "win32" ? [`${python}.exe`, python] : [python];
  const program = isAbsolute(python) ? python : (process.env.PATH ?? "").split(delimiter).flatMap((dir) => names.map((n) => pathOf(dir, n))).find((p) => existsSync(p));
  const homes = program === undefined ? [] : [dirname(program), dirname(dirname(program))];
  const below = (dir: string): string[] => {
    try {
      return readdirSync(pathOf(dir, "lib")).filter((d) => d.startsWith("python")).map((d) => pathOf(dir, "lib", d, "site-packages"));
    } catch {
      return [];
    }
  };
  return homes.flatMap((h) => [pathOf(h, "Lib", "site-packages"), ...below(h)]).map(installedIn).join();
}

/** The content of all files of a program whose names fit, and the libraries installed for it, as one digest. */
export function digestOf(root: string, file: RegExp): string {
  const hash = createHash("sha256");
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    hash.update(installedIn(pathOf(dir, "node_modules")));
    if (dirname(dir) === dir) break;
  }
  const visit = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = pathOf(dir, e.name);
      if (e.isDirectory() && e.name === "node_modules") hash.update(installedIn(path));
      else if (e.isDirectory() && !NOT_THE_PROGRAM.test(e.name)) visit(path);
      else if (e.isFile() && file.test(e.name)) hash.update(`\0${path}\0`).update(readFileSync(path));
    }
  };
  visit(resolve(root));
  return hash.digest("hex");
}

/** REWA's own code for this work, with the programs that run the original: another version may learn something else. */
let ownCode: string | undefined;
function codeStamp(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const folders = [here, ...["node", "python"].map((name) => pathOf(here, "..", "..", "..", "harness", name))];
  return (ownCode ??= folders.flatMap((dir) => readdirSync(dir).map((f) => ((s) => `${f}:${s.size}:${s.mtimeMs}`)(statSync(pathOf(dir, f))))).join());
}

/**
 * What an earlier command learned about the same program (`digest`) and question, or what `learn` finds now. It stays
 * in the user's cache folder. That nothing was found is kept as well: this takes the longest to find out.
 */
export async function kept(digest: string, question: unknown, learn: () => Promise<UnitSignature>): Promise<UnitSignature> {
  const key = createHash("sha256").update(JSON.stringify([codeStamp(), process.version, digest, question])).digest("hex").slice(0, 40);
  const file = pathOf(cacheFolder("rewa-learned"), `${key}.json`);
  let known: { signature?: UnitSignature; reason?: string } | undefined;
  try {
    known = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    // Not learned yet, or the folder was cleaned.
  }
  if (known?.reason !== undefined) throw new NoTypeFound(known.reason);
  if (known?.signature !== undefined) return known.signature;
  const keep = (value: { signature?: UnitSignature; reason?: string }): void => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      // Another process may read or write the same file.
      const own = `${file}.${process.pid}-${basename(file)}`;
      writeFileSync(own, JSON.stringify(value));
      renameSync(own, file);
    } catch {
      // Without it the next command learns again.
    }
  };
  // What this process remembers may come from before the change that made the question a new one.
  found.clear();
  try {
    const signature = await learn();
    keep({ signature });
    return signature;
  } catch (e) {
    if (e instanceof NoTypeFound && !(e instanceof TookTooLong)) keep({ reason: e.message });
    throw e;
  }
}

const found = new Map<string, Promise<UnitSignature>>();

/**
 * The signature with a type for every open place, found by calling the
 * original. Rejects with NoTypeFound when nothing REWA passed was right.
 */
export function learned(signature: UnitSignature, original: Original): Promise<UnitSignature> {
  const key = createHash("sha256").update(JSON.stringify([signature, original.text, original.calls])).digest("hex");
  const known = found.get(key) ?? learn(signature, original);
  found.set(key, known);
  return known;
}

/** The function that a text starts with: all of it, its parameters, and what stands behind them. */
export function definitionIn(text: string, name: string): { own: string; header: ReturnType<typeof parametersOf>; body: string } {
  const own = bodyFirst(text);
  // An arrow function has no name of its own: `(list) => list.sort()` in `sort` names it only in its body.
  const [named, bracket] = [own.indexOf(name), own.indexOf("(")];
  const at = named > 0 && (bracket < 0 || named < bracket) ? named : 0;
  // Where the header ends: at the bracket that closes the parameters, or with its line.
  const open = own.indexOf("(", at);
  const line = own.indexOf("\n", at);
  return { own, header: parametersOf(own.slice(at)), body: own.slice(open >= 0 && (line < 0 || open < line) ? argumentsAt(own, open).end : Math.max(0, line)) };
}

async function learn(declared: UnitSignature, original: Original): Promise<UnitSignature> {
  // A call that leaves an argument out says nothing about what it is when it is there.
  const signature = { ...declared, params: declared.params.map((p) => ({ ...p, type: whenGiven(p.type) })) };
  /** Parameters that nothing declares. */
  const undeclared = signature.params.flatMap((p, i) => (isOpen(p.type) || signature.inferred?.includes(p.name) ? [i] : []));
  const where = `${signature.unit.file}#${signature.unit.symbol}`;
  const all = original.text;
  const { own, header, body } = definitionIn(all, original.name);
  const end = Date.now() + MOST_MS;
  const script = original.script === true;
  const longer = lookedFor(all).slice(0, LONGER_TEXTS);
  const guesses = new Guesses({ text: all, script }, longer.length === 0 ? [] : [...USUAL_TEXTS, ...longer.map(str)]);
  /** Names of properties: "name", :name, name:, .name and { name }. */
  const names = new Set([...all.matchAll(/["'](\w+)["']|:(\w+)|\b(\w+):|\.(\w+)|(?<=[{,]\s*)(\w+)(?=\s*[,}=])/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5]!));
  /** Where a parameter stands in the code. */
  const placeOf = (name: string): Place => ({ expr: header.find((x) => x.name.replace(/^\$/, "") === name)?.name ?? name, scope: body });

  const free = watched({ ...signature, params: signature.params.map((p) => ({ ...p, type: closed(p.type) })), returns: closed(signature.returns) });
  const rows: Row[] = [...new Map(original.calls.map((r) => [JSON.stringify(r), r])).values()].map((r) => signature.params.map((p, i) => (r[i] === undefined ? undefined : asRecords(undeclared.includes(i) ? guesses.asRead(r[i], [placeOf(p.name)], names) : r[i], names))));
  const whole = rows.filter((r): r is Canonical[] => !r.includes(undefined)).slice(0, MOST_ROWS);
  const ran = whole.length === 0 ? [] : await original.run(free, whole.map((args): Case => ({ origin: "real", args })), ENV);
  const went = new Map<Row, number>(whole.map((r, k) => [r, worth(ran[k], r)]));
  const values = acceptedValues(rows, went, signature.params.length);

  /** Parameters whose type is a guess: neither the code nor a test says what they are. */
  const guessed: number[] = [];
  /** Parameters that a call may leave out and that nothing explains: no call gives them a value. */
  const silent: number[] = [];
  /** Those of them that the code calls. */
  const callbacks: string[] = [];
  const choices = signature.params.map((p, i): Choice => {
    // An object of which the code reads nothing.
    const bare = original.calls.some((r) => r[i]?.t === "map" && r[i].v.length > 0) && values[i]!.some((v) => v.t === "map" && v.object === true) ? NO_PROPERTIES : undefined;
    const raw = undeclared.includes(i) ? (typeShown(values[i]!) ?? bare ?? (isOpen(p.type) ? undefined : p.type)) : p.type;
    const shown = raw !== undefined && undeclared.includes(i) ? wholeNumbers(raw, values[i]!, script) : raw;
    if (shown !== undefined && shown.t !== "null") return { options: [{ type: "known", known: shown, ...(values[i]!.length === 0 ? {} : { values: values[i]! }) }], orNull: false };
    const place = placeOf(p.name);
    const formless = script && values[i]!.length === 0 ? formlessIn(place) : undefined;
    if (formless === "a function") {
      silent.push(i);
      callbacks.push(p.name);
      return NEVER;
    }
    if (formless !== undefined) throw new NoTypeFound(`${where}: ${p.name} is an object with methods of its own (${formless.methods.slice(0, 3).join(", ")}), and REWA passes only plain values. Compare it in a test of the port`);
    guessed.push(i);
    return guesses.choice([place], place.expr, 0, p.type, told(own, p.name) ?? given(header.find((x) => x.name === place.expr)?.given));
  });
  /** Calls of the tests that say everything beside the guesses, the ones that work best first. */
  const good = rows.filter((r) => r.every((v, i) => v !== undefined || guessed.includes(i))).sort((a, b) => (went.get(b) ?? 0) - (went.get(a) ?? 0));
  const best = good.filter((r) => (went.get(r) ?? 0) >= (went.get(good[0]!) ?? 0));

  /** The arguments of one try: those of a call in the tests that works, with a value of the picks for each guess. */
  const argsOf = (picks: Picks, turn: number, special?: { none?: Choice; out?: object }): Canonical[] =>
    choices.map((c, i) => (guessed.includes(i) ? undefined : best[turn % Math.max(1, best.length)]?.[i]) ?? valueOf(c, picks, turn + i, special));
  /** Whether a try ever gave an answer, and whether all of them ended in an error. */
  let answered = [...went.values()].some((w) => w >= ANSWER);
  let failed = [...ran].every((o) => o?.kind !== "return");
  /** What came back where a result has no form in another language. */
  let formless: string | undefined;
  const note = (seen: readonly (ObservationView | undefined)[]): void => {
    for (const o of seen) if (o?.kind === "throw" && o.error.kind === NO_FORM) formless ??= o.error.message;
  };
  note(ran);
  const tried = async (cases: readonly Canonical[][]): Promise<number[]> => {
    const seen = await original.run(free, cases.map((args): Case => ({ origin: "generated", args })), TRYING);
    note(seen);
    const all = cases.map((args, k) => worth(seen[k], args));
    answered ||= all.some((w) => w >= ANSWER);
    failed &&= seen.every((o) => o?.kind !== "return");
    return all;
  };
  /** How well each way of picking works. */
  const score = async (list: readonly Picks[]): Promise<number[]> => {
    const turns = [...Array(TURNS).keys()];
    const each = await tried(list.flatMap((picks) => turns.map((turn) => argsOf(picks, turn))));
    return list.map((_, k) => turns.reduce((sum, turn) => sum + each[k * TURNS + turn]!, 0) / TURNS);
  };
  const steps = (picks: Picks): number => reached(choices, picks).reduce((sum, c) => sum + (picks.get(c) ?? 0), 0);

  let top: { picks: Picks; score: number } = { picks: new Map(), score: guessed.length === 0 ? 1 : (await score([new Map()]))[0]! };
  const improve = async (list: readonly Picks[]): Promise<boolean> => {
    const before = top;
    const scores = await score(list);
    list.forEach((picks, k) => {
      if (scores[k]! > top.score + 0.02 || (scores[k]! > top.score - 0.02 && top !== before && steps(picks) < steps(top.picks))) top = { picks, score: scores[k]! };
    });
    return top !== before;
  };
  const inTime = (): boolean => Date.now() < end;
  if (top.score < 0.99 && inTime()) {
    await improve(others(choices));
    for (let round = 0; round < 3 && top.score < 0.99 && inTime(); round++) {
      const near = reached(choices, top.picks).flatMap((c) => c.options.flatMap((_, k): Picks[] => (k === (top.picks.get(c) ?? 0) ? [] : [new Map([...top.picks, [c, k]])])));
      if (near.length === 0 || !(await improve(near.slice(0, TRIES)))) break;
    }
  }
  const symbol = original.called ?? signature.unit.symbol;
  const notFound = (what: string, which: readonly number[] = guessed): NoTypeFound =>
    new NoTypeFound(`${where}: nothing declares what ${listed(which.map((i) => signature.params[i]!.name))} ${which.length === 1 ? "is" : "are"}, and ${what}. Declare the types${original.declareIn === undefined ? "" : ` in ${original.declareIn}`}, or call ${symbol} with ${which.length === 1 ? "a real value" : "real values"} in a test. Then run the same command again`);
  /** Nothing that has a form ever came back. */
  const onlyFormless = (): void => {
    if (failed && formless !== undefined) throw new NoTypeFound(`${where}: ${givesBack(formless)}`);
  };
  /** A function that needs what it calls gives nothing but errors without it. */
  const withoutCallbacks = (): void => {
    if (failed && callbacks.length > 0) throw new NoTypeFound(`${where}: ${listed(callbacks)} ${callbacks.length === 1 ? "is a function" : "are functions"}, which REWA cannot hand from one language to another, and ${symbol} fails without ${callbacks.length === 1 ? "it" : "them"}. Compare it in a test of the port`);
  };
  onlyFormless();
  if (top.score < 0.1) withoutCallbacks();
  if (top.score < 0.1 && !inTime()) throw new TookTooLong(`${notFound(`REWA stopped after ${MOST_MS / 1000} seconds of trying`).message}`);
  if (top.score < 0.1) throw notFound(`${symbol} failed with everything REWA passed`);

  // A guess for which nothing in the code speaks has to show in the answers. One that changes nothing is not used, or is of the wrong kind.
  const blind = guessed.filter((i) => choices[i]!.blind === true);
  if (blind.length > 0) {
    const pairs = blind.flatMap((i) => [...Array(TURNS).keys()].map((turn) => [i, argsOf(top.picks, turn), argsOf(top.picks, turn).map((v, k) => (k === i ? valueOf(choices[i]!, top.picks, turn + i + 1) : v))] as const));
    const seen = await original.run(free, pairs.flatMap(([, a, b]) => [a, b]).map((args): Case => ({ origin: "generated", args })), ENV);
    // A method may answer nothing and leave its object with something else.
    const said = (o: ObservationView | undefined): string => JSON.stringify(o === undefined || o.kind === "missing" ? null : [o.kind === "return" ? o.value : o.error.kind, o.stdout, o.mutated.find((m) => m.position === signature.calls)?.value]);
    const idle = blind.filter((i) => pairs.every(([k], n) => k !== i || said(seen[2 * n]) === said(seen[2 * n + 1])));
    const needed = idle.filter((i) => !mayBeLeftOut(declared.params[i]!.type));
    if (needed.length > 0) throw notFound(`no value REWA tried changes what ${symbol} gives`, needed);
    for (const i of idle) {
      silent.push(i);
      guessed.splice(guessed.indexOf(i), 1);
      choices[i] = NEVER;
    }
  }

  // Null, and properties that may be missing: only where the code asks about them, and when it then has an answer.
  const nulls = new Set<Choice>();
  const left = new Set<object>();
  const maybe = reached(choices, top.picks);
  const asked: { none?: Choice; out?: object }[] = [
    ...maybe.filter((c) => c.orNull).map((none) => ({ none })),
    ...maybe.flatMap((c) => c.options[top.picks.get(c) ?? 0]!.fields?.filter((f) => f.optional).map((out) => ({ out })) ?? []),
  ];
  if (asked.length > 0) {
    const each = await tried(asked.map((special) => argsOf(top.picks, 0, special)));
    asked.forEach((a, k) => {
      if (each[k]! < 0.3) return;
      if (a.none !== undefined) nulls.add(a.none);
      if (a.out !== undefined) left.add(a.out);
    });
  }
  const params = declared.params.map((p, i) => {
    if (!undeclared.includes(i)) return p;
    if (silent.includes(i)) return { ...p, type: { t: "undefined" as const } };
    const type = wholeNumbers(typeOf(choices[i]!, top.picks, nulls, left), values[i]!, script);
    return { ...p, type: mayBeLeftOut(p.type) ? orLeftOut(type) : type };
  });
  // A guess that nothing answers has no support: no port in a language with types could be right for it.
  const supported = (): void => {
    if (guessed.length > 0 && !answered) throw notFound(`${symbol} gave nothing but ${failed ? "errors" : "null"} for everything REWA passed`);
  };
  const omitted = [...(signature.omitted ?? []), ...silent.map((i) => signature.params[i]!.name).map((name) => (callbacks.includes(name) ? `${name} (a function has no form in another language)` : name))];
  const found: UnitSignature = { ...signature, params, returns: free.returns, ...(omitted.length > 0 ? { omitted } : {}), ...(undeclared.length > 0 ? { inferred: [...new Set([...(signature.inferred ?? []), ...undeclared.map((i) => signature.params[i]!.name)])] } : {}) };
  if (!isOpen(signature.returns)) {
    supported();
    return found;
  }
  // Small values: with a large one, a function that counts up to it would not come back. Then an empty one in every place, and a length below zero.
  const rng = new Prng(23);
  const turns = Math.max(10, 5 + longer.length);
  const made = [...Array(Math.max(32, 3 * turns)).keys()].map((): Case => ({ origin: "generated", args: choices.map((c) => valueOf(c, top.picks, rng.intIn(0, turns - 1))) }));
  const withOne = (i: number, value: Canonical): Case => ({ origin: "generated", args: argsOf(top.picks, 0).map((v, k) => (k === i ? value : v)) });
  const edges = params.flatMap((p, i) => silent.includes(i) ? [] : [withOne(i, emptyOf(p.type)), ...(whenGiven(p.type).t === "int" ? [withOne(i, int(-1))] : []), ...(mayBeLeftOut(p.type) ? [withOne(i, undef)] : [])]);
  const real = whole.slice(0, 100).map((args): Case => ({ origin: "real", args: [...args] }));
  const cases = [...real, ...made, ...edges];
  const seen = await original.run(watched(found), cases, { ...ENV, vars: { REWA_LEARN: "1" } });
  note(seen);
  answered ||= seen.some((o, k) => worth(o, cases[k]!.args) >= ANSWER);
  failed &&= seen.every((o) => o?.kind !== "return");
  onlyFormless();
  withoutCallbacks();
  supported();
  // What the function answers: the type of what it returned for values of its types.
  const answers = asAnswers(seen.flatMap((o) => (o?.kind === "return" ? [script ? oneNumber(o.value) : o.value] : [])), names);
  return { ...found, returns: oneNumberType(typeShown(answers, closed(OPEN)) ?? closed(found.returns)) };
}

/** An object of a class in the program or its tests, with a call on it. A value that is not written out is undefined. */
export interface ObjectRow {
  made: Row;
  before: readonly { name: string; args: Row }[];
  /** Without it the object is only made. */
  name?: string;
  args: Row;
  /** The class of an object that stands where a value of `args` is not written out, by its place. */
  objects?: Readonly<Record<number, string>>;
}

/** A class whose types nobody declares. */
export interface ClassOriginal extends Pick<Original, "declareIn" | "script" | "run"> {
  owner: string;
  /** The name of the constructor in the text of the class. */
  constructorName: string;
  /** The object alone, as the symbol `Range.`: the parameters of the constructor, and as the result what the object shows and answers. */
  made: UnitSignature;
  /** Each method with its own parameters. */
  methods: ReadonlyMap<string, UnitSignature>;
  rows: readonly ObjectRow[];
  /** The text of a method, or of the constructor, and then of everything it uses. */
  text(method?: string): string;
}

export interface LearnedClass {
  methods: Map<string, UnitSignature>;
  /** Why REWA cannot call the others. */
  lost: Map<string, string>;
}

/** The error of a runner for a result that holds an object of a class. */
export const NO_FORM = "RewaNoForm";
/** Why a function that gives such a result is not compared. */
const givesBack = (form: string): string => (form === "function" ? "it gives back a function, which has no form in another language" : `it gives back an object of the class ${form}, and REWA compares only plain values`) + ". Compare it in a test of the port";
/** What a runner tells of an object beside its values while types are looked up: a digest of all it holds, and the names of values without a form. */
const DIGEST = "";
const FORMLESS = "-";
/** What an object holds inside may well be nothing: that says nothing against the values it was made with. */
const isDigest = (k: Canonical): boolean => k.t === "str" && k.v === DIGEST;
/** Methods that take away what others put in: they do not prepare an object. */
const TAKES_AWAY = /^(?:delete|remove|clear|reset|pop|shift|close|end|stop|dispose|destroy|discard)/i;
const OBJECTS = 24;

/** Whether a type is a table with fractions as its keys, which no other language can look up. */
const byNumber = (t: CanonicalType): boolean => (t.t === "union" ? t.of.some(byNumber) : t.t === "map" && t.object !== true && (t.key.t === "union" ? t.key.of : [t.key]).some((k) => k.t === "float"));
/** At most `most` of a list, taken from all parts of it: tests of one kind stand together. */
const evenly = <T>(all: readonly T[], most: number): T[] => (all.length <= most ? [...all] : [...Array(most).keys()].map((i) => all[Math.floor((i * all.length) / most)]!));
/** Null, or a list that was always empty. */
const givesNothing = (t: CanonicalType): boolean => (t.t === "union" ? t.of.every(givesNothing) : t.t === "null" || t.t === "undefined" || (t.t === "list" && JSON.stringify(t.of) === JSON.stringify(closed(OPEN))));
const fieldsType = (fields: ObjectField[]): CanonicalType => ({ t: "map", key: { t: "str" }, value: fields.length === 0 ? { t: "null" } : oneOf(fields.map((f) => f.type)), object: true, fields });
/** A call before the one that counts: `{ ".": "add", item: ... }`. */
export const stepType = (name: string, params: readonly { name: string; type: CanonicalType }[]): CanonicalType => fieldsType([{ name: ".", type: { t: "str", values: [name] } }, ...params.map((p) => ({ name: p.name, type: p.type }))]);
/** The arguments of a row, with every one that the call leaves out. */
export const padded = (args: Row, count: number): Row => [...Array(count).keys()].map((i) => (i < args.length ? args[i] : undef));

/** Calls that are borrowed for one method. */
const BORROWED = 40;

/**
 * The rows with calls for the methods that no test calls: a parameter gets the values that tests pass under the same
 * name to the constructor or to another method. What `new Range(range)` takes is right for `parse(range)` as well.
 */
export function withBorrowed(rows: readonly ObjectRow[], made: readonly string[], methods: ReadonlyMap<string, readonly string[]>): ObjectRow[] {
  const named = new Map<string, Map<string, Canonical>>();
  const note = (params: readonly string[], args: Row): void => args.forEach((v, i) => {
    if (v !== undefined && !isLeftOut(v) && v.t !== "null" && params[i] !== undefined) named.set(params[i], (named.get(params[i]) ?? new Map<string, Canonical>()).set(JSON.stringify(v), v));
  });
  for (const r of rows) {
    note(made, r.made);
    for (const c of [...r.before, ...(r.name === undefined ? [] : [{ name: r.name, args: r.args }])]) note(methods.get(c.name) ?? [], c.args);
  }
  const objects = [...new Map(rows.filter((r) => !r.made.includes(undefined)).map((r) => [JSON.stringify(r.made), r.made])).values()];
  return [...rows, ...[...methods].flatMap(([name, params]): ObjectRow[] => {
    const values = params.map((p) => [...(named.get(p)?.values() ?? [])]);
    if (params.length === 0 || objects.length === 0 || values.some((v) => v.length === 0) || rows.some((r) => r.name === name && r.args.length > 0)) return [];
    return [...Array(Math.min(BORROWED, Math.max(objects.length, ...values.map((v) => v.length)))).keys()].map((k) => ({ made: objects[k % objects.length]!, before: [], name, args: values.map((v) => v[k % v.length]!) }));
  })];
}

/** Calls on objects of the tests that REWA puts together from several tests. */
const MIXED = 120;

/**
 * Real_Inputs of a method, from the objects and calls in the tests: each as it stands there, and then objects of one
 * test with the calls of others before the one that counts. Most random values make no object of a class that checks
 * what it gets, and a mistake may show only after several calls.
 */
export function objectCases(rows: readonly ObjectRow[], signature: UnitSignature): { cases: Case[]; skipped: number } {
  const at = signature.calls!;
  const [, method] = signature.unit.symbol.split(".");
  const [made, own] = [signature.params.slice(0, at), signature.params.slice(at + 1)];
  const before = signature.params[at]!.type;
  const steps = new Map((before.t === "list" && before.of.t === "union" ? before.of.of : []).flatMap((s) => (s.t === "map" && s.fields?.[0]?.type.t === "str" ? [[s.fields[0].type.values![0]!, s.fields.slice(1)] as const] : [])));
  const fit = (args: Row, params: readonly { type: CanonicalType }[]): Canonical[] | undefined => {
    const given = args.length > params.length ? [undefined] : padded(args, params.length).map((v, i) => (v === undefined ? undefined : fitted(v, params[i]!.type)));
    return given.includes(undefined) ? undefined : (given as Canonical[]);
  };
  const cases = new Map<string, Case>();
  const add = (args: Canonical[]): void => void cases.set(JSON.stringify(args), { origin: "real", args });
  const [objects, calls, given] = [new Map<string, Canonical[]>(), new Map<string, ObjectRow["before"][number]>(), new Map<string, Canonical[]>()];
  let skipped = 0;
  for (const r of rows) {
    const [object, args] = [fit(r.made, made), fit(r.args, own)];
    if (object !== undefined) objects.set(JSON.stringify(object), object);
    if (r.name !== undefined && steps.has(r.name)) calls.set(JSON.stringify([r.name, r.args]), { name: r.name, args: r.args });
    // An object that is only made is one more to call a method without arguments on.
    if ((r.name ?? method) !== method) continue;
    if (args !== undefined) given.set(JSON.stringify(args), args);
    if (object !== undefined && args !== undefined) add([...object, stepsOf(r.before, steps), ...args]);
    else if (r.name === method) skipped++;
  }
  const [everyObject, everyCall, everyArgs] = [[...objects.values()], [...calls.values()], [...given.values()]];
  const rng = new Prng(29);
  const one = <T>(xs: readonly T[]): T => xs[rng.intIn(0, xs.length - 1)]!;
  if (everyObject.length > 0 && everyArgs.length > 0) {
    for (let n = 0; n < MIXED; n++) add([...one(everyObject), stepsOf(everyCall.length === 0 ? [] : [...Array(rng.intIn(0, 4)).keys()].map(() => one(everyCall)), steps), ...one(everyArgs)]);
  }
  return { cases: [...cases.values()], skipped };
}

/** The calls before, as far as they are written out and REWA can make them. */
export function stepsOf(before: ObjectRow["before"], known: ReadonlyMap<string, readonly { name: string; type: CanonicalType }[]>): Canonical {
  return list(before.flatMap(({ name, args }): Canonical[] => {
    const params = known.get(name);
    const given = params === undefined ? [] : padded(args, params.length).map((v, i) => (v === undefined ? undefined : fitted(v, params[i]!.type)));
    if (params === undefined || args.length > params.length || given.includes(undefined)) return [];
    return [object([[".", str(name)], ...params.map((p, i): [string, Canonical] => [p.name, given[i]!])])];
  }));
}

/**
 * The methods of a class with a type for every open place. First what makes an object, from the calls in the tests and
 * by trying; then each method on such objects. A method that answers nothing on a new object is tried again on one that
 * others have filled. What the object showed on the way are the types of what it shows.
 */
export function learnedClass(o: ClassOriginal): Promise<LearnedClass> {
  // Several adapters of one command ask for the same class at the same time.
  const key = createHash("sha256").update(JSON.stringify([o.owner, o.made, [...o.methods], o.rows, o.text()])).digest("hex");
  const known = classes.get(key) ?? learnClass(o);
  classes.set(key, known);
  return known;
}
const classes = new Map<string, Promise<LearnedClass>>();

async function learnClass(o: ClassOriginal): Promise<LearnedClass> {
  const [methods, lost] = [new Map<string, UnitSignature>(), new Map<string, string>()];
  const at = o.made.params.length;
  const states: Extract<Canonical, { t: "map" }>[] = [];
  /** What a new object shows: a property that only a method fills is part of how the class works inside. */
  const own = new Set<string>();
  const withObjects = new Set<string>();
  const formless = new Set<string>();
  /** Keeps what a run shows of its objects, and tells the class of an object that a method gave back. */
  const watch = (gives: { object?: string }): Original["run"] => async (s, cases, env) => {
    const seen = await o.run(s, cases, env);
    for (const x of seen) {
      if (x === undefined || x.kind === "missing") continue;
      if (x.kind === "throw" && x.error.kind === NO_FORM) gives.object ??= x.error.message;
      const after = x.mutated.find((m) => m.position === at)?.value;
      const shown = s.params.length === at ? (x.kind === "return" ? x.value : undefined) : after?.t === "list" ? after.v[0] : undefined;
      if (shown?.t !== "map" || !shown.v.some(([k]) => k.t === "str" && k.v === DIGEST)) continue;
      for (const [k, v] of shown.v) if (k.t === "str" && k.v === FORMLESS && v.t === "list") for (const n of v.v) formless.add((n as { v: string }).v);
      states.push(shown);
      if (s.params.length === at) for (const [k] of shown.v) own.add((k as { v: string }).v);
    }
    return seen;
  };
  const how = { ...(o.declareIn === undefined ? {} : { declareIn: o.declareIn }), ...(o.script === undefined ? {} : { script: o.script }) };
  const madeRows = o.rows.filter((r) => r.made.length <= at).map((r) => padded(r.made, at));
  const none = (reason: string): LearnedClass => ({ methods, lost: new Map([...o.methods.keys()].map((name) => [name, `REWA cannot make an object of ${o.owner}: ${reason}`])) });
  let made: UnitSignature;
  try {
    made = await learn(o.made, { ...how, text: o.text(), name: o.constructorName, called: `new ${o.owner}`, calls: madeRows, run: watch({}) });
  } catch (e) {
    if (!(e instanceof NoTypeFound)) throw e;
    return none(e.message.replace(/^[^:]*: /, ""));
  }
  const tried = evenly([...new Map([...madeRows.filter((r): r is Canonical[] => !r.includes(undefined)), ...(at === 0 ? [[]] : planCases(made, { seed: 7, caseBudget: 40 }).cases.map((c) => [...c.args]))].map((args) => [JSON.stringify(args), args])).values()], MOST_ROWS);
  // What the tries with other types left in an object says nothing about it.
  states.length = 0;
  own.clear();
  const worked = await watch({})(made, tried.map((args): Case => ({ origin: "generated", args })), ENV);
  const working = tried.filter((_, i) => worked[i]?.kind === "return");
  const objects = evenly(working, OBJECTS);
  if (objects.length === 0) return none(`everything REWA tried ended in an error. Write new ${o.owner}(...) with real values in a test. Then run the same command again`);

  const params = made.params.map((p) => ({ ...p, name: `new ${p.name}` }));
  const known = (): Map<string, UnitSignature["params"]> => new Map([...methods].map(([name, s]) => [name, s.params.slice(at + 1)]));
  const signatureOf = (name: string, own: UnitSignature): UnitSignature => {
    const steps = [...known()].map(([step, ps]) => stepType(step, ps));
    const omitted = [...(made.omitted ?? []).map((n) => `new ${n}`), ...(own.omitted ?? []).filter((n) => !n.startsWith("new "))];
    return { ...own, unit: { file: o.made.unit.file, symbol: `${o.owner}.${name}` }, params: [...params, { name: "calls", type: { t: "list", of: steps.length === 0 ? { t: "null" } : { t: "union", of: steps } }, mutable: true }, ...own.params], calls: at, ...(omitted.length > 0 ? { omitted } : {}) };
  };
  for (let round = 0; round < 2; round++) {
    // Values that other parameters get as well, so that a look-up finds one.
    const filled = [...known()].filter(([name, ps]) => ps.length > 0 && !TAKES_AWAY.test(name)).flatMap(([name, ps]) => [0, 1, 2, 3, 4].map((turn) => ({ name, args: ps.map((p, i) => sampleOf(whenGiven(p.type), turn + i)) })));
    if (round > 0 && filled.length === 0) break;
    const putThere = (param: string): Canonical[] => filled.flatMap(({ name, args }) => known().get(name)!.flatMap((p, i) => (p.name === param ? [args[i]!] : [])));
    for (const [name, own] of o.methods) {
      // A method that gave nothing on a new object may find something in a filled one.
      const before = methods.get(name);
      if (withObjects.has(name)) continue;
      if (before !== undefined && !(round > 0 && givesNothing(before.returns))) continue;
      const rows = o.rows.filter((r) => r.name === name && r.args.length <= own.params.length && r.made.length <= at);
      const objectAt = own.params.map((_, i) => rows.find((r) => r.objects?.[i] !== undefined)?.objects![i]);
      const only = own.params.findIndex((_, i) => objectAt[i] !== undefined && !rows.some((r) => r.args[i] !== undefined && !isLeftOut(r.args[i])));
      if (only >= 0) {
        withObjects.add(name);
        lost.set(name, `it takes an object of the class ${objectAt[only]} as ${own.params[only]!.name}, and REWA passes only plain values. Compare it in a test of the port`);
        continue;
      }
      const past = stepsOf(filled, known());
      const calls = [...rows.map((r) => [...padded(r.made, at), stepsOf(r.before, known()), ...padded(r.args, own.params.length)]), ...objects.flatMap((made, k): Row[] => [
        ...(k % 2 === 1 || round === 0 ? [[...made, list([]), ...own.params.map(() => undefined)]] : []),
        // In a filled object, what a parameter of the same name put there.
        ...(round === 0 ? [] : [[...made, past, ...own.params.map((p) => putThere(p.name)[k % 5])]]),
      ])];
      const gives: { object?: string } = {};
      try {
        const found = await learn(signatureOf(name, own), { ...how, text: o.text(name), name, calls, run: watch(gives) });
        if (gives.object === undefined) {
          const omitted = [...(found.omitted ?? []), ...objectAt.flatMap((of, i) => (of === undefined ? [] : [`${own.params[i]!.name} as ${of}`]))];
          methods.set(name, { ...found, ...(omitted.length > 0 ? { omitted } : {}) });
          lost.delete(name);
        }
      } catch (e) {
        if (!(e instanceof NoTypeFound)) throw e;
        if (before === undefined) lost.set(name, e.message.replace(/^[^:]*: /, ""));
      }
      if (gives.object === undefined) continue;
      withObjects.add(name);
      methods.delete(name);
      lost.set(name, givesBack(gives.object));
    }
  }
  states.splice(working.length);
  for (const [name, s] of methods) {
    const sig = signatureOf(name, { ...s, params: s.params.slice(at + 1) });
    const random = planCases(sig, { seed: 7, caseBudget: 20 }).cases.slice(-40).map((c, k): Case => ({ ...c, args: [...objects[k % objects.length]!, ...c.args.slice(at)] }));
    await watch({})(sig, [...evenly(objectCases(o.rows, sig).cases, 60), ...random], ENV);
  }
  const seen = new Map<string, Canonical[]>();
  for (const s of states) for (const [k, v] of s.v) if (k.t === "str" && k.v !== DIGEST && k.v !== FORMLESS && !k.v.endsWith("()")) seen.set(k.v, [...(seen.get(k.v) ?? []), o.script === true ? oneNumber(v) : v]);
  // An object often keeps the options it was made with: every property that a test gives them belongs to their type.
  made.params.forEach((p, i) => {
    const values = seen.get(p.name);
    if (values?.some((v) => v.t === "map" && v.object === true)) seen.set(p.name, [...values, ...madeRows.flatMap((r) => (r[i]?.t === "map" ? [r[i]] : []))]);
  });
  const shown = [...seen].filter(([name]) => own.has(name) && !formless.has(name)).map(([name, values]): ObjectField => ({ name, type: oneNumberType(typeShown(values, closed(OPEN)) ?? { t: "list", of: closed(OPEN) }) }))
    .filter((f) => !byNumber(f.type));
  const inferred = (made.inferred ?? []).map((name) => `new ${name}`);
  for (const [name, s] of methods) {
    const all = signatureOf(name, { ...s, params: s.params.slice(at + 1) });
    const names = [...inferred, ...(s.inferred ?? [])];
    methods.set(name, { ...all, params: all.params.map((p, i) => (i === at ? { ...p, after: { t: "list", of: fieldsType(shown) } } : p)), ...(names.length > 0 ? { inferred: names } : {}) });
  }
  return { methods, lost };
}

/** The choice for a parameter that no call gives. */
const NEVER: Choice = { options: [{ type: "known", known: { t: "undefined" }, values: [undef] }], orNull: false };
const NO_PROPERTIES: CanonicalType = { t: "map", key: { t: "str" }, value: { t: "null" }, object: true, fields: [] };

/** A value of a test as its learned type takes it: without properties that the code never reads; undefined when it is of a kind that the original refuses. */
export function fitted(v: Canonical, type: CanonicalType): Canonical | undefined {
  const t = type.t === "union" ? type.of.find((m) => m.t === v.t) : type;
  if (t?.t !== v.t) return (v.t === "int" || v.t === "float") && (type.t === "union" ? type.of : [type]).some((m) => m.t === "int" || m.t === "float") ? v : undefined;
  if (v.t !== "map" || t.t !== "map" || t.fields === undefined) return v;
  const known = new Map(t.fields.map((f) => [f.name, f.type]));
  return { ...v, v: v.v.flatMap(([k, x]): [Canonical, Canonical][] => ((of) => (of === undefined || (isLeftOut(x) && !mayBeLeftOut(of)) ? [] : [[k, fitted(x, of) ?? x]]))(k.t === "str" ? known.get(k.v) : undefined)) };
}

/** A whole number of a value that nothing declares: mostly non-negative, so it fits an unsigned port as well as a signed one, with a few small negatives to catch a port that mishandles them. JavaScript numbers keep to the integers a double holds exactly. */
const wholeInt = (script: boolean): CanonicalType => ({ t: "int", range: { min: "-10", max: script ? "9007199254740991" : "9223372036854775807" } });

/** A number a test passes as a float that is a whole number a double holds exactly. */
const wholeFloat = (v: Extract<Canonical, { t: "float" }>): boolean => {
  const n = Number(v.v);
  return Number.isSafeInteger(n) && !Object.is(n, -0);
};

/** The whole numbers a value that nothing declares is given: a float that every value shows as whole becomes an int, and every int is kept to whole numbers that fit a port's integer type. */
function wholeNumbers(type: CanonicalType, values: readonly Canonical[], script: boolean): CanonicalType {
  switch (type.t) {
    case "int":
      return wholeInt(script);
    case "float": {
      const numbers = values.flatMap((v) => (v.t === "float" || v.t === "int" ? [v] : []));
      // In JavaScript a number is one kind: a value that every test passes as a whole number can be tried as an int.
      return script && numbers.length > 0 && numbers.every((v) => v.t === "int" || wholeFloat(v)) ? wholeInt(script) : type;
    }
    case "union": {
      const of = type.of.map((m) => wholeNumbers(m, values, script));
      const once = [...new Map(of.map((m) => [JSON.stringify(m), m])).values()];
      return once.length === 1 ? once[0]! : { ...type, of: once };
    }
    case "list": {
      const items = values.flatMap((v) => (v.t === "list" ? v.v : []));
      return { ...type, of: wholeNumbers(type.of, items, script), ...(type.items === undefined ? {} : { items: type.items.map((t, i) => wholeNumbers(t, items.filter((_, k) => k === i), script)) }) };
    }
    case "set":
      return { ...type, of: wholeNumbers(type.of, values.flatMap((v) => (v.t === "set" ? v.v : [])), script) };
    case "map": {
      const entries = values.flatMap((v) => (v.t === "map" ? v.v : []));
      const field = (name: string): Canonical[] => entries.flatMap(([k, x]) => (k.t === "str" && k.v === name ? [x] : []));
      return { ...type, key: wholeNumbers(type.key, entries.map(([k]) => k), script), value: wholeNumbers(type.value, entries.map(([, x]) => x), script), ...(type.fields === undefined ? {} : { fields: type.fields.map((f) => ({ ...f, type: wholeNumbers(f.type, field(f.name), script) })) }) };
    }
    default:
      return type;
  }
}

/** A result that is sometimes 0 and sometimes 0.5 is one number, not one of two types. */
function oneNumberType(t: CanonicalType): CanonicalType {
  switch (t.t) {
    case "union": {
      if (JSON.stringify(t) === JSON.stringify(closed(OPEN))) return t;
      const of = t.of.some((m) => m.t === "float") ? t.of.filter((m) => m.t !== "int") : t.of;
      return of.length === 1 ? oneNumberType(of[0]!) : { t: "union", of: of.map(oneNumberType) };
    }
    case "list": return { ...t, of: oneNumberType(t.of) };
    case "set": return { t: "set", of: oneNumberType(t.of) };
    case "map": return { ...t, key: oneNumberType(t.key), value: oneNumberType(t.value), ...(t.fields === undefined ? {} : { fields: t.fields.map((f) => ({ ...f, type: oneNumberType(f.type) })) }) };
    default: return t;
  }
}

/** JavaScript writes 2 for 2.0. */
function oneNumber(v: Canonical): Canonical {
  if (v.t === "int") return float(Number(v.v));
  if (v.t === "list" || v.t === "set") return { ...v, v: v.v.map(oneNumber) };
  return v.t === "map" ? { ...v, v: v.v.map(([k, x]): [Canonical, Canonical] => [k, oneNumber(x)]) } : v;
}

function emptyOf(type: CanonicalType): Canonical {
  const t = type.t === "union" ? (type.of.find((m) => m.t !== "null") ?? type) : type;
  switch (t.t) {
    case "list": return list([]);
    case "str": return str("");
    case "int": return int(0);
    case "float": return float(0);
    case "map": return t.fields === undefined ? map([]) : sampleOf(t, 0);
    default: return sampleOf(type, 0);
  }
}

/** A dictionary whose keys are names in the code is a record. */
function asRecords(v: Canonical, names: ReadonlySet<string>): Canonical {
  if (v.t === "list" || v.t === "set") return { ...v, v: v.v.map((x) => asRecords(x, names)) };
  if (v.t !== "map") return v;
  const entries = v.v.map(([k, x]): [Canonical, Canonical] => [k, asRecords(x, names)]);
  const record = v.object === true || (entries.length > 0 && entries.every(([k]) => k.t === "str" && names.has(k.v)));
  return record ? { t: "map", v: entries, object: true } : { t: "map", v: entries };
}

/** So many objects with the same keys show that these do not come out of the input. */
const SAME_KEYS = 3;

/** The answers of a function, in which an object with keys out of the input is a table. Properties are what the code names, and what every answer has. */
function asAnswers(values: readonly Canonical[], names: ReadonlySet<string>): Canonical[] {
  const keysOf = (v: Extract<Canonical, { t: "map" }>): string => v.v.map(([k]) => (k.t === "str" ? k.v : "")).sort().join("\0");
  /** The keys of all objects that stand at one place of an answer. */
  const places = new Map<string, string[]>();
  const visit = (v: Canonical, at: string): void => {
    if (v.t === "list" || v.t === "set") v.v.forEach((x) => visit(x, `${at}[]`));
    if (v.t !== "map") return;
    places.set(at, [...(places.get(at) ?? []), keysOf(v)]);
    for (const [k, x] of v.v) visit(x, `${at}.${k.t === "str" ? k.v : ""}`);
  };
  values.forEach((v) => visit(v, ""));
  const told = (v: Canonical, at: string): Canonical => {
    if (v.t === "list" || v.t === "set") return { ...v, v: v.v.map((x) => told(x, `${at}[]`)) };
    if (v.t !== "map") return v;
    const entries = v.v.map(([k, x]): [Canonical, Canonical] => [k, told(x, `${at}.${k.t === "str" ? k.v : ""}`)]);
    const all = places.get(at) ?? [];
    const named = v.v.every(([k]) => k.t === "str" && names.has(k.v));
    const record = v.object === true ? named || (all.length >= SAME_KEYS && new Set(all).size === 1) : named && entries.length > 0;
    return record ? { t: "map", v: entries, object: true } : { t: "map", v: entries };
  };
  return values.map((v) => told(v, ""));
}

/** The first definition of a text: everything up to the next line that starts as far left. */
function bodyFirst(text: string): string {
  const lines = text.split("\n");
  const deep = (l: string): number => l.length - l.trimStart().length;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() !== "" && deep(l) <= deep(lines[0]!) && !/^\s*[)\]}{]/.test(l));
  return lines.slice(0, end < 0 ? undefined : end).join("\n");
}

const listed = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

/** Other ways to pick: every option of each parameter, then of two at a time, then of all places at random. */
function others(choices: readonly Choice[]): Picks[] {
  const out: Picks[] = [];
  const seen = new Set<string>();
  const all = reached(choices, new Map());
  const id = new Map<Choice, number>();
  const add = (picks: Picks): void => {
    const key = reached(choices, picks).map((c) => `${id.get(c) ?? id.set(c, id.size).get(c)}:${picks.get(c) ?? 0}`).join();
    if (!seen.has(key) && seen.add(key)) out.push(picks);
  };
  add(new Map());
  for (const c of all) c.options.forEach((_, k) => add(new Map([[c, k]])));
  for (const [i, a] of choices.entries()) for (const b of choices.slice(i + 1)) for (let j = 0; j < a.options.length; j++) for (let k = 0; k < b.options.length && out.length < TRIES / 2; k++) add(new Map([[a, j], [b, k]]));
  const rng = new Prng(choices.length);
  for (let n = 0; n < TRIES * 2 && out.length < TRIES; n++) {
    const picks = new Map<Choice, number>();
    const visit = (c: Choice): void => {
      // The likeliest options come up more often.
      const k = Math.min(rng.intIn(0, c.options.length - 1), rng.intIn(0, c.options.length - 1));
      picks.set(c, k);
      const o = c.options[k]!;
      if (o.of !== undefined) visit(o.of);
      for (const f of o.fields ?? []) visit(f.of);
    };
    choices.forEach(visit);
    add(picks);
  }
  return out;
}
