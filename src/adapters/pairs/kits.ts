// Every pair in which at least one side is a language kit: any source REWA can
// read with any target it can call.

import { CANONICAL_TAGS } from "../../engine/canonical.js";
import type { Canonical } from "../../engine/canonical.js";
import type { Case, CanonicalType, ObservationView, UnitRef, UnitSignature } from "../../engine/types.js";
import { createGoTargetAdapter, goToolchain } from "../lang/go.js";
import { type ErrorConcept, createKitSource, createKitTarget, kitStyle, matchFunction, nameInPort, nameWithoutClasses, notGiven } from "../lang/kit.js";
import { KITS } from "../lang/kits.js";
import { NodeSourceAdapter, NodeTargetAdapter, nodeToolchain, staticMethods, tscToolchain } from "../lang/node.js";
import { createPythonSource, pythonToolchain } from "../lang/python.js";
import { rustToolchain } from "../lang/rust.js";
import { rust } from "../lang/rust-kit.js";
import { type AdapterPair, type ErrorMapRow, type IntRange, type PortStyle, type SourceAdapter, type TargetAdapter, type ToolchainReq, type TypeMapRow, UNSUPPORTED } from "../types.js";
import { GO_INT64_RANGE, nodeScanner, pythonScanner, typedInputs, watchArguments } from "./shared.js";
import { goStyle, rustStyle, typescriptStyle } from "./style.js";

type Types = Partial<Record<Canonical["t"], string>>;
type Errors = Partial<Record<ErrorConcept, readonly string[]>>;

interface Source {
  id: string;
  create: (target: Target) => SourceAdapter;
  types: Types;
  errors: Errors;
  toolchains: () => ToolchainReq[];
  scanner?: AdapterPair["scanner"];
  zeroEndsMessage?: true;
  /** Its runner says which inputs the language cannot take or write. They have no outcome, and none is missing from a trace. */
  answersAll?: true;
  /** `AdapterPair.endlessInts`. */
  endlessInts?: true;
}

interface Target {
  id: string;
  create: (errorMap: ErrorMapRow[]) => TargetAdapter;
  types: Types;
  errors: Errors;
  int: IntRange | "unbounded";
  toolchains: () => ToolchainReq[];
  style: PortStyle;
  /** The language tells undefined from null. */
  undefined?: true;
  utf8Text?: true;
  sortedTables?: true;
  zeroEndsMessage?: true;
  /** Its runner makes an object, calls its methods in turn and tells what the object shows. */
  methods?: true;
}

const JS_TYPES: Types = { null: "null", undefined: "undefined", bool: "boolean", int: "bigint", float: "number", str: "string", bytes: "Uint8Array", datetime: "Date", list: "T[]", set: "Set<T>", map: "Map<K, V>" };
const JS_ERRORS: Errors = { general: ["Error"], value: ["RangeError", "Error"], range: ["RangeError"], type: ["TypeError"], index: ["RangeError"], key: ["Error", "RangeError"], zero: ["RangeError"], syntax: ["SyntaxError", "Error"], unsupported: ["Error"] };
const PY_TYPES: Types = { null: "None", undefined: "left out", bool: "bool", int: "int", float: "float", decimal: "Decimal", str: "str", bytes: "bytes", datetime: "datetime", list: "list[T]", set: "set[T]", map: "dict[K, V]" };
const PY_ERRORS: Errors = { general: ["RuntimeError", "Exception"], value: ["ValueError"], range: ["ValueError", "OverflowError"], type: ["TypeError", "AttributeError"], index: ["IndexError"], key: ["KeyError"], zero: ["ZeroDivisionError"], syntax: ["ValueError", "SyntaxError"], unsupported: ["NotImplementedError"] };
/** Names of a returned error and, after "panic ", of one the port panics with. A plain error is what Go code returns for a wrong value. */
const GO_ERRORS: Errors = Object.fromEntries(
  Object.entries({ general: ["error", "*"], value: ["ErrValue", "error"], range: ["ErrRange"], type: ["ErrType"], index: ["ErrIndex"], key: ["ErrKey"], zero: ["ErrDivByZero"], syntax: ["ErrSyntax", "error"], unsupported: ["ErrUnsupported"] })
    .map(([concept, names]) => [concept, names.flatMap((n) => (n.startsWith("Err") ? [n, `panic ${n}`] : [n]))]),
);
const GO_TYPES: Types = { null: "nil", bool: "bool", int: "int64", float: "float64", decimal: "string", str: "string", bytes: "[]byte", datetime: "time.Time", list: "[]T", set: "map[T]struct{}", map: "map[K]V" };

export const TYPESCRIPT_STYLE: PortStyle = { ...typescriptStyle, rules: [...typescriptStyle.rules, "Use bigint for an integer that can exceed 2^53 (Python int, Java long) and number for a 32-bit one."] };

/** A kit target's style: a function that belongs to a Python class carries the class in its name, as in Go, TypeScript and Rust. */
function withClassNames(style: PortStyle): PortStyle {
  return {
    ...style,
    signatures: () => {
      const declare = style.signatures();
      return (sig, throws, makingThrows) => {
        const name = nameWithoutClasses(sig);
        return declare(name === nameInPort(sig.unit) ? sig : { ...sig, unit: { ...sig.unit, symbol: name } }, throws, makingThrows);
      };
    },
  };
}

const as = (adapter: "source" | "target", t: Omit<ToolchainReq, "adapter">): ToolchainReq => ({ adapter, ...t });

const node = (id: "typescript" | "javascript"): Source => ({ id, create: (target) => new NodeSourceAdapter({ methods: target.methods === true }), types: JS_TYPES, errors: JS_ERRORS, toolchains: () => [nodeToolchain("source")], scanner: nodeScanner });

/** Kits of languages with defaults, where a call may leave an argument out. */
const DEFAULTS: ReadonlySet<string> = new Set(["kotlin", "csharp", "php", "ruby", "cpp", "dart"]);

const SOURCES: readonly Source[] = [
  node("typescript"),
  node("javascript"),
  { id: "python", create: (target) => createPythonSource({ methods: target.methods === true }), types: PY_TYPES, errors: PY_ERRORS, toolchains: () => [pythonToolchain()], scanner: pythonScanner, endlessInts: true },
  ...KITS.filter((k) => !k.targetOnly).map((k): Source => ({ id: k.id, create: () => createKitSource(k), types: DEFAULTS.has(k.id) ? { ...k.types, undefined: "left out" } : k.types, errors: k.errors, toolchains: () => [as("source", k.toolchain())], zeroEndsMessage: k.zeroEndsMessage, answersAll: true, ...(k.id === "ruby" ? { endlessInts: true } : {}) })),
];

const TARGETS: readonly Target[] = [
  { id: "typescript", create: () => byExportName(new NodeTargetAdapter()), types: { ...JS_TYPES, int: "number/bigint", decimal: "string" }, errors: JS_ERRORS, int: "unbounded", toolchains: () => [nodeToolchain("target"), tscToolchain("target")], style: TYPESCRIPT_STYLE, undefined: true },
  { id: "go", create: (errorMap) => createGoTargetAdapter({ errorMap }), types: GO_TYPES, errors: GO_ERRORS, int: GO_INT64_RANGE, toolchains: () => [goToolchain()], style: goStyle, utf8Text: true, sortedTables: true },
  { id: "rust", create: () => ({ ...createKitTarget(rust), requiresCompleteTrace: true }), types: rust.types, errors: rust.errors, int: rust.int, toolchains: () => [rustToolchain()], style: rustStyle, utf8Text: true, sortedTables: true, methods: true },
  ...KITS.filter((k) => k !== rust && !k.sourceOnly).map((k): Target => ({ id: k.id, create: () => createKitTarget(k), types: k.types, errors: k.errors, int: k.int, toolchains: () => [as("target", k.toolchain())], style: withClassNames(kitStyle(k)), utf8Text: k.utf8Text, sortedTables: k.sortedTables, zeroEndsMessage: k.zeroEndsMessage })),
];

/** Meanings a port may answer with for an error of the original. A crash never stands for a deliberate error. */
const ACCEPTS: Record<ErrorConcept, readonly ErrorConcept[]> = {
  general: ["general", "value", "range", "syntax", "unsupported", "key"],
  value: ["value", "range", "syntax"],
  range: ["range", "value", "index"],
  type: ["type", "value"],
  index: ["index", "range", "key"],
  key: ["key", "index", "value"],
  zero: ["zero"],
  syntax: ["syntax", "value"],
  unsupported: ["unsupported", "general"],
};
/** Exceptions a runtime raises on its own for a mistake in the program. */
const CRASHES = new Set(["NullPointerException", "ClassCastException", "NullReferenceException", "InvalidCastException", "NoMethodError", "ArrayIndexOutOfBoundsException", "StringIndexOutOfBoundsException", "IndexOutOfRangeException"]);

function errorRows(source: Source, target: Target): ErrorMapRow[] {
  const rows = new Map<string, ErrorMapRow>();
  for (const [concept, names] of Object.entries(source.errors) as [ErrorConcept, readonly string[]][]) {
    const natural = target.errors[concept]?.includes("*") ? target.errors[concept] : ACCEPTS[concept].flatMap((c) => target.errors[c] ?? []);
    const accepts = [...new Set([...natural.filter((n) => concept === "type" || concept === "index" || !CRASHES.has(n))])];
    // Rust programs name their errors freely, so any of them may become a general one; a panic is how they stop on a mistake of the caller.
    for (const name of concept === "general" && source.id === "rust" ? [...names, "panic"] : names) if (!rows.has(name)) rows.set(name, { source: name, target: accepts[0] ?? name, accepts });
  }
  return [...rows.values(), { source: "timeout", target: "timeout" }];
}

function typeRows(source: Source, target: Target): TypeMapRow[] {
  return CANONICAL_TAGS.map((canonical) => ({
    canonical,
    source: source.types[canonical] ?? UNSUPPORTED,
    target: target.types[canonical] ?? (canonical === "undefined" ? (target.types.null ?? UNSUPPORTED) : UNSUPPORTED),
    ...(canonical === "int" ? { targetIntRange: target.int } : {}),
  }));
}

// ---------------------------------------------------------------------------
// undefined, for a target that has only null

const noUndefined = (v: Canonical): Canonical => {
  switch (v.t) {
    case "undefined":
      return { t: "null" };
    case "list":
      return { t: "list", v: v.v.map(noUndefined) };
    case "set":
      return { t: "set", v: v.v.map(noUndefined) };
    case "map":
      // A property that is undefined and one that is missing look the same to every other language.
      return { ...v, v: v.v.filter(([, x]) => v.object === undefined || x.t !== "undefined").map(([k, x]): [Canonical, Canonical] => [noUndefined(k), noUndefined(x)]) };
    default:
      return v;
  }
};

function withoutUndefined(t: CanonicalType): CanonicalType {
  switch (t.t) {
    case "undefined":
      return { t: "null" };
    case "union": {
      const of = t.of.map(withoutUndefined);
      const seen = new Set<string>();
      const once = of.filter((m) => !seen.has(JSON.stringify(m)) && seen.add(JSON.stringify(m)));
      return once.length === 1 ? once[0]! : { t: "union", of: once };
    }
    case "list":
      return { ...t, of: withoutUndefined(t.of), ...(t.items === undefined ? {} : { items: t.items.map(withoutUndefined) }) };
    case "set":
      return { t: "set", of: withoutUndefined(t.of) };
    case "map":
      return { ...t, key: withoutUndefined(t.key), value: withoutUndefined(t.value), ...(t.fields === undefined ? {} : { fields: t.fields.map((f) => ({ ...f, type: withoutUndefined(f.type) })) }) };
    default:
      return t;
  }
}

function nullOnly(o: ObservationView): ObservationView {
  if (o.kind === "missing") return o;
  const mutated = o.mutated.map((m) => ({ ...m, value: noUndefined(m.value) }));
  return o.kind === "return" ? { ...o, value: noUndefined(o.value), mutated } : { ...o, mutated };
}

/** The source as a language without `undefined` sees it: results only, so the original still receives the argument it was given. */
function onlyNull(source: SourceAdapter): SourceAdapter {
  const { readSignature, runCase, runCases } = { readSignature: source.readSignature.bind(source), runCase: source.runCase.bind(source), runCases: source.runCases?.bind(source) };
  source.readSignature = async (...a): Promise<UnitSignature> => {
    const sig = await readSignature(...a);
    return { ...sig, returns: withoutUndefined(sig.returns) };
  };
  source.runCase = async (...a) => nullOnly(await runCase(...a));
  if (runCases !== undefined) source.runCases = async (...a) => (await runCases(...a)).map((o) => (o === undefined ? undefined : nullOnly(o)));
  return source;
}

/** Error messages up to their first zero byte, which is all a caller gets from what() in C++. */
function untilZero<A extends SourceAdapter | TargetAdapter>(adapter: A): A {
  const { runCase, runCases } = { runCase: adapter.runCase.bind(adapter), runCases: adapter.runCases?.bind(adapter) };
  const cut = (o: ObservationView): ObservationView => (o.kind === "throw" ? { ...o, error: { ...o.error, message: o.error.message.split("\0")[0]! } } : o);
  adapter.runCase = async (...a) => cut(await runCase(...a));
  if (runCases !== undefined) adapter.runCases = async (...a) => (await runCases(...a)).map((o) => (o === undefined ? undefined : cut(o)));
  return adapter;
}

/** A port in a language without `undefined`: an argument it leaves alone is null, as it is for the original above. */
function onlyNullPort(target: TargetAdapter): TargetAdapter {
  const { runCase, runCases } = { runCase: target.runCase.bind(target), runCases: target.runCases?.bind(target) };
  target.runCase = async (...a) => nullOnly(notGiven(await runCase(...a), a[2]));
  if (runCases !== undefined) target.runCases = async (...a) => (await runCases(...a)).map((o, i) => (o === undefined ? undefined : nullOnly(notGiven(o, a[2][i]!))));
  return target;
}

const takesUndefined = (t: CanonicalType): boolean => t.t === "undefined" || (t.t === "union" && t.of.some(takesUndefined));

/** A value as the port declares it: 5 is 5n for `bigint`, and null is undefined for `x?: number`. */
function asDeclared(v: Canonical, type: CanonicalType): Canonical {
  const of = (tag: CanonicalType["t"]): CanonicalType | undefined => (type.t === "union" ? type.of.find((m) => m.t === tag) : type.t === tag ? type : undefined);
  if (v.t === "null") return of("null") === undefined && of("undefined") !== undefined ? { t: "undefined" } : v;
  if (v.t === "int") return of("int") === undefined ? v : { ...v, big: true };
  if (v.t === "list" || v.t === "set") {
    const m = of(v.t) as { of: CanonicalType } | undefined;
    return m === undefined ? v : { ...v, v: v.v.map((x) => asDeclared(x, m.of)) };
  }
  if (v.t !== "map") return v;
  const m = of("map");
  if (m?.t !== "map") return v;
  return { ...v, v: v.v.map(([k, x]): [Canonical, Canonical] => [asDeclared(k, m.key), asDeclared(x, m.fields?.find((f) => k.t === "str" && f.name === k.v)?.type ?? m.value)]) };
}

/** A TypeScript port of a program whose files and names follow another language: the export with the same name, in whatever file it is. */
export function byExportName(target: NodeTargetAdapter): TargetAdapter {
  const reader = new NodeSourceAdapter();
  const found = new Map<string, { file: string; name: string; owner: string; symbol: string; params: readonly unknown[] }[]>();
  /** The types the port declares, for the functions whose signature the compiler can read. */
  const declared = new Map<string, readonly CanonicalType[]>();
  const signatureIn = async (portDir: string, signature: UnitSignature): Promise<UnitSignature | string> => {
    let functions = found.get(portDir);
    if (functions === undefined) {
      const ofClass = staticMethods(portDir).map((u) => ({ ...u, name: u.symbol.split(".")[1]!, owner: u.symbol.split(".")[0]!, params: [] }));
      functions = [...(await reader.discoverUnits(portDir)).map((u) => ({ ...u, name: u.symbol, owner: u.file, params: [] })), ...ofClass];
      found.set(portDir, functions);
    }
    const f = matchFunction(functions, signature.unit, signature.params.length, "TypeScript");
    if (typeof f === "string") return f;
    const key = `${portDir}|${f.file}|${f.symbol}`;
    if (!declared.has(key)) declared.set(key, await reader.readSignature(portDir, { file: f.file, symbol: f.symbol }).then((s) => s.params.map((p) => p.type), () => []));
    return { ...signature, unit: { file: f.file, symbol: f.symbol } };
  };
  const sent = (portDir: string, unit: UnitRef, cs: Case): Case => {
    const types = declared.get(`${portDir}|${unit.file}|${unit.symbol}`) ?? [];
    return { ...cs, args: cs.args.map((a, i) => (types[i] === undefined ? a : asDeclared(a, types[i]))) };
  };
  const seen = (o: ObservationView, signature: UnitSignature, cs: Case): ObservationView => notGiven(takesUndefined(signature.returns) ? o : nullOnly(o), cs);
  return {
    supportsArrayHoles: true,
    async build(portDir, signature) {
      found.delete(portDir);
      declared.clear();
      const s = signature === undefined ? undefined : await signatureIn(portDir, signature);
      return typeof s === "string" ? { exitCode: 1, output: s } : target.build(portDir, s);
    },
    async runCase(portDir, signature, cs, env) {
      const s = await signatureIn(portDir, signature);
      return typeof s === "string" ? { kind: "missing", reason: s } : seen(await target.runCase(portDir, s, sent(portDir, s.unit, cs), env), signature, cs);
    },
    async runCases(portDir, signature, cases, env) {
      const s = await signatureIn(portDir, signature);
      if (typeof s === "string") return cases.map(() => ({ kind: "missing", reason: s }));
      return (await target.runCases(portDir, s, cases.map((c) => sent(portDir, s.unit, c)), env)).map((o, i) => (o === undefined ? undefined : seen(o, signature, cases[i]!)));
    },
    dispose() {
      reader.dispose();
      target.dispose();
    },
  };
}

function pairOf(source: Source, target: Target): AdapterPair {
  const errorMap = errorRows(source, target);
  const seen = <A extends SourceAdapter | TargetAdapter>(a: A): A => (source.zeroEndsMessage || target.zeroEndsMessage ? untilZero(a) : a);
  const plain = (): SourceAdapter => seen(target.undefined ? source.create(target) : onlyNull(source.create(target)));
  return {
    pair: `${source.id}->${target.id}`,
    sourceLang: source.id,
    targetLang: target.id,
    source: () => typedInputs(watchArguments(plain())),
    target: () => Object.assign(seen(target.undefined ? target.create(errorMap) : onlyNullPort(target.create(errorMap))), source.answersAll ? { requiresCompleteTrace: false } : {}),
    typeMap: typeRows(source, target),
    errorMap,
    toolchains: [...source.toolchains(), ...target.toolchains()],
    style: target.style,
    ...(target.utf8Text === undefined ? {} : { utf8Text: target.utf8Text }),
    ...(target.sortedTables === undefined ? {} : { sortedTables: target.sortedTables }),
    ...(source.scanner === undefined ? {} : { scanner: source.scanner }),
    ...(target.undefined ? {} : { nullIsMissing: true }),
    ...(source.endlessInts === undefined || target.int === "unbounded" ? {} : { endlessInts: source.endlessInts }),
  };
}

export function kitPair(source: string, target: string): AdapterPair {
  return pairOf(SOURCES.find((s) => s.id === source)!, TARGETS.find((t) => t.id === target)!);
}

/** The rows of a pair, and behind them those that every pair of these two languages has. */
export function withOtherErrors(pair: string, own: readonly ErrorMapRow[]): ErrorMapRow[] {
  const [source, target] = pair.split("->") as [string, string];
  const other = errorRows(SOURCES.find((s) => s.id === source)!, TARGETS.find((t) => t.id === target)!);
  return [...own, ...other.filter((r) => !own.some((o) => o.source === r.source))].map((r) => ({ ...r }));
}

/** Pairs with a language kit on either side; `known` pairs are defined elsewhere. */
export function kitPairs(known: ReadonlySet<string>): AdapterPair[] {
  return SOURCES.flatMap((s) => TARGETS.filter((t) => t.id !== s.id && !known.has(`${s.id}->${t.id}`)).map((t) => pairOf(s, t)));
}
