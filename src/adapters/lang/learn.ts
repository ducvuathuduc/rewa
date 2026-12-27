// Types for code that declares none. What the tests pass is certain. For the
// rest, a list of what a value may be comes from how the program uses it
// (uses.ts); the original then decides, because REWA calls it with every
// candidate, beside the values of the tests, and keeps the one it can work
// with. Without that, a function such as `total(items)` would only be called
// with numbers and texts, fail the same way each time, and every port of it
// would look right.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join as pathOf, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type Canonical, bool, canonicalEquals, entriesOf, float, int, list, map, nul, object, str, undef } from "../../engine/canonical.js";
import { planCases } from "../../engine/fuzzer.js";
import { DEFAULT_INSTANT } from "../../engine/pinned-env.js";
import { Prng } from "../../engine/prng.js";
import type { Case, CanonicalType, ObjectField, ObservationView, UnitSignature } from "../../engine/types.js";
import type { CaseEnv, CaseResult } from "../types.js";
import { typeShown } from "./node.js";
import { type Place, type Program, type Use, argumentsAt, join, noUse, parametersOf, useOf } from "./uses.js";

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
  run(signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(CaseResult | undefined)[]>;
}

/** Nothing REWA tried works, or nothing shows what a parameter is. */
export class NoTypeFound extends Error {}

const ENV: CaseEnv = { instant: DEFAULT_INSTANT, zone: "UTC", locale: "en-US", seed: 1, vars: { REWA_STRICT: "1" } };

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
  /** Values of that type that the tests pass. */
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
  constructor(private readonly program: Program) {}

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
      if (!isOpen(t)) return [{ type: "known", known: t }];
      if (t.t === "list" || t.t === "set") return [members(t.of)];
      if (t.t === "map" && t.fields !== undefined) {
        // `{ vip, orders }` as a parameter: each property is a variable of its own.
        const placesOf = (n: string): Place[] => [...places.map((p) => ({ expr: n, scope: p.scope })), ...(use.fields.has(n) ? [use.fields.get(n)!.place] : [])];
        return [{ type: "record", fields: t.fields.map((f) => ({ name: f.name, symbol: true, optional: f.optional === true || (fromUse && placesOf(f.name).some((p) => this.onlyAsked(p))), of: this.choice(placesOf(f.name), f.name, level + 1, f.type) })) }];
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
    add("float", signs.number * 2 + signs.int);
    add("int", signs.int * 3 + (signs.int > 0 ? signs.number * 2 : 0) + (WHOLE.test(word) ? 1.5 : 0));
    add("str", signs.text * 2 + (WORDED.test(word) ? 1.5 : 0));
    add("bool", signs.bool + (YES_NO.test(word) ? 2.5 : 0));
    add("list", signs.list * 2 + (use.items.length > 0 ? 3 : 0) + (use.columns.length > 0 ? 3 : 0));
    add("map", signs.map * 2);
    add("record", use.fields.size > 0 ? 4 + use.fields.size : -1);
    if (hint !== undefined && hint !== "null") add(hint, hint === "int" || hint === "float" ? 5 : 8);
    // Without any sign a number is the first guess: most functions that say nothing calculate.
    const first: Option["type"][] = ["float", "str", "int", "bool", "list", "record", "map"];
    const order = first
      .filter((t) => (t !== "record" || use.fields.size > 0) && (t !== "int" || !this.program.script) && (level < LEVELS || (t !== "list" && t !== "map" && t !== "record")))
      .sort((a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0) || first.indexOf(a) - first.indexOf(b));
    // What the compiler concluded from the use comes first.
    const likely = declared?.t === "union" && !declared.of.every((m) => PLAIN.has(m.t)) ? declared.of.filter((m) => m.t !== "null" && m.t !== "undefined").flatMap(within) : [];
    const other = order.map((t): Option => (t === "record" ? record() : t === "list" ? members() : t === "map" ? table() : { type: t }));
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
    default: return SAMPLES[o.type](turn);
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
    v.t === "undefined" || (v.t === "float" && v.v === "nan") || (v.t === "str" && /undefined|\bNaN\b|\[object |function|\bNone\b|<\w+ object at/.test(v.v)) || ((v.t === "list" || v.t === "set") && v.v.some(broken)) || (v.t === "map" && v.v.some(([k, x]) => broken(k) || broken(x)));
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
 * in the system's temporary folder. That nothing was found is kept as well: this takes the longest to find out.
 */
export async function kept(digest: string, question: unknown, learn: () => Promise<UnitSignature>): Promise<UnitSignature> {
  const key = createHash("sha256").update(JSON.stringify([codeStamp(), process.version, digest, question])).digest("hex").slice(0, 40);
  const file = pathOf(tmpdir(), "rewa-learned", `${key}.json`);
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
    if (e instanceof NoTypeFound) keep({ reason: e.message });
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

async function learn(declared: UnitSignature, original: Original): Promise<UnitSignature> {
  // A call that leaves an argument out says nothing about what it is when it is there.
  const signature = { ...declared, params: declared.params.map((p) => ({ ...p, type: whenGiven(p.type) })) };
  /** Parameters that nothing declares. */
  const undeclared = signature.params.flatMap((p, i) => (isOpen(p.type) || signature.inferred?.includes(p.name) ? [i] : []));
  const where = `${signature.unit.file}#${signature.unit.symbol}`;
  const all = original.text;
  const own = bodyFirst(all);
  // An arrow function has no name of its own: `(list) => list.sort()` in `sort` names it only in its body.
  const [named, bracket] = [own.indexOf(original.name), own.indexOf("(")];
  const at = named > 0 && (bracket < 0 || named < bracket) ? named : 0;
  const header = parametersOf(own.slice(at));
  // Where the header ends: at the bracket that closes the parameters, or with its line.
  const open = own.indexOf("(", at);
  const line = own.indexOf("\n", at);
  const body = own.slice(open >= 0 && (line < 0 || open < line) ? argumentsAt(own, open).end : Math.max(0, line));
  const script = original.script === true;
  const guesses = new Guesses({ text: all, script });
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
  const choices = signature.params.map((p, i): Choice => {
    // An object of which the code reads nothing.
    const bare = original.calls.some((r) => r[i]?.t === "map" && r[i].v.length > 0) && values[i]!.some((v) => v.t === "map" && v.object === true) ? NO_PROPERTIES : undefined;
    const shown = undeclared.includes(i) ? (typeShown(values[i]!) ?? bare ?? (isOpen(p.type) ? undefined : p.type)) : p.type;
    if (shown !== undefined && shown.t !== "null") return { options: [{ type: "known", known: shown, ...(values[i]!.length === 0 ? {} : { values: values[i]! }) }], orNull: false };
    guessed.push(i);
    const place = placeOf(p.name);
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
  const tried = async (cases: readonly Canonical[][]): Promise<number[]> => {
    const seen = await original.run(free, cases.map((args): Case => ({ origin: "generated", args })), ENV);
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
  if (top.score < 0.99) {
    await improve(others(choices));
    for (let round = 0; round < 3 && top.score < 0.99; round++) {
      const near = reached(choices, top.picks).flatMap((c) => c.options.flatMap((_, k): Picks[] => (k === (top.picks.get(c) ?? 0) ? [] : [new Map([...top.picks, [c, k]])])));
      if (near.length === 0 || !(await improve(near.slice(0, TRIES)))) break;
    }
  }
  const symbol = signature.unit.symbol;
  const notFound = (what: string, which: readonly number[] = guessed): NoTypeFound =>
    new NoTypeFound(`${where}: nothing declares what ${listed(which.map((i) => signature.params[i]!.name))} ${which.length === 1 ? "is" : "are"}, and ${what}. Declare the types${original.declareIn === undefined ? "" : ` in ${original.declareIn}`}, or call ${symbol} with ${which.length === 1 ? "a real value" : "real values"} in a test. Then run the same command again`);
  if (top.score < 0.1) throw notFound(`${symbol} failed with everything REWA passed`);

  // A guess for which nothing in the code speaks has to show in the answers. One that changes nothing is not used, or is of the wrong kind.
  const blind = guessed.filter((i) => choices[i]!.blind === true);
  if (blind.length > 0) {
    const pairs = blind.flatMap((i) => [...Array(TURNS).keys()].map((turn) => [i, argsOf(top.picks, turn), argsOf(top.picks, turn).map((v, k) => (k === i ? valueOf(choices[i]!, top.picks, turn + i + 1) : v))] as const));
    const seen = await original.run(free, pairs.flatMap(([, a, b]) => [a, b]).map((args): Case => ({ origin: "generated", args })), ENV);
    const said = (o: ObservationView | undefined): string => JSON.stringify(o === undefined || o.kind === "missing" ? null : [o.kind === "return" ? o.value : o.error.kind, o.stdout]);
    const idle = blind.filter((i) => pairs.every(([k], n) => k !== i || said(seen[2 * n]) === said(seen[2 * n + 1])));
    const needed = idle.filter((i) => !mayBeLeftOut(declared.params[i]!.type));
    if (needed.length > 0) throw notFound(`no value REWA tried changes what ${symbol} gives`, needed);
    for (const i of idle) {
      silent.push(i);
      guessed.splice(guessed.indexOf(i), 1);
      choices[i] = { options: [{ type: "known", known: { t: "undefined" }, values: [undef] }], orNull: false };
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
    const type = typeOf(choices[i]!, top.picks, nulls, left);
    return { ...p, type: mayBeLeftOut(p.type) ? orLeftOut(type) : type };
  });
  // A guess that nothing answers has no support: no port in a language with types could be right for it.
  const supported = (): void => {
    if (guessed.length > 0 && !answered) throw notFound(`${symbol} gave nothing but ${failed ? "errors" : "null"} for everything REWA passed`);
  };
  const omitted = [...(signature.omitted ?? []), ...silent.map((i) => signature.params[i]!.name)];
  const found: UnitSignature = { ...signature, params, returns: free.returns, ...(omitted.length > 0 ? { omitted } : {}), ...(undeclared.length > 0 ? { inferred: [...new Set([...(signature.inferred ?? []), ...undeclared.map((i) => signature.params[i]!.name)])] } : {}) };
  if (!isOpen(signature.returns)) {
    supported();
    return found;
  }
  // Small values: with a large one, a function that counts up to it would not come back. Then an empty one in every place, and a length below zero.
  const rng = new Prng(23);
  const made = [...Array(32).keys()].map((): Case => ({ origin: "generated", args: choices.map((c) => valueOf(c, top.picks, rng.intIn(0, 9))) }));
  const withOne = (i: number, value: Canonical): Case => ({ origin: "generated", args: argsOf(top.picks, 0).map((v, k) => (k === i ? value : v)) });
  const edges = params.flatMap((p, i) => silent.includes(i) ? [] : [withOne(i, emptyOf(p.type)), ...(whenGiven(p.type).t === "int" ? [withOne(i, int(-1))] : []), ...(mayBeLeftOut(p.type) ? [withOne(i, undef)] : [])]);
  const real = whole.slice(0, 100).map((args): Case => ({ origin: "real", args: [...args] }));
  const cases = [...real, ...made, ...edges];
  const seen = await original.run(watched(found), cases, { ...ENV, vars: {} });
  answered ||= seen.some((o, k) => worth(o, cases[k]!.args) >= ANSWER);
  failed &&= seen.every((o) => o?.kind !== "return");
  supported();
  // What the function answers: the type of what it returned for values of its types.
  const answers = seen.flatMap((o) => (o?.kind === "return" ? [asRecords(script ? oneNumber(o.value) : o.value, names)] : []));
  return { ...found, returns: oneNumberType(typeShown(answers, closed(OPEN)) ?? closed(found.returns)) };
}

const NO_PROPERTIES: CanonicalType = { t: "map", key: { t: "str" }, value: { t: "null" }, object: true, fields: [] };

/** A value of a test as its learned type takes it: without properties that the code never reads; undefined when it is of a kind that the original refuses. */
export function fitted(v: Canonical, type: CanonicalType): Canonical | undefined {
  const t = type.t === "union" ? type.of.find((m) => m.t === v.t) : type;
  if (t?.t !== v.t) return (v.t === "int" || v.t === "float") && (type.t === "union" ? type.of : [type]).some((m) => m.t === "int" || m.t === "float") ? v : undefined;
  if (v.t !== "map" || t.t !== "map" || t.fields === undefined) return v;
  const known = new Map(t.fields.map((f) => [f.name, f.type]));
  return { ...v, v: v.v.flatMap(([k, x]): [Canonical, Canonical][] => ((of) => (of === undefined ? [] : [[k, fitted(x, of) ?? x]]))(k.t === "str" ? known.get(k.v) : undefined)) };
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
    case "map": return { ...t, value: oneNumberType(t.value), ...(t.fields === undefined ? {} : { fields: t.fields.map((f) => ({ ...f, type: oneNumberType(f.type) })) }) };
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
