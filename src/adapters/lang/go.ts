// Go Target_Adapter (task 12.3; Requirements 2.1, 5.9; design "Adapter registry",
// "Runner harness protocol and pinned-environment injection").
//
// Port layout: `portDir` is a Go module (a go.mod at its root). The ported Units
// are exported functions of its root package or of a package in any folder below.
//
// build(portDir) scans these packages without running Go (package name,
// exported non-generic functions, top-level variables), renders
// harness/go/runner/main.go.tmpl in a fresh temp directory and runs `go build`
// once in a go.work workspace made of the port module and harness/go. The runner
// is a package of the port that exists only for this build (`-overlay`), so it
// reaches `internal` packages too. The port directory is never written. Template fields:
//   - UnitImport: the port's packages, the root one under the alias `tpport`.
//   - Units: every exported non-generic function, keyed by its Go name, below the
//     root by its folder and name (`internal/money.Round`).
//   - ErrorSentinels: each Error_Map target kind ("panic " prefix removed) that
//     the port declares as a top-level variable.
//   - PinHook: assigns `pinned.Now`, `pinned.Rand` and `pinned.Locale` to the
//     port's top-level variables of the same names, when declared (the seams of
//     harness/go/twinport/pin.go).
// A failed build returns the exit code and the last 50 lines of the output
// (Requirement 5.9). The build runs with GOPROXY=off (no network: modules the port
// needs must already be in the module cache), GOTOOLCHAIN=local, CGO_ENABLED=0
// and no provider key variables.
//
// runCase maps the recorded Unit symbol to a Go function (exact name, then the
// name with its first letter upper-cased, then a unique case- and
// underscore-insensitive match, so `isValid` and `is_valid` both reach `IsValid`)
// and runs one Case through the built binary with runCaseInChild.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, resolve } from "node:path";
import { removeTemp } from "../../temp.js";
import { PROJECT_ROOT, currentKeyValues, goBin } from "../../config.js";
import { type ChildCommand, type RunCaseOptions, childEnv, runCaseInChild, runCasesInChild, runChild } from "../../engine/child-runner.js";
import type { Case, ObservationView, UnitRef, UnitSignature } from "../../engine/types.js";
import type { BuildResult, CaseEnv, ErrorMapRow, TargetAdapter, ToolchainReq } from "../types.js";
import { type Shared, matchFunction, shaped } from "./kit.js";

/** Go writes a decimal as text. */
const SHARED: Shared = { text: ["decimal"] };
/** Lines of build output kept on a failed build (Requirement 5.9). */
export const BUILD_LOG_LINES = 50;
/** Wall-clock limit of one `go build`. */
export const GO_BUILD_TIMEOUT_MS = 300_000;
/** Go version the harness module declares; the workspace never asks for less. */
const MIN_GO_VERSION = "1.23";
/** Package alias of the port inside the rendered runner. */
const PORT_ALIAS = "tpport";
/** Folder of the rendered runner inside the module it calls; it exists only for the build. */
const RUNNER_DIR = "rewa_runner";
/** Module path of harness/go. */
const HARNESS_MODULE = "twinport/harness";

/** Parent variables a Case's child may see: Go binaries on Windows need SYSTEMROOT. */
export const GO_CASE_ENV_VARS = ["SYSTEMROOT"];

/** Soft memory limit of a Go runner of one Case: a runaway function stops growing instead of taking the machine with it. */
export function goMemoryLimit(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const set = (env.REWA_GO_MEMORY_LIMIT ?? "").trim();
  return /^\d+(?:\.\d+)?(?:B|KiB|MiB|GiB|TiB)?$/.test(set) ? set : "2GiB";
}

/** The environment of a Go Case run, with the soft memory limit set. */
const limited = (env: CaseEnv): CaseEnv => ({ ...env, vars: { ...env.vars, GOMEMLIMIT: goMemoryLimit() } });

/** Parent variables `go build` may see. Provider key variables never pass (childEnv drops them). */
const GO_BUILD_ENV_VARS = [
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "COMSPEC",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "XDG_CACHE_HOME",
  "GOROOT",
  "GOPATH",
  "GOCACHE",
  "GOMODCACHE",
  "GOENV",
];

/** Pinned fields handed to same-named top-level variables of the port. */
const PIN_SEAMS = ["Now", "Rand", "Locale"] as const;

export const GO_INSTALL_HINT =
  "Install Go 1.23 or newer from https://go.dev/dl/ and set GO_BIN to the go executable " +
  "(lookup order: GO_BIN, ~/.local/go/bin, Windows Program Files/Go/bin, PATH).";

/** The Go toolchain the target adapter needs, queried with `go version` (Requirements 2.3, 2.4). */
export function goToolchain(bin: string = goBin()): ToolchainReq {
  return { adapter: "target", name: "go", versionQuery: { command: bin, args: ["version"] }, installHint: GO_INSTALL_HINT, envVars: [...GO_CASE_ENV_VARS] };
}

// ---------------------------------------------------------------------------
// Scanning Go source without running Go

/** Replaces comments, string, raw string and rune literals with spaces; newlines stay. */
export function stripGoLiterals(src: string): string {
  const out: string[] = [];
  const blank = (s: string): string => s.replace(/[^\n]/g, " ");
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i]!;
    const next = src[i + 1];
    if (c === "/" && next === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      out.push(blank(src.slice(i, stop)));
      i = stop;
    } else if (c === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      out.push(blank(src.slice(i, stop)));
      i = stop;
    } else if (c === "`") {
      const end = src.indexOf("`", i + 1);
      const stop = end === -1 ? n : end + 1;
      out.push(blank(src.slice(i, stop)));
      i = stop;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      const stop = Math.min(j + 1, n);
      out.push(blank(src.slice(i, stop)));
      i = stop;
    } else {
      out.push(c);
      i += 1;
    }
  }
  return out.join("");
}

const IDENT_START = /[\p{L}_]/u;
const IDENT_PART = /[\p{L}\p{N}_]/u;
const SPACE = /[ \t\r\n]/;

export interface GoFileScan {
  packageName: string | undefined;
  /** Exported, non-generic, receiver-less functions. */
  functions: string[];
  /** Top-level variable names, exported or not. */
  vars: string[];
  /** Top-level constant names. */
  consts: string[];
}

/** Reads the package clause, top-level functions and top-level variables of one Go file. */
export function scanGoFile(src: string): GoFileScan {
  const s = stripGoLiterals(src);
  const n = s.length;
  const pkg = /^\s*package\s+([\p{L}_][\p{L}\p{N}_]*)/u.exec(s);
  const functions: string[] = [];
  const vars: string[] = [];
  const consts: string[] = [];

  const skipSpace = (i: number): number => {
    while (i < n && SPACE.test(s[i]!)) i += 1;
    return i;
  };
  const readIdent = (i: number): [string, number] => {
    let j = i;
    while (j < n && IDENT_PART.test(s[j]!)) j += 1;
    return [s.slice(i, j), j];
  };
  const readIdentList = (i: number): [string[], number] => {
    const names: string[] = [];
    for (;;) {
      i = skipSpace(i);
      if (i >= n || !IDENT_START.test(s[i]!)) break;
      const [name, j] = readIdent(i);
      names.push(name);
      i = skipSpace(j);
      if (s[i] !== ",") break;
      i += 1;
    }
    return [names, i];
  };
  const readVarBlock = (i: number, into: string[]): void => {
    // i is just past "(".
    let depth = 0;
    let atStart = true;
    while (i < n) {
      const c = s[i]!;
      if (depth === 0 && c === ")") return;
      if (c === "(" || c === "[" || c === "{") {
        depth += 1;
        atStart = false;
      } else if (c === ")" || c === "]" || c === "}") {
        depth -= 1;
      } else if (depth === 0 && (c === "\n" || c === ";")) {
        atStart = true;
      } else if (depth === 0 && atStart && IDENT_START.test(c)) {
        const [names, j] = readIdentList(i);
        into.push(...names);
        atStart = false;
        i = j;
        continue;
      } else if (!SPACE.test(c)) {
        atStart = false;
      }
      i += 1;
    }
  };

  let depth = 0;
  let i = 0;
  while (i < n) {
    const c = s[i]!;
    if (c === "(" || c === "[" || c === "{") {
      depth += 1;
      i += 1;
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      depth -= 1;
      i += 1;
      continue;
    }
    if (!IDENT_START.test(c) || (i > 0 && IDENT_PART.test(s[i - 1]!))) {
      i += 1;
      continue;
    }
    const [word, end] = readIdent(i);
    i = end;
    if (depth !== 0) continue;
    if (word === "func") {
      let j = skipSpace(i);
      if (s[j] === "(" || !IDENT_START.test(s[j] ?? "")) continue; // method or function literal
      const [name, k] = readIdent(j);
      j = skipSpace(k);
      if (s[j] === "(" && /^\p{Lu}/u.test(name)) functions.push(name); // "[" means generic: not callable uninstantiated
    } else if (word === "var" || word === "const") {
      const into = word === "var" ? vars : consts;
      const j = skipSpace(i);
      if (s[j] === "(") readVarBlock(j + 1, into);
      else into.push(...readIdentList(j)[0]);
    }
  }
  return { packageName: pkg?.[1], functions, vars, consts };
}

interface GoPackage {
  /** Folder below the module, "" for its root. */
  dir: string;
  name: string;
  /** Exported function -> file, relative to the port directory. */
  functions: Map<string, string>;
  vars: Set<string>;
  consts: Set<string>;
}

export interface GoPortScan {
  modulePath: string;
  /** `go` directive of the port's go.mod, when present. */
  goVersion: string | undefined;
  /** Name of the first package. */
  packageName: string;
  /** The packages that other code can import, the root one first. */
  packages: GoPackage[];
  /** Go function name -> file (relative to the port directory) declaring it. Below the root the name starts with the folder: `cart.Total`. */
  functions: Map<string, string>;
  /** Top-level variables of all packages. */
  vars: Set<string>;
}

export class GoPortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GoPortError";
  }
}

function stripLineComments(text: string): string {
  return text.replace(/\/\/[^\n]*/g, "");
}

const GOOS = { win32: "windows", darwin: "darwin" }[process.platform as string] ?? process.platform;
const GOARCH = { x64: "amd64", ia32: "386" }[process.arch as string] ?? process.arch;
const SYSTEMS = new Set("aix android darwin dragonfly freebsd illumos ios js linux netbsd openbsd plan9 solaris wasip1 windows".split(" "));
const MACHINES = new Set("386 amd64 arm arm64 loong64 mips mips64 mips64le mipsle ppc64 ppc64le riscv64 s390x wasm".split(" "));

/** Whether Go compiles this file on this computer: its name and its `//go:build` line may say no. */
export function buildsHere(file: string, text: string): boolean {
  const ends = file.replace(/\.go$/, "").split("_").slice(1);
  if (MACHINES.has(ends.at(-1) ?? "")) if (ends.pop() !== GOARCH) return false;
  if (SYSTEMS.has(ends.at(-1) ?? "") && ends.at(-1) !== GOOS) return false;
  const line = /^\/\/go:build\s+(.+)$/m.exec(text.slice(0, Math.max(0, text.search(/^package\s/m))))?.[1];
  if (line === undefined) return true;
  const tokens = line.match(/&&|\|\||[!()]|[\w.]+/g) ?? [];
  const holds = (tag: string): boolean => tag === GOOS || tag === GOARCH || tag === "gc" || /^go1\./.test(tag) || (tag === "unix" && GOOS !== "windows");
  const either = (): boolean => {
    let v = both();
    while (tokens[0] === "||") tokens.shift(), (v = both() || v);
    return v;
  };
  const both = (): boolean => {
    let v = one();
    while (tokens[0] === "&&") tokens.shift(), (v = one() && v);
    return v;
  };
  const one = (): boolean => {
    const t = tokens.shift() ?? "";
    if (t === "!") return !one();
    if (t !== "(") return holds(t);
    const v = either();
    tokens.shift();
    return v;
  };
  return either();
}

/** Reads the port module's go.mod and its packages. Throws GoPortError on a layout the adapter cannot run. */
export function scanGoPort(portDir: string): GoPortScan {
  const goModPath = join(portDir, "go.mod");
  if (!existsSync(goModPath)) throw new GoPortError(`${goModPath} not found: the port must be a Go module`);
  const goMod = stripLineComments(readFileSync(goModPath, "utf8"));
  const mod = /^\s*module\s+"?([^\s"]+)"?/m.exec(goMod);
  if (mod === null) throw new GoPortError(`${goModPath} has no module directive`);
  const modulePath = mod[1]!;
  if (modulePath === HARNESS_MODULE) {
    throw new GoPortError(`port module path "${modulePath}" is reserved by the REWA harness`);
  }
  const goVersion = /^\s*go\s+(\d+\.\d+(?:\.\d+)?)/m.exec(goMod)?.[1];

  const packages: GoPackage[] = [];
  let main = false;
  const visit = (dir: string): void => {
    const entries = readdirSync(join(portDir, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    const pkg: GoPackage = { dir, name: "", functions: new Map(), vars: new Set(), consts: new Set() };
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(".go") || e.name.endsWith("_test.go")) continue;
      const file = posix.join(dir, e.name);
      const text = readFileSync(join(portDir, file), "utf8");
      if (!buildsHere(e.name, text)) continue;
      const scan = scanGoFile(text);
      if (scan.packageName === undefined) throw new GoPortError(`${file} has no package clause`);
      if (pkg.name !== "" && scan.packageName !== pkg.name) throw new GoPortError(`${file} is package ${scan.packageName}, other files are package ${pkg.name}`);
      pkg.name = scan.packageName;
      for (const f of scan.functions) if (!pkg.functions.has(f)) pkg.functions.set(f, file);
      for (const v of scan.vars) pkg.vars.add(v);
      for (const c of scan.consts) pkg.consts.add(c);
    }
    main ||= pkg.name === "main";
    if (pkg.name !== "" && pkg.name !== "main") packages.push(pkg);
    for (const e of entries) {
      const below = posix.join(dir, e.name);
      if (e.isDirectory() && !/^[._]|^(?:vendor|testdata|node_modules)$/.test(e.name) && !existsSync(join(portDir, below, "go.mod"))) visit(below);
    }
  };
  visit("");
  const [first] = packages;
  if (first === undefined) throw new GoPortError(main ? `every package in ${portDir} is "main"; REWA needs one that can be imported` : `${portDir} has no Go source file`);
  const functions = new Map(packages.flatMap((p) => [...p.functions].map(([name, file]) => [p.dir === "" ? name : `${p.dir}.${name}`, file] as const)));
  if (functions.size === 0) throw new GoPortError(`package ${first.name} in ${portDir} has no exported non-generic function`);
  return { modulePath, goVersion, packageName: first.name, packages, functions, vars: new Set(packages.flatMap((p) => [...p.vars])) };
}

// ---------------------------------------------------------------------------
// Rendering

/** Substitutes every `{{.Field}}` of the runner template. Throws on a field not given. */
export function renderRunnerTemplate(template: string, fields: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{\.(\w+)\}\}/g, (_, name: string) => {
    const value = fields[name];
    if (value === undefined) throw new Error(`runner template field ${name} not given`);
    return value;
  });
}

/** Template fields for a scanned port and the pair's Error_Map. */
export function runnerFields(scan: GoPortScan, errorMap: readonly ErrorMapRow[]): Record<string, string> {
  const names = [...new Set(errorMap.flatMap((row) => [row.target, ...(row.accepts ?? [])]).map((target) => target.replace(/^panic\s+/, "")))].filter((name) => /^\p{Lu}[\p{L}\p{N}_]*$/u.test(name));
  const [imports, units, sentinels, pins]: string[][] = [[], [], [], []];
  scan.packages.forEach((p, i) => {
    const alias = i === 0 ? PORT_ALIAS : `${PORT_ALIAS}${i}`;
    const errors = names.filter((name) => p.vars.has(name));
    const seams = PIN_SEAMS.filter((seam) => p.vars.has(seam));
    // Go refuses an import that nothing uses.
    if (p.functions.size + errors.length + seams.length === 0) return;
    imports!.push(`${alias} ${JSON.stringify(posix.join(scan.modulePath, p.dir))}`);
    for (const name of p.functions.keys()) units!.push(`${JSON.stringify(p.dir === "" ? name : `${p.dir}.${name}`)}: ${alias}.${name},`);
    for (const name of errors) sentinels!.push(`{${JSON.stringify(name)}, ${alias}.${name}},`);
    for (const seam of seams) pins!.push(`${alias}.${seam} = pinned.${seam}`);
  });
  const lines = (of: string[] | undefined): string => (of ?? []).join("\n\t");
  return { UnitImport: lines(imports), Units: lines(units), ErrorSentinels: lines(sentinels), PinHook: lines(pins) };
}

function versionParts(v: string): number[] {
  return v.split(".").map((p) => Number.parseInt(p, 10) || 0);
}

/** The higher of two `go` directive versions. */
export function maxGoVersion(a: string, b: string): string {
  const pa = versionParts(a);
  const pb = versionParts(b);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d > 0 ? a : b;
  }
  return a;
}

const goPath = (p: string): string => JSON.stringify(p.replace(/\\/g, "/"));

// ---------------------------------------------------------------------------
// Symbol mapping

/** The Go name of a public one: max_users and MAX_USERS are MaxUsers, $t is T. A name that is one word keeps its letters. */
export function goName(name: string): string {
  const parts = name.split(/[^a-zA-Z0-9]+/).filter((p) => p !== "");
  const constant = parts.length > 1 && !/[a-z]/.test(name);
  return parts.map((p) => p.charAt(0).toUpperCase() + (constant ? p.slice(1).toLowerCase() : p.slice(1))).join("");
}

/** Whether two spellings are one name for a reader: MAX_USERS, MaxUsers and maxUsers. */
export const sameName = (a: string, b: string): boolean => plainWord(a) === plainWord(b);
const plainWord = (s: string): string => s.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();

/** Maps a recorded Unit symbol to a Go function of the port, or undefined. */
export function resolveGoSymbol(symbol: string, functions: Iterable<string>): string | undefined {
  const names = [...functions];
  // Money.round, Money::round and Money#round are names of one function.
  const parts = symbol.split(/[.:#\\]+/);
  const base = parts.at(-1)!;
  // Two types of a package cannot both have a function Round: then it is MoneyRound.
  const whole = parts.length > 1 ? names.filter((f) => sameName(f, parts.slice(-2).join(""))) : [];
  if (whole.length === 1) return whole[0];
  if (names.includes(base)) return base;
  const upper = base.charAt(0).toUpperCase() + base.slice(1);
  if (names.includes(upper)) return upper;
  const hits = names.filter((f) => sameName(f, base));
  return hits.length === 1 ? hits[0] : undefined;
}

/** The same for a port with a package in a folder; two functions of one name are told apart by file and folder. Returns the problem as text when none or several fit. */
function inPackages(functions: ReadonlyMap<string, string>, unit: UnitRef): string {
  const all = [...functions].map(([symbol, file]) => ({ symbol, file, name: symbol.split(".").at(-1)!, owner: posix.basename(posix.dirname(file)), params: [] }));
  const hit = matchFunction(all, unit, 0, "Go");
  return typeof hit === "string" ? hit : hit.symbol;
}

// ---------------------------------------------------------------------------
// Temp directories

const liveTempDirs = new Set<string>();
let exitHookInstalled = false;

function trackTempDir(dir: string): void {
  liveTempDirs.add(dir);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("exit", () => {
      for (const d of liveTempDirs) removeTemp(d);
    });
  }
}

function removeTempDir(dir: string): void {
  liveTempDirs.delete(dir);
  removeTemp(dir);
}

/**
 * How to build the Go files of `dir`/runner as a package of the program: a workspace of program and
 * harness, and the arguments of `go`. Only a package of the same module may import its `internal` ones.
 */
export function placeRunner(dir: string, program: { dir: string; module: string }, harnessDir: string, goVersion: string): { goWork: string; exe: string; args: string[] } {
  const goWork = join(dir, "go.work");
  writeFileSync(goWork, `go ${goVersion}\n\nuse (\n\t${goPath(program.dir)}\n\t${goPath(harnessDir)}\n)\n`);
  const runner = join(dir, "runner");
  const files = readdirSync(runner).map((f) => [join(program.dir, RUNNER_DIR, f), join(runner, f)]);
  writeFileSync(join(dir, "overlay.json"), JSON.stringify({ Replace: Object.fromEntries(files) }));
  const exe = join(dir, process.platform === "win32" ? "runner.exe" : "runner.bin");
  return { goWork, exe, args: ["build", "-overlay", join(dir, "overlay.json"), "-o", exe, posix.join(program.module, RUNNER_DIR)] };
}

function lastLines(text: string, count: number): string {
  const lines = text.replace(/\r\n/g, "\n").trimEnd().split("\n");
  return lines.slice(-count).join("\n");
}

// ---------------------------------------------------------------------------
// The adapter

export interface GoTargetOptions {
  /** The pair's Error_Map; its target kinds name the port's error sentinels. */
  errorMap: readonly ErrorMapRow[];
  /** Go executable; default `goBin()` from src/config.ts, read at build time. */
  goBin?: string;
  /** harness/go directory; default `<project>/harness/go`. */
  harnessDir?: string;
  /** Parent directory of the per-build temp directories; default `os.tmpdir()`. */
  tempRoot?: string;
  /** Current provider key values (no variable holding one reaches a child); default `currentKeyValues()`. */
  keyValues?: () => readonly string[];
  /** Parent environment the build and Case children copy allowed variables from; default `process.env`. */
  parentEnv?: NodeJS.ProcessEnv;
  buildTimeoutMs?: number;
  /** Per-Case wall limit; default the engine's 10 s. */
  caseTimeoutMs?: number;
}

export interface GoTargetAdapter extends TargetAdapter {
  /** Removes every temp directory this adapter built into. */
  dispose(): void;
}

interface BuiltPort {
  dir: string;
  exe: string;
  /** A package lies in a folder, so the names of its functions begin with that folder. */
  folders: boolean;
  functions: Map<string, string>;
}

export function createGoTargetAdapter(opts: GoTargetOptions): GoTargetAdapter {
  const harnessDir = resolve(opts.harnessDir ?? join(PROJECT_ROOT, "harness", "go"));
  const keyValues = opts.keyValues ?? (() => currentKeyValues());
  const built = new Map<string, BuiltPort>();

  const forget = (portDir: string): void => {
    const old = built.get(portDir);
    if (old !== undefined) {
      built.delete(portDir);
      removeTempDir(old.dir);
    }
  };

  /** The built runner of a port and the Unit as the port names it, or why there is none. */
  const runnerFor = (portDirIn: string, signature: UnitSignature): { cmd: ChildCommand; signature: UnitSignature } | { reason: string } => {
    const portDir = resolve(portDirIn);
    const port = built.get(portDir);
    if (port === undefined) return { reason: `the Go port in ${portDir} is not built` };
    const symbol = port.folders ? inPackages(port.functions, signature.unit) : resolveGoSymbol(signature.unit.symbol, port.functions.keys());
    if (symbol === undefined) return { reason: `the Go port has no exported function for ${signature.unit.symbol}` };
    if (!port.functions.has(symbol)) return { reason: symbol };
    return { cmd: { command: port.exe, args: [], cwd: port.dir }, signature: { ...signature, unit: { file: port.functions.get(symbol)!, symbol } } };
  };
  const caseOptions = (): RunCaseOptions => ({ toolchainVars: GO_CASE_ENV_VARS, parentEnv: opts.parentEnv, keyValues: keyValues(), timeoutMs: opts.caseTimeoutMs });

  return {
    async build(portDirIn: string): Promise<BuildResult> {
      const portDir = resolve(portDirIn);
      forget(portDir);

      let scan: GoPortScan;
      let template: string;
      try {
        scan = scanGoPort(portDir);
        template = readFileSync(join(harnessDir, "runner", "main.go.tmpl"), "utf8");
      } catch (e) {
        return { exitCode: 1, output: `twinport go adapter: ${e instanceof Error ? e.message : String(e)}` };
      }
      const harnessGoMod = existsSync(join(harnessDir, "go.mod")) ? readFileSync(join(harnessDir, "go.mod"), "utf8") : "";
      const harnessGo = /^\s*go\s+(\d+\.\d+(?:\.\d+)?)/m.exec(harnessGoMod)?.[1] ?? MIN_GO_VERSION;
      const goVersion = maxGoVersion(maxGoVersion(MIN_GO_VERSION, harnessGo), scan.goVersion ?? MIN_GO_VERSION);

      const dir = mkdtempSync(join(opts.tempRoot ?? tmpdir(), "twinport-go-"));
      trackTempDir(dir);
      const runnerDir = join(dir, "runner");
      mkdirSync(runnerDir);
      writeFileSync(join(runnerDir, "main.go"), renderRunnerTemplate(template, runnerFields(scan, opts.errorMap)));
      const { goWork, exe, args } = placeRunner(dir, { dir: portDir, module: scan.modulePath }, harnessDir, goVersion);

      const env = childEnv({
        toolchainVars: GO_BUILD_ENV_VARS,
        vars: { GOWORK: goWork, GOFLAGS: "", GOTOOLCHAIN: "local", GOPROXY: "off", CGO_ENABLED: "0" },
        parentEnv: opts.parentEnv,
        keyValues: keyValues(),
      });
      const go = opts.goBin ?? goBin();
      const run = await runChild(
        { command: go, args, cwd: dir },
        { stdin: "", env, timeoutMs: opts.buildTimeoutMs ?? GO_BUILD_TIMEOUT_MS, rawStdoutLimitBytes: 64 * 1024 * 1024 },
      );

      let result: BuildResult;
      switch (run.kind) {
        case "exited":
          result = { exitCode: run.code ?? 1, output: `${run.stdout.toString("utf8")}${run.stderr}` };
          break;
        case "timeout":
          result = { exitCode: 124, output: `${run.stderr}\ngo build did not finish within ${(opts.buildTimeoutMs ?? GO_BUILD_TIMEOUT_MS) / 1000} s` };
          break;
        case "stdout limit":
          result = { exitCode: 1, output: `${run.stderr}\ngo build wrote more output than the adapter keeps` };
          break;
        case "spawn error":
          result = { exitCode: 127, output: `"${go}" did not start: ${run.message}. ${GO_INSTALL_HINT}` };
          break;
      }
      if (result.exitCode !== 0 || !existsSync(exe)) {
        removeTempDir(dir);
        return { exitCode: result.exitCode === 0 ? 1 : result.exitCode, output: lastLines(result.output, BUILD_LOG_LINES) };
      }
      built.set(portDir, { dir, exe, folders: scan.packages.some((p) => p.dir !== ""), functions: scan.functions });
      return result;
    },

    async runCase(portDirIn: string, signature: UnitSignature, cs: Case, env: CaseEnv): Promise<ObservationView> {
      const port = runnerFor(portDirIn, signature);
      return "reason" in port ? { kind: "missing", reason: port.reason } : shaped(await runCaseInChild(port.cmd, port.signature, cs, limited(env), caseOptions()), signature, SHARED);
    },

    async runCases(portDirIn: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(ObservationView | undefined)[]> {
      const port = runnerFor(portDirIn, signature);
      if ("reason" in port) return cases.map(() => ({ kind: "missing", reason: port.reason }));
      return (await runCasesInChild(port.cmd, port.signature, cases, limited(env), caseOptions())).map((o) => (o === undefined ? undefined : shaped(o, signature, SHARED)));
    },

    dispose(): void {
      for (const portDir of [...built.keys()]) forget(portDir);
    },
  };
}
