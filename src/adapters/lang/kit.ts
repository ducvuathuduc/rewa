// One adapter for every language that has a small runner program under
// harness/. The runner is written in that language and does what only the
// language can do: list the public functions with their types, build argument
// values, call a function and write down what it did. Everything else is here
// and the same for all of them: building once, matching names, reading test
// files for inputs, and turning answers into Observations.
//
// Runner contract (`<command> list` and `<command> run`):
//   list  prints one JSON line per public function:
//         {"owner":"com.acme.Money","name":"round","symbol":"Money.round","file"?:"src/...",
//          "params":[{"name":"x","type":<CanonicalType>|null,"mutable"?:true}],"returns":<CanonicalType>|null,"error"?:"why it cannot be called"}
//         `symbol` is unique in the program and is what `run` receives. A null type is one
//         the program does not declare; "loose":true on a parameter marks one it declares
//         only roughly (an array of anything), where values in tests say more, and
//         "optional":true one with a default, which a call may leave out. Such a call
//         gives {"t":"undefined"} there, and the runner then leaves the argument out.
//         "leavesOutTo":<position> when it then has to leave out every parameter up to there.
//         "whole":true with "error" is a public class whose methods cannot be called, and
//         "methods" are their names. "calls":<position> marks a method that is called on an
//         object: what makes the object stands before that position, the method's own after it.
//         "fields":[names] on a parameter are those of a struct, which may stand for several
//         parameters of the original; with "written":true it is written out to make the object.
//   run   reads Case lines and writes one Observation line each, as in
//         src/engine/harness-protocol.ts.

import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join, relative, resolve } from "node:path";
import { removeTemp } from "../../temp.js";
import { PROJECT_ROOT, currentKeyValues } from "../../config.js";
import { type Canonical, entriesOf, float, str, undef } from "../../engine/canonical.js";
import { type ChildCommand, type RunCaseOptions, childEnv, runCaseInChild, runCasesInChild, runChild } from "../../engine/child-runner.js";
import type { Case, CanonicalType, MutatedArg, ObservationView, ParamSignature, UnitRef, UnitSignature } from "../../engine/types.js";
import type { BuildResult, CaseEnv, HarvestResult, InputDictionary, IntRange, PortStyle, SourceAdapter, TargetAdapter, ToolchainReq } from "../types.js";
import { bodyOf, caseLetters, literalCalls, numberLiterals, stringLiterals, stringsIn } from "./literals.js";
import { OPEN, isOpen, learned, mayBeLeftOut, needsLearning, opened, orLeftOut } from "./learn.js";
import { NearReader } from "./near.js";
import { type Fit, fitted, lacking } from "./struct-args.js";

/** What an error stands for, so an idiomatic port may use its own language's class. */
export type ErrorConcept = "general" | "value" | "range" | "type" | "index" | "key" | "zero" | "syntax" | "unsupported";

/** A property of an object: `type` allows for a missing one, `given` is the type of one that is there. */
export interface PortField {
  name: string;
  type: string;
  given: string;
  optional: boolean;
}

export interface LanguageKit {
  /** Name used in pair names, for example "java". */
  id: string;
  /** Name for people, for example "Java". */
  title: string;
  /** Files that hold the program; tests are told apart by `test`. */
  file: RegExp;
  /** Path of a test file, relative to the checkout. */
  test: RegExp;
  /** File at the root of a project in this language. */
  manifest?: RegExp;
  /** The test code inside a source file, in a language that keeps unit tests there. */
  testsIn?(code: string): string;
  /** Only a target: another adapter reads originals in this language. */
  targetOnly?: true;
  /** The types of this language do not say that null may come: a pattern for code that checks parameter `name` for it. */
  nullCheck?(name: string): RegExp;
  /** The runner loads the files to list their functions, which runs code in them. */
  listingRuns?: true;
  /** Only a source: another adapter builds ports in this language. */
  sourceOnly?: true;
  toolchain(): Omit<ToolchainReq, "adapter">;
  /** Compiles `root` together with the runner into `out` and returns the runner's command. Throws KitBuildError. */
  prepare(o: { root: string; out: string; files: string[]; sh: Shell }): Promise<ChildCommand>;
  /** Type names, in CANONICAL_TAGS order of meaning; T, K and V stand for member types. */
  types: Record<Exclude<Canonical["t"], "undefined">, string>;
  /** Names of `types` in a declaration, where it says more than the type itself does. */
  spelled?: Readonly<Partial<Record<Canonical["t"], string>>>;
  /** Names of `types` inside another type and for a value that may be missing. */
  boxed?: Readonly<Partial<Record<Canonical["t"], string>>>;
  /** Type of a value that may be missing; T stands for the type. */
  optional: string;
  /** Type that holds any value. */
  any: string;
  /** Type of a value of several types, in a language that names them. Without it the type is `any`. */
  anyOf?(types: readonly string[]): string;
  /** Declaration of the type of an object. Without it and `shape` an object is a dictionary. */
  record?(name: string, fields: readonly PortField[]): string;
  /** Type of an object, in a language that writes its fields down in place. */
  shape?(fields: readonly PortField[]): string;
  /** Words that cannot be a name; `paramWords` when a parameter may have more names than a function. */
  words: string;
  paramWords?: string;
  int: IntRange | "unbounded";
  /** `AdapterPair.utf8Text`. */
  utf8Text?: true;
  /** `AdapterPair.sortedTables`. */
  sortedTables?: true;
  /** An error's message ends at its first zero byte, so no pair with this language compares what follows. */
  zeroEndsMessage?: true;
  /** Lists and maps are one type: the keys 0, 1, 2 make a list. */
  oneArray?: true;
  /** Error names this language reports, by meaning. The first is what a port should throw. */
  errors: Record<ErrorConcept, readonly string[]>;
  naming: "camel" | "pascal" | "snake";
  /** Declaration of a function in this language. A call may leave out an `optional` parameter. */
  declare(name: string, params: readonly { name: string; type: string; optional: boolean }[], returns: string): string;
  rules: readonly string[];
}

export type Shell = (command: string, args: readonly string[], cwd: string, vars?: Record<string, string>) => Promise<string>;

/** The compiler refused the program; `output` is the end of what it printed, `log` all of it. */
export class KitBuildError extends Error {
  constructor(readonly exitCode: number, readonly output: string, readonly log?: string) {
    super(output);
    this.name = "KitBuildError";
  }
}

/** Parent variables compilers and runtimes need. */
export const KIT_ENV_VARS = [
  "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "COMSPEC", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA",
  "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA", "NUMBER_OF_PROCESSORS", "LD_LIBRARY_PATH", "LANG",
  "JAVA_HOME", "DOTNET_ROOT", "KOTLIN_HOME", "GOROOT", "GOPATH", "GOCACHE", "GOMODCACHE",
  "PHPRC", "PHP_INI_SCAN_DIR", "GEM_HOME", "GEM_PATH", "BUNDLE_GEMFILE", "VIRTUAL_ENV", "PYTHONPATH",
  "RUSTUP_HOME", "RUSTUP_TOOLCHAIN", "CARGO_HOME", "DART_SDK", "PUB_CACHE", "LIB", "LIBPATH", "INCLUDE", "SDKROOT",
];
const BUILD_TIMEOUT_MS = 300_000;
const BUILD_LOG_LINES = 50;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "out", "target", "vendor", "coverage", "bin", "obj", "__pycache__", "venv", "zig-out", "zig-cache"]);
const MAX_FILES = 20_000;

/** An executable: `<home variable>/<sub>/<name>` when set, else the first one on PATH, else the plain name. */
export function findTool(name: string, home?: { variable: string; sub?: string }): string {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  const base = home === undefined ? undefined : process.env[home.variable];
  if (home !== undefined && base) {
    const path = join(base, home.sub ?? "", exe);
    if (existsSync(path)) return path;
  }
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (dir !== "" && existsSync(join(dir, exe))) return join(dir, exe);
  }
  return name;
}

/** Files under `root` with "/" separators, sorted; dot folders and build output are left out. */
export function filesUnder(root: string, wanted: RegExp): string[] {
  const out: string[] = [];
  let left = MAX_FILES;
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (left-- <= 0) return;
      if (e.isDirectory()) {
        if (!e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) walk(join(dir, e.name));
      } else if (e.isFile() && wanted.test(e.name)) out.push(relative(root, join(dir, e.name)).replaceAll("\\", "/"));
    }
  };
  walk(root);
  return out.sort();
}

interface KitFunction {
  params: { name: string; type: CanonicalType | null; mutable?: true; loose?: true; optional?: true; leavesOutTo?: number; fields?: readonly string[]; written?: true }[];
  returns: CanonicalType | null;
  file: string;
  name: string;
  owner: string;
  symbol: string;
  error?: string;
  /** A class with public methods the runner cannot call: an original lists it, so a run says it was not compared. */
  whole?: true;
  methods?: string[];
  /** Such a class whose methods all come with a trait: an original does not list it. */
  implied?: true;
  /** For a method called on an object: the position of the calls made on it before. */
  calls?: number;
  /** A method called on an object that is made of nothing. */
  onObject?: true;
}

/** A name without what naming styles change: case, "_", and the "?" or "!" of Ruby. */
const plainName = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
const lastPart = (s: string): string => s.replace(/\(.*$/, "").split(/[.:\\#]+/).at(-1)!;
/** The names a language gives the text of an object: Python __str__, Rust Display's to_string, toString, to_s, String. */
const textForm = (s: string): boolean => /^(?:(?:__)?to_?string|__str__|to_s)$/i.test(s) || s === "String";
const sameName = (a: string, b: string): boolean => plainName(a) === plainName(b) || (textForm(a) && textForm(b));

/** What a function without a name is called: like its file, or like the folder of an index file. */
export function nameOfFile(file: string): string {
  const parts = file.replace(/\.\w+$/, "").split("/");
  const name = /^(?:index|__init__|mod|main)$/.test(parts.at(-1)!) && parts.length > 1 ? parts.at(-2)! : parts.at(-1)!;
  return name.replace(/[^\p{L}\p{N}]+(\p{L}?)/gu, (_, first: string) => first.toUpperCase()).replace(/^(?=\d)/, "_");
}

/** The name the port gives a function: its own, or that of its file for a default export without a name. */
export const nameInPort = (unit: UnitRef): string => (unit.symbol === "default" ? nameOfFile(unit.file) : lastPart(unit.symbol));

/** The class of a function and its name in one: a port without classes has `fontHeight` for Font.height, because Page.height may stand in the same file. */
const withClass = (symbol: string): string => symbol.split(/[.:\\#]+/).slice(-2).join("_");

/** What a port without classes calls a function: one that belongs to a class of Python has the class in front. */
export const nameWithoutClasses = ({ unit, calls }: Pick<UnitSignature, "unit" | "calls">): string => (unit.file.endsWith(".py") && calls === undefined && unit.symbol.includes(".") ? inCase(withClass(unit.symbol), "camel") : nameInPort(unit));

/** The function of a program that stands for `unit`, or why there is none. */
export function matchFunction<F extends { file: string; name: string; owner: string; symbol: string; params: readonly unknown[] }>(functions: readonly F[], unit: UnitRef, params: number, language: string): F | string {
  const exact = functions.find((f) => f.symbol === unit.symbol && f.file === unit.file);
  if (exact !== undefined) return exact;
  const name = nameInPort(unit);
  let hits = lastPart(unit.symbol) === unit.symbol ? [] : functions.filter((f) => plainName(f.name) === plainName(withClass(unit.symbol)));
  if (hits.length === 0) hits = functions.filter((f) => sameName(f.name, name));
  // `isValid` is `valid?` in Ruby.
  if (hits.length === 0) hits = functions.filter((f) => plainName(f.name).replace(/^is/, "") === plainName(name).replace(/^is/, ""));
  if (hits.length === 0) {
    const known = functions.map((f) => f.symbol).slice(0, 12).join(", ");
    return `the ${language} port has no public function for ${unit.symbol === "default" ? `the default export of ${unit.file}: name it ${name}` : unit.symbol}${known === "" ? "" : `; it has ${known}`}`;
  }
  // Same owner (class, module or file) as the original first, then the same number of parameters.
  const owners = unit.symbol.split(/[.:\\#]+/).slice(0, -1).at(-1) ?? basename(unit.file).replace(/\..*$/, "");
  const narrow = (keep: (f: F) => boolean): void => {
    const kept = hits.filter(keep);
    if (kept.length > 0) hits = kept;
  };
  narrow((f) => f.params.length === params);
  // Font.height and Page.height may both stand in the file font.
  if (lastPart(unit.symbol) !== unit.symbol) narrow((f) => plainName(lastPart(f.owner)) === plainName(owners));
  narrow((f) => plainName(lastPart(f.owner)) === plainName(owners) || plainName(basename(f.file).replace(/\..*$/, "")) === plainName(owners));
  narrow((f) => sameName(f.name, name));
  if (hits.length > 1) {
    // Then the one in the folder that is named most like the original's.
    const folders = (file: string): string[] => file.split("/").slice(0, -1).map(plainName);
    const own = new Set(folders(unit.file));
    const near = (f: F): number => folders(f.file).filter((d) => own.has(d)).length;
    const most = Math.max(...hits.map(near));
    narrow((f) => near(f) === most);
  }
  if (hits.length === 1) return hits[0]!;
  return `the ${language} port has ${hits.length} functions for ${unit.symbol}: ${hits.map((f) => f.symbol).slice(0, 5).join(", ")}; keep one of them public`;
}

/** What a port has for a function of the original: the one to call, why nothing here can call it, or what is missing. */
type Counterpart = { f: KitFunction; fit?: Fit } | { cannotCall: string } | { missing: string };

function counterpart(functions: readonly KitFunction[], signature: UnitSignature, language: string): Counterpart {
  const { unit, params, calls } = signature;
  const [method, type] = unit.symbol.split(/[.:\\#]+/).reverse().map(plainName);
  const ofType = (f: KitFunction): boolean => plainName(lastPart(f.owner)) === type;
  // A method belongs to its type: one with this name in another type of the port is another method.
  // That holds for a method on an object and for a static or class method, which a Python class lists by its class too.
  const typed = type !== undefined && functions.some(ofType);
  // A static or class method matches its own type, or the name of the type in front of it in a port without classes.
  const classLike = calls === undefined && type !== undefined && (unit.file.endsWith(".py") || unit.symbol.includes(".") || (unit.file.endsWith(".php") && unit.symbol.includes("::")));
  const prefixed = (f: KitFunction): boolean => plainName(f.name) === plainName(withClass(unit.symbol));
  // A function of the original that stands alone has no object to be called on.
  const f = matchFunction(functions.filter((x) => !x.whole && (x.calls === undefined) === (calls === undefined) && (!typed || ofType(x)) && (!classLike || ofType(x) || prefixed(x)) && !(x.onObject && type === undefined)), unit, params.length, language);
  const lost = typeof f === "string" && typed ? functions.find((x) => x.whole && ofType(x) && x.methods?.some((m) => plainName(m) === method)) : undefined;
  const why = typeof f === "string" ? lost?.error : f.error;
  if (why !== undefined) return { cannotCall: `REWA cannot call it in the port: ${why}. Compare a small program that calls it, once in each language: rewa app replay --help` };
  if (typeof f === "string") return { missing: f };
  const step = (name: string): KitFunction["params"] | undefined => functions.find((x) => x.calls !== undefined && x.owner === f.owner && plainName(x.name) === plainName(name))?.params.slice(f.calls! + 1);
  const fit = fitted(signature, f, step, plainName);
  const names = params.map((p) => p.name.replace(/^new /, ""));
  const left = fit !== undefined ? [] : calls === undefined ? lacking(names, f.params, plainName) : [...lacking(names.slice(0, calls), f.params.slice(0, f.calls), plainName), ...lacking(names.slice(calls + 1), f.params.slice(f.calls! + 1), plainName)];
  if (left.length > 0) return { missing: `the ${language} port takes several parameters of ${unit.symbol} in one struct, which has no field for ${left.join(", ")}` };
  return { f, ...(fit === undefined ? {} : { fit }) };
}

/** A program built with its runner, in a temporary folder of its own. */
class Prepared {
  constructor(readonly out: string, readonly command: ChildCommand, readonly functions: readonly KitFunction[]) {}
}

const live = new Set<string>();
process.once("exit", () => {
  for (const d of live) removeTemp(d);
});

/** Programs by language and folder, for the life of this process: every function of a program shares one build. */
const programs = new Map<string, { digest: string; ready: Promise<Prepared> }>();

export class KitProject {
  constructor(readonly kit: LanguageKit) {}

  /** The program in `rootIn`, built again when a source file changed. */
  prepare(rootIn: string, again = true): Promise<Prepared> {
    const root = resolve(rootIn);
    const key = `${this.kit.id}|${root}`;
    const old = programs.get(key);
    if (old !== undefined && !again) return old.ready;
    const files = filesUnder(root, this.kit.file).filter((f) => !this.kit.test.test(f));
    const hash = createHash("sha256");
    for (const f of files) hash.update(`${f}\0`).update(readFileSync(join(root, f))).update("\0");
    const digest = hash.digest("hex");
    if (old?.digest === digest) return old.ready;
    const ready = this.build(root, files);
    programs.set(key, { digest, ready });
    ready.catch((e: unknown) => {
      // The same source gives the same compiler errors; a missing tool may be there next time.
      if (!(e instanceof KitBuildError && e.exitCode < 124) && programs.get(key)?.ready === ready) programs.delete(key);
    });
    return ready;
  }

  private async build(root: string, files: string[]): Promise<Prepared> {
    const kit = this.kit;
    const out = mkdtempSync(join(tmpdir(), `rewa-${kit.id}-`));
    live.add(out);
    try {
      if (files.length === 0) throw new KitBuildError(1, `no ${kit.title} source file in ${root}`);
      const command = await kit.prepare({ root, out, files, sh: (c, a, cwd, vars) => this.sh(c, a, cwd, vars) });
      const listed = await this.sh(command.command, [...command.args, "list"], command.cwd);
      const functions = listed.split("\n").filter((l) => l.trim() !== "").map((l) => {
        const f = JSON.parse(l) as Omit<KitFunction, "file"> & { file?: string };
        return { ...f, file: f.file ?? fileOf(root, files, f.owner) };
      });
      return new Prepared(out, command, functions);
    } catch (e) {
      live.delete(out);
      removeTemp(out);
      throw e;
    }
  }

  private async sh(command: string, args: readonly string[], cwd: string, vars: Record<string, string> = {}): Promise<string> {
    const env = childEnv({ toolchainVars: KIT_ENV_VARS, vars: { ...KIT_FIXED_VARS, ...vars }, keyValues: currentKeyValues() });
    const run = await runChild({ command, args, cwd }, { stdin: "", env, timeoutMs: BUILD_TIMEOUT_MS, rawStdoutLimitBytes: 64 * 1024 * 1024 });
    if (run.kind === "spawn error") throw new KitBuildError(127, `"${command}" did not start: ${run.message}. ${this.kit.toolchain().installHint}`);
    if (run.kind !== "exited") throw new KitBuildError(124, `${basename(command)} did not finish within ${BUILD_TIMEOUT_MS / 1000} s`);
    const text = run.stdout.toString("utf8");
    if (run.code !== 0) {
      const log = `${text}${run.stderr}`.replace(/\r\n/g, "\n").trimEnd();
      throw new KitBuildError(run.code ?? 1, log.split("\n").slice(-BUILD_LOG_LINES).join("\n"), log);
    }
    return text;
  }
}

/** Fixed output encoding for runtimes that take it from the environment. */
const KIT_FIXED_VARS: Record<string, string> = { DOTNET_CLI_TELEMETRY_OPTOUT: "1", DOTNET_NOLOGO: "1", DOTNET_SKIP_FIRST_TIME_EXPERIENCE: "1", PYTHONHASHSEED: "0", PYTHONIOENCODING: "utf-8" };

/** The file that declares `owner`: by name and by its declaration. */
function fileOf(root: string, files: readonly string[], owner: string): string {
  const name = lastPart(owner);
  // The functions of a Kotlin file Money.kt are in a class MoneyKt.
  const byName = files.filter((f) => basename(f).replace(/\..*$/, "") === name || `${basename(f, ".kt")}Kt` === name);
  if (byName.length === 1) return byName[0]!;
  const declares = new RegExp(`\\b(?:class|record|object|interface|enum|struct|module|namespace|mixin|trait)\\s+(?:[\\w.:\\\\]*[.:\\\\])?${name}\\b`);
  return (byName.length > 1 ? byName : files).find((f) => declares.test(readFileSync(join(root, f), "utf8"))) ?? byName[0] ?? files[0]!;
}

const caseOptions = (): RunCaseOptions => ({ toolchainVars: KIT_ENV_VARS, keyValues: currentKeyValues() });
const pinned = (env: CaseEnv): CaseEnv => ({ ...env, vars: { ...KIT_FIXED_VARS, ...env.vars } });
const runner = (c: ChildCommand): ChildCommand => ({ ...c, args: [...c.args, "run"] });

// ---------------------------------------------------------------------------
// The language as the original

/** The plain values that test calls pass, for parameters whose type says little or nothing. */
const shownCalls = (tests: readonly string[], f: KitFunction): Canonical[][] =>
  tests.flatMap((text) => literalCalls(text, f.name, f.params.map((p) => (p.loose ? undefined : (p.type ?? undefined))), f.params.map((p) => p.name), f.params.map((p) => p.optional === true)).calls);

/** A type with what the runner lists as "anything" marked as open. In a language with one kind of array, a bare one is a list or a map. */
function openType(kit: LanguageKit, type: CanonicalType): CanonicalType {
  const t = opened(type);
  if (t.t === "union") return { ...t, of: t.of.map((m) => openType(kit, m)).flatMap((m) => (m.t === "union" && m.open !== true ? m.of : [m])) };
  return kit.oneArray && t.t === "list" && t.of === OPEN ? { t: "union", of: [t, { t: "map", key: { t: "str" }, value: OPEN }] } : t;
}

/** Records whose keys are written as texts, `row["price"]`: what the runner would otherwise give names for keys. */
function withTextKeys(value: Canonical, type: CanonicalType | undefined): Canonical {
  const t = type?.t === "union" ? type.of.find((m) => m.t === value.t) : type;
  if (value.t === "list" && t?.t === "list") return { ...value, v: value.v.map((x, i) => withTextKeys(x, t.items?.[i] ?? t.of)) };
  if (value.t !== "map" || t?.t !== "map") return value;
  const entries = value.v.map(([k, x]): [Canonical, Canonical] => [k, withTextKeys(x, t.fields?.find((f) => k.t === "str" && f.name === k.v)?.type ?? t.value)]);
  return t.fields !== undefined && t.object === undefined ? { t: "map", v: entries } : { ...value, v: entries };
}

const orNull = (type: CanonicalType): CanonicalType => (type.t === "null" || (type.t === "union" && type.of.some((m) => m.t === "null")) ? type : { t: "union", of: [...(type.t === "union" ? type.of : [type]), { t: "null" }] });

/** Whether the function gives an answer for null in parameter `name`. */
function takesNull(kit: LanguageKit, code: string, name: string): boolean {
  const check = kit.nullCheck?.(name);
  if (check === undefined) return false;
  // A check that only throws asks nothing of a port whose types keep null out.
  const guards = new RegExp(`\\bif\\b[^{};]*?(?:${check.source})[^{};]*\\{?\\s*throw\\b|\\braise\\b[^\\n]*?(?:${check.source})|\\bif\\b[^\\n]*?(?:${check.source})[^\\n]*\\n\\s*raise\\b`, "g");
  return check.test(code.replace(guards, ""));
}

export function createKitSource(kit: LanguageKit): SourceAdapter {
  const project = new KitProject(kit);
  const shared = sharedBy(kit);
  const near = new NearReader();
  const find = async (root: string, unit: UnitRef): Promise<KitFunction> => {
    const { functions } = await project.prepare(root);
    const f = functions.find((x) => x.symbol === unit.symbol && x.file === unit.file) ?? functions.find((x) => x.symbol === unit.symbol || (x.file === unit.file && x.name === unit.symbol));
    if (f === undefined) throw new Error(`${unit.file}#${unit.symbol}: no such public ${kit.title} function`);
    if (f.error !== undefined) throw new Error(`${unit.file}#${unit.symbol}: ${f.error}`);
    return f;
  };
  /** Where a panic happened helps to repair a port; it is no part of what an original does. */
  const own = (o: ObservationView, signature: UnitSignature): ObservationView => {
    const s = shaped(o, signature, shared);
    return s.kind === "throw" && s.error.kind === "panic" ? { ...s, error: { ...s.error, message: s.error.message.replace(/ at \S+:\d+$/, "") } } : s;
  };
  const tests = (root: string): string[] => filesUnder(resolve(root), kit.file).flatMap((f) => {
    const inside = kit.test.test(f) ? (code: string) => code : kit.testsIn;
    const code = inside?.(readFileSync(join(resolve(root), f), "utf8")) ?? "";
    return code === "" ? [] : [code];
  });
  const harvest = (root: string, signature: UnitSignature): HarvestResult => {
    const name = lastPart(signature.unit.symbol);
    const cases: Case[] = [];
    let skipped = 0;
    for (const text of tests(root)) {
      const found = literalCalls(text, name, signature.params.map((p) => p.type), signature.params.map((p) => p.name));
      skipped += found.skipped;
      cases.push(...found.calls.map((args): Case => ({ origin: "real", args })));
    }
    return { cases, skipped };
  };
  const sent = (c: Case, signature: UnitSignature): Case => ({ ...c, args: c.args.map((a, i) => withTextKeys(a, signature.params[i]?.type)) });
  const runCases = async (root: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(ObservationView | undefined)[]> => {
    const { command } = await project.prepare(root, false);
    return (await runCasesInChild(runner(command), signature, cases.map((c) => sent(c, signature)), pinned(env), caseOptions())).map((o) => (o === undefined ? undefined : own(o, signature)));
  };
  return {
    ...(kit.listingRuns ? { listingRuns: true as const } : {}),
    async discoverUnits(root) {
      return (await project.prepare(root)).functions.filter((f) => !f.whole && f.calls === undefined).map((f) => ({ file: f.file, symbol: f.symbol }));
    },
    async leftOut(root) {
      return (await project.prepare(root)).functions.filter((f) => f.whole && !f.implied).map((f) => ({ file: f.file, symbol: f.symbol, reason: f.error ?? "not a function" }));
    },
    async readSignature(root, unit, evidence = [], run = false) {
      const f = await find(root, unit);
      const file = readFileSync(join(resolve(root), f.file), "utf8");
      const calls = f.params.some((p) => p.type === null || p.loose) ? [...evidence.map((c) => c.args), ...shownCalls(tests(root), f)] : [];
      const code = kit.nullCheck === undefined ? "" : (bodyOf(file, f.name) ?? "");
      const params = f.params.map(({ loose, optional, ...p }): ParamSignature => {
        const own = p.type === null ? OPEN : loose ? openType(kit, p.type) : p.type;
        const type = !isOpen(own) && takesNull(kit, code, p.name) ? orNull(own) : own;
        return { ...p, type: optional ? orLeftOut(type) : type };
      });
      const signature: UnitSignature = { unit: { file: f.file, symbol: f.symbol }, params, returns: f.returns === null ? OPEN : f.returns };
      // A language whose files are loaded to list its functions has been approved to run by now.
      if (!needsLearning(signature) || !(run || kit.listingRuns)) return signature;
      return learned(signature, { text: near.text(resolve(root), f.file, file, f.symbol), name: f.name, calls, run: (s, cases, env) => runCases(root, s, cases, env) });
    },
    harvestRealInputs: async (root, signature) => harvest(root, signature),
    async harvestDictionary(root, signature): Promise<InputDictionary> {
      const own = readFileSync(join(resolve(root), signature.unit.file), "utf8");
      const { cases } = harvest(root, signature);
      const params = signature.params.map((_, i) => {
        const seen = new Set<string>();
        for (const c of cases) if (c.args[i] !== undefined) stringsIn(c.args[i], seen);
        return [...seen];
      });
      const strings = [...new Set([...tests(root).flatMap(stringLiterals), ...stringLiterals(own)])].filter((s) => s.length <= 200).slice(0, 200);
      return { params, strings, edges: caseLetters(own), numbers: numberLiterals(own), near: near.read(resolve(root), signature.unit.file, own, signature.unit.symbol) };
    },
    async runCase(root, signature, cs, env): Promise<ObservationView> {
      const { command } = await project.prepare(root, false);
      return own(await runCaseInChild(runner(command), signature, sent(cs, signature), pinned(env), caseOptions()), signature);
    },
    runCases,
  };
}

// ---------------------------------------------------------------------------
// The language as the port

/** Kinds of value a language has no type of its own for. */
export interface Shared {
  /** Lists, maps and sets are one type. */
  oneArray?: true;
  /** What is written as text. */
  text?: readonly ("bytes" | "decimal")[];
}

const sharedBy = (kit: LanguageKit): Shared => ({ ...(kit.oneArray ? { oneArray: true } : {}), text: (["bytes", "decimal"] as const).filter((t) => kit.types[t] === kit.types.str) });

/**
 * A port's value in the shape the original declares, where both mean the same:
 * a language with one kind of array (`oneArray`) has no separate map or set, and
 * one without `undefined` answers null for it. A language that has both types
 * and returns the other one gave a wrong answer.
 */
export function inShapeOf(value: Canonical, type: CanonicalType, shared: Shared = {}): Canonical {
  const { oneArray = false, text = [] } = shared;
  const to = (v: Canonical, t: CanonicalType): Canonical => inShapeOf(v, t, shared);
  switch (type.t) {
    case "str": {
      if (value.t !== "str" || value.name === undefined) return value;
      // The name of an enum member follows the naming style of its language: Ascending is "ascending".
      return { t: "str", v: type.values?.find((v) => plainName(v) === plainName(value.v)) ?? value.v };
    }
    case "union": {
      const maps = value.t === "map" ? type.of.filter((m) => m.t === "map") : [];
      const fits = maps.find((m) => variantOf(value, m) !== undefined) ?? type.of.find((m) => m.t === value.t);
      if (fits !== undefined) return to(value, fits);
      const number = value.t === "int" ? type.of.find((m) => m.t === "float") : undefined;
      if (number !== undefined) return to(value, number);
      if (value.t === "null" && type.of.some((m) => m.t === "undefined")) return { t: "undefined" };
      const map = type.of.find((m) => m.t === "map");
      return map === undefined || type.of.some((m) => m.t === "list") ? value : to(value, map);
    }
    case "undefined":
      return value.t === "null" ? { t: "undefined" } : value;
    case "float":
      // A count returned as an integer type is the same number, when a double holds it exactly.
      if (value.t === "int" && BigInt(Number(value.v)) === BigInt(value.v)) return float(Number(value.v));
      return value.t === "decimal" ? float(Number(value.v)) : value;
    case "decimal":
      return value.t === "str" && text.includes("decimal") && /^-?\d+(\.\d+)?$/.test(value.v) ? { t: "decimal", v: value.v } : value;
    case "bytes":
      return value.t === "str" && text.includes("bytes") ? { t: "bytes", v: Buffer.from(value.v, "utf8").toString("base64") } : value;
    case "map": {
      if (value.t === "list" && oneArray) return to({ t: "map", v: value.v.map((x, i): [Canonical, Canonical] => [{ t: "int", v: String(i) }, x]) }, type);
      if (value.t !== "map") return value;
      if (value.v[0]?.[0].t === "str" && value.v[0][0].v === "" && value.object) return to({ ...value, v: [...(variantOf(value, type) ?? []), ...value.v.slice(1)] }, type);
      const field = new Map(type.fields?.map((f) => [f.name, f]));
      // A property of a declared type follows the naming style of its language: unit_price is unitPrice.
      const styled = value.object ? new Map(type.fields?.map((f) => [plainName(f.name), f.name])) : new Map<string, string>();
      const entries = value.v.flatMap(([own, v]): [Canonical, Canonical][] => {
        // PHP turns the text key "1" into the number 1.
        const text = own.t === "int" && type.key.t === "str" ? { t: "str" as const, v: own.v } : own;
        const k = text.t === "str" && !field.has(text.v) && styled.has(plainName(text.v)) ? { t: "str" as const, v: styled.get(plainName(text.v))! } : text;
        const f = k.t === "str" ? field.get(k.v) : undefined;
        // A record has a place for every property: null there is a property that was left out.
        if (f?.optional && v.t === "null" && !(f.type.t === "union" && f.type.of.some((m) => m.t === "null"))) return [];
        return [[to(k, type.key), to(v, f?.type ?? type.value)]];
      });
      return entriesOf(entries, value);
    }
    case "list":
      if (value.t === "map" && value.v.length === 0 && oneArray) return { t: "list", v: [] };
      // A tuple written as a small record, such as a NamedTuple.
      if (value.t === "map" && value.object && type.items?.length === value.v.length) return to({ t: "list", v: value.v.map(([, x]) => x) }, type);
      if (value.t === "bytes") return { t: "list", v: [...Buffer.from(value.v, "base64")].map((b) => to({ t: "int", v: String(b) }, type.of)) };
      return value.t === "list" ? { ...value, v: value.v.map((x, i) => to(x, type.items?.[i] ?? type.of)) } : value;
    case "set":
      // PHP has no set: a list without repeats is one.
      if (oneArray && value.t === "list" && new Set(value.v.map((x) => JSON.stringify(x))).size === value.v.length) return to({ t: "set", v: value.v }, type);
      return value.t === "set" ? { t: "set", v: value.v.map((x) => to(x, type.of)) } : value;
    default:
      return value;
  }
}

/**
 * The property of the original that says which variant an object is, for an
 * object of an enum: its runner puts the variant under a property without a name.
 */
function variantOf(value: Canonical, type: CanonicalType): [Canonical, Canonical][] | undefined {
  const first = value.t === "map" ? value.v[0] : undefined;
  if (type.t !== "map" || first?.[0].t !== "str" || first[0].v !== "" || first[1].t !== "str") return undefined;
  const name = plainName(first[1].v);
  for (const f of type.fields ?? []) {
    const v = f.type.t === "str" ? f.type.values?.find((x) => plainName(x) === name) : undefined;
    if (v !== undefined) return [[{ t: "str", v: f.name }, { t: "str", v }]];
  }
  return undefined;
}

/** What an object of the port shows, without what the original's object does not. */
function shownOnly(value: Canonical, type: CanonicalType): Canonical {
  const fields = type.t === "list" && type.of.t === "map" ? type.of.fields : undefined;
  if (value.t !== "list" || fields === undefined) return value;
  return { ...value, v: value.v.map((x) => (x.t === "map" ? { ...x, v: x.v.filter(([k]) => k.t === "str" && fields.some((f) => f.name === k.v)) } : x)) };
}

/**
 * Another object of the class, which a method gives back. Its signature says nothing about such an object, so the
 * original's stands as JavaScript writes it: with all its fields, and 3.0 as 3.
 */
function anotherObject(value: Canonical, shows: CanonicalType | undefined): Canonical {
  const fields = shows?.t === "list" && shows.of.t === "map" ? shows.of.fields : undefined;
  const styled = new Map(fields?.map((f) => [plainName(f.name), f.name]));
  const numbers = (v: Canonical): Canonical => {
    if (v.t === "float") return Number.isSafeInteger(Number(v.v)) && !Object.is(Number(v.v), -0) ? { t: "int", v: String(Number(v.v)) } : v;
    if (v.t === "list" || v.t === "set") return { ...v, v: v.v.map(numbers) };
    return v.t === "map" ? { ...v, v: v.v.map(([k, x]): [Canonical, Canonical] => [k, numbers(x)]) } : v;
  };
  const all = numbers(value);
  return all.t === "map" ? { ...all, v: all.v.map(([k, x]): [Canonical, Canonical] => [k.t === "str" ? str(styled.get(plainName(k.v)) ?? k.v) : k, x]) } : all;
}

/** A port's Observation in the shape of the original's signature. */
export function shaped(o: ObservationView, signature: UnitSignature, shared: Shared = {}): ObservationView {
  if (o.kind === "missing") return o;
  const mutated: MutatedArg[] = o.mutated.map((m) => {
    const p = signature.params[m.position];
    if (p === undefined) return m;
    const value = inShapeOf(m.value, p.after ?? p.type, shared);
    return { ...m, value: p.after === undefined ? value : shownOnly(value, p.after) };
  });
  if (o.kind !== "return") return { ...o, mutated };
  const another = signature.calls !== undefined && signature.returns.t === "null" && o.value.t === "map" && o.value.object === true;
  return { ...o, value: another ? anotherObject(o.value, signature.params[signature.calls!]?.after) : inShapeOf(o.value, signature.returns, shared), mutated };
}

/** An argument that the call leaves out is still not there after it, whatever default stood in for it. */
export const notGiven = (o: ObservationView, cs: Case): ObservationView =>
  o.kind === "missing" ? o : { ...o, mutated: o.mutated.map((m) => (cs.args[m.position]?.t === "undefined" ? { ...m, value: undef } : m)) };

/** An argument with its records marked, so a runner can tell a record from a dictionary. */
export function marked(value: Canonical, type: CanonicalType): Canonical {
  const t = type.t === "union" ? type.of.find((m) => m.t === value.t) : type;
  if (value.t === "list" && t?.t === "list") return { ...value, v: value.v.map((x, i) => marked(x, t.items?.[i] ?? t.of)) };
  if (value.t !== "map" || t?.t !== "map") return value;
  const entries = value.v.map(([k, x]): [Canonical, Canonical] => [k, marked(x, t.fields?.find((f) => k.t === "str" && f.name === k.v)?.type ?? t.value)]);
  return t.fields === undefined ? { t: "map", v: entries } : { t: "map", v: entries, object: true };
}

export function createKitTarget(kit: LanguageKit): TargetAdapter {
  const project = new KitProject(kit);
  const shared = sharedBy(kit);
  const ready = new Set<string>();
  /** A value as the port's parameter takes it, where both are the same number: an exact int for a float, a whole float for an integer. */
  const inPortType = (value: Canonical, type: CanonicalType | null): Canonical => {
    if (type === null) return value;
    const members = type.t === "union" ? type.of : [type];
    if (value.t === "int") {
      const n = Number(value.v);
      return !members.some((m) => m.t === "int") && members.some((m) => m.t === "float") && Number.isFinite(n) && BigInt(n) === BigInt(value.v) ? float(n) : value;
    }
    if (value.t !== "float" || value.v === "-0") return value;
    const n = Number(value.v);
    if (!Number.isFinite(n) || !Number.isInteger(n)) return value;
    const whole = BigInt(n);
    const fits = members.some((m) => m.t === "int" && (m.range === undefined || (whole >= BigInt(m.range.min) && whole <= BigInt(m.range.max))));
    return fits ? { t: "int", v: whole.toString() } : value;
  };
  /** A port parameter that takes a missing value: a port's Option<T> or a nullable type. Its own default is then compared, so undefined stays. */
  const admitsMissing = (type: CanonicalType | null): boolean =>
    type !== null && (type.t === "undefined" || type.t === "null" || (type.t === "union" && type.of.some((m) => admitsMissing(m))));
  const sent = (signature: UnitSignature, c: Case, fit: Fit | undefined, portParams: readonly KitFunction["params"][number][]): Case => {
    const args = c.args.map((a, i) => {
      const p = signature.params[i];
      // Where the port takes an argument of the original: a plain parameter, a field of a struct, or nowhere.
      const place = fit?.taken(i);
      const own = fit === undefined || typeof place === "number";
      const type = fit === undefined ? (portParams[i]?.type ?? null) : typeof place === "number" ? (portParams[place]?.type ?? null) : null;
      // A missing value becomes the original's default unless the port has its own: Option<T>, a nullable type or a field of a struct with Default.
      const given = a.t === "undefined" && p?.default !== undefined && own && !admitsMissing(type) ? p.default : a;
      if (p === undefined) return given;
      return marked(fit === undefined ? inPortType(given, portParams[i]?.type ?? null) : given, p.type);
    });
    return { ...c, args: fit?.args(args) ?? args };
  };
  const portOf = async (portDir: string, signature: UnitSignature): Promise<{ command: ChildCommand; signature: UnitSignature; fit?: Fit; params: KitFunction["params"] } | string> => {
    if (!ready.has(resolve(portDir))) return `the ${kit.title} port in ${portDir} is not built`;
    const { command, functions } = await project.prepare(portDir, false);
    const found = counterpart(functions, signature, kit.title);
    if (!("f" in found)) return "missing" in found ? found.missing : found.cannotCall;
    return { command: runner(command), signature: { ...(found.fit?.signature ?? signature), unit: { file: found.f.file, symbol: found.f.symbol } }, ...(found.fit === undefined ? {} : { fit: found.fit }), params: found.f.params };
  };
  return {
    portFiles: (portDir) => filesUnder(resolve(portDir), kit.file).filter((f) => !kit.test.test(f)),
    async build(portDir, signature): Promise<BuildResult> {
      ready.delete(resolve(portDir));
      let found: Counterpart | undefined;
      try {
        const { functions } = await project.prepare(portDir);
        found = signature === undefined ? undefined : counterpart(functions, signature, kit.title);
      } catch (e) {
        if (e instanceof KitBuildError) return { exitCode: e.exitCode || 1, output: e.output };
        return { exitCode: 1, output: (e as Error).message };
      }
      if (found !== undefined && "missing" in found) return { exitCode: 1, output: found.missing, lacksOnly: true };
      ready.add(resolve(portDir));
      return { exitCode: 0, output: "", ...(found !== undefined && "cannotCall" in found ? { cannotCall: found.cannotCall } : {}) };
    },
    async runCase(portDir, signature, cs, env): Promise<ObservationView> {
      const p = await portOf(portDir, signature);
      if (typeof p === "string") return { kind: "missing", reason: p };
      const o = await runCaseInChild(p.command, p.signature, sent(signature, cs, p.fit, p.params), pinned(env), caseOptions());
      return shaped(p.fit?.back(o, cs.args) ?? o, signature, shared);
    },
    async runCases(portDir, signature, cases, env) {
      const p = await portOf(portDir, signature);
      if (typeof p === "string") return cases.map((): ObservationView => ({ kind: "missing", reason: p }));
      return (await runCasesInChild(p.command, p.signature, cases.map((c) => sent(signature, c, p.fit, p.params)), pinned(env), caseOptions())).map((o, i) => (o === undefined ? undefined : shaped(p.fit?.back(o, cases[i]!.args) ?? o, signature, shared)));
    },
  };
}

// ---------------------------------------------------------------------------
// How a port has to look

/** Type names every language or its library already has. */
const TAKEN = new Set(["Array", "Boolean", "Date", "Error", "Function", "List", "Map", "Number", "Object", "Option", "Record", "Result", "Set", "String", "Type", "Vec"]);

/** The types of a port that need a declaration of their own, each under a name that says where it was seen first. */
/** `lines` is a list, and what it holds is a line. */
export function singular(name: string): string {
  const other = { people: "person", children: "child" }[name.toLowerCase()];
  if (other !== undefined) return other;
  if (/(?:ss|us|is|news|series|data)$/i.test(name)) return name;
  if (/\w{2}ies$/i.test(name)) return name.replace(/ies$/i, "y");
  return /(?:ss|x|z|ch|sh)es$/i.test(name) ? name.slice(0, -2) : name.replace(/(?<=\w\w)s$/i, "");
}

export class NamedTypes {
  private readonly names = new Map<string, string>();
  private declared: string[] = [];
  private owner = "";
  /** The types whose parts are being written now. */
  protected readonly open = new Set<string>();

  /** The types that follow belong to this function. */
  begin(owner: string): void {
    this.owner = inCase(owner, "pascal");
  }

  /** The types declared since the last call. */
  take(): string[] {
    return this.declared.splice(0);
  }

  /** `members` are names of the type's own parts, which it must not share in some languages. */
  protected named(hint: string, t: CanonicalType, body: (name: string) => string, members: readonly string[] = []): string {
    // A type that contains itself has one name on every level.
    const self = t.t === "map" || t.t === "union" ? t.self : undefined;
    const key = self === undefined ? JSON.stringify(t) : `self ${self}`;
    const known = this.names.get(key);
    if (known !== undefined) return known;
    const word = inCase(self ?? hint, "pascal");
    const used = new Set([...TAKEN, ...this.names.values(), ...members]);
    let name = used.has(word) || !/^[A-Z]/.test(word) ? `${this.owner}${word}` : word;
    for (let n = 2; used.has(name); n++) name = `${this.owner}${word}${n}`;
    this.names.set(key, name);
    this.open.add(name);
    this.declared.push(body(name));
    this.open.delete(name);
    return name;
  }
}

/** The types of a port as `kit` spells them. */
class KitTypes extends NamedTypes {
  constructor(private readonly kit: LanguageKit) {
    super();
  }

  /** `inside` is set for a member of another type and for a value that may be missing. */
  type(t: CanonicalType, hint: string, inside = false): string {
    const { kit } = this;
    if (t.t === "undefined") return kit.types.null;
    if (t.t === "union") {
      const rest = t.of.filter((m) => m.t !== "null" && m.t !== "undefined");
      const missing = rest.length < t.of.length;
      if (rest.length === 0) return kit.types.null;
      if (rest.length > 1 && kit.anyOf === undefined) return kit.any;
      const type = rest.length === 1 ? this.type(rest[0]!, hint, inside || missing) : kit.anyOf!([...new Set(rest.map((m) => this.type(m, hint, true)))]);
      return missing ? kit.optional.replace("T", () => type) : type;
    }
    const words = kit.words.split(" ");
    if (t.t === "map" && t.fields?.every((f) => /^[A-Za-z]\w*$/.test(f.name) && !words.includes(f.name))) {
      const fields = (): PortField[] =>
        t.fields!.map((f) => ({
          name: f.name,
          type: this.type(f.optional && f.type.t !== "union" ? { t: "union", of: [f.type, { t: "undefined" }] } : f.type, f.name),
          given: this.type(f.type, f.name, true),
          optional: f.optional === true,
        }));
      if (kit.shape !== undefined) return kit.shape(fields());
      if (kit.record !== undefined) return this.named(hint, t, (name) => kit.record!(name, fields()), t.fields.map((f) => inCase(f.name, "pascal")));
    }
    const name = kit.spelled?.[t.t] ?? kit.types[t.t];
    const one = singular(hint);
    if (t.t === "list" || t.t === "set") return name.replace("T", () => this.type(t.of, one, true));
    if (t.t === "map") return name.replace("K", () => this.type(t.key, one, true)).replace(/V(?=\W*$)/, () => this.type(t.value, one, true));
    return (inside ? kit.boxed?.[t.t] : undefined) ?? name;
  }
}

export function inCase(name: string, style: LanguageKit["naming"]): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/).filter((w) => w !== "");
  if (words.length === 0) return name;
  if (style === "snake") return words.map((w) => w.toLowerCase()).join("_");
  const title = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
  return style === "pascal" ? title : title.charAt(0).toLowerCase() + title.slice(1);
}

/** `name`, or `name_` when it is a word of the language. */
export const notWord = (name: string, words: string): string => (words.split(" ").includes(name) ? `${name}_` : name);

/** Names a port can give these parameters: no word of its language, and none twice. */
export function portNames(params: readonly ParamSignature[], words: string, spelled: (name: string) => string): string[] {
  const used = new Set<string>();
  return params.map((p, i) => {
    const own = spelled(p.name);
    let name = /^[A-Za-z]\w*$/.test(own) ? notWord(own, words) : `arg${i + 1}`;
    while (used.has(name)) name += "_";
    used.add(name);
    return name;
  });
}

export function kitStyle(kit: LanguageKit): PortStyle {
  return {
    signatures: () => {
      const types = new KitTypes(kit);
      return (sig) => {
        const symbol = nameInPort(sig.unit);
        types.begin(symbol);
        const names = portNames(sig.params, kit.paramWords ?? kit.words, (name) => inCase(name, kit.naming === "snake" ? "snake" : "camel"));
        const params = sig.params.map((p, i) => ({ name: names[i]!, type: types.type(p.type, p.name), optional: sig.params.slice(i).every((q) => mayBeLeftOut(q.type)) }));
        const declared = kit.declare(notWord(inCase(symbol, kit.naming), kit.words), params, types.type(sig.returns, `${symbol}Result`));
        return [...types.take(), declared].join("\n");
      };
    },
    rules: kit.rules,
  };
}

/** Folder of a runner program inside the package. */
export const harnessDir = (id: string): string => join(PROJECT_ROOT, "harness", id);
