// Node adapter for TypeScript and JavaScript (task 12.1; Requirements 2.1, 3.3, 3.4;
// design "Adapter registry", "Runner harness protocol and pinned-environment injection").
//
// Source side (TypeScript and JavaScript):
// - discoverUnits: exported functions of every source file, read with the
//   TypeScript compiler API (the planner's date-fns directory layout does not
//   fit an arbitrary project, so only its approach is shared: AST, never regex).
// - readSignature: parameter and return types from the type checker; in a
//   JavaScript file the checker reads the JSDoc tags (`@param {number} x`,
//   `@returns {string}`). A type with no Canonical_Value form (an object
//   literal, a tuple, a class instance other than Date, Map, Set, Uint8Array)
//   stops with SignatureError naming the parameter, with two exceptions:
//   * a parameter typed `any`/`unknown` (an untyped JavaScript parameter, JSDoc
//     `{*}`, TS `unknown`) gets the union of the value types its Real_Inputs
//     show (literal test calls plus the `evidence` Cases, a fixture file; a
//     `new Date(...)` test-call argument counts as datetime evidence) and
//     is listed in `inferred`;
//   * the longest trailing run of optional parameters with no Canonical form
//     (an `options?` object) is omitted: never passed, listed in `omitted`.
//   A JavaScript function takes the types of a .d.ts file beside it, or of the
//   "types" of its package, before anything that its code or its tests show.
//   The Unit may be a named export (ESM or CommonJS `exports.x =`), a default
//   export named after it (or an anonymous one), the target of CommonJS
//   `module.exports = name`, or a top-level function the file does not export
//   (only when the Unit names it; the run exposes it from the emitted copy).
// - harvestRealInputs: calls to the Unit in test files (`*.test.*`, `*.spec.*`,
//   `test.ts`, files under `test/`, `tests/`, `__tests__/`) whose arguments are
//   all written out, in the call, in a table or in a file beside the test; any
//   other call is counted as skipped. Calls through `require(...)` bindings and
//   default imports are read too.
// - runCase: the Unit's import closure is emitted to a temporary directory
//   (relative specifiers are rewritten to the emitted files), then
//   harness/node/runner.mjs runs the Case through runCaseInChild. ESM files
//   are transpiled to `.mjs`; a JavaScript file with CommonJS markers is
//   emitted as `.cjs` with its text unchanged except the `require` paths. The
//   source checkout is never written.
//
// Target side (TypeScript): build runs `tsc --noEmit` on the port directory
// (its own tsconfig.json when present); runCase transpiles the port the same way.
//
// Number tags: the runner sends a JS number as int when it is a safe integer
// and not -0, else as float (task 4.4). This adapter retags by the
// Unit_Signature: a value declared float (TS `number`) that arrived as int
// becomes float; a value declared int only (TS `bigint`, or an int parameter of
// another source language) that arrived as an integral float becomes int.

import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { removeTemp } from "../../temp.js";
import type * as ts from "typescript";
import { compiler } from "../../compiler.js";
import { CANONICAL_TAGS, type Canonical, type CanonicalTag, entriesOf, floatText, object, parseFloatText } from "../../engine/canonical.js";
import { childEnv, runCaseInChild, runCasesInChild, runChild } from "../../engine/child-runner.js";
import { holdsFields } from "../../engine/fuzzer.js";
import type { Case, CanonicalType, ObjectField, ObservationView, ParamSignature, UnitRef, UnitSignature } from "../../engine/types.js";
import { NO_FORM, NoTypeFound, type ObjectRow, OPEN, digestOf, fitted, kept, learned, learnedClass, needsLearning, objectCases, orLeftOut, padded, withBorrowed } from "./learn.js";
import { caseLetters, numberLiterals, stringsIn } from "./literals.js";
import { saidOf } from "./near.js";
import { patternPairs } from "./source-inputs.js";
import { type OpenFile, type TestCall, objectCalls, testCalls } from "./test-rows.js";
import type { BuildResult, CaseEnv, CaseResult, HarvestResult, InputDictionary, SourceAdapter, TargetAdapter, ToolchainReq } from "../types.js";

/** The Node runner harness, from `src/adapters/lang` or `dist/adapters/lang`. */
export const NODE_RUNNER_PATH: string = fileURLToPath(new URL("../../../harness/node/runner.mjs", import.meta.url));

/** Parent variables a Node child needs (Requirement 6.9). */
export const NODE_TOOLCHAIN_VARS: readonly string[] = ["SYSTEMROOT", "PATH"];

/** Wall-clock limit of one `tsc --noEmit` run. */
export const TSC_TIMEOUT_MS = 300_000;

/** Most heap a Node runner of one Case may use. A runaway function stops instead of taking the machine with it. */
export function nodeMaxOldSpaceMb(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const set = Number((env.REWA_NODE_MAX_OLD_SPACE_MB ?? "").trim());
  return Number.isInteger(set) && set >= 128 && set <= 65536 ? set : 2048;
}

const SOURCE_EXTS = [".ts", ".tsx", ".mts", ".js", ".mjs", ".jsx"];
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "coverage"]);
const TEST_DIRS = new Set(["test", "tests", "__tests__"]);
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/** A Unit_Signature that has no Canonical_Value form. */
export class SignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignatureError";
  }
}

// ---------------------------------------------------------------------------
// Toolchains

/** Path of the `tsc` entry script of the installed `typescript` package, or undefined. */
export function tscScriptPath(): string | undefined {
  try {
    const pkg = createRequire(import.meta.url).resolve("typescript/package.json");
    const p = join(dirname(pkg), "bin", "tsc");
    return existsSync(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

/** The `node` toolchain, queried through the running Node executable (no shell, no `.cmd` shim). */
export function nodeToolchain(adapter: "source" | "target"): ToolchainReq {
  return {
    adapter,
    name: "node",
    versionQuery: { command: process.execPath, args: ["--version"] },
    installHint: "Install Node.js 20 or later from https://nodejs.org and put node on PATH",
    envVars: [...NODE_TOOLCHAIN_VARS],
  };
}

/** The `tsc` toolchain, run as `node <typescript>/bin/tsc` because a `.cmd` shim needs a shell. */
export function tscToolchain(adapter: "source" | "target"): ToolchainReq {
  const script = tscScriptPath();
  return {
    adapter,
    name: "tsc",
    versionQuery: script === undefined ? { command: "tsc", args: ["--version"] } : { command: process.execPath, args: [script, "--version"] },
    installHint: "Run npm install in the twinport package (it depends on typescript 5.9)",
    envVars: [...NODE_TOOLCHAIN_VARS],
  };
}

// ---------------------------------------------------------------------------
// Files

const toPosix = (p: string): string => p.split(sep).join("/");

function isSourceFile(name: string): boolean {
  return SOURCE_EXTS.includes(extname(name)) && !name.endsWith(".d.ts") && !name.endsWith(".d.mts");
}

/** True for a test file: `*.test.*`, `*.spec.*`, `test.ts|js`, or a file under test/, tests/, __tests__/. */
export function isTestPath(relPath: string): boolean {
  const parts = toPosix(relPath).split("/");
  const name = parts[parts.length - 1];
  if (TEST_FILE.test(name) || /^test\.[cm]?[jt]sx?$/.test(name)) return true;
  return parts.slice(0, -1).some((d) => TEST_DIRS.has(d));
}

/** Source files under `root`, sorted, skipping node_modules, build output and dot directories. */
function walk(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const n of names) {
      if (n.startsWith(".")) continue;
      const full = join(dir, n);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(n)) visit(full);
      } else if (isSourceFile(n)) out.push(full);
    }
  };
  visit(root);
  return out;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

const JS_TO_TS: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".mjs": [".mts"], ".jsx": [".tsx"] };

/** Resolves a relative import specifier to a file, the way TypeScript sources write them. */
export function resolveRelative(fromFile: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined;
  const base = resolve(dirname(fromFile), spec);
  const ext = extname(base);
  const candidates: string[] = [];
  for (const swap of JS_TO_TS[ext] ?? []) candidates.push(base.slice(0, -ext.length) + swap);
  candidates.push(base);
  for (const e of SOURCE_EXTS) candidates.push(base + e);
  for (const e of SOURCE_EXTS) candidates.push(join(base, `index${e}`));
  return candidates.find(isFile);
}

// ---------------------------------------------------------------------------
// Types: TypeScript -> CanonicalType

function programOptions(): ts.CompilerOptions {
  const ts = compiler();
  return {
    allowJs: true,
    strict: true,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    skipLibCheck: true,
  };
}

/**
 * Compiler host whose parsed source files are shared by every Program of the
 * process, keyed by path, language version, size and modification time. The
 * lib files and shared imports are parsed once instead of once per Unit file.
 */
function sharedHost(): ts.CompilerHost {
  const ts = compiler();
  const host = ts.createCompilerHost(programOptions(), true);
  const base = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    let stamp = "";
    try {
      const st = statSync(fileName);
      stamp = `${st.size}:${st.mtimeMs}`;
    } catch {
      return base(fileName, languageVersion, onError, shouldCreate);
    }
    const version = typeof languageVersion === "object" ? languageVersion.languageVersion : languageVersion;
    const key = `${fileName}\u0000${version}\u0000${stamp}`;
    let sf = SOURCE_FILES.get(key);
    if (sf === undefined) {
      sf = base(fileName, languageVersion, onError, shouldCreate);
      if (sf !== undefined) {
        if (SOURCE_FILES.size >= SOURCE_FILE_CACHE_SIZE) SOURCE_FILES.delete(SOURCE_FILES.keys().next().value!);
        SOURCE_FILES.set(key, sf);
      }
    }
    return sf;
  };
  return host;
}
const SOURCE_FILES = new Map<string, ts.SourceFile>();
const SOURCE_FILE_CACHE_SIZE = 4000;
let HOST: ts.CompilerHost | undefined;
const programHost = (): ts.CompilerHost => (HOST ??= sharedHost());

/** Parameters of JavaScript files whose type was read from what the code does with them. */
const FROM_USE = new WeakSet<ts.Node>();
const TYPED = new Map<string, ts.SourceFile>();
const JS_FILE = /\.[cm]?jsx?$/i;

/** The names an object of a built-in class answers to, for a value the compiler knows only by its calls. */
const BUILT_INS: [string, ReadonlySet<string>][] = [
  ["Date", new Set(Object.getOwnPropertyNames(Date.prototype))],
  ["Map<string, any>", new Set(Object.getOwnPropertyNames(Map.prototype))],
  ["Set<any>", new Set(Object.getOwnPropertyNames(Set.prototype))],
];

/**
 * A JavaScript file with a JSDoc type for each parameter that has none, as the compiler reads it
 * from the code: `s.split(",")` takes a text, `a * b` two numbers. The file on disk stays as it is.
 */
function typedByUse(abs: string): ts.SourceFile {
  const ts = compiler();
  const [text, stamp] = [readFileSync(abs, "utf-8"), statSync(abs)];
  const key = `${abs}\u0000${stamp.size}:${stamp.mtimeMs}`;
  const known = TYPED.get(key);
  if (known !== undefined) return known;
  const functions = (sf: ts.SourceFile): ts.SignatureDeclaration[] => {
    const out: ts.SignatureDeclaration[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionLike(n)) out.push(n);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
  };
  const parse = (code: string): ts.SourceFile => ts.createSourceFile(abs, code, ts.ScriptTarget.ES2022, true);
  const plain = parse(text);
  const free = functions(plain).map((f) => f.parameters.map((p) => p.type === undefined && ts.getJSDocType(p) === undefined && p.initializer === undefined));
  let typed = plain;
  if (free.some((f) => f.includes(true))) {
    const file = abs.split(sep).join("/");
    const { getCurrentDirectory, getDefaultLibFileName, fileExists, readFile, directoryExists, getDirectories, realpath } = programHost();
    const service = ts.createLanguageService({
      getCurrentDirectory, getDefaultLibFileName, fileExists, readFile, directoryExists, getDirectories, realpath,
      getCompilationSettings: () => ({ ...programOptions(), checkJs: true }),
      getScriptFileNames: () => [file],
      getScriptVersion: () => stamp.mtimeMs.toString(),
      getScriptSnapshot: (f) => {
        const code = readFile(f);
        return code === undefined ? undefined : ts.ScriptSnapshot.fromString(code);
      },
    }, DOCUMENTS ??= ts.createDocumentRegistry());
    try {
      const fix = service.getCombinedCodeFix({ type: "file", fileName: file }, "inferFromUsage", ts.getDefaultFormatCodeSettings("\n"), {});
      let code = text;
      for (const e of [...(fix.changes.find((c) => c.fileName === file)?.textChanges ?? [])].sort((a, b) => b.span.start - a.span.start)) {
        const types = e.newText
          // Behind a comma on the same line a comment would belong to the comma.
          .replace(/^\/\*\*\n/, "\n$&")
          .replaceAll("{{}}", "{{ [x: string]: any; }}")
          .replace(/\{ (?:\w+: \([^{}]*\) => [^;{}]+; )+\}/g, (shape) => BUILT_INS.find(([, names]) => [...shape.matchAll(/(\w+): \(/g)].every((m) => names.has(m[1]!)))?.[0] ?? shape);
        code = code.slice(0, e.span.start) + types + code.slice(e.span.start + e.span.length);
      }
      const read = parse(code);
      const found = functions(read);
      // Comments were added and nothing else, so both files have the same functions in the same order.
      if (found.length === free.length) {
        typed = read;
        found.forEach((f, i) => f.parameters.forEach((p, j) => free[i]![j] && FROM_USE.add(p)));
      }
    } catch {
      // The compiler's fix can fail on unusual code: the file then counts as untyped.
    } finally {
      service.dispose();
    }
  }
  if (TYPED.size >= PROGRAM_CACHE_SIZE) TYPED.delete(TYPED.keys().next().value!);
  TYPED.set(key, typed);
  return typed;
}
let DOCUMENTS: ts.DocumentRegistry | undefined;

/** The host for one Unit file: a JavaScript file is read with the types its code shows. */
function hostFor(abs: string): ts.CompilerHost {
  const host = programHost();
  if (!JS_FILE.test(abs)) return host;
  return { ...host, getSourceFile: (file, ...rest) => (resolve(file) === resolve(abs) ? typedByUse(resolve(abs)) : host.getSourceFile(file, ...rest)) };
}

function typeKey(t: CanonicalType): string {
  return JSON.stringify(t);
}

/** A text as a regular expression for itself. */
const literally = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
/** A number as `${number}` writes it. */
const WRITTEN_NUMBER = "-?(?:0|[1-9]\\d{0,5})(?:\\.\\d{0,2}[1-9])?";

type Scalar = Extract<CanonicalType, { t: "bool" | "int" | "float" | "str" }>;
const isScalar = (t: CanonicalType): t is Scalar => t.t === "bool" || t.t === "int" || t.t === "float" || t.t === "str";

/** `"a" | "b"` is one text with two values, `true | false` any boolean. */
function either(a: Scalar, b: Scalar): Scalar {
  if (a.t === "str" && b.t === "str" && (a.like !== undefined || b.like !== undefined)) {
    const likes = [a, b].map((x) => x.like ?? x.values?.map(literally).join("|"));
    return likes.includes(undefined) ? { t: "str" } : { t: "str", like: [...new Set(likes)].join("|") };
  }
  if (a.values === undefined || b.values === undefined) return { t: a.t };
  const values = [...new Set([...a.values, ...b.values])].sort((x, y) => (a.t === "str" ? (x < y ? -1 : 1) : Number(x) - Number(y)));
  return a.t === "bool" && values.length > 1 ? { t: "bool" } : { t: a.t, values };
}

function unionOf(members: CanonicalType[]): CanonicalType {
  const flat: CanonicalType[] = [];
  const seen = new Set<string>();
  for (const m of members.flatMap((x) => (x.t === "union" ? x.of : [x]))) {
    const at = isScalar(m) ? flat.findIndex((x) => x.t === m.t) : -1;
    if (at >= 0) flat[at] = either(flat[at] as Scalar, m as Scalar);
    else if (!seen.has(typeKey(m))) flat.push(m);
    seen.add(typeKey(m));
  }
  // Checker member order follows internal type ids; sort so a signature reads the same in every program.
  flat.sort((a, b) => CANONICAL_TAGS.indexOf(a.t as CanonicalTag) - CANONICAL_TAGS.indexOf(b.t as CanonicalTag) || (typeKey(a) < typeKey(b) ? -1 : typeKey(a) > typeKey(b) ? 1 : 0));
  return flat.length === 1 ? flat[0] : { t: "union", of: flat };
}

/** A type that contains itself and was followed as far as it is useful. */
class RecursiveType extends SignatureError {}
/** Levels of a recursive type (a tree) that inputs are made for: with three of them, one order of visiting it differs from another. */
const LEVELS = 3;
/** Object types that one type may be made of; a syntax tree with fifty kinds of nodes grows by all of them on every level. */
const MOST_OBJECTS = 1500;
class TooLarge extends Error {}
const growth = { levels: LEVELS, objects: 0 };
/** What a type parameter without a limit stands for, when the caller can pass values of several types (whole Go packages take `any`). */
let anyT: CanonicalType | undefined;
/** What `any` stands for inside a type that was read from the use of an untyped value. */
let anyInside: CanonicalType | undefined;
/** The members of a union that REWA cannot pass, where the others are enough: `string | SemVer` is a text. */
let withoutForm: string[] | undefined;
/** Types that contain themselves, as far as they were followed. */
const recursive = new WeakSet<ts.Type>();

/** An interface, type literal, Record or data class as a plain object with its declared properties. */
function objectType(checker: ts.TypeChecker, type: ts.Type, where: string, depth: number, path: readonly ts.Type[], fail: (why: string) => never): CanonicalType {
  const ts = compiler();
  if (type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0) fail("is a function, which REWA cannot hand from one language to another");
  const symbol = type.getSymbol();
  // Promise, RegExp, Error and other built-ins are not data; Record and Partial are, under the name __type.
  const builtIn = symbol?.declarations?.some((d) => /[\\/]typescript[\\/]lib[\\/]lib\./.test(d.getSourceFile().fileName)) ?? false;
  if (builtIn && symbol?.getName() !== "__type") fail("cannot be compared across languages");
  if (path.filter((p) => p === type).length >= growth.levels) {
    recursive.add(type);
    throw new RecursiveType(`${where}: type ${checker.typeToString(type)} contains itself`);
  }
  if (++growth.objects > MOST_OBJECTS) throw new TooLarge(where);
  const below = [...path, type];
  const index = checker.getIndexInfoOfType(type, ts.IndexKind.String);
  const numbered = checker.getIndexInfoOfType(type, ts.IndexKind.Number);
  const props = checker.getPropertiesOfType(type);
  if (props.length === 0) {
    const named = index ?? numbered;
    // `{}`, and Partial<T> of any object: properties that nobody named.
    if (named === undefined) return ANY_OBJECT;
    const key: CanonicalType = index === undefined ? { t: "str", like: "0|[1-9]\\d{0,3}" } : { t: "str" };
    try {
      return { t: "map", key, value: canonicalTypeOf(checker, named.type, where, depth + 1, below), object: true };
    } catch (e) {
      if (!(e instanceof RecursiveType)) throw e;
      return { t: "map", key, value: { t: "null" }, object: true, fields: [] };
    }
  }
  const fields: ObjectField[] = [];
  const omits: string[] = [];
  for (const p of props) {
    const at = p.valueDeclaration ?? p.declarations?.[0];
    if (at !== undefined && ts.getCombinedModifierFlags(at) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) fail("has private members");
    const optional = (p.flags & ts.SymbolFlags.Optional) !== 0;
    try {
      const t = canonicalTypeOf(checker, checker.getTypeOfSymbol(p), `${where}.${p.getName()}`, depth + 1, below);
      // An optional property is left out or holds a value; `undefined` on its own adds nothing.
      const rest = optional && t.t === "union" && t.of.some((m) => m.t === "undefined") ? unionOf(t.of.filter((m) => m.t !== "undefined")) : t;
      fields.push({ name: p.getName(), type: rest, ...(optional ? { optional: true as const } : {}) });
    } catch (e) {
      if (!(e instanceof SignatureError) || !optional) throw e;
      if (!(e instanceof RecursiveType)) omits.push(p.getName());
    }
  }
  return { t: "map", key: { t: "str" }, value: fields.length === 0 ? { t: "null" } : unionOf(fields.map((f) => f.type)), object: true, fields, ...(omits.length > 0 ? { omits } : {}), ...selfOf(type) };
}

/** The name of a type that contains itself. */
function selfOf(type: ts.Type): { self?: string } {
  const name = type.aliasSymbol?.getName() ?? type.getSymbol()?.getName();
  return recursive.has(type) && name !== undefined && name !== "__type" ? { self: name } : {};
}

/** An object of which only that much is known. */
const ANY_OBJECT: CanonicalType = { t: "map", key: { t: "str" }, value: { t: "union", of: [{ t: "float" }, { t: "str" }] }, object: true };

/** The texts of a type such as `${number}px` as a regular expression, or undefined when a part of it can be any text of another type. */
function templateOf(checker: ts.TypeChecker, type: ts.Type): string | undefined {
  const ts = compiler();
  if (type.isStringLiteral()) return literally(type.value);
  if (type.isNumberLiteral()) return literally(String(type.value));
  if (type.isUnion()) {
    const parts = type.types.map((t) => templateOf(checker, t));
    return parts.includes(undefined) ? undefined : `(?:${parts.join("|")})`;
  }
  if (type.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type);
  if (type.flags & ts.TypeFlags.Number) return WRITTEN_NUMBER;
  if (type.flags & ts.TypeFlags.BigInt) return "-?(?:0|[1-9]\\d{0,20})";
  if (type.flags & ts.TypeFlags.String) return "[\\s\\S]*";
  if (type.flags & ts.TypeFlags.TemplateLiteral) {
    const { texts, types } = type as ts.TemplateLiteralType;
    const parts = types.map((t) => templateOf(checker, t));
    return parts.includes(undefined) ? undefined : texts.map((text, i) => literally(text) + (parts[i] ?? "")).join("");
  }
  return undefined;
}

/** The Canonical_Value type of a checker type; throws SignatureError naming `where` when there is none. */
export function canonicalTypeOf(checker: ts.TypeChecker, type: ts.Type, where: string, depth = 0, path: readonly ts.Type[] = []): CanonicalType {
  if (depth === 0) {
    for (growth.levels = LEVELS; ; growth.levels--) {
      growth.objects = 0;
      try {
        return formOf(checker, type, where, 1, path);
      } catch (e) {
        if (!(e instanceof TooLarge)) throw e;
        if (growth.levels === 1) throw new SignatureError(`${where}: type ${checker.typeToString(type)} has too many parts`);
      }
    }
  }
  return formOf(checker, type, where, depth, path);
}

function formOf(checker: ts.TypeChecker, type: ts.Type, where: string, depth: number, path: readonly ts.Type[]): CanonicalType {
  const ts = compiler();
  const fail = (why: string): never => {
    throw new SignatureError(`${where}: type ${checker.typeToString(type)} ${why}`);
  };
  if (depth > 32) fail("nests too deeply");
  const f = type.flags;
  if (f & ts.TypeFlags.TypeParameter) {
    const c = checker.getBaseConstraintOfType(type);
    const free = c === undefined || c === type || (c.flags & (ts.TypeFlags.Unknown | ts.TypeFlags.Any)) !== 0;
    const declared = type.getSymbol()?.declarations?.[0];
    if (declared !== undefined && ts.isTypeParameterDeclaration(declared)) {
      // `K extends keyof T` names a property, and what has properties is an object.
      const limit = declared.constraint;
      if (limit !== undefined && ts.isTypeOperatorNode(limit) && limit.operator === ts.SyntaxKind.KeyOfKeyword && c !== undefined && !c.isUnion()) return { t: "str" };
      if (limit !== undefined && ts.isTypeOperatorNode(limit) && limit.operator === ts.SyntaxKind.KeyOfKeyword && c?.isUnion() && c.types.some((m) => m.flags & ts.TypeFlags.ESSymbol)) return { t: "str" };
      if (free && new RegExp(`\\bkeyof\\s+${declared.name.text}\\b`).test(declared.parent.getText())) return ANY_OBJECT;
    }
    if (free && anyT !== undefined) return anyT;
    if (free) fail("is an unconstrained type parameter");
    return canonicalTypeOf(checker, c!, where, depth + 1, path);
  }
  if (f & ts.TypeFlags.NonPrimitive) return ANY_OBJECT;
  if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) && anyInside !== undefined) return anyInside;
  if (f & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) fail("says nothing about its values: declare a type, or a JSDoc @param type in JavaScript");
  if (f & ts.TypeFlags.EnumLike) {
    const members = type.isUnion() ? type.types : [type];
    const values = members.map((m) => (m as ts.StringLiteralType | ts.NumberLiteralType).value);
    if (values.length > 0 && values.every((v) => typeof v === "string")) return { t: "str", values: values as string[] };
    if (values.length > 0 && values.every((v) => typeof v === "number")) return { t: "float", values: (values as number[]).map(floatText) };
    fail("is an enum whose values are not known");
  }
  if (f & ts.TypeFlags.Boolean) return { t: "bool" };
  // The only values a caller may pass: `"asc" | "desc"`, or the tag of a variant such as `{ kind: "circle"; r: number }`.
  if (f & ts.TypeFlags.BooleanLiteral) return { t: "bool", values: [checker.typeToString(type)] };
  if (type.isStringLiteral()) return { t: "str", values: [type.value] };
  if (type.isNumberLiteral()) return { t: "float", values: [floatText(type.value)] };
  if (type.isIntersection()) {
    // `string & { __brand: "Id" }` is a string at run time; `A & B` of two shapes has the properties of both.
    const plain = type.types.find((m) => !(m.flags & ts.TypeFlags.Object));
    return plain === undefined ? objectType(checker, type, where, depth, path, fail) : canonicalTypeOf(checker, plain, where, depth + 1, path);
  }
  if (type.isUnion()) {
    const named = type.aliasSymbol !== undefined;
    if (named && path.filter((p) => p === type).length >= growth.levels) {
      recursive.add(type);
      throw new RecursiveType(`${where}: type ${checker.typeToString(type)} contains itself`);
    }
    const below = named ? [...path, type] : path;
    const members = type.types.flatMap((m) => {
      try {
        return [canonicalTypeOf(checker, m, where, depth + 1, below)];
      } catch (e) {
        if (e instanceof RecursiveType) return []; // the finite members of a tree type are enough
        if (withoutForm === undefined || !(e instanceof SignatureError)) throw e;
        withoutForm.push(checker.typeToString(m));
        return [];
      }
    });
    if (members.length === 0 && withoutForm !== undefined && withoutForm.length > 0) fail("cannot be compared across languages");
    if (members.length === 0) throw new RecursiveType(`${where}: type ${checker.typeToString(type)} contains itself`);
    const all = unionOf(members);
    return all.t === "union" ? { ...all, ...selfOf(type) } : all;
  }
  if (f & ts.TypeFlags.Number) return { t: "float" };
  if (f & (ts.TypeFlags.BigInt | ts.TypeFlags.BigIntLiteral)) return { t: "int" };
  if (f & ts.TypeFlags.TemplateLiteral) {
    const like = templateOf(checker, type);
    return like === undefined ? { t: "str" } : { t: "str", like };
  }
  if (f & (ts.TypeFlags.String | ts.TypeFlags.StringMapping)) return { t: "str" };
  if (f & ts.TypeFlags.Null) return { t: "null" };
  if (f & (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never)) return { t: "undefined" };
  if (f & ts.TypeFlags.Object) {
    const args = (): readonly ts.Type[] => checker.getTypeArguments(type as ts.TypeReference);
    if (checker.isTupleType(type)) {
      const flags = (type as ts.TupleTypeReference).target.elementFlags;
      if (args().length === 0 || flags.some((e) => e !== ts.ElementFlags.Required)) fail("is a tuple with optional or rest members");
      const items = args().map((a) => canonicalTypeOf(checker, a, where, depth + 1, path));
      return { t: "list", of: unionOf(items), items };
    }
    if (checker.isArrayType(type)) {
      try {
        return { t: "list", of: canonicalTypeOf(checker, args()[0], where, depth + 1, path) };
      } catch (e) {
        // The leaves of a tree: a list that has nothing in it.
        if (e instanceof RecursiveType) return { t: "list", of: { t: "null" }, items: [] };
        throw e;
      }
    }
    const name = type.getSymbol()?.getName();
    switch (name) {
      case "Date":
        return { t: "datetime" };
      case "Uint8Array":
        return { t: "bytes" };
      // Node's Buffer is a Uint8Array that decodes text in toString; a plain Uint8Array stays one.
      case "Buffer":
        return { t: "bytes", buffer: true } as CanonicalType;
      case "Set":
      case "ReadonlySet":
        return { t: "set", of: canonicalTypeOf(checker, args()[0], where, depth + 1, path) };
      case "Map":
      case "ReadonlyMap":
        return {
          t: "map",
          key: canonicalTypeOf(checker, args()[0], where, depth + 1, path),
          value: canonicalTypeOf(checker, args()[1], where, depth + 1, path),
        };
    }
    return objectType(checker, type, where, depth, path, fail);
  }
  return fail("cannot be compared across languages");
}

/** Something a file offers: the name a caller knows it by, and what stands behind that name. */
export interface Offered {
  name: string;
  sym: ts.Symbol;
  decl: ts.Declaration;
}

const declOf = (sym: ts.Symbol): ts.Declaration | undefined => sym.valueDeclaration ?? sym.declarations?.[0];

/** What an export stands for: through `export { a as b }`, `module.exports = { a, b: a }` and `exports.b = a`. */
function behind(checker: ts.TypeChecker, exported: ts.Symbol): ts.Symbol {
  const ts = compiler();
  const seen = new Set<ts.Symbol>();
  let sym = exported;
  while (!seen.has(sym)) {
    seen.add(sym);
    if (sym.flags & ts.SymbolFlags.Alias) {
      sym = checker.getAliasedSymbol(sym);
      continue;
    }
    const d = declOf(sym);
    if (d === undefined) break;
    // A whole file has nothing around it.
    if (d.parent === undefined) break;
    const assigned = ts.isBinaryExpression(d.parent) && (d.parent.left as ts.Node) === d ? d.parent.right : ts.isPropertyAssignment(d) ? d.initializer : undefined;
    const value = assigned === undefined ? undefined : unwrap(assigned);
    const next = ts.isShorthandPropertyAssignment(d) ? checker.getShorthandAssignmentValueSymbol(d) : value !== undefined && ts.isIdentifier(value) ? checker.getSymbolAtLocation(value) : undefined;
    if (next === undefined) break;
    sym = next;
  }
  return sym;
}

/**
 * Everything a file offers by name, each name once. To the checker a CommonJS file is no module
 * of its own, and what it puts in `module.exports = { ... }` is a property, not an export.
 */
export function offeredBy(checker: ts.TypeChecker, sf: ts.SourceFile): Offered[] {
  const ts = compiler();
  const mod = checker.getSymbolAtLocation(sf) ?? (sf as { symbol?: ts.Symbol }).symbol;
  const out = new Map<string, Offered>();
  // A wrapper that only asks for `typeof exports` is no module to the compiler.
  if (mod === undefined) return objectFunctions(checker, sf);
  const whole = mod.exports?.get(ts.InternalSymbolName.ExportEquals);
  const type = whole === undefined ? undefined : checker.getTypeOfSymbolAtLocation(behind(checker, whole), sf);
  for (const e of [...checker.getExportsOfModule(mod), ...(type === undefined || checker.isArrayLikeType(type) ? [] : type.getProperties())]) {
    const name = e.getName();
    if (name === "__esModule" || out.has(name)) continue;
    const sym = behind(checker, e);
    const decl = declOf(sym);
    // What a class has beside its instances belongs to the class.
    if (decl?.parent !== undefined && !ts.isClassLike(decl.parent)) out.set(name, { name, sym, decl });
  }
  for (const o of objectFunctions(checker, sf)) if (!out.has(o.name)) out.set(o.name, o);
  return [...out.values()];
}

/** The function that a UMD wrapper calls to make the module: `(function (root, factory) { ... }(this, function () { ... }))`. */
function factoryOf(sf: ts.SourceFile): ts.FunctionExpression | ts.ArrowFunction | undefined {
  const ts = compiler();
  for (const s of sf.statements) {
    if (!ts.isExpressionStatement(s)) continue;
    const e = unwrap(s.expression);
    const call = ts.isPrefixUnaryExpression(e) ? unwrap(e.operand) : e;
    if (!ts.isCallExpression(call) || !ts.isFunctionExpression(unwrap(call.expression)) || !/\bexports\b/.test(unwrap(call.expression).getText(sf))) continue;
    const made = call.arguments.map(unwrap).find((a): a is ts.FunctionExpression | ts.ArrowFunction => ts.isFunctionExpression(a) || ts.isArrowFunction(a));
    if (made !== undefined) return made;
  }
  return undefined;
}

/**
 * The functions of the object that a file offers as a whole: `export default { parse }`, an object that gets them later
 * by `engine.render = function ...`, and what the factory of a UMD wrapper returns or puts into `exports`.
 */
function objectFunctions(checker: ts.TypeChecker, sf: ts.SourceFile): Offered[] {
  const ts = compiler();
  const factory = factoryOf(sf);
  const body = factory === undefined ? sf.statements : ts.isBlock(factory.body) ? factory.body.statements : undefined;
  if (body === undefined) return [];
  const [given] = factory?.parameters ?? [];
  const back = [...body].reverse().find(ts.isReturnStatement)?.expression;
  const standard = sf.statements.find((s): s is ts.ExportAssignment => ts.isExportAssignment(s));
  const whole = factory === undefined ? (wholeValue(sf) ?? (standard === undefined ? undefined : unwrap(standard.expression))) : back === undefined ? given?.name : unwrap(back);
  if (whole === undefined) return [];
  const values = new Map<string, ts.Node>();
  const fill = (o: ts.Expression | undefined): void => {
    if (o === undefined || !ts.isObjectLiteralExpression(o)) return;
    for (const p of o.properties) {
      if (p.name === undefined || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name))) continue;
      if (ts.isMethodDeclaration(p)) values.set(p.name.text, p);
      else if (ts.isPropertyAssignment(p)) values.set(p.name.text, unwrap(p.initializer));
      else if (ts.isShorthandPropertyAssignment(p)) values.set(p.name.text, p);
    }
  };
  if (ts.isIdentifier(whole)) {
    for (const s of body) {
      if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.name.text === whole.text && d.initializer !== undefined) fill(unwrap(d.initializer));
      if (!ts.isExpressionStatement(s) || !ts.isBinaryExpression(s.expression)) continue;
      const { left, operatorToken } = s.expression;
      if (operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(left) && ts.isIdentifier(left.expression) && left.expression.text === whole.text) values.set(left.name.text, lastAssigned(s.expression));
    }
  } else if (ts.isExpression(whole)) fill(whole);
  return [...values].flatMap(([name, value]): Offered[] => {
    const named = ts.isShorthandPropertyAssignment(value) ? checker.getShorthandAssignmentValueSymbol(value) : ts.isIdentifier(value) ? checker.getSymbolAtLocation(value) : (value as { symbol?: ts.Symbol }).symbol;
    const sym = named === undefined ? undefined : behind(checker, named);
    const decl = sym === undefined ? undefined : declOf(sym);
    return sym === undefined || signatureDeclOf(decl) === undefined ? [] : [{ name, sym, decl: decl! }];
  });
}

/** The value of `module.exports = value` or `export = value`: what the file is as a whole. */
function wholeValue(sf: ts.SourceFile): ts.Expression | undefined {
  const ts = compiler();
  let whole: ts.Expression | undefined;
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && stmt.isExportEquals) whole = unwrap(stmt.expression);
    if (!ts.isExpressionStatement(stmt)) continue;
    // `exports = module.exports = value` assigns the value to both.
    let [e, hit] = [unwrap(stmt.expression), false];
    while (ts.isBinaryExpression(e) && e.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      hit ||= isModuleExports(e.left);
      e = unwrap(e.right);
    }
    if (hit) whole = e;
  }
  return whole;
}

/** The value at the end of `a = b = value`. */
function lastAssigned(e: ts.BinaryExpression): ts.Expression {
  const ts = compiler();
  let value = unwrap(e.right);
  while (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.EqualsToken) value = unwrap(value.right);
  return value;
}

/** The function or class a file is as a whole, by its own name, or as "default" when it has none. */
function wholeOf(checker: ts.TypeChecker, sf: ts.SourceFile): Offered | undefined {
  const ts = compiler();
  const value = wholeValue(sf);
  if (value === undefined) return undefined;
  if (ts.isIdentifier(value)) {
    const named = checker.getSymbolAtLocation(value);
    const sym = named === undefined ? undefined : behind(checker, named);
    const decl = sym === undefined ? undefined : declOf(sym);
    return sym === undefined || decl === undefined ? undefined : { name: value.text, sym, decl };
  }
  if (!ts.isFunctionExpression(value) && !ts.isArrowFunction(value) && !ts.isClassExpression(value)) return undefined;
  const sym = (value as { symbol?: ts.Symbol }).symbol;
  return sym === undefined ? undefined : { name: value.name?.text ?? "default", sym, decl: value };
}

/** The functions and classes that this very file declares and offers: a barrel's re-exports belong to their own file. */
function declaredIn(checker: ts.TypeChecker, sf: ts.SourceFile): Offered[] {
  const ts = compiler();
  const named = offeredBy(checker, sf);
  const whole = wholeOf(checker, sf);
  if (whole !== undefined && !named.some((o) => o.name === whole.name)) named.push(whole);
  /** `exports.Cart = require("./cart").Cart` */
  const passedOn = (d: ts.Declaration): boolean => {
    const given = ts.isPropertyAssignment(d) ? d.initializer : ts.isBinaryExpression(d.parent) && (d.parent.left as ts.Node) === d ? lastAssigned(d.parent) : undefined;
    const member = given === undefined ? undefined : unwrap(given);
    return member !== undefined && ts.isPropertyAccessExpression(member) && requireSpec(unwrap(member.expression))?.text.startsWith(".") === true;
  };
  return named
    .filter((o) => o.decl.getSourceFile() === sf && !passedOn(o.decl))
    .map((o) => {
      // `export default function parse` is known as parse, unless the file offers another parse.
      const own = o.name === "default" && (ts.isFunctionDeclaration(o.decl) || ts.isFunctionExpression(o.decl)) ? o.decl.name?.text : undefined;
      return own === undefined || named.some((x) => x.name === own) ? o : { ...o, name: own };
    });
}

function callSignatures(checker: ts.TypeChecker, sym: ts.Symbol, decl: ts.Declaration): readonly ts.Signature[] {
  return checker.getTypeOfSymbolAtLocation(sym, decl).getCallSignatures();
}

/** Whether a function reads `this`: called alone it has no object, so every answer would come from that and not from its code. */
function readsThis(decl: ts.Declaration): boolean {
  const ts = compiler();
  const fn = signatureDeclOf(decl) as (ts.SignatureDeclaration & { body?: ts.Node }) | undefined;
  if (fn?.body === undefined || ts.isArrowFunction(fn)) return false;
  const found = (node: ts.Node): boolean =>
    node.kind === ts.SyntaxKind.ThisKeyword || (!(ts.isFunctionLike(node) && !ts.isArrowFunction(node)) && !ts.isClassLike(node) && ts.forEachChild(node, (c) => found(c) || undefined) === true);
  return ts.forEachChild(fn.body, (c) => found(c) || undefined) === true;
}

/** How a Unit is reached from its file (the export the call shim must read). */
export type UnitAccess = { kind: "named"; name: string } | { kind: "default" } | { kind: "module" } | { kind: "hidden"; name: string };

interface ResolvedUnit {
  decl: ts.SignatureDeclaration;
  access: UnitAccess;
}

/** The function declaration a symbol names, when it has one. */
function signatureDeclOf(decl: ts.Declaration | undefined): ts.SignatureDeclaration | undefined {
  const ts = compiler();
  if (decl === undefined) return undefined;
  // CommonJS `exports.x = function ...`: the export's declaration is the assignment target.
  if ((ts.isPropertyAccessExpression(decl) || ts.isElementAccessExpression(decl)) && ts.isBinaryExpression(decl.parent) && decl.parent.left === decl) {
    return signatureDeclOf(decl.parent);
  }
  if (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl) || ts.isArrowFunction(decl) || ts.isMethodDeclaration(decl)) return decl;
  if (ts.isVariableDeclaration(decl) && decl.initializer !== undefined) {
    const init = unwrap(decl.initializer);
    if (ts.isFunctionExpression(init) || ts.isArrowFunction(init)) return init;
  }
  if (ts.isBinaryExpression(decl) && decl.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const init = unwrap(decl.right);
    if (ts.isFunctionExpression(init) || ts.isArrowFunction(init)) return init;
    // `exports.A = exports.B = fn`: the right side is another assignment, or the name of a function of the file.
    if (ts.isBinaryExpression(init) && init.operatorToken.kind === ts.SyntaxKind.EqualsToken) return signatureDeclOf(init);
    if (ts.isIdentifier(init)) return topLevelFunctionDeclaration(decl.getSourceFile(), init.text);
  }
  return undefined;
}

/** True for `module.exports` on the left of `=`. */
function isModuleExports(e: ts.Expression): boolean {
  const ts = compiler();
  return ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "module" && e.name.text === "exports";
}

/** True for an assignment target `module.exports`, `module.exports.x` or `exports.x`. */
function isCjsAssignTarget(e: ts.Expression): boolean {
  const ts = compiler();
  if (!ts.isPropertyAccessExpression(e)) return false;
  if (ts.isIdentifier(e.expression) && (e.expression.text === "exports" || (e.expression.text === "module" && e.name.text === "exports"))) return true;
  return isCjsAssignTarget(e.expression);
}

/** A top-level `function name` declaration of the file. */
function topLevelFunctionDeclaration(sf: ts.SourceFile, name: string): ts.FunctionDeclaration | undefined {
  const ts = compiler();
  for (const stmt of sf.statements) if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name) return stmt;
  return undefined;
}

/**
 * The declaration a Unit names and how it is reached: a named export, a default
 * export named `symbol`, a CommonJS/`export =` module target, a hidden
 * top-level function, or an anonymous default export.
 */
function resolveUnit(checker: ts.TypeChecker, sf: ts.SourceFile, symbol: string): ResolvedUnit | undefined {
  const ts = compiler();
  const exports = offeredBy(checker, sf);
  const def = exports.find((o) => o.name === "default");

  // 1. A named export with a call signature.
  const named = exports.find((o) => o.name === symbol);
  if (named !== undefined) {
    const calls = callSignatures(checker, named.sym, named.decl);
    // `export const b = a`, or a function that another call makes: its type says what it takes.
    const decl = signatureDeclOf(named.decl) ?? (calls[0]?.getDeclaration() as ts.SignatureDeclaration | undefined);
    if (decl !== undefined && calls.length > 0) {
      return { decl, access: { kind: "named", name: symbol } };
    }
  }

  // 2. The default export is a function named `symbol`.
  if (def !== undefined) {
    const vd = def.decl;
    const decl = signatureDeclOf(vd);
    if (decl !== undefined && (ts.isFunctionDeclaration(decl) || ts.isFunctionExpression(decl)) && decl.name?.text === symbol) {
      return { decl, access: { kind: "default" } };
    }
    if (decl !== undefined && ts.isVariableDeclaration(vd) && ts.isIdentifier(vd.name) && vd.name.text === symbol) {
      return { decl, access: { kind: "default" } };
    }
  }
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const e = unwrap(stmt.expression);
      if (ts.isFunctionExpression(e) && e.name?.text === symbol) return { decl: e, access: { kind: "default" } };
    }
  }

  // 3. CommonJS `module.exports = symbol` (or TS `export = symbol`).
  const whole = wholeOf(checker, sf);
  const wholeDecl = whole === undefined ? undefined : signatureDeclOf(whole.decl);
  if (whole !== undefined && wholeDecl !== undefined && whole.name === symbol && symbol !== "default") return { decl: wholeDecl, access: { kind: "module" } };

  // 4. A top-level function the file does not export.
  const hidden = topLevelFunctionDeclaration(sf, symbol);
  if (hidden !== undefined) return { decl: hidden, access: { kind: "hidden", name: symbol } };

  // 5. An anonymous default export.
  if (def !== undefined && (ts.isFunctionDeclaration(def.decl) || ts.isFunctionExpression(def.decl)) && def.decl.name === undefined) {
    return { decl: def.decl, access: { kind: "default" } };
  }
  for (const stmt of sf.statements) {
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals) {
      const e = unwrap(stmt.expression);
      if (ts.isFunctionExpression(e) || ts.isArrowFunction(e)) return { decl: e, access: { kind: "default" } };
    }
  }
  if (whole !== undefined && (ts.isFunctionExpression(whole.decl) || ts.isArrowFunction(whole.decl))) return { decl: whole.decl, access: { kind: "default" } };
  return undefined;
}

/** The function a Unit names, however its file offers it. */
export const functionOf = (checker: ts.TypeChecker, sf: ts.SourceFile, symbol: string): ts.SignatureDeclaration | undefined => resolveUnit(checker, sf, symbol)?.decl;

/** Extra inputs to `signatureFromProgram`: the checkout root (for test calls) and fixture Cases. */
export interface SignatureContext {
  repoRoot?: string;
  evidence?: readonly Case[];
  /** The original may be called: a parameter that nothing declares is left open for learn.ts, which tries it out. */
  open?: true;
  /** The JavaScript file whose types this file declares, and how that one offers the Unit. */
  typesOf?: { file: string; access: UnitAccess };
}

/** The type that holds all the values, or undefined when they do not show one: only empty lists, for example, unless `empty` says what those hold. */
export function typeShown(values: readonly (Canonical | { t: "datetime" })[], empty?: CanonicalType): CanonicalType | undefined {
  const types: CanonicalType[] = [];
  const maps = values.filter((v): v is Extract<Canonical, { t: "map" }> => v.t === "map");
  for (const t of ["list", "set"] as const) {
    const all = values.filter((v): v is Extract<Canonical, { t: "list" | "set" }> => v.t === t);
    // PHP has one kind of array: an empty one beside a dictionary is an empty dictionary.
    if (all.length === 0 || (maps.length > 0 && all.every((l) => l.v.length === 0))) continue;
    const of = typeShown(all.flatMap((l) => l.v), empty) ?? empty;
    if (of !== undefined) types.push({ t, of });
  }
  // `{ "/api/*": "/$1" }` is a table, whatever the language calls it.
  const named = (o: Extract<Canonical, { t: "map" }>): boolean => o.object === true && o.v.every(([k]) => k.t === "str" && /^[\p{L}_$][\p{L}\p{N}_$-]*$/u.test(k.v));
  const objects = maps.every(named) ? maps : [];
  const tables = objects.length > 0 ? [] : maps;
  if (tables.length > 0) {
    const keys = typeShown(tables.flatMap((o) => o.v.map(([k]) => k))) ?? { t: "str" as const };
    // PHP makes a number of the key "12".
    const key = keys.t === "union" && keys.of.some((m) => m.t === "str") ? { t: "str" as const } : keys;
    const value = typeShown(tables.flatMap((o) => o.v.map(([, x]) => x)), empty) ?? empty;
    if (value !== undefined) types.push({ t: "map", key, value });
  }
  if (objects.length > 0) {
    const seen = new Map<string, Canonical[]>();
    for (const o of objects) for (const [k, x] of o.v) seen.set((k as { v: string }).v, [...(seen.get((k as { v: string }).v) ?? []), x]);
    const fields = [...seen].flatMap(([name, all]): ObjectField[] => {
      // `{ loose: undefined }` says no more than an object without the property.
      const xs = all.filter((x) => x.t !== "undefined");
      const type = typeShown(xs, empty) ?? (xs.some((x) => x.t === "list") ? (empty === undefined ? undefined : { t: "list" as const, of: empty }) : undefined);
      return type === undefined ? [] : [{ name, type, ...(xs.length < objects.length ? { optional: true as const } : {}) }];
    });
    if (fields.length > 0) types.push({ t: "map", key: { t: "str" }, value: unionOf(fields.map((f) => f.type)), object: true, fields });
    else if (empty !== undefined) types.push({ t: "map", key: { t: "str" }, value: empty });
  }
  for (const v of values) if (v.t !== "list" && v.t !== "set" && v.t !== "map") types.push({ t: v.t });
  return types.length === 0 ? undefined : unionOf(types);
}

/** The arguments of every call that the tests of a checkout make, up to `count`; undefined where a value is not written out. */
function callsInTests(root: string, absFile: string, access: UnitAccess, count: number): Shown[][] {
  return walk(root)
    .filter((file) => isTestPath(relative(root, file)) && resolve(file) !== resolve(absFile))
    .flatMap((file) => callArguments(file, readFileSync(file, "utf-8"), absFile, access, count));
}

/** What calls show of each of `count` parameters: the type of its values, and whether a call may leave it out. */
function evidenceTypes(calls: readonly (readonly Shown[])[], count: number): { type?: CanonicalType; leftOut: boolean }[] {
  return [...Array(count).keys()].map((i) => {
    const values = calls.flatMap((args) => args[i] ?? []);
    const type = typeShown(values.filter((v) => v.t !== "undefined"));
    return { ...(type === undefined ? {} : { type }), leftOut: values.some((v) => v.t === "undefined") };
  });
}

/** The names in `{ a = 1, b } = {}` that the type of the parameter lacks: the compiler leaves out b, which the empty object does not have. */
function droppedNames(checker: ts.TypeChecker, name: ts.BindingName, type: ts.Type): string[] {
  const ts = compiler();
  const named = ts.isObjectBindingPattern(name) ? name.elements.filter((e) => e.dotDotDotToken === undefined).map((e) => e.propertyName ?? e.name) : [];
  return named.flatMap((n) => (ts.isIdentifier(n) && checker.getPropertyOfType(type, n.text) === undefined ? [n.text] : []));
}

/** The type of an object with more properties that a call may leave out. */
function withNames(type: CanonicalType, names: readonly string[], any: CanonicalType): CanonicalType {
  if (type.t === "union") return unionOf(type.of.map((m) => withNames(m, names, any)));
  if (type.t !== "map") return type;
  const fields = [...(type.fields ?? []), ...names.map((name): ObjectField => ({ name, type: any, optional: true }))];
  return { ...type, value: unionOf(fields.map((f) => f.type)), fields };
}

/** `{ min, max }: Limits` has no name of its own: the name of its type, or what such a parameter stands for. */
function patternName(type: ts.Type, list: boolean, taken: Set<string>): string {
  const symbol = type.aliasSymbol ?? type.getSymbol();
  const own = symbol?.declarations?.some((d) => !d.getSourceFile().isDeclarationFile) && /^[A-Za-z]\w*$/.test(symbol.getName()) ? symbol.getName() : undefined;
  const base = own === undefined ? (list ? "items" : "options") : own.charAt(0).toLowerCase() + own.slice(1);
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  taken.add(name);
  return name;
}

/** The exported class of a file by its name. */
function classOf(checker: ts.TypeChecker, sf: ts.SourceFile, name: string): ts.ClassLikeDeclaration | undefined {
  const ts = compiler();
  const o = declaredIn(checker, sf).find((x) => x.name === name);
  return [...(o?.sym.declarations ?? []), o?.decl].find((d): d is ts.ClassLikeDeclaration => d !== undefined && ts.isClassLike(d));
}

/** Members of a class that its users see: no static, private or protected ones. */
function openMembers(cls: ts.ClassLikeDeclaration): ts.ClassElement[] {
  return cls.members.filter(isOpenMember);
}

function isOpenMember(m: ts.ClassElement | ts.ParameterDeclaration): boolean {
  const ts = compiler();
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected | ts.ModifierFlags.Static | ts.ModifierFlags.Abstract;
  return m.name !== undefined && ts.isIdentifier(m.name) && (ts.getCombinedModifierFlags(m) & hidden) === 0;
}

/**
 * `Cart.add` as a function: what the constructor takes, the calls made on the
 * object before, and what the method itself takes. After the call, the list of
 * calls holds what the object shows: its getters and public fields.
 * `rows`: the file only declares the types of a class in JavaScript, and these
 * are the calls that choose between several declarations of one method.
 */
function methodSignature(checker: ts.TypeChecker, sf: ts.SourceFile, unit: UnitRef, rows?: readonly ObjectRow[]): UnitSignature | undefined {
  const declared = rows !== undefined;
  const ts = compiler();
  const [owner, name] = unit.symbol.split(".");
  const cls = classOf(checker, sf, owner!);
  if (cls === undefined) return undefined;
  const members = openMembers(cls);
  const leftForms: string[] = [];
  /** The parameters that calls give, and the places of those that no call gives: a later one then follows an empty place. */
  const paramsOf = (d: ts.SignatureDeclaration | undefined, where: string): { params: ParamSignature[]; gaps: number[] } => {
    const said = where === unit.symbol || where.startsWith("new ");
    const never: number[] = [];
    const params = (d?.parameters ?? []).flatMap((p, i): ParamSignature[] => {
      if (p.dotDotDotToken !== undefined || !ts.isIdentifier(p.name)) throw new SignatureError(`${where}: a parameter REWA cannot pass`);
      const optional = checker.isOptionalParameter(p) || p.initializer !== undefined;
      withoutForm = declared ? [] : undefined;
      try {
        const type = canonicalTypeOf(checker, checker.getTypeAtLocation(p), `${where} parameter ${p.name.text}`);
        return [{ name: p.name.text, type: optional ? unionOf([type, { t: "undefined" }]) : type }];
      } catch (e) {
        if (!(e instanceof SignatureError) || !optional) throw e;
        never.push(i);
        if (said) leftForms.push(neverGiven(checker, `${where.startsWith("new ") ? "new " : ""}${p.name.text}`, checker.getTypeAtLocation(p)));
        return [];
      } finally {
        if (said && !never.includes(i)) leftForms.push(...(withoutForm ?? []).map((form) => `${(p.name as ts.Identifier).text} as ${form}`));
        withoutForm = undefined;
      }
    });
    return { params, gaps: gapsIn(never, d?.parameters.length ?? 0) };
  };
  const returnsOf = (d: ts.SignatureDeclaration, where: string): CanonicalType => {
    const type = checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(d)!);
    // A method that gives the object back for the next call gives nothing new; one that gives a new object of its class does.
    if ((type as { isThisType?: boolean }).isThisType === true) return { t: "null" };
    if (type.symbol?.valueDeclaration === cls) return { t: "null", self: true } as CanonicalType;
    return canonicalTypeOf(checker, checker.getAwaitedType(type) ?? type, `${where} return`);
  };
  const methods = members.filter((m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && (declared || m.body !== undefined));
  const fitting = <T extends ts.SignatureDeclaration>(all: readonly T[], calls: readonly ObjectRow["args"][]): T | undefined => {
    if (all.length < 2 || !declared) return all[0];
    const sigs = all.map((d) => checker.getSignatureFromDeclaration(d)!);
    const count = Math.max(...sigs.map((s) => s.getParameters().length));
    return all[sigs.indexOf(overloadFor(checker, sigs, calls.map((args) => padded(args, count))))];
  };
  const own = fitting(methods.filter((m) => (m.name as ts.Identifier).text === name), (rows ?? []).filter((r) => r.name === name).map((r) => r.args));
  if (own === undefined) return undefined;
  const steps = methods.flatMap((m): CanonicalType[] => {
    const called = (m.name as ts.Identifier).text;
    try {
      const { params, gaps } = paramsOf(m, called);
      if (gaps.length > 0) return [];
      const fields: ObjectField[] = [{ name: ".", type: { t: "str", values: [called] } }, ...params];
      return [{ t: "map", key: { t: "str" }, value: unionOf(fields.map((f) => f.type)), object: true, fields }];
    } catch (e) {
      // A method that takes a callback is never part of the calls before.
      if (e instanceof SignatureError) return [];
      throw e;
    }
  });
  // `constructor(public count: number)` declares a field too.
  const inConstructor = cls.members.flatMap((m) => (ts.isConstructorDeclaration(m) ? m.parameters.filter((p) => ts.isParameterPropertyDeclaration(p, m) && isOpenMember(p)) : []));
  const shown = [...members, ...inConstructor].flatMap((m): ObjectField[] => {
    if (!ts.isGetAccessor(m) && !ts.isPropertyDeclaration(m) && !ts.isParameter(m)) return [];
    try {
      return [{ name: (m.name as ts.Identifier).text, type: canonicalTypeOf(checker, checker.getTypeAtLocation(m), "field") }];
    } catch (e) {
      if (e instanceof SignatureError) return [];
      throw e;
    }
  });
  const made = paramsOf(fitting(cls.members.filter((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m)), (rows ?? []).map((r) => r.made)), `new ${owner}`);
  const state: CanonicalType = { t: "map", key: { t: "str" }, value: unionOf(shown.length === 0 ? [{ t: "null" }] : shown.map((f) => f.type)), object: true, fields: shown };
  const calls: ParamSignature = { name: "calls", type: { t: "list", of: { t: "union", of: steps } }, mutable: true, after: { t: "list", of: state } };
  const taken = paramsOf(own, unit.symbol);
  const params = [...made.params.map((p) => ({ ...p, name: `new ${p.name}` })), calls, ...taken.params];
  const signature: WithGaps = { unit, params, returns: returnsOf(own, unit.symbol), calls: made.params.length, ...(leftForms.length > 0 ? { omitted: leftForms } : {}) };
  if (taken.gaps.length > 0) signature.gaps = taken.gaps;
  if (made.gaps.length > 0) signature.newGaps = made.gaps;
  return signature;
}

/** The methods of an exported class that REWA can call on an object, and the others with the reason. */
function methodsOf(checker: ts.TypeChecker, sf: ts.SourceFile, file: string, owner: string, cls: ts.ClassLikeDeclaration): { units: UnitRef[]; lost: { name: string; reason: string }[] } {
  const ts = compiler();
  const units: UnitRef[] = [];
  const lost: { name: string; reason: string }[] = [];
  const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
  for (const m of cls.members) {
    if (!ts.isMethodDeclaration(m) || ts.isPrivateIdentifier(m.name) || (ts.getCombinedModifierFlags(m) & hidden) !== 0) continue;
    const name = m.name.getText(sf);
    const unit = { file, symbol: `${owner}.${name}` };
    if (units.some((u) => u.symbol === unit.symbol) || lost.some((l) => l.name === name)) continue;
    try {
      const isStatic = (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) !== 0;
      if (isStatic) {
        if (m.body === undefined || !ts.isIdentifier(m.name)) lost.push({ name, reason: "REWA makes an object and calls its methods, and this one belongs to the class itself or has no body" });
        else units.push(unit);
        continue;
      }
      if (!openMembers(cls).includes(m) || methodSignature(checker, sf, unit) === undefined) lost.push({ name, reason: "REWA makes an object and calls its methods, and this one belongs to the class itself or has no body" });
      else units.push(unit);
    } catch (e) {
      if (!(e instanceof SignatureError)) throw e;
      lost.push({ name, reason: e.message });
    }
  }
  return { units, lost };
}

/** A class as its file writes it: `class`, or a function that gets its methods on its prototype. */
interface ClassShape {
  node: ts.Node;
  made?: ts.SignatureDeclaration;
  methods: Map<string, ts.SignatureDeclaration>;
  statics: Map<string, ts.SignatureDeclaration>;
}

/** The constructor of a class, also the one that it takes from another class of the program. */
function constructorOf(checker: ts.TypeChecker, cls: ts.ClassLikeDeclaration, level = 0): ts.SignatureDeclaration | undefined {
  const ts = compiler();
  const own = cls.members.find((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && m.body !== undefined);
  const base = cls.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
  if (own !== undefined || base === undefined || level > 8) return own;
  const sym = checker.getSymbolAtLocation(base);
  const parent = [...(sym === undefined ? [] : (behind(checker, sym).declarations ?? []))].find((d): d is ts.ClassLikeDeclaration => ts.isClassLike(d));
  return parent === undefined ? undefined : constructorOf(checker, parent, level + 1);
}

/** The functions that a file puts on the prototype of `name`, one by one or as an object. */
function prototypeMethods(sf: ts.SourceFile, name: string): Map<string, ts.SignatureDeclaration> {
  const ts = compiler();
  const methods = new Map<string, ts.SignatureDeclaration>();
  const aliases = new Set<string>();
  const isPrototype = (e: ts.Expression): boolean =>
    ts.isPropertyAccessExpression(e) ? e.name.text === "prototype" && ts.isIdentifier(e.expression) && e.expression.text === name : ts.isIdentifier(e) && aliases.has(e.text);
  const add = (key: string, value: ts.Node): void => {
    const fn = ts.isMethodDeclaration(value) ? value : ts.isExpression(value) ? unwrap(value) : value;
    if (ts.isMethodDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) methods.set(key, fn);
  };
  const addAll = (o: ts.Expression): void => {
    if (ts.isObjectLiteralExpression(o)) for (const p of o.properties) if (p.name !== undefined && ts.isIdentifier(p.name)) add(p.name.text, ts.isPropertyAssignment(p) ? p.initializer : p);
  };
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer !== undefined && isPrototype(unwrap(n.initializer))) aliases.add(n.name.text);
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (isPrototype(n.left)) addAll(lastAssigned(n));
      else if (ts.isPropertyAccessExpression(n.left) && isPrototype(unwrap(n.left.expression))) add(n.left.name.text, lastAssigned(n));
    }
    // Object.assign(Cart.prototype, { add() {} })
    if (ts.isCallExpression(n) && n.arguments.length > 1 && isPrototype(unwrap(n.arguments[0]!))) n.arguments.slice(1).forEach((a) => addAll(unwrap(a)));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return methods;
}

/** A class that a file offers under `owner`, or undefined when that is no class. */
function shapeOf(checker: ts.TypeChecker, sf: ts.SourceFile, owner: string): ClassShape | undefined {
  const ts = compiler();
  const cls = classOf(checker, sf, owner);
  if (cls !== undefined) {
    const methods = new Map<string, ts.SignatureDeclaration>();
    const statics = new Map<string, ts.SignatureDeclaration>();
    const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
    for (const m of cls.members) {
      if (ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.body !== undefined && (ts.getCombinedModifierFlags(m) & ts.ModifierFlags.Static) !== 0) {
        if ((ts.getCombinedModifierFlags(m) & hidden) === 0) statics.set(m.name.text, m);
        continue;
      }
      if (!openMembers(cls).includes(m)) continue;
      const fn = ts.isMethodDeclaration(m) && m.body !== undefined ? m : ts.isPropertyDeclaration(m) && m.initializer !== undefined ? unwrap(m.initializer) : undefined;
      if (fn !== undefined && (ts.isMethodDeclaration(fn) || ts.isFunctionExpression(fn) || ts.isArrowFunction(fn))) methods.set((m.name as ts.Identifier).text, fn);
    }
    const made = constructorOf(checker, cls);
    return { node: cls, ...(made === undefined ? {} : { made }), methods, statics };
  }
  const decl = declaredIn(checker, sf).find((o) => o.name === owner)?.decl;
  const fn = signatureDeclOf(decl);
  if (fn === undefined || decl === undefined || !(ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn))) return undefined;
  const name = ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) ? decl.name.text : (fn.name?.text ?? owner);
  const methods = prototypeMethods(sf, name);
  return methods.size === 0 ? undefined : { node: fn, made: fn, methods, statics: new Map() };
}

/** A method of a class that a file offers, also one that stands on a prototype. */
export function methodOf(checker: ts.TypeChecker, sf: ts.SourceFile, symbol: string): ts.SignatureDeclaration | undefined {
  const [owner, name] = symbol.split(".");
  return name === undefined ? undefined : shapeOf(checker, sf, owner!)?.methods.get(name);
}

/** The public static methods of the classes that a port exports: they are called on the class, so each is a function named `Class.method`. */
export function staticMethods(root: string): UnitRef[] {
  const ts = compiler();
  const files = walk(resolve(root)).filter((f) => /(?<!\.d)\.[mc]?tsx?$/.test(f) && !isTestPath(relative(resolve(root), f)));
  return files.flatMap((f) => {
    const { statements } = ts.createSourceFile(f, readFileSync(f, "utf-8"), ts.ScriptTarget.Latest);
    const has = (n: ts.HasModifiers, ...kinds: ts.SyntaxKind[]): boolean => ts.getModifiers(n)?.some((m) => kinds.includes(m.kind)) === true;
    const named = new Set(statements.flatMap((s) => (ts.isExportDeclaration(s) && s.exportClause !== undefined && ts.isNamedExports(s.exportClause) ? s.exportClause.elements.filter((e) => e.propertyName === undefined).map((e) => e.name.text) : [])));
    return statements.flatMap((c) => (!ts.isClassDeclaration(c) || c.name === undefined || !(has(c, ts.SyntaxKind.ExportKeyword) && !has(c, ts.SyntaxKind.DefaultKeyword) || named.has(c.name.text)) ? []
      : c.members.flatMap((m) => (ts.isMethodDeclaration(m) && m.body !== undefined && ts.isIdentifier(m.name) && has(m, ts.SyntaxKind.StaticKeyword) && !has(m, ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword)
        ? [{ file: toPosix(relative(resolve(root), f)), symbol: `${c.name!.text}.${m.name.text}` }] : []))));
  });
}

/** Members of a class that a user calls: a name with _ in front is not for others. */
const isOpenName = (name: string): boolean => !/^[_#]/.test(name);

/** How a file offers a class. */
function classAccess(checker: ts.TypeChecker, sf: ts.SourceFile, owner: string): UnitAccess {
  if (owner === "default") return { kind: "default" };
  return offeredBy(checker, sf).some((o) => o.name === owner) ? { kind: "named", name: owner } : { kind: "module" };
}

/** The constructor and the methods of a JavaScript class, each with an open place where nothing declares a type; the reason for a method that REWA cannot call. */
function openClass(checker: ts.TypeChecker, sf: ts.SourceFile, file: string, owner: string, shape: ClassShape, rows: readonly ObjectRow[] = []): { made: UnitSignature; methods: Map<string, UnitSignature>; lost: Map<string, string> } {
  const read = (name: string, decl: ts.SignatureDeclaration | undefined, calls: readonly ObjectRow["args"][]): UnitSignature => {
    const unit = { file, symbol: `${owner}.${name}` };
    const sig = decl === undefined ? undefined : checker.getSignatureFromDeclaration(decl);
    if (sig === undefined) return { unit, params: [], returns: OPEN };
    const read = declaredSignature(checker, sf, { unit, where: name === "" ? `new ${owner}` : `${owner}.${name}`, sig, location: decl! }, { open: true }, (count) => calls.map((args) => padded(args, count)));
    if (gapsOf(read).gaps.length > 0) throw new SignatureError(`${owner}.${name}: ${read.omitted!.join(", ")}, and a parameter follows it`);
    return read;
  };
  const made: UnitSignature = { ...read("", shape.made, rows.map((r) => r.made)), returns: OPEN };
  made.calls = made.params.length;
  const methods = new Map<string, UnitSignature>();
  const lost = new Map<string, string>();
  for (const [name, decl] of shape.methods) {
    if (!isOpenName(name)) continue;
    try {
      methods.set(name, read(name, decl, rows.filter((r) => r.name === name).map((r) => r.args)));
    } catch (e) {
      if (!(e instanceof SignatureError)) throw e;
      lost.set(name, e.message);
    }
  }
  return { made, methods, lost };
}

/** The methods of a JavaScript class as Units, and the others with the reason. */
function openMethods(checker: ts.TypeChecker, sf: ts.SourceFile, file: string, owner: string, shape: ClassShape): ReturnType<typeof methodsOf> {
  const statics = [...shape.statics.keys()].filter(isOpenName).map((name) => ({ file, symbol: `${owner}.${name}` }));
  try {
    const { methods, lost } = openClass(checker, sf, file, owner, shape);
    return { units: [...[...methods.keys()].map((name) => ({ file, symbol: `${owner}.${name}` })), ...statics], lost: [...lost].map(([name, reason]) => ({ name, reason })) };
  } catch (e) {
    if (!(e instanceof SignatureError)) throw e;
    return { units: statics, lost: [...shape.methods.keys()].filter(isOpenName).map((name) => ({ name, reason: e.message })) };
  }
}

/** The static method `Class.method` of a class; undefined when objects of the class have one of that name. */
function staticMethodOf(checker: ts.TypeChecker, sf: ts.SourceFile, symbol: string): ts.MethodDeclaration | undefined {
  const ts = compiler();
  const [owner, name] = symbol.split(".");
  const members: readonly ts.ClassElement[] = (name === undefined ? undefined : classOf(checker, sf, owner!)?.members) ?? [];
  const named = members.filter((m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && ts.isIdentifier(m.name) && m.name.text === name);
  return named.every((m) => ts.getModifiers(m)?.some((x) => x.kind === ts.SyntaxKind.StaticKeyword)) ? named.find((m) => m.body !== undefined) : undefined;
}

/** Reads a Unit_Signature from a program; `absFile` must be one of its root files. */
export function signatureFromProgram(program: ts.Program, absFile: string, unit: UnitRef, ctx: SignatureContext = {}): UnitSignature {
  const ts = compiler();
  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(absFile);
  if (sf === undefined) throw new SignatureError(`${unit.file}: file not found`);
  const where = `${unit.file}#${unit.symbol}`;
  let sig: ts.Signature;
  let location: ts.Node = sf;
  let access: UnitAccess | undefined;
  const fixed = staticMethodOf(checker, sf, unit.symbol);
  const method = fixed === undefined && unit.symbol.split(".").length === 2 ? methodSignature(checker, sf, unit) : undefined;
  if (method !== undefined) return method;
  if (fixed !== undefined) {
    sig = checker.getSignatureFromDeclaration(fixed)!;
    location = fixed;
  } else if (unit.symbol.includes(".")) {
    const found = offeredBy(checker, sf).find((o) => o.name === unit.symbol);
    if (found === undefined) throw new SignatureError(`${unit.file} exports no function ${unit.symbol}`);
    const sigs = callSignatures(checker, found.sym, found.decl);
    if (sigs.length === 0) throw new SignatureError(`${where} is not a function`);
    if (sigs.length > 1) throw new SignatureError(`${where} has ${sigs.length} overloads; one call signature is needed`);
    sig = sigs[0]!;
    location = found.decl;
  } else {
    const resolved = resolveUnit(checker, sf, unit.symbol);
    if (resolved === undefined) throw new SignatureError(`${unit.file} exports no function ${unit.symbol} (no named, default, module.exports or top-level function of that name)`);
    access = resolved.access;
    location = resolved.decl;
    const type = checker.getTypeAtLocation(resolved.decl);
    const sigs = type.getCallSignatures();
    if (sigs.length === 0) throw new SignatureError(`${where} is not a function`);
    // Every call of an overload is a call of the one body, which says what it takes.
    const body = sigs.length === 1 ? undefined : type.getSymbol()?.declarations?.find((d): d is ts.FunctionDeclaration => ts.isFunctionDeclaration(d) && d.body !== undefined);
    if (sigs.length > 1 && body === undefined && ctx.typesOf === undefined) throw new SignatureError(`${where} has ${sigs.length} overloads and no body to read; one call signature is needed`);
    location = body ?? resolved.decl;
    sig = checker.getSignatureFromDeclaration(body ?? resolved.decl) ?? sigs[0];
    if (sigs.length > 1 && body === undefined) sig = overloadFor(checker, sigs, ctx.repoRoot === undefined ? [] : callsInTests(resolve(ctx.repoRoot), ctx.typesOf!.file, ctx.typesOf!.access, Math.max(...sigs.map((s) => s.getParameters().length))));
  }
  const shown = (count: number): (readonly Shown[])[] => [
    ...(ctx.evidence ?? []).map((c) => c.args),
    ...(ctx.repoRoot === undefined ? [] : callsInTests(resolve(ctx.repoRoot), ctx.typesOf?.file ?? absFile, ctx.typesOf?.access ?? access ?? { kind: "named", name: unit.symbol }, count)),
  ];
  return declaredSignature(checker, sf, { unit, where, sig, location }, ctx, shown);
}

/** Of several declared ways to call a function, the one that takes the most calls of the tests; when they do not decide, the last one, which by custom is the widest. */
function overloadFor(checker: ts.TypeChecker, sigs: readonly ts.Signature[], calls: readonly (readonly Shown[])[]): ts.Signature {
  const ts = compiler();
  const takes = (sig: ts.Signature): number => {
    const types = sig.getParameters().map((p): CanonicalType | undefined => {
      const decl = p.valueDeclaration;
      const optional = decl !== undefined && ts.isParameter(decl) && checker.isOptionalParameter(decl);
      withoutForm = [];
      try {
        const type = canonicalTypeOf(checker, checker.getTypeOfSymbolAtLocation(p, decl ?? sig.declaration!), p.getName());
        return optional ? orLeftOut(type) : type;
      } catch (e) {
        if (!(e instanceof SignatureError)) throw e;
        return undefined;
      } finally {
        withoutForm = undefined;
      }
    });
    return calls.filter((row) => row.every((v, i) => v === undefined || !("v" in v || v.t === "null" || v.t === "undefined") || (i >= types.length ? v.t === "undefined" : types[i] !== undefined && fitted(v as Canonical, types[i]!) !== undefined))).length;
  };
  const counts = sigs.map(takes);
  return sigs[counts.lastIndexOf(Math.max(...counts))]!;
}

/** The types of a function as its declaration, its code and its calls say them. */
function declaredSignature(checker: ts.TypeChecker, sf: ts.SourceFile, { unit, where, sig, location }: { unit: UnitRef; where: string; sig: ts.Signature; location: ts.Node }, ctx: SignatureContext, calls: (count: number) => readonly (readonly Shown[])[]): UnitSignature {
  const ts = compiler();
  const taken = new Set(sig.getParameters().map((p) => p.getName()));
  const infos = sig.getParameters().map((p) => {
    const decl = p.valueDeclaration;
    if (decl !== undefined && ts.isParameter(decl) && decl.dotDotDotToken !== undefined) {
      throw new SignatureError(`${where} parameter ${p.getName()}: a rest parameter has no fixed arity`);
    }
    const type = checker.getTypeOfSymbolAtLocation(p, decl ?? location);
    const pattern = decl !== undefined && ts.isParameter(decl) && !ts.isIdentifier(decl.name);
    const name = pattern ? patternName(type, ts.isArrayBindingPattern(decl.name), taken) : p.getName();
    // In a JavaScript file a call may leave out any argument the JSDoc does not type, so such a parameter is optional too.
    const used = decl !== undefined && FROM_USE.has(decl);
    const untypedJs = decl !== undefined && ts.isParameter(decl) && JS_FILE.test(decl.getSourceFile().fileName) && decl.type === undefined && ts.getJSDocType(decl) === undefined;
    const spared = decl !== undefined && ts.isParameter(decl) && (checker.isOptionalParameter(decl) || decl.initializer !== undefined) && !untypedJs;
    const optional =
      decl !== undefined && ts.isParameter(decl) && (untypedJs || checker.isOptionalParameter(decl) || decl.questionToken !== undefined || decl.initializer !== undefined);
    const anyUnknown: "any" | "unknown" | undefined = type.flags & ts.TypeFlags.Any ? "any" : type.flags & ts.TypeFlags.Unknown ? "unknown" : undefined;
    return { name, type, optional, spared, anyUnknown, used, dropped: untypedJs && decl.initializer !== undefined ? droppedNames(checker, decl.name, type) : [] };
  });
  const evidence = infos.some((i) => i.anyUnknown !== undefined || i.used) ? evidenceTypes(calls(infos.length), infos.length) : [];
  // What a member of an untyped value holds is a number or a text.
  const loose = JS_FILE.test(sf.fileName);

  const leftForms: string[] = [];
  const computed = infos.map((p, i) => {
    let canonical: CanonicalType | undefined;
    let failure: SignatureError | undefined;
    withoutForm = ctx.typesOf === undefined ? undefined : [];
    const shown = evidence[i]?.type;
    if (p.anyUnknown !== undefined || (p.used && shown !== undefined)) {
      if (shown !== undefined) canonical = shown;
      else if (ctx.open === true) canonical = OPEN;
      else failure = new SignatureError(`${where}: nothing in the code or its tests shows what ${p.name} is; give it a type${loose ? " with a JSDoc @param comment" : ""}`);
    } else {
      if (loose) anyInside = ctx.open === true ? OPEN : { t: "union", of: [{ t: "float" }, { t: "str" }], open: true };
      try {
        canonical = canonicalTypeOf(checker, p.type, `${where} parameter ${p.name}`);
        if (p.dropped.length > 0 && anyInside !== undefined) canonical = withNames(canonical, p.dropped, anyInside);
        // How the code uses it is a guess, and calling the original shows whether it is right.
        if (p.used && ctx.open === true) canonical = { t: "union", of: canonical.t === "union" ? canonical.of : [canonical], open: true };
      } catch (e) {
        if (!(e instanceof SignatureError)) throw e;
        if (p.used && ctx.open === true) canonical = OPEN;
        else failure = e;
      } finally {
        anyInside = undefined;
      }
    }
    leftForms.push(...(withoutForm ?? []).map((form) => `${p.name} as ${form}`));
    withoutForm = undefined;
    // A declared optional parameter also takes `undefined`; an inferred type is what the values show
    // (an untyped JavaScript parameter counts as optional to the checker, which says nothing about its values),
    // and a call that leaves such a parameter out shows that it may.
    if (canonical !== undefined && (p.anyUnknown !== undefined || p.used) && evidence[i]?.leftOut === true) canonical = orLeftOut(canonical);
    else if (canonical !== undefined && p.optional && p.anyUnknown === undefined) canonical = unionOf([canonical, { t: "undefined" }]);
    return { ...p, canonical, failure };
  });

  // An optional parameter with no Canonical form is omitted. A call ends before the last ones; one in between keeps its place, with nothing in it.
  let trailing = computed.length;
  while (trailing > 0 && computed[trailing - 1].optional && computed[trailing - 1].failure !== undefined) trailing--;
  const never = computed.flatMap((p, i) => (i >= trailing || (p.spared && p.failure !== undefined) ? [i] : []));

  const params: ParamSignature[] = [];
  const omitted: string[] = leftForms;
  const inferred: string[] = [];
  for (let i = 0; i < computed.length; i++) {
    const p = computed[i];
    if (never.includes(i)) {
      omitted.push(neverGiven(checker, p.name, p.type));
      continue;
    }
    if (p.failure !== undefined) throw p.failure;
    if (p.anyUnknown !== undefined || p.used) inferred.push(p.name);
    for (const t of p.canonical!.t === "union" ? p.canonical!.of : [p.canonical!]) if (t.t === "map") omitted.push(...(t.omits ?? []).map((o) => `${p.name}.${o}`));
    params.push({ name: p.name, type: p.canonical! });
  }

  const ret = sig.getReturnType();
  // What a call returns says more than what the compiler makes of code without types.
  const says = !loose || ctx.open !== true || sig.declaration === undefined || sig.declaration.type !== undefined || ts.getJSDocReturnType(sig.declaration) !== undefined;
  const back = checker.getAwaitedType(ret) ?? ret;
  // A middleware made with options: whatever the call is given, a function comes back.
  if (!says && (back.isUnion() ? back.types : [back]).every((t) => t.getCallSignatures().length > 0)) throw new SignatureError(`${where} return: type ${checker.typeToString(back)} is a function, which REWA cannot hand from one language to another`);
  if (loose) anyInside = ctx.open === true ? OPEN : ANY_RESULT;
  let returns: CanonicalType;
  try {
    returns = says ? resultOf(checker, back, sig, `${where} return`) : OPEN;
  } catch (e) {
    // A class in a .d.ts file: what a call gives shows what it is made of.
    if (!(e instanceof SignatureError) || ctx.typesOf === undefined || ctx.open !== true) throw e;
    returns = OPEN;
  } finally {
    anyInside = undefined;
  }
  const signature: WithGaps = { unit: { file: unit.file, symbol: unit.symbol }, params, returns };
  if (omitted.length > 0) signature.omitted = omitted;
  const gaps = gapsIn(never, computed.length);
  if (gaps.length > 0) signature.gaps = gaps;
  if (inferred.length > 0) signature.inferred = inferred;
  return signature;
}

/** A parameter that a call may leave out and that no call of REWA gives, with the reason. */
function neverGiven(checker: ts.TypeChecker, name: string, type: ts.Type): string {
  const own = checker.getNonNullableType(type);
  const called = own.aliasSymbol?.getName() ?? own.getSymbol()?.getName();
  const form = own.getCallSignatures().length > 0 ? "a function" : called === undefined || called.startsWith("__") ? "its type" : called;
  return `${name} (${form} has no form in another language)`;
}

/** The places at which no call gives a value although a later one gets one. Those of the constructor are counted apart. */
interface WithGaps extends UnitSignature {
  gaps?: number[];
  newGaps?: number[];
}
const gapsOf = (s: UnitSignature | null | undefined): { gaps: readonly number[]; newGaps: readonly number[] } => ({ gaps: (s as WithGaps | null | undefined)?.gaps ?? [], newGaps: (s as WithGaps | null | undefined)?.newGaps ?? [] });
/** The arguments of a call in a test without those that no call of REWA gives. */
const withoutGaps = <T>(args: readonly T[], gaps: readonly number[]): T[] => args.filter((_, i) => !gaps.includes(i));
/** The places in `never` that stand before the last parameter which is given. */
const gapsIn = (never: readonly number[], count: number): number[] => never.filter((i) => [...Array(count).keys()].some((k) => k > i && !never.includes(k)));
/** In a shim: puts nothing at these places of the arguments. */
const FILL = "const fill = (args, gaps) => { for (const i of gaps) if (i < args.length) args.splice(i, 0, undefined); return args; };";

// ---------------------------------------------------------------------------
// Number retagging

/** Top-level tags a type accepts. */
function acceptedTags(t: CanonicalType): Set<string> {
  return new Set(t.t === "union" ? t.of.flatMap((m) => [...acceptedTags(m)]) : [t.t]);
}

function memberWithTag(t: CanonicalType, tag: string): CanonicalType | undefined {
  if (t.t === "union") {
    for (const m of t.of) {
      const hit = memberWithTag(m, tag);
      if (hit !== undefined) return hit;
    }
    return undefined;
  }
  return t.t === tag ? t : undefined;
}

/**
 * Retags int and float at every depth by the declared type: an int where only
 * float is declared becomes float when a binary64 holds it exactly; an
 * integral finite float where only int is declared becomes int. Everything
 * else is returned unchanged, so an int such as 2^53+1 stays an int and the
 * Differ reports it instead of rounding it to the float 2^53.
 */
export function retag(value: Canonical, type: CanonicalType, above?: CanonicalType): Canonical {
  // A type that contains itself ends after some levels, with a list or an object of nothing. A value that goes deeper has the same type there.
  const tree = type.t === "union" ? type : above;
  const tags = acceptedTags(type);
  if (value.t === "int" && !tags.has("int") && tags.has("float")) {
    const big = BigInt(value.v);
    const n = Number(big);
    return Number.isFinite(n) && BigInt(n) === big ? { t: "float", v: floatText(n) } : value;
  }
  if (value.t === "float" && !tags.has("float") && tags.has("int")) {
    const n = parseFloatText(value.v);
    if (n !== undefined && Number.isFinite(n) && Number.isInteger(n)) return { t: "int", v: BigInt(n).toString() };
    return value;
  }
  // Of several objects, the one whose properties and tags the value has: `{ kind: "add" }` is no `{ kind: "clear" }`.
  const member = (type.t === "union" && value.t === "map" ? type.of.find((m) => m.t === "map" && holdsFields(value, m)) : undefined) ?? memberWithTag(type, value.t);
  if (member === undefined) return value;
  if (value.t === "list" && member.t === "list") {
    const of = (member.items?.length === 0 ? tree : undefined) ?? member.of;
    const v = value.v.map((m) => retag(m, of, tree));
    return value.holes === undefined ? { t: "list", v } : { t: "list", v, holes: value.holes };
  }
  if (value.t === "set" && member.t === "set") return { t: "set", v: value.v.map((m) => retag(m, member.of, tree)) };
  if (value.t === "map" && member.t === "map") {
    const field = new Map(member.fields?.map((f) => [f.name, f.type]));
    const rest = (member.fields?.length === 0 ? tree : undefined) ?? member.value;
    return entriesOf(value.v.map(([k, x]) => [retag(k, member.key), retag(x, (k.t === "str" ? field.get(k.v) : undefined) ?? rest, tree)]), value);
  }
  return value;
}

/** What a result of a generic function may be: the value itself says more than `T[K]` does. */
const ANY_RESULT: CanonicalType = { t: "union", of: [{ t: "null" }, { t: "undefined" }, { t: "bool" }, { t: "float" }, { t: "str" }, { t: "list", of: { t: "float" } }, ANY_OBJECT] };

function resultOf(checker: ts.TypeChecker, type: ts.Type, sig: ts.Signature, where: string): CanonicalType {
  try {
    return canonicalTypeOf(checker, type, where);
  } catch (e) {
    if (e instanceof SignatureError && (sig.getTypeParameters()?.length ?? 0) > 0) return ANY_RESULT;
    throw e;
  }
}

/** Retags a Case outcome: the return value by `returns`, each mutated argument by its parameter type. */
export function retagObservation(obs: ObservationView, signature: UnitSignature): ObservationView {
  if (obs.kind === "missing") return obs;
  const mutated = obs.mutated.map((m) => {
    const p = signature.params[m.position];
    return p === undefined ? m : { ...m, value: retag(m.value, p.after ?? p.type) };
  });
  return obs.kind === "return" ? { ...obs, value: retag(obs.value, signature.returns), mutated } : { ...obs, mutated };
}

// ---------------------------------------------------------------------------
// Literal harvesting

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2}))?$/;
const MAX_DATE_MS = 8.64e15;

function unwrap(e: ts.Expression): ts.Expression {
  const ts = compiler();
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) {
    e = e.expression;
  }
  return e;
}

function numberLiteral(e: ts.Expression): number | bigint | undefined {
  const ts = compiler();
  e = unwrap(e);
  if (ts.isNumericLiteral(e)) return Number(e.text.replace(/_/g, ""));
  if (ts.isBigIntLiteral(e)) return BigInt(e.text.slice(0, -1).replace(/_/g, ""));
  if (ts.isIdentifier(e) && (e.text === "NaN" || e.text === "Infinity")) return e.text === "NaN" ? NaN : Infinity;
  if (ts.isPrefixUnaryExpression(e) && (e.operator === ts.SyntaxKind.MinusToken || e.operator === ts.SyntaxKind.PlusToken)) {
    const n = numberLiteral(e.operand);
    if (n === undefined) return undefined;
    if (e.operator === ts.SyntaxKind.PlusToken) return typeof n === "bigint" ? undefined : n;
    return -n;
  }
  return undefined;
}

function numberCanonical(n: number | bigint, expected: CanonicalType | undefined): Canonical {
  if (typeof n === "bigint") return { t: "int", v: n.toString() };
  const tags = expected === undefined ? new Set<string>() : acceptedTags(expected);
  if (!tags.has("float") && tags.has("int") && Number.isSafeInteger(n)) return { t: "int", v: String(n === 0 ? 0 : n) };
  return { t: "float", v: floatText(n) };
}

/** The Canonical_Value of a literal expression, or undefined when it is not all literal. */
export function literalCanonical(expr: ts.Expression, expected?: CanonicalType): Canonical | undefined {
  const ts = compiler();
  const e = unwrap(expr);
  const n = numberLiteral(e);
  if (n !== undefined) return numberCanonical(n, expected);
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return { t: "str", v: e.text };
  if (e.kind === ts.SyntaxKind.TrueKeyword) return { t: "bool", v: true };
  if (e.kind === ts.SyntaxKind.FalseKeyword) return { t: "bool", v: false };
  if (e.kind === ts.SyntaxKind.NullKeyword) return { t: "null" };
  if (ts.isIdentifier(e) && e.text === "undefined") return { t: "undefined" };
  if (ts.isVoidExpression(e) && ts.isNumericLiteral(unwrap(e.expression))) return { t: "undefined" };
  const sub = (tag: "list" | "set"): CanonicalType | undefined => {
    const m = expected === undefined ? undefined : memberWithTag(expected, tag);
    return m !== undefined && (m.t === "list" || m.t === "set") ? m.of : undefined;
  };
  const elements = (arr: ts.ArrayLiteralExpression, of: CanonicalType | undefined, items?: readonly CanonicalType[]): Canonical[] | undefined => {
    const out: Canonical[] = [];
    for (const el of arr.elements) {
      if (ts.isSpreadElement(el) || ts.isOmittedExpression(el)) return undefined;
      const c = literalCanonical(el, items?.[out.length] ?? of);
      if (c === undefined) return undefined;
      out.push(c);
    }
    return out;
  };
  if (ts.isArrayLiteralExpression(e)) {
    const m = expected === undefined ? undefined : memberWithTag(expected, "list");
    const v = elements(e, sub("list"), m?.t === "list" ? m.items : undefined);
    return v === undefined ? undefined : { t: "list", v };
  }
  if (ts.isObjectLiteralExpression(e)) {
    const m = expected === undefined ? undefined : memberWithTag(expected, "map");
    const v: [string, Canonical][] = [];
    for (const p of e.properties) {
      if (!ts.isPropertyAssignment(p) || ts.isComputedPropertyName(p.name) || ts.isPrivateIdentifier(p.name)) return undefined;
      const name = p.name.text;
      const field = m?.t === "map" ? (m.fields?.find((f) => f.name === name)?.type ?? m.value) : undefined;
      const x = literalCanonical(p.initializer, field);
      if (x === undefined || v.some(([k]) => k === name)) return undefined;
      v.push([name, x]);
    }
    return object(v);
  }
  if (ts.isNewExpression(e) && ts.isIdentifier(e.expression)) {
    const args = e.arguments ?? ts.factory.createNodeArray<ts.Expression>();
    const ctor = e.expression.text;
    if (ctor === "Set") {
      if (args.length === 0) return { t: "set", v: [] };
      const a = unwrap(args[0]);
      if (args.length !== 1 || !ts.isArrayLiteralExpression(a)) return undefined;
      const v = elements(a, sub("set"));
      return v === undefined ? undefined : { t: "set", v };
    }
    if (ctor === "Map") {
      const m = expected === undefined ? undefined : memberWithTag(expected, "map");
      const kt = m?.t === "map" ? m.key : undefined;
      const vt = m?.t === "map" ? m.value : undefined;
      if (args.length === 0) return { t: "map", v: [] };
      const a = unwrap(args[0]);
      if (args.length !== 1 || !ts.isArrayLiteralExpression(a)) return undefined;
      const v: [Canonical, Canonical][] = [];
      for (const el of a.elements) {
        const pair = unwrap(el as ts.Expression);
        if (!ts.isArrayLiteralExpression(pair) || pair.elements.length !== 2) return undefined;
        const k = literalCanonical(pair.elements[0], kt);
        const x = literalCanonical(pair.elements[1], vt);
        if (k === undefined || x === undefined) return undefined;
        v.push([k, x]);
      }
      return { t: "map", v };
    }
    if (ctor === "Date" && args.length === 1) {
      const a = unwrap(args[0]);
      const ms = numberLiteral(a);
      if (typeof ms === "number") {
        return Number.isInteger(ms) && Math.abs(ms) <= MAX_DATE_MS ? { t: "datetime", v: { ms: String(ms === 0 ? 0 : ms) } } : undefined;
      }
      if ((ts.isStringLiteral(a) || ts.isNoSubstitutionTemplateLiteral(a)) && ISO_INSTANT.test(a.text)) {
        const t = Date.parse(a.text);
        return Number.isNaN(t) ? undefined : { t: "datetime", v: { ms: String(t) } };
      }
      return undefined;
    }
    if (ctor === "Uint8Array" && args.length === 1) {
      const a = unwrap(args[0]);
      if (!ts.isArrayLiteralExpression(a)) return undefined;
      const bytes: number[] = [];
      for (const el of a.elements) {
        const b = ts.isSpreadElement(el) || ts.isOmittedExpression(el) ? undefined : numberLiteral(el);
        if (typeof b !== "number" || !Number.isInteger(b) || b < 0 || b > 255) return undefined;
        bytes.push(b);
      }
      return { t: "bytes", v: Buffer.from(bytes).toString("base64") };
    }
  }
  return undefined;
}

interface CallBindings {
  /** Identifiers that are the Unit itself. */
  direct: Set<string>;
  /** Identifiers with the properties that are the Unit. */
  namespaces: Map<string, ReadonlySet<string>>;
}

const BARRELS = new Map<string, { text: string; names: ReadonlySet<string> }>();

/**
 * The names under which `file` exports the Unit: its own export name in the
 * Unit's file, or whatever a barrel (`export { f as g } from "./f"`,
 * `export * from "./f"`, `import` then `export`, `module.exports = { g: require("./f") }`)
 * calls it; "default" is the whole of a CommonJS file. Suites usually import
 * from the package entry, not from the file that declares the function.
 */
function exportNamesOf(file: string, unitAbsFile: string, unitName: string, seen: ReadonlySet<string> = new Set()): ReadonlySet<string> {
  const ts = compiler();
  const abs = resolve(file);
  if (abs === resolve(unitAbsFile)) return new Set([unitName]);
  if (seen.has(abs) || seen.size > 8 || !isSourceFile(abs)) return new Set();
  const text = readFileSync(abs, "utf-8");
  const key = [abs, resolve(unitAbsFile), unitName].join("|");
  const known = BARRELS.get(key);
  if (known?.text === text) return known.names;
  const names = new Set<string>();
  const next = new Set([...seen, abs]);
  const from = (spec: ts.Expression | undefined): ReadonlySet<string> => {
    const target = spec !== undefined && ts.isStringLiteral(spec) ? resolveRelative(abs, spec.text) : undefined;
    return target === undefined ? new Set() : exportNamesOf(target, unitAbsFile, unitName, next);
  };
  const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true);
  const local = new Set<string>();
  for (const stmt of sf.statements) {
    if (!ts.isImportDeclaration(stmt) || stmt.importClause === undefined || stmt.importClause.isTypeOnly) continue;
    const { name, namedBindings: nb } = stmt.importClause;
    const origin = from(stmt.moduleSpecifier);
    if (name !== undefined && origin.has("default")) local.add(name.text);
    if (nb !== undefined && ts.isNamedImports(nb)) for (const el of nb.elements) if (origin.has((el.propertyName ?? el.name).text)) local.add(el.name.text);
  }
  const required = requiredNames(sf, from);
  required.direct.forEach((n) => local.add(n));
  /** The names a value brings along: all of a module, or "default" when the value is the Unit itself. */
  const namesIn = (value: ts.Expression): ReadonlySet<string> => {
    const e = unwrap(value);
    const spec = requireSpec(e);
    if (spec !== undefined) return from(spec);
    if (ts.isIdentifier(e)) return local.has(e.text) ? new Set(["default"]) : (required.namespaces.get(e.text) ?? new Set());
    if (!ts.isPropertyAccessExpression(e)) return new Set();
    const owner = unwrap(e.expression);
    const inside = requireSpec(owner) !== undefined || ts.isIdentifier(owner) ? namesIn(owner) : new Set<string>();
    return inside.has(e.name.text) ? new Set(["default"]) : new Set();
  };
  for (const stmt of sf.statements) {
    if (ts.isExpressionStatement(stmt) && ts.isBinaryExpression(stmt.expression)) {
      const { left } = stmt.expression;
      const value = lastAssigned(stmt.expression);
      if (isModuleExports(left) || (ts.isIdentifier(left) && left.text === "exports")) {
        if (!ts.isObjectLiteralExpression(value)) namesIn(value).forEach((n) => names.add(n));
        else {
          for (const p of value.properties) {
            if (ts.isSpreadAssignment(p)) namesIn(p.expression).forEach((n) => n !== "default" && names.add(n));
            else if (ts.isShorthandPropertyAssignment(p) && namesIn(p.name).has("default")) names.add(p.name.text);
            else if (ts.isPropertyAssignment(p) && namesIn(p.initializer).has("default")) names.add(p.name.getText(sf));
          }
        }
      } else if (ts.isPropertyAccessExpression(left) && isCjsAssignTarget(left) && namesIn(value).has("default")) names.add(left.name.text);
      continue;
    }
    if (ts.isExportAssignment(stmt) && !stmt.isExportEquals && ts.isIdentifier(stmt.expression) && local.has(stmt.expression.text)) names.add("default");
    if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly) continue;
    const origin = stmt.moduleSpecifier === undefined ? local : from(stmt.moduleSpecifier);
    if (stmt.exportClause === undefined) origin.forEach((n) => n !== "default" && names.add(n));
    else if (ts.isNamedExports(stmt.exportClause)) for (const el of stmt.exportClause.elements) if (!el.isTypeOnly && origin.has((el.propertyName ?? el.name).text)) names.add(el.name.text);
  }
  if (seen.size === 0) {
    if (BARRELS.size > 2000) BARRELS.clear();
    BARRELS.set(key, { text, names });
  }
  return names;
}

/** The specifier of `require("...")`. */
function requireSpec(e: ts.Expression): ts.StringLiteral | undefined {
  const ts = compiler();
  const arg = ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "require" && e.arguments.length === 1 ? e.arguments[0] : undefined;
  return arg !== undefined && ts.isStringLiteral(arg) ? arg : undefined;
}

/**
 * What `const x = require("./f")`, `const { g } = require("./f")` and `const g = require("./f").g` bind
 * at the top of a file; `from` says under which names the module of a specifier exports the Unit.
 */
function requiredNames(sf: ts.SourceFile, from: (spec: ts.StringLiteral) => ReadonlySet<string>): CallBindings {
  const ts = compiler();
  const direct = new Set<string>();
  const namespaces = new Map<string, ReadonlySet<string>>();
  for (const stmt of sf.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const d of stmt.declarationList.declarations) {
      const init = d.initializer === undefined ? undefined : unwrap(d.initializer);
      if (init === undefined) continue;
      const member = ts.isPropertyAccessExpression(init) ? init : undefined;
      const spec = requireSpec(member === undefined ? init : unwrap(member.expression));
      const names = spec === undefined ? undefined : from(spec);
      if (names === undefined || names.size === 0) continue;
      if (ts.isIdentifier(d.name)) {
        if (names.has(member === undefined ? "default" : member.name.text)) direct.add(d.name.text);
        if (member === undefined) namespaces.set(d.name.text, names);
      } else if (member === undefined && ts.isObjectBindingPattern(d.name)) {
        for (const el of d.name.elements) {
          const key = el.propertyName ?? el.name;
          if (el.dotDotDotToken === undefined && ts.isIdentifier(el.name) && (ts.isIdentifier(key) || ts.isStringLiteral(key)) && names.has(key.text)) direct.add(el.name.text);
        }
      }
    }
  }
  return { direct, namespaces };
}

/** The bindings in one test file that reach the Unit. */
function unitCallBindings(sf: ts.SourceFile, testFile: string, unitAbsFile: string, access: UnitAccess): CallBindings {
  const ts = compiler();
  const direct = new Set<string>();
  const namespaces = new Map<string, ReadonlySet<string>>();
  const named = access.kind === "named" ? access.name : undefined;
  const property = access.kind === "named" ? access.name : "default";
  const barrel = (spec: string): ReadonlySet<string> => {
    const target = resolveRelative(testFile, spec);
    return target === undefined ? new Set() : exportNamesOf(target, unitAbsFile, property);
  };
  const defaultDirect = access.kind === "default" || access.kind === "module" || named === "default";
  const namespaceDirect = access.kind === "named" || access.kind === "default";
  const reaches = (spec: string): boolean => {
    const target = resolveRelative(testFile, spec);
    return target !== undefined && resolve(target) === resolve(unitAbsFile);
  };
  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const clause = stmt.importClause;
      if (clause === undefined || clause.isTypeOnly) continue;
      if (!reaches(stmt.moduleSpecifier.text)) {
        const names = barrel(stmt.moduleSpecifier.text);
        if (names.size === 0) continue;
        if (clause.name !== undefined && names.has("default")) direct.add(clause.name.text);
        const nb = clause.namedBindings;
        if (nb !== undefined && ts.isNamespaceImport(nb)) namespaces.set(nb.name.text, names);
        else if (nb !== undefined) for (const el of nb.elements) if (!el.isTypeOnly && names.has((el.propertyName ?? el.name).text)) direct.add(el.name.text);
        continue;
      }
      if (clause.name !== undefined && defaultDirect) direct.add(clause.name.text);
      // The function may be a property of what the file exports as a whole.
      else if (clause.name !== undefined) namespaces.set(clause.name.text, new Set([property]));
      const nb = clause.namedBindings;
      if (nb === undefined) continue;
      if (ts.isNamespaceImport(nb)) {
        if (namespaceDirect) namespaces.set(nb.name.text, new Set([property]));
      } else if (named !== undefined) {
        for (const el of nb.elements) if (!el.isTypeOnly && (el.propertyName ?? el.name).text === named) direct.add(el.name.text);
      }
      continue;
    }
  }
  const required = requiredNames(sf, (spec) => (reaches(spec.text) ? new Set([property]) : barrel(spec.text)));
  required.direct.forEach((n) => direct.add(n));
  required.namespaces.forEach((names, n) => namespaces.set(n, names));
  return { direct, namespaces };
}

/** True when a callee expression is the Unit through `bindings`. */
function reachesUnit(expr: ts.Expression, bindings: CallBindings): boolean {
  const ts = compiler();
  const callee = unwrap(expr);
  return (
    (ts.isIdentifier(callee) && bindings.direct.has(callee.text)) ||
    (ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && bindings.namespaces.get(callee.expression.text)?.has(callee.name.text) === true)
  );
}

/** Test files as the compiler reads them: every function of a program asks for the same ones. */
const PARSED = new Map<string, { text: string; sf: ts.SourceFile }>();
function parsed(file: string, text: string): ts.SourceFile {
  const known = PARSED.get(file);
  if (known?.text === text) return known.sf;
  const ts = compiler();
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (PARSED.size >= SOURCE_FILE_CACHE_SIZE) PARSED.clear();
  PARSED.set(file, { text, sf });
  return sf;
}

/** What a test may take its values from: a JSON file, or a file that does not offer the Unit. */
const valuesBeside = (unitAbsFile: string, access: UnitAccess): OpenFile => (from, spec) => {
  if (!spec.startsWith(".")) return undefined;
  const base = resolve(dirname(from.fileName), spec);
  const file = resolveRelative(from.fileName, spec) ?? [base, `${base}.json`].find((f) => f.endsWith(".json") && isFile(f));
  if (file === undefined || (!file.endsWith(".json") && exportNamesOf(file, unitAbsFile, access.kind === "named" ? access.name : "default").size > 0)) return undefined;
  return parsed(file, readFileSync(file, "utf-8"));
};

/** A `new Date(...)` argument with any arguments is datetime evidence; its value need not be literal. */
function dateTypeHint(expr: ts.Expression): { t: "datetime" } | undefined {
  const ts = compiler();
  const e = unwrap(expr);
  return ts.isNewExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "Date" ? { t: "datetime" } : undefined;
}

/** The calls to a Unit in a test file. They are asked for several times: for types, for inputs and for the words in them. */
const CALLS = new WeakMap<ts.SourceFile, Map<string, TestCall[]>>();
function callsToUnit(testFile: string, text: string, unitAbsFile: string, access: UnitAccess): TestCall[] {
  const sf = parsed(testFile, text);
  const known = CALLS.get(sf) ?? new Map<string, TestCall[]>();
  CALLS.set(sf, known);
  const key = `${resolve(unitAbsFile)}\0${JSON.stringify(access)}`;
  let calls = known.get(key);
  if (calls === undefined) {
    const bindings = unitCallBindings(sf, testFile, unitAbsFile, access);
    calls = bindings.direct.size === 0 && bindings.namespaces.size === 0 ? [] : testCalls(sf, (callee) => reachesUnit(callee, bindings), valuesBeside(unitAbsFile, access));
    known.set(key, calls);
  }
  return calls;
}

/** A value that a test passes, the bare hint of a date that is not written out, or undefined for what shows neither. */
type Shown = Canonical | { t: "datetime" } | undefined;

/** The first `count` arguments of every call to the Unit in one test file; one that a call leaves out has the value `undefined`. */
function callArguments(testFile: string, text: string, unitAbsFile: string, access: UnitAccess, count: number): Shown[][] {
  const ts = compiler();
  return callsToUnit(testFile, text, unitAbsFile, access).flatMap((call) =>
    call.rows.map((row) => {
      const spread = row.findIndex(ts.isSpreadElement);
      return [...Array(count).keys()].map((i): Shown => (spread >= 0 && i >= spread ? undefined : row[i] === undefined ? { t: "undefined" } : (literalCanonical(row[i], undefined) ?? dateTypeHint(row[i]))));
    }),
  );
}

/** Every object that the tests and the program make of a class, with the calls on it; the tests come first. */
function objectsMade(root: string, absFile: string, owner: string, access: UnitAccess): ObjectRow[] {
  const ts = compiler();
  const files = walk(root);
  const tests = files.filter((f) => isTestPath(relative(root, f)));
  const value = (a: ts.Expression): Canonical | undefined => (ts.isSpreadElement(a) ? undefined : literalCanonical(a, undefined));
  const rows = [...tests, ...files.filter((f) => !tests.includes(f))].flatMap((file) => {
    const text = readFileSync(file, "utf-8");
    if (!/\bnew\b/.test(text)) return [];
    const sf = parsed(file, text);
    const bindings: CallBindings = resolve(file) === resolve(absFile) ? { direct: new Set([owner]), namespaces: new Map() } : unitCallBindings(sf, file, absFile, access);
    if (bindings.direct.size === 0 && bindings.namespaces.size === 0) return [];
    return objectCalls(sf, (callee) => reachesUnit(callee, bindings), valuesBeside(absFile, access)).map((c): ObjectRow => {
      const objects = Object.fromEntries(c.args.flatMap((a, i) => ((e) => (value(a) === undefined && ts.isNewExpression(e) && ts.isIdentifier(e.expression) ? [[i, e.expression.text]] : []))(unwrap(a))));
      return { made: c.made.map(value), before: c.before.map((b) => ({ name: b.name, args: b.args.map(value) })), ...(c.name === undefined ? {} : { name: c.name }), args: c.args.map(value), ...(Object.keys(objects).length > 0 ? { objects } : {}) };
    });
  });
  return [...new Map(rows.map((r) => [JSON.stringify(r), r])).values()];
}

/** Real_Inputs from the calls to the Unit in one test file. */
export function harvestFile(testFile: string, text: string, unitAbsFile: string, signature: UnitSignature, access?: UnitAccess): HarvestResult {
  const ts = compiler();
  const symbol = signature.unit.symbol;
  const acc: UnitAccess = access ?? (symbol === "default" ? { kind: "default" } : { kind: "named", name: symbol });
  const cases: Case[] = [];
  let skipped = 0;
  if (acc.kind === "hidden") return { cases, skipped };
  const params = signature.params;
  const { gaps } = gapsOf(signature);
  for (const call of callsToUnit(testFile, text, unitAbsFile, acc)) {
    let unread = false;
    for (const row of call.rows.map((r) => withoutGaps(r, gaps))) {
      const args: Canonical[] = [];
      let ok = row.length <= params.length;
      let refused = false;
      for (let i = 0; ok && i < params.length; i++) {
        const a = row[i];
        if (a === undefined) {
          // A missing trailing argument is `undefined` in JavaScript; keep the Case only when the type allows it.
          if (acceptedTags(params[i].type).has("undefined")) args.push({ t: "undefined" });
          else ok = false;
          continue;
        }
        const c = ts.isSpreadElement(a) ? undefined : literalCanonical(a, params[i].type);
        const own = c === undefined || signature.inferred?.includes(params[i].name) !== true ? c : fitted(c, params[i].type);
        refused ||= c !== undefined && own === undefined;
        if (own === undefined) ok = false;
        else args.push(own);
      }
      if (ok) cases.push({ origin: "real", args });
      else if (!refused) unread = true;
    }
    if (unread) skipped++;
  }
  return { cases, skipped };
}

/** Strings the tests and the declared types show for each parameter of a Unit. */
const DICTIONARY_LIMIT = 200;

// ---------------------------------------------------------------------------
// Emitting a module closure (.mjs for ESM, .cjs for CommonJS)

interface EmitTree {
  root: string;
  outDir: string;
  /** Absolute source file -> emitted path relative to outDir, "/" separated. */
  emitted: Map<string, string>;
  /** Absolute source file -> hidden names the emitted file must expose. */
  hidden: Map<string, Set<string>>;
}

const CJS_EXTS = new Set([".js", ".cjs", ".jsx"]);

function emittedRel(tree: EmitTree, abs: string, cjs: boolean): string {
  return `${toPosix(relative(tree.root, abs))}${cjs ? ".cjs" : ".mjs"}`;
}

function relSpec(fromRel: string, toRel: string): string {
  const r = toPosix(relative(dirname(fromRel), toRel));
  return r.startsWith(".") ? r : `./${r}`;
}

/** True for a JavaScript file Node runs as CommonJS: `.cjs`, or no ESM syntax and a require, an exports assignment or a question for `typeof exports`. */
function isCommonJsFile(abs: string, sf: ts.SourceFile): boolean {
  const ts = compiler();
  if (extname(abs) === ".cjs") return true;
  if (!CJS_EXTS.has(extname(abs))) return false;
  let esm = false;
  let cjs = false;
  const visit = (node: ts.Node): void => {
    if (esm) return;
    if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node) || ts.isExportDeclaration(node) || ts.isExportAssignment(node)) {
      esm = true;
      return;
    }
    if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      esm = true;
      return;
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require") {
      if (node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) cjs = true;
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && isCjsAssignTarget(node.left)) {
      cjs = true;
    } else if (ts.isTypeOfExpression(node) && ts.isIdentifier(node.expression) && (node.expression.text === "exports" || node.expression.text === "module")) {
      cjs = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return !esm && cjs;
}

/** The lines that expose hidden names at the end of an emitted file. */
function hiddenLines(tree: EmitTree, abs: string, cjs: boolean): string {
  const names = tree.hidden.get(abs);
  if (names === undefined || names.size === 0) return "";
  return [...names].map((n) => (cjs ? `\nmodule.exports.__twinport_hidden_${n} = ${n};\n` : `\nexport { ${n} as __twinport_hidden_${n} };\n`)).join("");
}

/** Makes the emitted file expose the hidden function `name`; a file already emitted is extended in place. */
function exposeHidden(tree: EmitTree, abs: string, name: string): void {
  let names = tree.hidden.get(abs);
  if (names === undefined) {
    names = new Set();
    tree.hidden.set(abs, names);
  }
  if (names.has(name)) return;
  names.add(name);
  const rel = tree.emitted.get(abs);
  if (rel === undefined) return;
  const cjs = rel.endsWith(".cjs");
  appendFileSync(join(tree.outDir, ...rel.split("/")), cjs ? `\nmodule.exports.__twinport_hidden_${name} = ${name};\n` : `\nexport { ${name} as __twinport_hidden_${name} };\n`, "utf-8");
}

/** Emits `abs` and every relative import it reaches into the tree; returns its emitted path. */
function emitClosure(tree: EmitTree, abs: string): string {
  const ts = compiler();
  const done = tree.emitted.get(abs);
  if (done !== undefined) return done;
  const text = readFileSync(abs, "utf-8");
  const sf = ts.createSourceFile(abs, text, ts.ScriptTarget.Latest, true);
  const cjs = isCommonJsFile(abs, sf);
  const rel = emittedRel(tree, abs, cjs);
  tree.emitted.set(abs, rel);
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const rewriteSpec = (spec: ts.Expression): void => {
    if (!ts.isStringLiteral(spec) || !spec.text.startsWith(".")) return;
    const target = resolveRelative(abs, spec.text);
    if (target !== undefined && isSourceFile(target)) {
      const targetRel = emitClosure(tree, target);
      edits.push({ start: spec.getStart(sf), end: spec.getEnd(), text: JSON.stringify(relSpec(rel, targetRel)) });
      return;
    }
    // A data file (JSON and the like): copy it next to the emitted module under its own name.
    const dataFile = resolve(dirname(abs), spec.text);
    if (isFile(dataFile) && !relative(tree.root, dataFile).startsWith("..")) {
      const dst = join(tree.outDir, relative(tree.root, dataFile));
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(dataFile, dst);
      const dstRel = toPosix(relative(tree.root, dataFile));
      edits.push({ start: spec.getStart(sf), end: spec.getEnd(), text: JSON.stringify(relSpec(rel, dstRel)) });
    }
  };
  const visit = (node: ts.Node): void => {
    if (cjs) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require" && node.arguments.length === 1) rewriteSpec(node.arguments[0]);
    } else {
      let spec: ts.Expression | undefined;
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier !== undefined) spec = node.moduleSpecifier;
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments.length > 0) spec = node.arguments[0];
      if (spec !== undefined) rewriteSpec(spec);
      if (ts.isExportAssignment(node) && node.isExportEquals) {
        // `export = x` has no ESM form: emit the default export Node can import.
        edits.push({ start: node.getStart(sf), end: node.expression.getStart(sf), text: "export default " });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  let rewritten = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) rewritten = rewritten.slice(0, e.start) + e.text + rewritten.slice(e.end);
  let outText: string;
  if (cjs) {
    outText = rewritten + hiddenLines(tree, abs, true);
  } else {
    const out = ts.transpileModule(rewritten, {
      fileName: abs,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
        sourceMap: false,
      },
    });
    outText = out.outputText + hiddenLines(tree, abs, false);
  }
  const dst = join(tree.outDir, ...rel.split("/"));
  mkdirSync(dirname(dst), { recursive: true });
  writeFileSync(dst, outText, "utf-8");
  return rel;
}

/** Temporary transpile trees, one per checkout root. */
class EmitCache {
  private readonly trees = new Map<string, EmitTree>();
  constructor(private readonly workDir: string | undefined) {}

  tree(root: string): EmitTree {
    const key = resolve(root);
    let t = this.trees.get(key);
    if (t === undefined) {
      const base = this.workDir ?? tmpdir();
      mkdirSync(base, { recursive: true });
      const outDir = mkdtempSync(join(base, "twinport-node-"));
      // Bare imports resolve from the emitted files upward: point node_modules at the checkout's.
      const nm = join(key, "node_modules");
      if (existsSync(nm)) {
        try {
          symlinkSync(nm, join(outDir, "node_modules"), process.platform === "win32" ? "junction" : "dir");
        } catch {
          // Without the link only relative imports resolve.
        }
      }
      t = { root: key, outDir, emitted: new Map(), hidden: new Map() };
      this.trees.set(key, t);
    }
    return t;
  }

  drop(root: string): void {
    const key = resolve(root);
    const t = this.trees.get(key);
    if (t === undefined) return;
    this.trees.delete(key);
    removeTemp(t.outDir);
  }

  dispose(): void {
    for (const k of [...this.trees.keys()]) this.drop(k);
  }
}

// ---------------------------------------------------------------------------
// Running a Case

export interface NodeAdapterOptions {
  /** Parent variables passed to the child; defaults to NODE_TOOLCHAIN_VARS. */
  toolchainVars?: readonly string[];
  /** Per-Case wall limit; defaults to the engine's 10 s. */
  timeoutMs?: number;
  /** Runner script; defaults to harness/node/runner.mjs. */
  runnerPath?: string;
  /** Where transpile trees go; defaults to the OS temp directory. */
  workDir?: string;
  /** Parent environment for the child; defaults to `process.env`. */
  parentEnv?: NodeJS.ProcessEnv;
  /** Methods of classes are Units too, for a port whose runner can make an object and call it several times. */
  methods?: boolean;
}

/** Programs a SignatureCache keeps (one per Unit file). */
const PROGRAM_CACHE_SIZE = 4;

/** A parameter as the types of the original declare it. */
export interface DeclaredParameter {
  name: string;
  optional: boolean;
  /** `...name`: the form is that of the whole list. */
  rest: boolean;
  /** A function, which has no form. */
  callback: boolean;
  /** `any` or `unknown`: every value fits. */
  mixed?: true;
  form?: CanonicalType;
}

/** The .d.ts files that may declare a JavaScript function, each with the names it can have there. */
function typeFiles(abs: string, symbol: string, access: UnitAccess): { file: string; names: string[] }[] {
  const own = access.kind === "named" ? access.name : "default";
  const found = [".d.ts", ".d.mts", ".d.cts"].map((e) => abs.replace(JS_FILE, e)).filter(isFile).map((file) => ({ file, names: [own, symbol, "default"] }));
  for (let dir = dirname(abs); ; dir = dirname(dir)) {
    if (isFile(join(dir, "package.json"))) {
      let pack: { main?: unknown; types?: unknown; typings?: unknown; exports?: Record<string, unknown> };
      try {
        pack = JSON.parse(readFileSync(join(dir, "package.json"), "utf-8"));
      } catch {
        return found;
      }
      const root = pack.exports?.["."] as { types?: unknown } | undefined;
      const types = [pack.types, pack.typings, root?.types].find((t): t is string => typeof t === "string");
      const file = types === undefined ? undefined : [join(dir, types), join(dir, `${types}.d.ts`)].find(isFile);
      const entry = resolveRelative(join(dir, "package.json"), `./${typeof pack.main === "string" ? pack.main : "index.js"}`);
      // The package may offer the function under another name than its own file does.
      const names = file === undefined || entry === undefined ? [] : [...exportNamesOf(entry, abs, own)];
      return file === undefined || names.length === 0 ? found : [...found, { file, names: names.flatMap((n) => (n === "default" ? [n, symbol] : [n])) }];
    }
    if (dirname(dir) === dir) return found;
  }
}

/** How many declarations a function can bring along, and how much text. */
const NEAR_PARTS = 80;
const NEAR_TEXT = 200_000;

/** Unit_Signatures read from the files that run, keyed by absolute file, symbol and evidence; null when unreadable. */
export class SignatureCache {
  private readonly programs = new Map<string, ts.Program>();
  private readonly reads = new Map<string, UnitSignature>();
  private readonly sigs = new Map<string, UnitSignature | null>();
  private last: ts.Program | undefined;

  /**
   * One Program per Unit file, at most PROGRAM_CACHE_SIZE kept (least recently
   * used dropped). Each new Program reuses the source files of the previous one
   * (`oldProgram`), so the lib files and shared imports are parsed once. Without
   * the bound, planning a repository with hundreds of Unit files kept a full
   * Program per file and ran out of heap.
   */
  program(abs: string): ts.Program {
    const ts = compiler();
    let p = this.programs.get(abs);
    if (p === undefined) {
      p = ts.createProgram([abs], programOptions(), hostFor(abs), this.last);
      if (this.programs.size >= PROGRAM_CACHE_SIZE) this.programs.delete(this.programs.keys().next().value!);
    } else {
      this.programs.delete(abs);
    }
    this.programs.set(abs, p);
    this.last = p;
    return p;
  }

  /** Programs held now (for tests). */
  get programCount(): number {
    return this.programs.size;
  }

  read(abs: string, unit: UnitRef, ctx: SignatureContext = {}): UnitSignature {
    const key = `${abs}#${unit.symbol}#${ctx.open === true}#${ctx.evidence === undefined ? "" : JSON.stringify(ctx.evidence)}`;
    let s = this.reads.get(key);
    if (s === undefined) {
      s = this.declaredBeside(abs, unit, ctx) ?? signatureFromProgram(this.program(abs), abs, unit, ctx);
      this.reads.set(key, s);
    }
    return s;
  }

  /** The signature of a method of a JavaScript class as a .d.ts file declares it. */
  declaredMethod(abs: string, unit: UnitRef, rows: readonly ObjectRow[]): UnitSignature | undefined {
    const [owner, method] = unit.symbol.split(".");
    const cls = this.classAt(abs, owner!);
    for (const { file, names } of cls === undefined ? [] : typeFiles(abs, owner!, cls.access)) {
      const program = this.program(file);
      const sf = program.getSourceFile(file);
      const found = sf === undefined ? undefined : names.map((n) => methodSignature(program.getTypeChecker(), sf, { file: unit.file, symbol: `${n}.${method}` }, rows)).find((s) => s !== undefined);
      if (found !== undefined) return { ...found, unit: { file: unit.file, symbol: unit.symbol } };
    }
    return undefined;
  }

  /** The signature of a JavaScript function as a .d.ts file declares it: the one beside its file, or the types of its package. */
  private declaredBeside(abs: string, unit: UnitRef, ctx: SignatureContext): UnitSignature | undefined {
    const access = JS_FILE.test(abs) ? this.access(abs, unit.symbol) : undefined;
    if (access === undefined || access.kind === "hidden" || unit.symbol.includes(".")) return undefined;
    for (const { file, names } of typeFiles(abs, unit.symbol, access)) {
      const program = this.program(file);
      const sf = program.getSourceFile(file);
      const name = sf === undefined ? undefined : names.find((n) => resolveUnit(program.getTypeChecker(), sf, n) !== undefined);
      if (name !== undefined) return { ...signatureFromProgram(program, file, { file: unit.file, symbol: name }, { ...ctx, typesOf: { file: abs, access } }), unit: { file: unit.file, symbol: unit.symbol } };
    }
    return undefined;
  }

  /** A class of a JavaScript file and how the file offers it; undefined for every other file and symbol. */
  classAt(abs: string, owner: string): { checker: ts.TypeChecker; sf: ts.SourceFile; shape: ClassShape; access: UnitAccess } | undefined {
    if (!JS_FILE.test(abs)) return undefined;
    const program = this.program(abs);
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(abs);
    const shape = sf === undefined ? undefined : shapeOf(checker, sf, owner);
    return sf === undefined || shape === undefined ? undefined : { checker, sf, shape, access: classAccess(checker, sf, owner) };
  }

  /** The names of the parameters that the constructor and the public methods of a class take. */
  parameterNames(abs: string, owner: string): { made: string[]; methods: Map<string, string[]> } {
    const program = this.program(abs);
    const sf = program.getSourceFile(abs);
    const shape = sf === undefined ? undefined : shapeOf(program.getTypeChecker(), sf, owner);
    const names = (d: ts.SignatureDeclaration | undefined): string[] => (d?.parameters ?? []).map((p) => p.name.getText());
    return { made: names(shape?.made), methods: new Map([...(shape?.methods ?? [])].filter(([name]) => isOpenName(name)).map(([name, d]) => [name, names(d)])) };
  }

  /** How a file offers a class of any kind. */
  classAccessOf(abs: string, owner: string): UnitAccess | undefined {
    const program = this.program(abs);
    const sf = program.getSourceFile(abs);
    return sf === undefined ? undefined : classAccess(program.getTypeChecker(), sf, owner);
  }

  /** How the file reaches `symbol`, or undefined when it does not name a function. */
  access(abs: string, symbol: string): UnitAccess | undefined {
    if (symbol.includes(".")) return { kind: "named", name: symbol };
    const sf = this.program(abs).getSourceFile(abs);
    if (sf === undefined) return undefined;
    return resolveUnit(this.program(abs).getTypeChecker(), sf, symbol)?.access;
  }

  /**
   * The text of a function and of what it uses of its program: helpers, tables,
   * constants and types, in its own file and in those it imports. A method comes
   * with its class; `Range.` is the constructor of Range.
   */
  textOf(abs: string, symbol: string): string {
    const ts = compiler();
    const program = this.program(abs);
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(abs);
    const [owner, method] = symbol.split(".");
    const cls = method === undefined || sf === undefined ? undefined : shapeOf(checker, sf, owner!);
    const start = sf === undefined ? undefined : cls === undefined ? resolveUnit(checker, sf, symbol)?.decl : ((method === "" ? cls.made : cls.methods.get(method!)) ?? cls.node);
    if (start === undefined) return "";
    const parts: ts.Node[] = [...new Set([start, ...(cls === undefined ? [] : [cls.node, ...[...cls.methods.values()].filter((m) => m.pos < cls.node.pos || m.end > cls.node.end)])])];
    let text = "";
    const reach = (n: ts.Node): void => {
      if (ts.isIdentifier(n)) {
        const named = ts.isShorthandPropertyAssignment(n.parent) ? checker.getShorthandAssignmentValueSymbol(n.parent) : checker.getSymbolAtLocation(n);
        const sym = named !== undefined && named.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(named) : named;
        for (const d of sym?.declarations ?? []) {
          const file = d.getSourceFile();
          if (file.isDeclarationFile || program.isSourceFileFromExternalLibrary(file) || ts.isSourceFile(d)) continue;
          // `const { a } = table`, and the member of an enum: what holds it says more.
          let whole: ts.Node = d;
          while (ts.isBindingElement(whole) || ts.isObjectBindingPattern(whole) || ts.isArrayBindingPattern(whole) || ts.isEnumMember(whole)) whole = whole.parent;
          if (parts.length < NEAR_PARTS && !parts.some((p) => p.getSourceFile() === file && p.pos <= whole.pos && whole.end <= p.end)) parts.push(whole);
        }
      }
      ts.forEachChild(n, reach);
    };
    for (let i = 0; i < parts.length && text.length < NEAR_TEXT; i++) {
      text += `${parts[i]!.getText()}\n`;
      reach(parts[i]!);
    }
    return text;
  }

  /** What a function takes, parameter by parameter: one without a Canonical form does not hide the others. Undefined when `symbol` names no function. */
  parameters(abs: string, symbol: string): DeclaredParameter[] | undefined {
    const ts = compiler();
    const program = this.program(abs);
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(abs);
    const decl = sf === undefined ? undefined : resolveUnit(checker, sf, symbol)?.decl;
    if (decl === undefined) return undefined;
    const type = checker.getTypeAtLocation(decl);
    const body = type.getSymbol()?.declarations?.find((d): d is ts.FunctionDeclaration => ts.isFunctionDeclaration(d) && d.body !== undefined);
    const sig = checker.getSignatureFromDeclaration(body ?? decl) ?? type.getCallSignatures()[0];
    return sig?.getParameters().map((p) => {
      const at = p.valueDeclaration !== undefined && ts.isParameter(p.valueDeclaration) ? p.valueDeclaration : undefined;
      const own = checker.getTypeOfSymbolAtLocation(p, at ?? decl);
      let form: CanonicalType | undefined;
      anyT = { t: "union", of: [{ t: "float" }, { t: "str" }] };
      try {
        form = canonicalTypeOf(checker, own, p.getName());
      } catch (e) {
        if (!(e instanceof SignatureError)) throw e;
      } finally {
        anyT = undefined;
      }
      return {
        name: p.getName(),
        optional: at !== undefined && (checker.isOptionalParameter(at) || at.initializer !== undefined),
        rest: at?.dotDotDotToken !== undefined,
        callback: checker.getNonNullableType(own).getCallSignatures().length > 0,
        ...((own.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 ? { mixed: true } : {}),
        ...(form === undefined ? {} : { form }),
      };
    });
  }

  /** Whether the declared result has undefined in it and no null, so that a caller cannot mistake one for the other. */
  undefinedOnly(abs: string, symbol: string): boolean {
    const ts = compiler();
    const program = this.program(abs);
    const checker = program.getTypeChecker();
    const sf = program.getSourceFile(abs);
    const decl = sf === undefined ? undefined : resolveUnit(checker, sf, symbol)?.decl;
    const sig = decl === undefined ? undefined : checker.getTypeAtLocation(decl).getCallSignatures()[0];
    if (decl === undefined || sig === undefined) return false;
    const result = checker.getReturnTypeOfSignature(sig);
    const text = checker.typeToString(checker.getAwaitedType(result) ?? result, decl, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias);
    // A type parameter never stands for null here: no input gives it one.
    return !/\b(?:null|any|unknown)\b/.test(text) && (/\b(?:undefined|void)\b/.test(text) || (sig.typeParameters ?? []).length > 0);
  }

  /** The signature as the file itself declares it, or null when it has no Canonical form. */
  tryRead(abs: string, symbol: string): UnitSignature | null {
    const key = `${abs}#${symbol}`;
    if (!this.sigs.has(key)) {
      let s: UnitSignature | null;
      try {
        s = this.read(abs, { file: toPosix(abs), symbol });
      } catch {
        s = null;
      }
      this.sigs.set(key, s);
    }
    return this.sigs.get(key)!;
  }

  clear(): void {
    this.programs.clear();
    this.reads.clear();
    this.sigs.clear();
  }
}

/** The prefix under which an emitted file exposes a hidden top-level function. */
const HIDDEN_PREFIX = "__twinport_hidden_";

/** Shim expression that reads the Unit from the imported namespace `m` (a CommonJS file's `module.exports` is `m.default`). */
function accessExpression(access: UnitAccess): string {
  switch (access.kind) {
    case "named": {
      const k = JSON.stringify(access.name);
      // `m.default` of a CommonJS file is all it exports, also when it exports something called default.
      return `(typeof m[${k}] === "function" ? m[${k}] : m.default?.[${k}])`;
    }
    case "default":
    case "module":
      return "m.default";
    case "hidden": {
      const k = JSON.stringify(`${HIDDEN_PREFIX}${access.name}`);
      return `(${k} in m ? m[${k}] : m.default?.[${k}])`;
    }
  }
}

/**
 * Body of a call shim. The runner decodes an int as a number when it is a safe
 * integer and as a bigint otherwise; the shim converts each argument to the
 * number kind the Unit declares (number -> bigint where only bigint is declared,
 * bigint -> number where only number is declared). Members are converted in
 * place: the runner reports what the call did to the list, set, map or object
 * it was given, and a copy would hide that.
 * A top-level parameter that takes both int and float gets the kind of the raw
 * Case value (the runner publishes the Case's Canonical args under
 * `Symbol.for("twinport.caseArgs")`): in JavaScript an int only comes from a
 * bigint. Omitted parameters are not passed.
 */
function shimSource(spec: string, access: UnitAccess, params: CanonicalType[], gaps: readonly number[], numbers: readonly boolean[] = []): string {
  return `import * as m from ${JSON.stringify(spec)};
${FILL}
const PLAN = ${JSON.stringify(params)};
const NUM = ${JSON.stringify(numbers)};
const RAW = Symbol.for("twinport.caseArgs");
function tags(t) { return t.t === "union" ? t.of.flatMap(tags) : [t.t]; }
function member(t, tag) {
  if (t.t === "union") { for (const x of t.of) { const h = member(x, tag); if (h) return h; } return undefined; }
  return t.t === tag ? t : undefined;
}
function conv(v, t, loose) {
  const ts = tags(t);
  const int = ts.includes("int"), flt = ts.includes("float");
  if (typeof v === "number" && int && !flt && Number.isInteger(v) && !loose) return BigInt(v);
  if (typeof v === "bigint" && flt && !int) return Number(v);
  if (v instanceof Uint8Array) {
    const b = member(t, "bytes");
    return b && b.buffer === true && !Buffer.isBuffer(v) ? Buffer.from(v.buffer, v.byteOffset, v.byteLength) : v;
  }
  if (Array.isArray(v)) {
    const l = member(t, "list");
    if (l) v.forEach((x, i) => { v[i] = conv(x, l.items?.[i] ?? l.of, loose); });
  } else if (v instanceof Set) {
    const s = member(t, "set"), xs = [...v];
    if (s) { v.clear(); for (const x of xs) v.add(conv(x, s.of, loose)); }
  } else if (v instanceof Map) {
    const mp = member(t, "map"), es = [...v];
    if (mp) { v.clear(); for (const [k, x] of es) v.set(conv(k, mp.key, loose), conv(x, mp.value, loose)); }
  } else if (v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const mp = member(t, "map");
    if (mp) for (const k of Object.keys(v)) v[k] = conv(v[k], mp.fields?.find((f) => f.name === k)?.type ?? mp.value, loose);
  }
  return v;
}
function top(v, t, raw, loose) {
  const ts = tags(t);
  if (raw && ts.includes("int") && ts.includes("float")) {
    if (loose) return v;
    if (raw.t === "int") return BigInt(raw.v);
    if (raw.t === "float") return typeof v === "bigint" ? Number(v) : v;
  }
  return conv(v, t, loose);
}
export function call(...args) {
  const raw = Array.isArray(globalThis[RAW]) ? globalThis[RAW] : [];
  const fn = ${accessExpression(access)};
  if (typeof fn !== "function") throw new TypeError("twinport shim: the Unit is not a function");
  // A function in \`module.exports = { ... }\` may use its neighbours through \`this\`.
  const self = m.default?.[fn.name] === fn ? m.default : undefined;
  return fn.apply(self, fill(args.map((a, i) => (i < PLAN.length ? top(a, PLAN[i], raw[i], NUM[i] === true) : a)), ${JSON.stringify(gaps)}));
}
`;
}

/** The first lines of a shim for a class: the class, and whether the runner can write a value down. */
const classLines = (spec: string, owner: string): string => `import * as m from ${JSON.stringify(spec)};
const Class = m[${JSON.stringify(owner)}] ?? m.default?.[${JSON.stringify(owner)}] ?? m.default;
${FILL}
/** \`data\` says whether an object of a class counts as a value. */
function hasForm(v, data, depth = 0) {
  if (v === null || typeof v !== "object") return typeof v !== "function" && typeof v !== "symbol";
  const all = (xs) => [...xs].every((x) => hasForm(x, data, depth + 1));
  if (depth > 60) return false;
  if (Array.isArray(v) || v instanceof Set) return all(v);
  if (v instanceof Map) return all(v.keys()) && all(v.values());
  if (v instanceof Date) return !Number.isNaN(v.getTime());
  if (v instanceof Uint8Array) return true;
  const proto = Object.getPrototypeOf(v);
  return (proto === null || proto === Object.prototype || (data && !(v instanceof Error) && /^class\\b/.test(Function.prototype.toString.call(proto.constructor)))) && all(Object.values(v));
}
`;

/**
 * The shim that shows what the values of a class are, while nothing declares
 * them. Without a method it makes an object and tells what that shows and what
 * its methods without parameters answer. With one, it tells whether the call
 * changed the object, by comparing it with a second one that did not get the call.
 */
function lookShim(spec: string, signature: UnitSignature): string {
  const [owner, name] = signature.unit.symbol.split(".");
  const at = signature.calls!;
  return `${classLines(spec, owner!)}
function digest(v) {
  const seen = new Set();
  try {
    return JSON.stringify(v, (_, x) => {
      if (typeof x === "bigint") return String(x);
      if (x === null || typeof x !== "object") return x;
      if (seen.has(x)) return "~";
      seen.add(x);
      return x instanceof Map || x instanceof Set ? [...x] : x;
    }) ?? "";
  } catch { return ""; }
}
function look(me) {
  const names = new Set(), methods = new Set(), out = {}, formless = [];
  for (let p = Object.getPrototypeOf(me); p !== null && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(p))) if (d.get) names.add(k); else if (k !== "constructor" && typeof d.value === "function" && d.value.length === 0) methods.add(k);
  }
  const all = digest(me);
  // What the constructor sets, then the getters: reading one may store something in the object.
  for (const k of [...Object.keys(me), ...names]) {
    if (/^[_#]/.test(k)) continue;
    let v;
    try { v = me[k]; } catch { continue; }
    if (v === undefined || typeof v === "function") continue;
    if (hasForm(v, false)) out[k] = structuredClone(v); else formless.push(k);
  }
  for (const k of methods) {
    if (/^[_#]/.test(k)) continue;
    let r;
    try { r = me[k](); } catch (e) { if (e instanceof TypeError || e instanceof ReferenceError) throw e; }
    if (typeof r?.then === "function") Promise.resolve(r).catch(() => {}); else if (r !== undefined && r !== me && hasForm(r, false)) out[k + "()"] = structuredClone(r);
  }
  return { ...out, "": all, ...(formless.length > 0 ? { "-": formless } : {}) };
}
/** The class of an object inside of a value. */
function classIn(v) {
  if (typeof v === "function" || typeof v === "symbol") return typeof v;
  if (v === null || typeof v !== "object" || hasForm(v, false)) return undefined;
  const inside = Array.isArray(v) || v instanceof Set ? [...v] : v instanceof Map ? [...v.values()] : [null, Object.prototype].includes(Object.getPrototypeOf(v)) ? Object.values(v) : undefined;
  return inside === undefined ? (v.constructor?.name ?? "object") : inside.map(classIn).find((c) => c !== undefined);
}
${name === "" ? `export const call = (...args) => look(new Class(...args));` : `async function made(args, past) {
  const me = new Class(...args);
  for (const { ".": name, ...given } of past) try { await me[name](...Object.values(given)); } catch {}
  return me;
}
const quiet = (me) => { try { return look(me); } catch { return { "": digest(me) }; } };
export async function call(...args) {
  const calls = args[${at}], past = calls.slice();
  const without = digest(quiet(await made(structuredClone(args.slice(0, ${at})), structuredClone(past))));
  const me = await made(args.slice(0, ${at}), past);
  try {
    const r = await me[${JSON.stringify(name)}](...args.slice(${at + 1}));
    const of = r === me ? undefined : classIn(r);
    if (of !== undefined) throw Object.assign(new Error(of), { name: ${JSON.stringify(NO_FORM)} });
    return r === me ? null : r;
  } finally {
    const now = quiet(me);
    if (digest(now) !== without) calls.splice(0, calls.length, now);
  }
}`}
`;
}

/**
 * The call shim of a method: makes the object, makes the calls before on it,
 * then the call that counts. What an earlier call throws belongs to the past
 * of the object. The list of calls then holds what the object shows.
 */
function methodShim(spec: string, signature: UnitSignature, { gaps, newGaps }: ReturnType<typeof gapsOf>): string {
  const [owner, name] = signature.unit.symbol.split(".");
  const at = signature.calls!;
  const after = signature.params[at]?.after as { of: { fields: ObjectField[] } } | undefined;
  if (after === undefined) return lookShim(spec, signature);
  return `${classLines(spec, owner!)}
const shown = (me, k) => { try { return hasForm(me[k], true) ? me[k] : undefined; } catch { return undefined; } };
export async function call(...args) {
  const calls = args[${at}], past = calls.splice(0);
  const me = new Class(...fill(args.slice(0, ${at}), ${JSON.stringify(newGaps)}));
  try {
    for (const { ".": name, ...given } of past) try { await me[name](...Object.values(given)); } catch {}
    const r = await me[${JSON.stringify(name)}](...fill(args.slice(${at + 1}), ${JSON.stringify(gaps)}));
    return r === me || (r === undefined && ${signature.returns.t === "null"}) ? null : r;
  } finally {
    calls.push(Object.fromEntries(${JSON.stringify(after.of.fields.map((f) => f.name))}.map((k) => [k, shown(me, k)])));
  }
}
`;
}

/** Writes the call shim for a Unit next to the tree root; returns its path relative to the tree. */
function emitShim(tree: EmitTree, unitRel: string, access: UnitAccess, params: CanonicalType[], gaps: readonly number[], numbers: readonly boolean[] = []): string {
  const name = `__twinport_shim_${createHash("sha256").update(`${unitRel}\0${JSON.stringify([access, params, gaps, numbers])}`).digest("hex").slice(0, 16)}.mjs`;
  const dst = join(tree.outDir, name);
  if (!existsSync(dst)) writeFileSync(dst, shimSource(relSpec(name, unitRel), access, params, gaps, numbers), "utf-8");
  return name;
}

async function runInTree(
  cache: EmitCache,
  sigs: SignatureCache,
  opts: NodeAdapterOptions,
  root: string,
  absFile: string,
  signature: UnitSignature,
  cases: readonly Case[],
  env: CaseEnv,
  side: "source" | "target",
  together: boolean,
): Promise<(CaseResult | undefined)[]> {
  let tree: EmitTree;
  let rel: string;
  let symbol = signature.unit.symbol;
  try {
    tree = cache.tree(root);
    if (signature.calls !== undefined) {
      const file = emitClosure(tree, absFile);
      rel = `__twinport_shim_${createHash("sha256").update(JSON.stringify(signature)).digest("hex").slice(0, 16)}.mjs`;
      // A port may have such a parameter too, or do without it.
      const gaps = gapsOf(side === "source" ? signature : sigs.tryRead(absFile, symbol));
      if (!existsSync(join(tree.outDir, rel))) writeFileSync(join(tree.outDir, rel), methodShim(relSpec(rel, file), signature, gaps), "utf-8");
      symbol = "call";
    } else if (!symbol.includes(".")) {
      // Source: the given signature was read from this very file (inferred and omitted parameters included).
      // Target: convert number kinds to what the port declares, when it declares a Canonical signature.
      const access = sigs.access(absFile, symbol);
      const own = side === "source" ? signature : access === undefined ? null : sigs.tryRead(absFile, symbol);
      if (access !== undefined && own !== null) {
        if (access.kind === "hidden") exposeHidden(tree, absFile, access.name);
        // An untyped number of JavaScript is a number, not the bigint that an int of a declared type is.
        const numbers = side === "source" ? own.params.map((p) => own.inferred?.includes(p.name) === true) : [];
        rel = emitShim(tree, emitClosure(tree, absFile), access, own.params.map((p) => p.type), gapsOf(own).gaps, numbers);
        symbol = "call";
      } else rel = emitClosure(tree, absFile);
    } else rel = emitClosure(tree, absFile);
  } catch (e) {
    const reason = `cannot transpile ${signature.unit.file}: ${e instanceof Error ? e.message : String(e)}`;
    return cases.map(() => ({ kind: "missing", reason }));
  }
  const runSig: UnitSignature = { ...signature, unit: { file: rel, symbol } };
  const cmd = { command: process.execPath, args: [`--max-old-space-size=${nodeMaxOldSpaceMb()}`, opts.runnerPath ?? NODE_RUNNER_PATH, tree.outDir], cwd: tree.outDir };
  const how = { toolchainVars: opts.toolchainVars ?? NODE_TOOLCHAIN_VARS, timeoutMs: opts.timeoutMs, parentEnv: opts.parentEnv };
  const seen = together ? await runCasesInChild(cmd, runSig, cases, env, how) : [await runCaseInChild(cmd, runSig, cases[0], env, how)];
  return seen.map((obs) => (obs === undefined ? undefined : retagObservation(obs, signature)));
}

function absUnitFile(root: string, file: string): string {
  return isAbsolute(file) ? file : join(root, ...file.split("/"));
}

// ---------------------------------------------------------------------------
// Source adapter

export class NodeSourceAdapter implements SourceAdapter {
  private readonly cache: EmitCache;
  private readonly sigs = new SignatureCache();

  constructor(private readonly opts: NodeAdapterOptions = {}) {
    this.cache = new EmitCache(opts.workDir);
  }

  async discoverUnits(repoRoot: string): Promise<UnitRef[]> {
    const ts = compiler();
    const root = resolve(repoRoot);
    const files = walk(root).filter((f) => !isTestPath(relative(root, f)));
    const program = ts.createProgram(files, programOptions());
    const checker = program.getTypeChecker();
    const units: UnitRef[] = [];
    for (const file of files) {
      const sf = program.getSourceFile(file);
      if (sf === undefined) continue;
      const rel = toPosix(relative(root, file));
      const offered = declaredIn(checker, sf);
      const shapes = new Map(offered.flatMap((o) => ((shape) => (shape === undefined ? [] : [[o.name, shape] as const]))(JS_FILE.test(file) ? shapeOf(checker, sf, o.name) : undefined)));
      const names = offered.filter((o) => !(o.sym.flags & ts.SymbolFlags.Class) && !shapes.has(o.name) && callSignatures(checker, o.sym, o.decl).length > 0 && !readsThis(o.decl)).map((o) => o.name);
      for (const n of names.sort()) units.push({ file: rel, symbol: n });
      if (this.opts.methods !== true) continue;
      for (const { name } of offered) {
        const shape = shapes.get(name);
        const cls = shape === undefined ? classOf(checker, sf, name) : undefined;
        if (shape !== undefined) units.push(...openMethods(checker, sf, rel, name, shape).units);
        else if (cls !== undefined) units.push(...methodsOf(checker, sf, rel, name, cls).units);
      }
    }
    return units;
  }

  /** Public methods that are no Units, by class or one by one. */
  async leftOut(repoRoot: string): Promise<(UnitRef & { reason: string })[]> {
    const ts = compiler();
    const root = resolve(repoRoot);
    const files = walk(root).filter((f) => !isTestPath(relative(root, f)));
    const program = ts.createProgram(files, programOptions());
    const checker = program.getTypeChecker();
    const out: (UnitRef & { reason: string })[] = [];
    for (const file of files) {
      const sf = program.getSourceFile(file);
      if (sf === undefined) continue;
      for (const { name, sym, decl: first } of declaredIn(checker, sf)) {
        const assigned = ts.isBinaryExpression(first.parent) ? unwrap(first.parent.right) : ts.isPropertyAssignment(first) ? unwrap(first.initializer) : first;
        const shape = JS_FILE.test(file) ? shapeOf(checker, sf, name) : undefined;
        if (shape === undefined && !(sym.flags & ts.SymbolFlags.Class) && callSignatures(checker, sym, first).length > 0 && readsThis(first)) out.push({ file: toPosix(relative(root, file)), symbol: name, reason: "it reads `this`, and REWA calls it without an object" });
        const rel = toPosix(relative(root, file));
        const decl = [...(sym.declarations ?? []), assigned].find((d) => ts.isClassLike(d));
        if (shape !== undefined && decl === undefined && this.opts.methods !== true) out.push({ file: rel, symbol: name, reason: `REWA calls functions, so the methods of this class are not compared: ${[...shape.methods.keys()].filter(isOpenName).sort().join(", ")}` });
        const cls = this.opts.methods === true ? (shape ?? classOf(checker, sf, name)) : undefined;
        if (cls !== undefined) {
          const { units, lost } = "node" in cls ? openMethods(checker, sf, rel, name, cls) : methodsOf(checker, sf, rel, name, cls);
          const reasons = new Set(lost.map((l) => l.reason));
          if (units.length === 0 && reasons.size === 1) out.push({ file: rel, symbol: name, reason: `its methods are not compared: ${lost.map((l) => l.name).sort().join(", ")}. ${[...reasons][0]}` });
          else out.push(...lost.map((l) => ({ file: rel, symbol: `${name}.${l.name}`, reason: l.reason })));
          continue;
        }
        if (decl === undefined || !ts.isClassLike(decl)) continue;
        const methods = decl.members.filter((m) => ts.isMethodDeclaration(m) && !ts.isPrivateIdentifier(m.name) && (ts.getCombinedModifierFlags(m) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) === 0).map((m) => m.name!.getText(sf));
        if (methods.length > 0) out.push({ file: toPosix(relative(root, file)), symbol: name, reason: `REWA calls functions, so the methods of this class are not compared: ${[...new Set(methods)].sort().join(", ")}` });
      }
    }
    return out;
  }

  /** The files of a program do not change while one adapter reads them. */
  private readonly digests = new Map<string, string>();

  async readSignature(repoRoot: string, unit: UnitRef, evidence?: readonly Case[], run = false): Promise<UnitSignature> {
    const root = resolve(repoRoot);
    // Types that the code declares are read faster than they are looked up.
    if (!run || !JS_FILE.test(unit.file)) return this.signatureOf(root, unit, evidence, run);
    const digest = this.digests.get(root) ?? digestOf(root, /\.(?:[cm]?[jt]sx?|json)$/i);
    this.digests.set(root, digest);
    return kept(digest, [unit, evidence], () => this.signatureOf(root, unit, evidence, run));
  }

  private async signatureOf(root: string, unit: UnitRef, evidence: readonly Case[] | undefined, run: boolean): Promise<UnitSignature> {
    const abs = absUnitFile(root, unit.file);
    const method = await this.methodOf(root, abs, unit, run);
    if (method !== undefined) return method;
    const read = this.sigs.read(abs, unit, { repoRoot: root, ...(evidence === undefined ? {} : { evidence }), ...(run ? { open: true } : {}) });
    const access = this.sigs.access(abs, unit.symbol)?.kind;
    const signature = access === undefined ? read : { ...read, access };
    if (!run || !needsLearning(signature)) return signature;
    const way = this.sigs.access(abs, unit.symbol);
    const { gaps } = gapsOf(signature);
    const inTests = way === undefined || way.kind === "hidden" ? [] : callsInTests(root, abs, way, signature.params.length + gaps.length).map((row) => withoutGaps(row, gaps));
    // A date that is not written out shows its type, and no value.
    const calls = [...(evidence ?? []).map((c) => c.args), ...inTests.map((row) => row.map((v) => (v?.t === "datetime" && !("v" in v) ? undefined : (v as Canonical | undefined))))];
    // The types the compiler wrote down as comments are in the signature already.
    const text = this.sigs.textOf(abs, unit.symbol).replace(/\/\*\* @type \{[\s\S]*?\} \*\/ ?/g, "");
    return learned(signature, { text, name: unit.symbol, calls, script: true, declareIn: `${unit.file.replace(/\.[^./]+$/, "").replace(/^.*\//, "")}.d.ts`, run: (s, list, env) => this.runCases(root, s, list, env) });
  }

  /** A method of a JavaScript class: by the types beside the file, or by calls in the tests and of the original. Undefined for every other Unit. */
  private async methodOf(root: string, abs: string, unit: UnitRef, run: boolean): Promise<UnitSignature | undefined> {
    const [owner, name] = unit.symbol.split(".");
    const cls = name === undefined ? undefined : this.sigs.classAt(abs, owner!);
    if (cls === undefined) return undefined;
    const rows = this.objects(root, abs, owner!);
    const declared = this.sigs.declaredMethod(abs, unit, rows);
    if (declared !== undefined) return declared;
    const open = openClass(cls.checker, cls.sf, unit.file, owner!, cls.shape, rows);
    const own = open.methods.get(name!);
    if (own === undefined && cls.shape.statics.has(name!)) return undefined;
    if (own === undefined) throw new SignatureError(open.lost.get(name!) ?? `${unit.file} has no method ${unit.symbol} that REWA can call`);
    const at = open.made.params.length;
    if (!run) return { ...own, params: [...open.made.params.map((p) => ({ ...p, name: `new ${p.name}` })), { name: "calls", type: { t: "list", of: { t: "null" } }, mutable: true }, ...own.params], calls: at };
    const text = (method = ""): string => this.sigs.textOf(abs, `${owner}.${method}`).replace(/\/\*\* @type \{[\s\S]*?\} \*\/ ?/g, "");
    const { methods, lost } = await learnedClass({
      owner: owner!, constructorName: "constructor", made: open.made, methods: open.methods, rows, script: true, text, run: (s, list, env) => this.runCases(root, s, list, env),
      declareIn: `${unit.file.replace(/\.[^./]+$/, "").replace(/^.*\//, "")}.d.ts`,
    });
    const found = methods.get(name!);
    if (found === undefined) throw new NoTypeFound(lost.get(name!) ?? `REWA cannot call ${unit.symbol}`);
    return found;
  }

  private readonly made = new Map<string, ObjectRow[]>();
  /** The objects of a class that the tests and the program make. */
  private objects(root: string, abs: string, owner: string): ObjectRow[] {
    const key = `${abs}#${owner}`;
    const access = this.sigs.classAccessOf(abs, owner);
    const params = this.sigs.parameterNames(abs, owner);
    const rows = this.made.get(key) ?? (access === undefined ? [] : withBorrowed(objectsMade(root, abs, owner, access), params.made, params.methods));
    this.made.set(key, rows);
    return rows;
  }

  async harvestRealInputs(repoRoot: string, signature: UnitSignature): Promise<HarvestResult> {
    const root = resolve(repoRoot);
    const unitAbs = absUnitFile(root, signature.unit.file);
    if (signature.calls !== undefined) {
      const [owner, name] = signature.unit.symbol.split(".");
      const { gaps, newGaps } = gapsOf(signature);
      return objectCases(this.objects(root, unitAbs, owner!).map((r) => ({ ...r, made: withoutGaps(r.made, newGaps), args: r.name === name ? withoutGaps(r.args, gaps) : r.args })), signature);
    }
    const access = signature.unit.symbol.includes(".") ? undefined : this.sigs.access(unitAbs, signature.unit.symbol);
    const cases: Case[] = [];
    let skipped = 0;
    for (const file of walk(root)) {
      if (!isTestPath(relative(root, file)) || resolve(file) === resolve(unitAbs)) continue;
      const r = harvestFile(file, readFileSync(file, "utf-8"), unitAbs, signature, access);
      cases.push(...r.cases);
      skipped += r.skipped;
    }
    return { cases, skipped };
  }

  async harvestDictionary(repoRoot: string, signature: UnitSignature): Promise<InputDictionary> {
    const ts = compiler();
    const unitAbs = absUnitFile(resolve(repoRoot), signature.unit.file);
    const { cases } = await this.harvestRealInputs(repoRoot, signature);
    const params = signature.params.map((_, i) => {
      const seen = new Set<string>();
      for (const c of cases) if (seen.size < DICTIONARY_LIMIT && c.args[i] !== undefined) stringsIn(c.args[i], seen);
      return [...seen];
    });
    // Literals of the Unit's own file: separators, keywords and formats it looks for.
    const strings = new Set<string>();
    const visit = (n: ts.Node): void => {
      if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
      if (ts.isStringLiteralLike(n) && n.text.length <= 64 && strings.size < DICTIONARY_LIMIT) strings.add(n.text);
      ts.forEachChild(n, visit);
    };
    const own = readFileSync(unitAbs, "utf-8");
    visit(ts.createSourceFile(unitAbs, own, ts.ScriptTarget.Latest, true));
    const text = this.sigs.textOf(unitAbs, signature.unit.symbol);
    const pairs = patternPairs(signature, text, "script");
    return { params, strings: [...strings], edges: caseLetters(own), numbers: numberLiterals(own), near: saidOf(text), ...(pairs.length > 0 ? { pairs } : {}) };
  }

  async runCase(repoRoot: string, signature: UnitSignature, cs: Case, env: CaseEnv): Promise<CaseResult> {
    return (await this.run(repoRoot, signature, [cs], env, false))[0]!;
  }

  runCases(repoRoot: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(CaseResult | undefined)[]> {
    return this.run(repoRoot, signature, cases, env, true);
  }

  private run(repoRoot: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv, together: boolean): Promise<(CaseResult | undefined)[]> {
    return runInTree(this.cache, this.sigs, this.opts, repoRoot, absUnitFile(resolve(repoRoot), signature.unit.file), signature, cases, env, "source", together);
  }

  /** Removes the temporary transpile trees. */
  dispose(): void {
    this.cache.dispose();
    this.sigs.clear();
  }
}

// ---------------------------------------------------------------------------
// Target adapter

const TS_EXTS = [".ts", ".mts", ".tsx"];

/**
 * The port file for a Unit: the Unit's path with a TypeScript extension, then
 * its base name at the port root, then `index.ts`.
 */
export function portFileFor(portDir: string, unit: UnitRef): string | undefined {
  const file = unit.file.split("/").join(sep);
  const ext = extname(file);
  const stem = ext === "" ? file : file.slice(0, -ext.length);
  const base = stem.split(sep).pop()!;
  const candidates = [
    ...TS_EXTS.map((e) => join(portDir, stem + e)),
    ...TS_EXTS.map((e) => join(portDir, base + e)),
    ...TS_EXTS.map((e) => join(portDir, `index${e}`)),
  ];
  return candidates.find(isFile);
}

/** Type checks by port folder, for the life of this process. */
const typeChecks = new Map<string, { key: string; result: Promise<BuildResult> }>();

/** What a type check of `dir` depends on: its own files, and whether packages were installed since. */
function programDigest(dir: string, args: readonly string[]): string {
  const hash = createHash("sha256").update(args.join("\0"));
  for (const f of [...walk(dir).filter((x) => /\.[cm]?[jt]sx?$|\.json$/.test(x))].sort()) hash.update(`\0${f}\0`).update(readFileSync(f));
  for (const d of ["node_modules", join("node_modules", "@types")]) {
    const s = statSync(join(dir, d), { throwIfNoEntry: false });
    hash.update(`\0${s?.mtimeMs ?? 0}`);
  }
  return hash.digest("hex");
}

export class NodeTargetAdapter implements TargetAdapter {
  readonly supportsArrayHoles = true;
  private readonly cache: EmitCache;
  private sigs = new SignatureCache();

  /** The functions of the port, for one build. */
  private offered: { dir: string; units: Promise<UnitRef[]> } | undefined;

  constructor(private readonly opts: NodeAdapterOptions = {}) {
    this.cache = new EmitCache(opts.workDir);
  }

  /** The file of the port that holds the Unit: the one named like the original's, or else the one that exports a function of that name. */
  private async fileOf(dir: string, unit: UnitRef): Promise<string | undefined> {
    const file = portFileFor(dir, unit);
    if (file !== undefined && this.sigs.access(file, unit.symbol) !== undefined) return file;
    if (this.offered?.dir !== dir) this.offered = { dir, units: new NodeSourceAdapter(this.opts).discoverUnits(dir) };
    const same = (await this.offered.units).filter((u) => u.symbol === unit.symbol);
    return same.length === 1 ? join(dir, ...same[0]!.file.split("/")) : file;
  }

  async build(portDir: string, signature?: UnitSignature): Promise<BuildResult> {
    this.offered = undefined;
    const built = await this.compile(portDir);
    if (built.exitCode !== 0 || signature === undefined) return built;
    const surface = await this.publicSurface(resolve(portDir), signature);
    return surface === undefined ? built : { exitCode: 1, output: `${built.output}${surface}\n` };
  }

  /**
   * Public API gate: the candidate must offer the Unit the way the source does.
   * A port that keeps the function but drops or renames its export passes every
   * replayed case through the hidden-function shim, yet breaks each consumer
   * that imports it. Returns the failure message, or undefined.
   */
  private async publicSurface(dir: string, signature: UnitSignature): Promise<string | undefined> {
    const want = signature.access;
    if (want === undefined || want === "hidden") return undefined;
    const file = await this.fileOf(dir, signature.unit);
    if (file === undefined) return undefined;
    const got = this.sigs.access(file, signature.unit.symbol)?.kind;
    const kind = (k: string | undefined) => (k === "module" ? "default" : k);
    if (got !== undefined && got !== "hidden" && kind(got) === kind(want)) return undefined;
    const rel = relative(dir, file).split(sep).join("/");
    const how = want === "named" ? `as the named export "${signature.unit.symbol}"` : "as its default export";
    return `public API: ${rel} does not export ${signature.unit.symbol} ${how} the way the source does` +
      ` (candidate: ${got === undefined ? "not found" : got === "hidden" ? "not exported" : got}); consumers that import it would fail`;
  }

  private async compile(portDir: string): Promise<BuildResult> {
    const dir = resolve(portDir);
    // A new build invalidates the transpile tree of an earlier one.
    this.cache.drop(dir);
    this.sigs = new SignatureCache();
    const tsc = tscScriptPath();
    if (tsc === undefined) return { exitCode: 127, output: "tsc not found: the typescript package is not installed" };
    let args: string[];
    if (isFile(join(dir, "tsconfig.json"))) args = [tsc, "--noEmit", "-p", join(dir, "tsconfig.json")];
    else {
      const files = walk(dir).filter((f) => TS_EXTS.includes(extname(f)));
      if (files.length === 0) return { exitCode: 1, output: `no TypeScript files in ${dir}` };
      args = [
        tsc,
        "--noEmit",
        "--strict",
        "--target",
        "ES2022",
        "--module",
        "ESNext",
        "--moduleResolution",
        "Bundler",
        "--allowImportingTsExtensions",
        "--skipLibCheck",
        "--lib",
        "ES2022,DOM",
        ...files,
      ];
    }
    // Every function of a port shares one type check, as long as nothing it reads has changed.
    const key = programDigest(dir, args);
    let checked = typeChecks.get(dir);
    if (checked?.key !== key) typeChecks.set(dir, (checked = { key, result: this.typeCheck(dir, args) }));
    return checked.result;
  }

  private async typeCheck(dir: string, args: string[]): Promise<BuildResult> {
    const run = await runChild(
      { command: process.execPath, args, cwd: dir },
      {
        stdin: "",
        env: childEnv({ toolchainVars: this.opts.toolchainVars ?? NODE_TOOLCHAIN_VARS, vars: {}, parentEnv: this.opts.parentEnv }),
        timeoutMs: TSC_TIMEOUT_MS,
      },
    );
    switch (run.kind) {
      case "exited":
        return { exitCode: run.code ?? 1, output: `${run.stdout.toString("utf-8")}${run.stderr}` };
      case "timeout":
        return { exitCode: 124, output: `${run.stderr}tsc did not finish within ${TSC_TIMEOUT_MS / 1000} s` };
      case "stdout limit":
        return { exitCode: 1, output: `${run.stderr}tsc output exceeded the limit` };
      case "spawn error":
        return { exitCode: 127, output: `tsc did not start: ${run.message}` };
    }
  }

  async runCase(portDir: string, signature: UnitSignature, cs: Case, env: CaseEnv): Promise<CaseResult> {
    return (await this.run(portDir, signature, [cs], env, false))[0]!;
  }

  runCases(portDir: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(CaseResult | undefined)[]> {
    return this.run(portDir, signature, cases, env, true);
  }

  private async run(portDir: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv, together: boolean): Promise<(CaseResult | undefined)[]> {
    const dir = resolve(portDir);
    const file = await this.fileOf(dir, signature.unit);
    if (file === undefined) return cases.map(() => ({ kind: "missing", reason: `no port file for ${signature.unit.file} in ${dir}` }));
    return runInTree(this.cache, this.sigs, this.opts, dir, file, signature, cases, env, "target", together);
  }

  /** Removes the temporary transpile trees. */
  dispose(): void {
    this.cache.dispose();
    this.sigs.clear();
  }
}
