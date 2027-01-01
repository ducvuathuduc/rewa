// Python Source_Adapter (task 12.2; Requirements 2.1, 3.4; design "Adapter registry",
// "Runner harness protocol and pinned-environment injection").
//
// Every language step runs in a Python child process over harness programs in
// `harness/python/`:
//
//   discoverUnits      twinport_signature.py discover <root>
//   readSignature      twinport_signature.py signature <root> <file> <symbol>
//   harvestRealInputs  twinport_harvest.py <root> <file> <symbol> <max_args>
//   runCase, runCases  twinport_runner.py <root>, through runCaseInChild and runCasesInChild
//
// The signature and harvest programs read source text with `ast` and import
// nothing, so the checkout is never executed or written (Requirement 3.8); every
// child runs with `-B` (no __pycache__).
//
// Signature rules (decided here, see twinport_signature.py): a parameter or return
// with no type hint, or `Any`, gets PYTHON_ANY (null | bool | int | float | str) and
// is listed in `untyped`; a dataclass, NamedTuple, TypedDict or class with an
// annotated `__init__` is an object with `fields`, an Enum or Literal a text or
// integer with `values`; a parameter with a default also takes `undefined`, which
// leaves it out of the call; keyword-only ones follow the others, then the names that
// the function takes in its `**options`; a hint with no Canonical_Value form or `*args`
// makes readSignature throw PythonSignatureError naming each one. A parameter with a default and such a hint
// is `omitted` instead: no call gives it.
//
// Child environment (Requirement 6.9): only PYTHON_ENV_VARS from the parent, plus
// PYTHONHASHSEED=0 and PYTHONIOENCODING=utf-8 (fixed hash order and stdout
// encoding), plus the user-declared variables, which win.

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { type Canonical, float, str, undef } from "../../engine/canonical.js";
import { CASE_TIME_LIMIT_MS, type ChildCommand, type RunCaseOptions, childEnv, runCaseInChild, runCasesInChild, runChild } from "../../engine/child-runner.js";
import { canonicalSchema } from "../../engine/harness-protocol.js";
import type { Case, CanonicalType, ParamSignature, UnitRef, UnitSignature } from "../../engine/types.js";
import type { CaseEnv, CaseResult, HarvestResult, InputDictionary, SourceAdapter, ToolchainReq } from "../types.js";
import { marked } from "./kit.js";
import { bodyOf, caseLetters, numberLiterals, stringLiterals, stringsIn } from "./literals.js";
import { NoTypeFound, type ObjectRow, OPEN, digestOf, fitted, kept, learned, learnedClass, needsLearning, objectCases, pythonLibraries, withBorrowed } from "./learn.js";
import { NearReader } from "./near.js";
import { patternPairs } from "./source-inputs.js";

/** Directory of the Python harness programs (`<package root>/harness/python`). */
export const PYTHON_HARNESS_DIR = fileURLToPath(new URL("../../../harness/python/", import.meta.url));

const harnessFile = (name: string): string => `${PYTHON_HARNESS_DIR}${name}`;

/** Parent variables a Python child needs: interpreter start-up, temp files, user site-packages (tzdata). */
export const PYTHON_ENV_VARS = [
  "PATH",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
];

/** Variables every Python child gets unless the user declares them. */
export const PYTHON_FIXED_VARS: Readonly<Record<string, string>> = { PYTHONHASHSEED: "0", PYTHONIOENCODING: "utf-8" };

/** Interpreter flags: no bytecode files, UTF-8 mode. */
export const PYTHON_FLAGS = ["-B", "-X", "utf8"] as const;

/** Wall-clock limit of one discover, signature or harvest call. */
export const PYTHON_TOOL_TIMEOUT_MS = 60_000;

/** Type of an un-annotated (or `Any`) parameter or return. */
export const PYTHON_ANY: CanonicalType = OPEN;

/** Pip package names of common Python import names. */
const PYTHON_PACKAGE: Record<string, string> = {
  yaml: "PyYAML",
  PIL: "Pillow",
  cv2: "opencv-python",
  bs4: "beautifulsoup4",
  sklearn: "scikit-learn",
};

/** The package name to install for a Python import name. */
export function pythonPackage(name: string): string {
  return PYTHON_PACKAGE[name] ?? name;
}

export const PYTHON_INSTALL_HINT =
  "Install Python 3.9 or later from https://www.python.org/downloads/ and put `python` on PATH " +
  "(or set REWA_PYTHON to the interpreter path); on Windows also run `python -m pip install tzdata` for IANA time zones.";

/** The command of Python that everybody has. */
const usualPython = (platform: NodeJS.Platform): string => (platform === "win32" ? "python" : "python3");

/** The names that people give to the virtual environment of a project. */
const ENVIRONMENTS = [".venv", "venv", "env"];
const PROJECT_FILES = ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"];

/** The folders from `root` up to the one that holds the repository or the project file; only `root` when none does. */
function projectFolders(root: string): string[] {
  const above = [resolve(root)];
  while (dirname(above.at(-1)!) !== above.at(-1)) above.push(dirname(above.at(-1)!));
  const holds = (names: readonly string[]): number => above.findIndex((dir) => names.some((name) => existsSync(join(dir, name))));
  return above.slice(0, Math.max(0, holds([".git"]), holds(PROJECT_FILES)) + 1);
}

/** The Python of a virtual environment; undefined when the folder is none. */
function pythonIn(dir: string, platform: NodeJS.Platform): string | undefined {
  const python = platform === "win32" ? join(dir, "Scripts", "python.exe") : join(dir, "bin", "python");
  return existsSync(join(dir, "pyvenv.cfg")) && existsSync(python) ? python : undefined;
}

/**
 * The interpreter command: REWA_PYTHON, then TWINPORT_PYTHON, else the Python of the project's virtual environment, else that of
 * the active one, else `python` on Windows and `python3` elsewhere.
 */
export function pythonCommand(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, root: string = process.cwd()): string {
  const configured = (env.REWA_PYTHON ?? "").trim() || (env.TWINPORT_PYTHON ?? "").trim();
  if (configured !== "") return configured;
  const environments = [...projectFolders(root).flatMap((dir) => ENVIRONMENTS.map((name) => join(dir, name))), ...(env.VIRTUAL_ENV ? [env.VIRTUAL_ENV] : [])];
  for (const dir of environments) {
    const python = pythonIn(dir, platform);
    if (python !== undefined) return python;
  }
  return usualPython(platform);
}

/** The source toolchain entry for a pair whose source language is Python (Requirements 2.3, 2.4). */
export function pythonToolchain(python: string = pythonCommand()): ToolchainReq {
  return {
    adapter: "source",
    name: "python",
    versionQuery: { command: python, args: ["--version"] },
    installHint: PYTHON_INSTALL_HINT,
    envVars: [...PYTHON_ENV_VARS],
  };
}

/** A Unit_Signature the adapter cannot build (bad hint, unpassable parameter). */
export class PythonSignatureError extends Error {
  constructor(
    readonly unit: UnitRef,
    readonly problems: readonly { name: string; annotation: string | null; reason: string }[],
  ) {
    super(
      `${unit.file}#${unit.symbol}: unsupported signature: ${problems
        .map((p) => (p.reason.startsWith("it gives back") ? p.reason : `${p.name === "<return>" ? "its result" : p.name}${p.annotation !== null ? ` (${p.annotation})` : ""}: ${p.reason}`))
        .join("; ")}`,
    );
    this.name = "PythonSignatureError";
  }
}

/** A harness program failed (did not start, timed out, exited non-zero or printed bad JSON). */
export class PythonToolError extends Error {
  constructor(readonly step: string, detail: string) {
    super(`python ${step} failed: ${detail}`);
    this.name = "PythonToolError";
  }
}

export interface PythonAdapterOptions {
  /** Interpreter command or path; defaults to `pythonCommand()`. */
  python?: string;
  /** Parent environment to copy PYTHON_ENV_VARS from; default `process.env`. */
  parentEnv?: NodeJS.ProcessEnv;
  /** Current key values; a variable holding one never reaches a child. */
  keyValues?: readonly string[];
  /** Per-Case wall limit; default CASE_TIME_LIMIT_MS (Requirement 2.7). */
  caseTimeoutMs?: number;
  /** Limit of discover, signature and harvest calls; default PYTHON_TOOL_TIMEOUT_MS. */
  toolTimeoutMs?: number;
  /** Methods of classes are Units too, for a port whose runner can make an object and call it several times. */
  methods?: boolean;
}

// ---------------------------------------------------------------------------
// Harness output schemas (the child's stdout is untrusted input)

const canonicalTypeSchema: z.ZodType<CanonicalType> = z.lazy(() =>
  z.union([
    z.object({ t: z.enum(["null", "undefined", "bool", "int", "float", "str", "bytes", "datetime", "decimal"]) }).strict(),
    z.object({ t: z.enum(["int", "str"]), values: z.array(z.string()).min(1) }).strict(),
    z.object({ t: z.literal("list"), of: canonicalTypeSchema, items: z.array(canonicalTypeSchema).optional() }).strict(),
    z.object({ t: z.literal("set"), of: canonicalTypeSchema }).strict(),
    z.object({
      t: z.literal("map"),
      key: canonicalTypeSchema,
      value: canonicalTypeSchema,
      object: z.literal(true).optional(),
      fields: z.array(z.object({ name: z.string(), type: canonicalTypeSchema, optional: z.literal(true).optional() }).strict()).optional(),
      omits: z.array(z.string()).optional(),
    }).strict(),
    z.object({ t: z.literal("union"), of: z.array(canonicalTypeSchema).min(1), open: z.literal(true).optional() }).strict(),
  ]),
) as z.ZodType<CanonicalType>;

const unitRefSchema = z.object({ file: z.string().min(1), symbol: z.string().min(1) }).strict();

const discoverSchema = z.array(unitRefSchema);
const leftOutSchema = z.array(z.object({ file: z.string().min(1), symbol: z.string().min(1), reason: z.string() }).strict());

const signatureSchema = z
  .object({
    unit: unitRefSchema,
    params: z.array(
      z
        .object({
          name: z.string().min(1),
          type: canonicalTypeSchema,
          annotation: z.string().nullable(),
          mutable: z.literal(true).optional(),
          after: canonicalTypeSchema.optional(),
          default: canonicalSchema.optional(),
        })
        .strict(),
    ),
    returns: canonicalTypeSchema,
    untyped: z.array(z.string()),
    unsupported: z.array(z.object({ name: z.string(), annotation: z.string().nullable(), reason: z.string() }).strict()),
    /** For a method: the place of the calls made on the object before. */
    calls: z.number().int().min(0).optional(),
    omitted: z.array(z.string()).optional(),
  })
  .strict();

const harvestSchema = z
  .object({ cases: z.array(z.array(canonicalSchema)), skipped: z.number().int().min(0), files: z.array(z.string()), partial: z.array(z.array(canonicalSchema.nullable())) })
  .strict();

/** Why a file does not load: the library that is missing, or another error. */
const loadsSchema = z.object({ missing: z.string().optional(), error: z.string().optional() }).strict();

/** The constructor of a class and its methods, each with its own parameters. */
const classSchema = z.object({ made: signatureSchema, methods: z.record(signatureSchema) }).strict();
const rowArgs = z.array(canonicalSchema.nullable());
const objectsSchema = z
  .object({
    rows: z.array(z.object({ made: rowArgs, before: z.array(z.object({ name: z.string(), args: rowArgs }).strict()), name: z.string().optional(), args: rowArgs, objects: z.record(z.string()).optional() }).strict()),
    files: z.array(z.string()),
  })
  .strict();

/** The signature program's full answer, with the hint text and the un-annotated names. */
export type PythonSignatureDetail = z.output<typeof signatureSchema>;

// ---------------------------------------------------------------------------

/** Python takes an int wherever a float is declared: `return 0` is 0.0 for the caller, and a port has one type for both. */
function asFloats(value: Canonical, type: CanonicalType): Canonical {
  const members = type.t === "union" ? type.of : [type];
  if (value.t === "int") {
    const n = Number(value.v);
    return members.some((m) => m.t === "float") && !members.some((m) => m.t === "int") && Number.isFinite(n) && BigInt(n) === BigInt(value.v) ? float(n) : value;
  }
  const t = members.find((m) => m.t === value.t);
  if ((value.t === "list" && t?.t === "list") || (value.t === "set" && t?.t === "set")) return { ...value, v: value.v.map((x, i) => asFloats(x, (t.t === "list" ? t.items?.[i] : undefined) ?? t.of)) };
  if (value.t !== "map" || t?.t !== "map") return value;
  return { ...value, v: value.v.map(([k, x]): [Canonical, Canonical] => [asFloats(k, t.key), asFloats(x, t.fields?.find((f) => k.t === "str" && f.name === k.v)?.type ?? t.value)]) };
}

/** What an object shows, with exactly the properties of its type: one that is not there yet is undefined. */
function shownAs(value: Canonical, type: CanonicalType): Canonical {
  const fields = type.t === "list" && type.of.t === "map" ? (type.of.fields ?? []) : [];
  if (value.t !== "list") return value;
  return { ...value, v: value.v.map((x) => (x.t !== "map" ? x : { ...x, v: fields.map((f): [Canonical, Canonical] => x.v.find(([k]) => k.t === "str" && k.v === f.name) ?? [str(f.name), undef]) })) };
}

/** The names of the parameters that no call gives, for the programs that read and call the original. */
const neverGiven = (s: UnitSignature): string[] => (s.omitted ?? []).map((o) => o.replace(/ \(.*$/s, "")).filter((name) => !name.includes(".") && !s.params.some((p) => p.name === name));

function checkUnitRef(unit: UnitRef): void {
  const file = unit.file;
  if (isAbsolute(file) || file.includes("\\") || file.split("/").includes("..") || !file.endsWith(".py")) {
    throw new PythonToolError("request", `${file} is not a root-relative .py path with "/" separators`);
  }
}

/** `partial`: calls with an argument that is not written out, which stands as undefined. */
type PythonHarvest = HarvestResult & { files: string[]; partial: (Canonical | undefined)[][] };

export interface PythonSourceAdapter extends SourceAdapter {
  /** The signature with hint text and the un-annotated names (`untyped`); throws PythonSignatureError like readSignature. */
  readSignatureDetail(repoRoot: string, unit: UnitRef): Promise<PythonSignatureDetail>;
  /** Harvest result plus the test files that call the Unit. */
  harvestDetail(repoRoot: string, signature: UnitSignature): Promise<PythonHarvest>;
}

/** The Python Source_Adapter. */
export function createPythonSource(opts: PythonAdapterOptions = {}): PythonSourceAdapter {
  const pythons = new Map<string, string>();
  const pythonFor = (repoRoot: string): string => {
    const python = opts.python ?? pythons.get(repoRoot) ?? pythonCommand(opts.parentEnv, process.platform, repoRoot);
    pythons.set(repoRoot, python);
    return python;
  };
  const toolTimeout = opts.toolTimeoutMs ?? PYTHON_TOOL_TIMEOUT_MS;
  const methods = opts.methods === true ? ["--methods"] : [];

  async function tool<T>(step: string, script: string, args: string[], repoRoot: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
    if (!existsSync(repoRoot)) throw new PythonToolError(step, `root ${repoRoot} does not exist`);
    const python = pythonFor(repoRoot);
    const run = await runChild(
      { command: python, args: [...PYTHON_FLAGS, harnessFile(script), ...args], cwd: repoRoot },
      {
        stdin: "",
        env: childEnv({
          toolchainVars: PYTHON_ENV_VARS,
          vars: PYTHON_FIXED_VARS,
          parentEnv: opts.parentEnv,
          keyValues: opts.keyValues,
        }),
        timeoutMs: toolTimeout,
      },
    );
    if (run.kind === "spawn error") throw new PythonToolError(step, `"${python}" did not start: ${run.message}. ${PYTHON_INSTALL_HINT}`);
    if (run.kind === "timeout") throw new PythonToolError(step, `no answer within ${toolTimeout} ms`);
    if (run.kind === "stdout limit") throw new PythonToolError(step, "output too large");
    if (run.code !== 0) {
      const err = run.stderr.trim();
      throw new PythonToolError(step, `exit code ${run.code ?? run.signal}${err !== "" ? `: ${err.split(/\r?\n/).slice(-5).join(" ")}` : ""}`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(run.stdout.toString("utf-8"));
    } catch {
      throw new PythonToolError(step, "output is not JSON");
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new PythonToolError(step, `output does not match the expected shape: ${parsed.error.issues[0]?.message}`);
    return parsed.data;
  }

  async function readSignatureDetail(repoRoot: string, unit: UnitRef): Promise<PythonSignatureDetail> {
    checkUnitRef(unit);
    const detail = await tool("signature", "twinport_signature.py", ["signature", repoRoot, unit.file, unit.symbol], repoRoot, signatureSchema);
    if (detail.unsupported.length > 0) throw new PythonSignatureError(unit, detail.unsupported);
    return detail;
  }

  const harvested = new WeakMap<UnitSignature, Promise<PythonHarvest>>();
  /** The test files are read once for a signature, though a run asks for the Cases and for the words in them. */
  function harvestDetail(repoRoot: string, signature: UnitSignature): Promise<PythonHarvest> {
    const known = harvested.get(signature) ?? harvest(repoRoot, signature);
    harvested.set(signature, known);
    return known;
  }

  const classes = new Map<string, Promise<{ made: PythonSignatureDetail; methods: Record<string, PythonSignatureDetail>; rows: ObjectRow[]; files: string[] }>>();
  /** A class as its file writes it, with the objects that the tests and the program make of it. */
  function classIn(repoRoot: string, file: string, owner: string): ReturnType<typeof readClass> {
    const key = [repoRoot, file, owner].join("\0");
    const known = classes.get(key) ?? readClass(repoRoot, file, owner);
    classes.set(key, known);
    return known;
  }

  async function readClass(repoRoot: string, file: string, owner: string) {
    const [{ made, methods }, { rows, files }] = await Promise.all([
      tool("signature", "twinport_signature.py", ["class", repoRoot, file, owner], repoRoot, classSchema),
      tool("harvest", "twinport_harvest.py", ["objects", repoRoot, file, owner], repoRoot, objectsSchema),
    ]);
    // A TypedDict is written as a dict in a test; only its type tells that it is a record.
    const read = (args: readonly (Canonical | null)[], params: PythonSignatureDetail["params"]): (Canonical | undefined)[] => args.map((a, i) => (a === null ? undefined : params[i] === undefined ? a : marked(a, params[i].type)));
    const own = rows.map((r): ObjectRow => ({
      made: read(r.made as (Canonical | null)[], made.params),
      before: r.before.map((b) => ({ name: b.name, args: read(b.args as (Canonical | null)[], methods[b.name]?.params ?? []) })),
      ...(r.name === undefined ? {} : { name: r.name }),
      args: read(r.args as (Canonical | null)[], r.name === undefined ? [] : (methods[r.name]?.params ?? [])),
      ...(r.objects === undefined ? {} : { objects: r.objects }),
    }));
    const names = (d: PythonSignatureDetail): string[] => d.params.map((p) => p.name);
    return { made, methods, files, rows: withBorrowed(own, names(made), new Map(Object.entries(methods).map(([name, d]) => [name, names(d)]))) };
  }

  /** The type of a method for which neither its class nor its file declares everything. */
  async function methodOf(repoRoot: string, unit: UnitRef): Promise<UnitSignature> {
    const [owner, name] = unit.symbol.split(".") as [string, string];
    const { made, methods, rows } = await classIn(repoRoot, unit.file, owner);
    const code = readFileSync(join(repoRoot, unit.file), "utf8");
    const lines = code.split(/\r?\n/);
    const from = lines.findIndex((l) => new RegExp(`^class\\s+${owner}\\b`).test(l));
    const end = lines.findIndex((l, i) => i > from && /^[^\s#)\]}]/.test(l));
    const cls = lines.slice(Math.max(0, from), end < 0 ? undefined : end).join("\n");
    const open = (d: PythonSignatureDetail): UnitSignature => ({ unit: d.unit, params: d.params.map((p) => ({ name: p.name, type: p.type, ...(p.mutable ? { mutable: true } : {}), ...(p.default === undefined ? {} : { default: p.default }) })), returns: d.returns, ...(d.untyped.length > 0 ? { inferred: d.untyped.filter((n) => n !== "<return>") } : {}), ...(d.omitted === undefined ? {} : { omitted: d.omitted }) });
    const text = (method = "__init__"): string => [bodyOf(cls, method) ?? "", cls, textOf(repoRoot, unit.file, code, method)].join("\n");
    const { methods: found, lost } = await learnedClass({
      owner, constructorName: "__init__", made: { ...open(made), returns: OPEN, calls: made.params.length }, methods: new Map(Object.entries(methods).map(([m, d]) => [m, open(d)])), rows, text,
      declareIn: `${unit.file.replace(/^.*\//, "")}i`, run: (s, list, env) => runCases(repoRoot, s, list, env),
    });
    const own = found.get(name);
    if (own === undefined) throw new NoTypeFound(lost.get(name) ?? `REWA cannot call ${unit.symbol}`);
    return own;
  }

  async function harvest(repoRoot: string, signature: UnitSignature): Promise<PythonHarvest> {
    checkUnitRef(signature.unit);
    if (signature.calls !== undefined) {
      const { rows, files } = await classIn(repoRoot, signature.unit.file, signature.unit.symbol.split(".")[0]!);
      return { ...objectCases(rows, signature), files, partial: [] };
    }
    const out = await tool(
      "harvest",
      "twinport_harvest.py",
      [repoRoot, signature.unit.file, signature.unit.symbol, String(signature.params.length), ...neverGiven(signature)],
      repoRoot,
      harvestSchema,
    );
    // A TypedDict is written as a dict in a test; only its type tells that it is a record.
    const cases = out.cases.flatMap((args: Canonical[]): Case[] => {
      const own = args.map((a, i) => {
        const p = signature.params[i];
        const v = p === undefined ? a : marked(a, p.type);
        return p === undefined || signature.inferred?.includes(p.name) !== true ? v : fitted(v, p.type);
      });
      return own.includes(undefined) ? [] : [{ origin: "real", args: own as Canonical[] }];
    });
    return { cases, skipped: out.skipped, files: out.files, partial: out.partial.map((args) => args.map((a) => a ?? undefined)) };
  }

  const near = new NearReader();
  /** A function and then what it uses. The line between them ends the function: what follows may stand as deep as its body. */
  const textOf = (repoRoot: string, file: string, code: string, symbol: string): string => {
    const [all, start] = [near.text(repoRoot, file, code, symbol), bodyOf(code, symbol.split(".").at(-1)!) ?? ""];
    return start !== "" && all.startsWith(start) ? `${start}\n# What it uses\n${all.slice(start.length)}` : all;
  };
  /** The files of a program do not change while one adapter reads them. */
  const digests = new Map<string, string>();
  const runner = (repoRoot: string): ChildCommand => ({ command: pythonFor(repoRoot), args: [...PYTHON_FLAGS, harnessFile("twinport_runner.py"), repoRoot], cwd: repoRoot });

  /** The Python of a project as its user calls it: a path only where it is not the one of the PATH. */
  const pythonShown = (repoRoot: string): string => (isAbsolute(pythonFor(repoRoot)) && !relative(repoRoot, pythonFor(repoRoot)).startsWith("..") ? relative(repoRoot, pythonFor(repoRoot)).replaceAll("\\", "/") : pythonFor(repoRoot));
  const loading = new Map<string, Promise<z.output<typeof loadsSchema>>>();
  /**
   * Throws when a file of the original does not load: then none of its functions answers, whatever REWA passes. An error
   * that is no missing library counts only for `learning`: a settings file may still give the variables that the file needs.
   */
  async function mustLoad(repoRoot: string, file: string, learning: boolean): Promise<void> {
    const key = `${repoRoot}\0${file}`;
    const known = loading.get(key) ?? tool("load", "twinport_runner.py", [repoRoot, "--loads", file], repoRoot, loadsSchema).catch((e: Error) => ({ missing: undefined, error: e.message }));
    loading.set(key, known);
    const { missing, error } = await known;
    const python = pythonShown(repoRoot);
    const libraries = existsSync(join(repoRoot, "requirements.txt")) ? "-r requirements.txt" : pythonPackage(missing ?? "");
    const fromPyproject = existsSync(join(repoRoot, "pyproject.toml")) ? `, or \`${python} -m pip install .\` from pyproject.toml` : "";
    if (missing !== undefined) throw new Error(`the original does not run without ${missing}, which is not installed for ${python}. Install its libraries with \`${python} -m pip install ${libraries}\`${fromPyproject}. Then run the same command again`);
    if (error !== undefined && learning) throw new Error(`${file} does not load with ${python}: ${error}. Repair that, then run the same command again`);
  }
  const pinned = (s: UnitSignature, env: CaseEnv): CaseEnv => ({ ...env, vars: { ...PYTHON_FIXED_VARS, ...env.vars, REWA_NAMES: s.params.map((p) => p.name).join(), ...(neverGiven(s).length > 0 ? { REWA_LEFT_OUT: neverGiven(s).join() } : {}) } });
  /** Until the types of what an object shows are known, the runner tells all of it. */
  const looking = (s: UnitSignature, env: CaseEnv): CaseEnv => (s.calls !== undefined && s.params[s.calls]?.after === undefined ? { ...env, vars: { ...env.vars, REWA_LOOK: "1" } } : env);
  /** At run time a TypedDict is a dict like any other: the declared types tell which results are records. */
  const asRecords = (o: CaseResult, { params, returns, calls }: UnitSignature, cs: Case): CaseResult => {
    if (o.kind === "missing") return o;
    const typed = (v: Canonical, t: CanonicalType): Canonical => asFloats(marked(v, t), t);
    // The runner tells the state of the default for an argument that nobody gave.
    const looks = calls !== undefined && params[calls]?.after === undefined;
    const mutated = o.mutated.map((m) => ({ ...m, value: m.position === calls && looks ? m.value : m.position === calls ? typed(shownAs(m.value, params[calls]!.after!), params[calls]!.after!) : cs.args[m.position]?.t === "undefined" ? undef : params[m.position] === undefined ? m.value : typed(m.value, params[m.position]!.type) }));
    return o.kind === "return" ? { ...o, value: typed(o.value, returns), mutated } : { ...o, mutated };
  };
  const caseOptions: RunCaseOptions = { toolchainVars: PYTHON_ENV_VARS, parentEnv: opts.parentEnv, keyValues: opts.keyValues, timeoutMs: opts.caseTimeoutMs ?? CASE_TIME_LIMIT_MS };
  const runCases = async (repoRoot: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(CaseResult | undefined)[]> =>
    (await runCasesInChild(runner(repoRoot), signature, cases, looking(signature, pinned(signature, env)), caseOptions)).map((o, i) => (o === undefined ? undefined : asRecords(o, signature, cases[i]!)));

  return {
    ranWith(repoRoot: string): string | undefined {
      return pythonFor(repoRoot) === usualPython(process.platform) ? undefined : pythonShown(repoRoot);
    },

    async discoverUnits(repoRoot: string): Promise<UnitRef[]> {
      return tool("discover", "twinport_signature.py", ["discover", repoRoot, ...methods], repoRoot, discoverSchema);
    },

    async leftOut(repoRoot: string) {
      return tool("discover", "twinport_signature.py", ["left-out", repoRoot, ...methods], repoRoot, leftOutSchema);
    },

    readSignatureDetail,

    async readSignature(repoRoot: string, unit: UnitRef, evidence: readonly Case[] = [], run = false): Promise<UnitSignature> {
      const d = await readSignatureDetail(repoRoot, unit);
      const params: ParamSignature[] = d.params.map((p) => ({ name: p.name, type: p.type, ...(p.mutable ? { mutable: true } : {}), ...(p.after === undefined ? {} : { after: p.after }), ...(p.default === undefined ? {} : { default: p.default }) }));
      const signature: UnitSignature = { unit: { file: d.unit.file, symbol: d.unit.symbol }, params, returns: d.returns, ...(d.calls === undefined ? {} : { calls: d.calls }), ...(d.omitted === undefined ? {} : { omitted: d.omitted }) };
      if (!run) return signature;
      if (!needsLearning(signature)) {
        await mustLoad(repoRoot, d.unit.file, false);
        return signature;
      }
      const learn = (work: () => Promise<UnitSignature>): Promise<UnitSignature> => {
        const digest = digests.get(repoRoot) ?? digestOf(repoRoot, /\.(?:pyi?|json)$/i);
        digests.set(repoRoot, digest);
        return kept(digest, [pythonFor(repoRoot), pythonLibraries(pythonFor(repoRoot)), signature, evidence], async () => {
          await mustLoad(repoRoot, d.unit.file, true);
          return work();
        });
      };
      if (d.calls !== undefined) return learn(() => methodOf(repoRoot, d.unit));
      const own = readFileSync(join(repoRoot, d.unit.file), "utf8");
      const { cases, partial } = await harvestDetail(repoRoot, signature);
      return learn(() => learned(signature, { text: textOf(repoRoot, d.unit.file, own, d.unit.symbol), name: d.unit.symbol, calls: [...[...evidence, ...cases].map((c) => c.args), ...partial], declareIn: `${d.unit.file.replace(/^.*\//, "")}i`, run: (s, list, env) => runCases(repoRoot, s, list, env) }));
    },

    harvestDetail,

    async harvestRealInputs(repoRoot: string, signature: UnitSignature): Promise<HarvestResult> {
      const { cases, skipped } = await harvestDetail(repoRoot, signature);
      return { cases, skipped };
    },

    async harvestDictionary(repoRoot: string, signature: UnitSignature): Promise<InputDictionary> {
      const { cases, files } = await harvestDetail(repoRoot, signature);
      const params = signature.params.map((_, i) => {
        const seen = new Set<string>();
        for (const c of cases) if (c.args[i] !== undefined) stringsIn(c.args[i], seen);
        return [...seen].slice(0, 200);
      });
      const own = readFileSync(join(repoRoot, signature.unit.file), "utf8");
      const pairs = patternPairs(signature, textOf(repoRoot, signature.unit.file, own, signature.unit.symbol), "python");
      const text = [own, ...files.map((f) => readFileSync(join(repoRoot, f), "utf8"))].flatMap(stringLiterals);
      return { params, strings: [...new Set(text)].filter((s) => s.length <= 64).slice(0, 200), edges: caseLetters(own), numbers: numberLiterals(own), near: near.read(repoRoot, signature.unit.file, own, signature.unit.symbol), ...(pairs.length > 0 ? { pairs } : {}) };
    },

    async runCase(repoRoot: string, signature: UnitSignature, cs: Case, env: CaseEnv): Promise<CaseResult> {
      return asRecords(await runCaseInChild(runner(repoRoot), signature, cs, pinned(signature, env), caseOptions), signature, cs);
    },

    runCases,
  };
}
