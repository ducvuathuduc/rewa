// One run of a program in a sandbox: argv without a shell, a pinned
// environment, a wall limit, and the captured exit, output and file effects.

import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { currentKeyValues } from "../../config.js";
import { childEnv, runChild } from "../../engine/child-runner.js";
import { removeTemp } from "../../temp.js";
import type { AppCase, AppConfig, Normalizer } from "./config.js";
import { AppUsageError, inputOf, loneFields } from "./config.js";
import type { OtherFiles } from "./extra.js";
import { type Redaction, normalizeBytes, pathForms } from "./normalize.js";
import { withoutTraces, withoutWarnings } from "./traces.js";
import { AppRefusal, type Contents, type FileEffects, type FileState, type FreshCopies, type Sandbox, contentsOf, diffTrees, tmpKeys, withCopies } from "./snapshot.js";

/** Most stdout bytes one run may print; more is refused. */
export const OUTPUT_LIMIT = 1_048_576;

/** Parent variables a run sees. Everything else is pinned or absent. */
const RUN_ENV_VARS = ["PATH", "PATHEXT", "SystemRoot", "SystemDrive", "ComSpec", "WINDIR"];
/** Parent variables a build sees: toolchain caches and homes as well. */
export const BUILD_ENV_VARS = [
  ...RUN_ENV_VARS, "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "ProgramData", "ProgramFiles",
  "GOCACHE", "GOPATH", "GOROOT", "GOMODCACHE", "GOFLAGS", "GOPROXY", "GOTOOLCHAIN", "CGO_ENABLED", "CARGO_HOME", "RUSTUP_HOME", "RUSTUP_TOOLCHAIN", "CARGO_TARGET_DIR", "CARGO_BUILD_JOBS", "RUSTFLAGS", "LANG",
];

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The program on PATH, with PATHEXT on Windows. */
function onPath(name: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
  const exts = platform === "win32" ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => e !== "")] : [""];
  for (const dir of path.split(delimiter).filter((d) => d !== "")) {
    for (const ext of exts) {
      const p = join(dir.replace(/^"|"$/g, ""), name + ext);
      if (isFile(p)) return p;
    }
  }
  return undefined;
}

/**
 * A word of a command that names a file of the configuration folder becomes
 * absolute, since the run happens in a sandbox (Go Anything resolveWord, MIT).
 */
function resolveWord(dir: string, word: string): string {
  if (word.startsWith("-")) return word;
  const path = resolve(dir, word);
  // A link stays one: `.venv/bin/python` is the system's Python, and only by its own place it finds the packages.
  if ((/[\\/]/.test(word) || isFile(path)) && existsSync(path)) return join(realpathSync.native(dirname(path)), basename(path));
  return word;
}

export interface ResolvedCommand {
  argv: string[];
  /** Words that name files, as given -> absolute path; their digests bind receipts. */
  files: Record<string, string>;
}

/**
 * The argv REWA spawns. `node` is the Node that runs REWA. Other bare names
 * are looked up on PATH; a Windows batch file is refused because Node cannot
 * start one without a shell.
 */
export function resolveCommand(dir: string, run: readonly string[], field: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): ResolvedCommand {
  const files: Record<string, string> = {};
  const argv = run.map((w, i) => {
    // `./port/cli` is `cli.exe` after most builds on Windows.
    const exe = i === 0 && platform === "win32" && /[\\/]/.test(w) && extname(w) === "" && !existsSync(resolve(dir, w)) && isFile(`${resolve(dir, w)}.exe`);
    const r = resolveWord(dir, exe ? `${w}.exe` : w);
    if (r !== w || (isAbsolute(w) && isFile(w))) files[w] = r;
    return r;
  });
  const [program] = run;
  if (files[program] === undefined) {
    if (/[\\/]/.test(program) || isAbsolute(program)) throw new AppUsageError(`${field}[0]: ${program} does not exist`);
    if (program === "node") argv[0] = process.execPath;
    else {
      const found = onPath(program, env, platform);
      if (found === undefined) throw new AppUsageError(`${field}[0]: ${program} is not on PATH`);
      const ext = extname(found).toLowerCase();
      if (platform === "win32" && (ext === ".cmd" || ext === ".bat"))
        throw new AppUsageError(`${field}[0]: ${program} resolves to the batch file ${found}; Node cannot start it without a shell. Name the program it runs instead, for example node and the script path.`);
      argv[0] = found;
    }
  }
  return { argv, files };
}

/** `python3.12` and `python.exe` are both `python`. */
export const programName = (path: string): string => basename(path).toLowerCase().replace(/\.exe$/, "").replace(/(?<=[a-z])[\d.]+$/, "");

/** True for a program that Windows starts under another name only: `go build -o cli` writes `cli` there too. */
export function needsName(program: string): boolean {
  if (process.platform !== "win32" || extname(program) !== "") return false;
  const head = Buffer.alloc(2);
  const fd = openSync(program, "r");
  try {
    readSync(fd, head, 0, 2, 0);
  } finally {
    closeSync(fd);
  }
  return head.toString("latin1") === "MZ";
}

/** Gives `f` the command in a form that this system starts. */
export async function withProgram<T>(argv: readonly string[], f: (argv: string[]) => Promise<T>): Promise<T> {
  if (!needsName(argv[0]!)) return f([...argv]);
  const root = mkdtempSync(join(tmpdir(), "rewa-app-"));
  try {
    const copy = join(root, `${basename(argv[0]!)}.exe`);
    copyFileSync(argv[0]!, copy);
    return await f([copy, ...argv.slice(1)]);
  } finally {
    removeTemp(root);
  }
}

/** The folders for settings and data that every Windows program expects, inside of the home folder of the run. */
const windowsFolders = (home: string): Record<string, string> => {
  const at = (name: string): string => {
    const dir = join(home, "AppData", name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  return { APPDATA: at("Roaming"), LOCALAPPDATA: at("Local") };
};

/** Before version 3.15, Python on Windows writes to a pipe in the code page of the computer. Everywhere else it is UTF-8. */
const PYTHON_UTF8 = { PYTHONIOENCODING: "utf-8:surrogateescape" };

/**
 * What a program sees in its sandbox. Go, Rust and .NET do not read TZ on Windows, Node and Python do: there all of
 * them get the zone of the computer. Python must not write its compiled files next to the fresh ones: they hold a time.
 * What the configuration says wins, and in it `own`, the variables of one side. A TypeScript runner's cache is
 * kept out of the temp folder, so the files there are the program's own.
 */
export const programEnv = (box: Sandbox, own: Readonly<Record<string, string>> = {}): Record<string, string> =>
  childEnv({
    toolchainVars: RUN_ENV_VARS,
    keyValues: currentKeyValues(),
    vars: { ...(process.platform === "win32" ? {} : { TZ: "UTC" }), LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TMP: box.tmp, TEMP: box.tmp, TMPDIR: box.tmp, HOME: box.home, USERPROFILE: box.home, ...(process.platform === "win32" ? { ...windowsFolders(box.home), ...PYTHON_UTF8 } : {}), PYTHONDONTWRITEBYTECODE: "1", TSX_DISABLE_CACHE: "1", ...box.env, ...own },
  });

/** What one run produced, after redaction and the configured normalizers. */
export interface Observation {
  /** Its output held a stack trace of a runtime, which is no part of the comparison. */
  traced?: true;
  /** Its runtime wrote warnings about itself to stderr, which are no part of the comparison either. */
  warned?: true;
  /** "0", "1", ... or "signal SIGKILL" or "timeout". */
  exit: string;
  stdout: Buffer;
  stderr: Buffer;
  effects: FileEffects;
  ms: number;
}

/** A raw run: the same fields before the normalizers, with the redaction it needs. */
export interface RawRun extends Observation {
  redaction: Redaction;
  /** The sandbox that it ran in. */
  root: string;
}

function normalizeState(s: FileState, redaction: Redaction, normalizers: readonly Normalizer[]): FileState {
  if (s.bytes === undefined) return s;
  const bytes = normalizeBytes(s.bytes, redaction, normalizers);
  if (bytes === s.bytes) return s;
  return { sha256: hash(bytes), size: bytes.length, bytes };
}

const hash = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** A tmp key from `contentsOf`: the first 12 letters of a digest, with a counter when equal content repeats. */
const TMP_KEY = /^tmp\/[0-9a-f]{12}(?:-\d+)?$/;

/** Keys files of tmp by their content again, after redaction and normalizers changed their bytes. */
function rekeyTmp(m: Map<string, FileState>): Map<string, FileState> {
  const rest: [string, FileState][] = [];
  const tmp: [string, FileState][] = [];
  for (const [p, s] of m) (TMP_KEY.test(p) ? tmp : rest).push([p, s]);
  if (tmp.length === 0) return m;
  for (const [k, s] of tmpKeys(tmp)) rest.push([k, s]);
  return new Map(rest);
}

/** The observation the comparison sees, with `normalizers` applied to output and file text. */
export function observe(raw: RawRun, normalizers: readonly Normalizer[]): Observation {
  const map = (m: Map<string, FileState>) => new Map([...m].map(([p, s]) => [p, normalizeState(s, raw.redaction, normalizers)] as const));
  const [stdout, written] = [raw.stdout, raw.stderr].map((b) => normalizeBytes(b, raw.redaction, normalizers)) as [Buffer, Buffer];
  const read = (b: Buffer, how: (text: string) => string): Buffer => (isUtf8(b) ? Buffer.from(how(b.toString("utf8")), "utf8") : b);
  const stderr = read(written, withoutWarnings);
  const [out, err] = [read(stdout, withoutTraces), read(stderr, withoutTraces)];
  return {
    ...(out.equals(stdout) && err.equals(stderr) ? {} : { traced: true as const }),
    ...(stderr.equals(written) ? {} : { warned: true as const }),
    exit: raw.exit,
    stdout: out,
    stderr: err,
    effects: { written: rekeyTmp(map(raw.effects.written)), modified: rekeyTmp(map(raw.effects.modified)), removed: raw.effects.removed },
    ms: raw.ms,
  };
}

/** Puts other files in the place of the copied ones. */
function putFiles(box: Sandbox, files: OtherFiles): void {
  for (const [path, what] of Object.entries(files)) {
    const at = join(box.cwd, ...path.split("/"));
    try {
      rmSync(at, { recursive: true, force: true });
      mkdirSync(what === "folder" ? at : dirname(at), { recursive: true });
      if (what !== "folder") writeFileSync(at, what);
    } catch (e) {
      throw new AppRefusal(`${path} cannot be written: ${(e as Error).message}`);
    }
  }
}

/**
 * Runs `argv` with the case's arguments in a sandbox that nothing has changed. It is a new one, or one of `copies`, and
 * then another one than that of `other`, a run to compare with. Throws AppRefusal when the run cannot be captured.
 */
export async function runCase(config: AppConfig, argv: readonly string[], c: AppCase & { files?: OtherFiles }, cwdRel = "", copies?: FreshCopies, other?: Pick<RawRun, "root">): Promise<RawRun> {
  const lone = loneFields(c);
  if (lone.length > 0) throw new AppUsageError(`${c.name}: ${lone.join(", ")} ${lone.length === 1 ? "holds" : "hold"} half of a surrogate pair (a lone surrogate), which UTF-8 text has no place for`);
  if (copies === undefined) return withCopies(config, (own) => runCase(config, argv, c, cwdRel, own));
  const copy = copies.take(other?.root);
  const { box } = copy;
  let left: Contents | undefined;
  try {
    putFiles(box, c.files ?? {});
    const before = c.files === undefined ? copy.before.tree : contentsOf(box).tree;
    const cwd = cwdRel === "" ? box.cwd : join(box.cwd, ...cwdRel.split("/"));
    const r = await runChild({ command: argv[0], args: [...argv.slice(1), ...c.args], cwd }, {
      stdin: inputOf(c),
      env: programEnv(box, { ...config.env, ...c.env }),
      timeoutMs: config.limits.timeoutMs,
      rawStdoutLimitBytes: OUTPUT_LIMIT,
      keepStderrBytes: OUTPUT_LIMIT,
    });
    if (r.kind === "spawn error") throw new AppRefusal(`cannot start ${argv[0]}: ${r.message}`);
    if (r.kind === "stdout limit") throw new AppRefusal(`output exceeds limits: more than ${OUTPUT_LIMIT} bytes on stdout`);
    if (r.stderrRaw.cut) throw new AppRefusal(`output exceeds limits: more than ${OUTPUT_LIMIT} bytes on stderr`);
    const stderr = r.stderrRaw.bytes;
    const after = contentsOf(box, config.limits.fileBytes);
    const effects = diffTrees(before, after.tree, config.limits);
    const redaction: Redaction = { cwd: pathForms([box.cwd]), root: pathForms([box.root]) };
    if (r.kind === "timeout")
      return { exit: "timeout", stdout: Buffer.alloc(0), stderr, effects, ms: r.elapsedMs, redaction, root: box.root };
    left = after;
    const exit = r.code !== null ? String(r.code) : `signal ${r.signal ?? "unknown"}`;
    return { exit, stdout: r.stdout, stderr, effects, ms: r.elapsedMs, redaction, root: box.root };
  } finally {
    copies.giveBack(copy, left);
  }
}

export interface BuildResult {
  ok: boolean;
  exit: string;
  /** The last 2000 characters of stderr and stdout. */
  output: string;
  ms: number;
}

/** Chooses an installed compiler that builds here, as the checks of a rewrite do. It is loaded only for a build. */
export const chooseForBuild = async (build: readonly string[]): Promise<void> => (await import("../../rewrite/toolchain.js")).chooseCompilerFor(build);

/** Runs the candidate build once in the configuration folder. */
export async function runBuild(config: AppConfig, build: readonly string[]): Promise<BuildResult> {
  const { argv } = resolveCommand(config.dir, build, "candidate.build");
  await chooseForBuild(build);
  const r = await runChild({ command: argv[0], args: argv.slice(1), cwd: config.dir }, {
    stdin: "",
    env: childEnv({ toolchainVars: BUILD_ENV_VARS, keyValues: currentKeyValues(), vars: {} }),
    timeoutMs: 300_000,
  });
  if (r.kind === "spawn error") return { ok: false, exit: "spawn error", output: r.message, ms: 0 };
  const output = ((r.kind === "exited" ? r.stdout.toString("utf8") : "") + r.stderr).slice(-2000);
  if (r.kind !== "exited") return { ok: false, exit: r.kind, output, ms: r.elapsedMs };
  return { ok: r.code === 0, exit: r.code === null ? `signal ${r.signal}` : String(r.code), output, ms: r.elapsedMs };
}
