// `rewa app record`: run the source program twice per case and keep what it
// did. A case whose two runs differ in any field after the configured
// normalizers is unstable, and the record is incomplete (exit 3).
//
// Layout of the record folder, after Go Anything's app cases (MIT):
//   record.json                    status, digests, cases and their digests
//   cases/<name>.json              exit, output digests, file effects
//   cases/<name>.stdout / .stderr  output as compared
//   cases/<name>.removed           removed paths, one per line (when any)
//   cases/<name>.out/<path>        bytes of written and modified files (when stored)

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { inParallel } from "../../engine/parallel.js";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import { candidateDigest } from "../digest.js";
import { type Comparable, type Difference, compareObservations } from "./compare.js";
import { type AppCase, type AppConfig, AppUsageError, NORMALIZERS, type Normalizer, insideRel, loadAppConfig, loadCases } from "./config.js";
import { type Observation, type RawRun, type ResolvedCommand, observe, resolveCommand, runCase, withProgram } from "./run.js";
import { AppRefusal, type FileState, walkTree } from "./snapshot.js";

export const RECORD_SCHEMA = "rewa.app-record/1";
export const CASE_SCHEMA = "rewa.app-case/1";

/** Default record folder, next to the configuration. One named `rewa.app.admin.json` is another program and keeps its record in `app-record-admin`. */
export function defaultRecordDir(config: Pick<AppConfig, "dir" | "file">): string {
  const name = basename(config.file, ".json");
  return join(config.dir, ".rewa", name === "rewa.app" ? "app-record" : `app-record-${name.replace(/^rewa\.app\./, "")}`);
}

/** What a folder named in a command may hold besides the program: installed packages, history and REWA's own records. */
const NOT_PROGRAM = ["node_modules/", ".git/", ".rewa/"];

/** Digests of the files a command names, by the word as written. A folder has one digest for all files in it. */
export function commandFiles(cmd: ResolvedCommand): Record<string, string> {
  return Object.fromEntries(Object.entries(cmd.files).map(([w, p]) => [w, statSync(p).isDirectory() ? candidateDigest(p, NOT_PROGRAM).sha256 : sha256Hex(readFileSync(p))]));
}

/** The original itself: its command with the files it names, and the fresh folders. */
function original(config: AppConfig, source: ResolvedCommand): { source: object; fresh: object } {
  return {
    source: { run: config.source.run, cwd: config.source.cwd, files: commandFiles(source) },
    fresh: Object.fromEntries(config.fresh.map((f) => [f, Object.fromEntries([...walkTree(join(config.dir, ...f.split("/")), -1)].map(([p, s]) => [p, s.sha256]))])),
  };
}

/** Changes when the original does, and not when only the cases, the normalizers or the limits do. */
export const originalDigest = (config: AppConfig, source: ResolvedCommand): string => canonicalDigest(original(config, source));

/**
 * Digest of everything the recorded expectations depend on: the source
 * command and its files, the fresh folders, the cases file, the normalizers
 * and the limits. The candidate section is not part of it.
 */
export function inputsDigest(config: AppConfig, source: ResolvedCommand): string {
  return canonicalDigest({
    // The way outputs are read: a record from before stack traces were left out is made again.
    reading: 2,
    ...original(config, source),
    cases: sha256Hex(readFileSync(config.casesFile)),
    normalize: config.normalize,
    limits: config.limits,
  });
}

export interface StoredFile {
  sha256: string;
  size: number;
  stored: boolean;
}

export interface StoredCase {
  schema: typeof CASE_SCHEMA;
  name: string;
  args: string[];
  stdin?: string;
  stdinBase64?: string;
  exit: string;
  stdout: { sha256: string; size: number };
  stderr: { sha256: string; size: number };
  written: Record<string, StoredFile>;
  modified: Record<string, StoredFile>;
  removed: string[];
  /** The output held a stack trace, which is not stored. */
  traced?: true;
}

export interface Unstable {
  case: string;
  witness: string;
  hint?: string;
}

export interface RecordFile {
  schema: typeof RECORD_SCHEMA;
  status: "complete" | "incomplete";
  createdAt: string;
  rewa: string;
  inputsSha256: string;
  /** Of the original alone; a record from before 0.3.0-beta.1 has none. */
  originalSha256?: string;
  source: { run: string[]; cwd: string; files: Record<string, string>; node: string };
  normalize: Normalizer[];
  limits: AppConfig["limits"];
  cases: { name: string; sha256: string }[];
  casesSha256: string;
  /** Milliseconds of each case. They say how many extra cases a replay runs. */
  times?: Record<string, number>;
  unstable: Unstable[];
  refused: { case: string; reason: string }[];
}

export interface RecordOutcome {
  status: "complete" | "incomplete";
  exitCode: 0 | 3;
  dir: string;
  recordFile: string;
  total: number;
  recorded: number;
  unstable: Unstable[];
  refused: { case: string; reason: string }[];
  ms: number;
}

const sideState = (s: FileState): StoredFile => ({ sha256: s.sha256, size: s.size, stored: s.bytes !== undefined });

function storeCase(dir: string, c: AppCase, o: Observation): StoredCase {
  const base = join(dir, "cases", c.name);
  writeFileSync(base + ".stdout", o.stdout);
  writeFileSync(base + ".stderr", o.stderr);
  if (o.effects.removed.length > 0) writeFileSync(base + ".removed", o.effects.removed.map((p) => p + "\n").join(""));
  for (const m of [o.effects.written, o.effects.modified]) {
    for (const [p, s] of m) {
      if (s.bytes === undefined) continue;
      const target = join(base + ".out", ...p.split("/"));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, s.bytes);
    }
  }
  const files = (m: Map<string, FileState>) => Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, s]) => [p, sideState(s)]));
  const stored: StoredCase = {
    schema: CASE_SCHEMA,
    name: c.name,
    args: c.args,
    ...(c.stdin === undefined ? {} : { stdin: c.stdin }),
    ...(c.stdinBase64 === undefined ? {} : { stdinBase64: c.stdinBase64 }),
    exit: o.exit,
    stdout: { sha256: sha256Hex(o.stdout), size: o.stdout.length },
    stderr: { sha256: sha256Hex(o.stderr), size: o.stderr.length },
    written: files(o.effects.written),
    modified: files(o.effects.modified),
    removed: o.effects.removed,
    ...(o.traced ? { traced: true } : {}),
  };
  writeFileSync(base + ".json", JSON.stringify(stored, null, 2) + "\n");
  return stored;
}

/** Clears `out` when it is empty or an earlier record; refuses any other folder. */
function prepareOut(config: AppConfig, out: string): void {
  for (const f of config.fresh) {
    const rel = insideRel(join(config.dir, ...f.split("/")), out);
    if (rel !== undefined) throw new AppUsageError(`--out ${out} is inside the fresh folder ${f}; every sandbox would copy it`);
  }
  if (existsSync(out)) {
    const marker = join(out, "record.json");
    let ours = false;
    try {
      ours = (JSON.parse(readFileSync(marker, "utf8")) as { schema?: unknown }).schema === RECORD_SCHEMA;
    } catch {
      ours = false;
    }
    if (!ours && readdirSync(out).length > 0) throw new AppUsageError(`--out ${out} exists and is not a REWA app record; choose an empty or new folder`);
    rmSync(out, { recursive: true, force: true });
  }
  mkdirSync(join(out, "cases"), { recursive: true });
}

export function rewaVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string };
  return pkg.version;
}

/** Normalizers, beyond the configured ones, that make two differing runs equal. */
function stabilizingHint(config: AppConfig, one: Parameters<typeof observe>[0], two: Parameters<typeof observe>[0]): string | undefined {
  const missing = NORMALIZERS.filter((n) => !config.normalize.includes(n));
  const tries: Normalizer[][] = [...missing.map((n) => [n]), missing];
  for (const extra of tries) {
    if (extra.length === 0) continue;
    const list = [...config.normalize, ...extra];
    if (compareObservations(observe(one, list), observe(two, list), ["run 1", "run 2"]).length === 0)
      return `add ${extra.map((n) => JSON.stringify(n)).join(", ")} to "normalize" in the configuration`;
  }
  return undefined;
}

type Runs = { one: RawRun; two: RawRun } | { refusal: string };

/**
 * Both runs of every case, several cases at a time. A case that looks unstable,
 * timed out or was refused beside others is run again alone; when that settles
 * one, the program disturbs itself (a port, a shared file) and all run alone.
 */
async function runTwice(config: AppConfig, argv: readonly string[], cases: readonly AppCase[]): Promise<Runs[]> {
  const twice = async (c: AppCase): Promise<Runs> => {
    try {
      const one = await runCase(config, argv, c, config.source.cwd);
      return { one, two: await runCase(config, argv, c, config.source.cwd) };
    } catch (e) {
      if (!(e instanceof AppRefusal)) throw e;
      return { refusal: e.message };
    }
  };
  const settled = (r: Runs): boolean =>
    !("refusal" in r) && r.one.exit !== "timeout" && r.two.exit !== "timeout" &&
    compareObservations(observe(r.one, config.normalize), observe(r.two, config.normalize), ["run 1", "run 2"]).length === 0;
  const runs = await inParallel(cases, twice);
  const doubtful = [...runs.keys()].filter((i) => !settled(runs[i]));
  for (const i of doubtful) runs[i] = await twice(cases[i]);
  if (doubtful.some((i) => settled(runs[i]))) {
    for (const i of runs.keys()) if (!doubtful.includes(i)) runs[i] = await twice(cases[i]);
  }
  return runs;
}

/** Whether a folder holds a finished record. An unfinished one proves nothing, so a replay may record again over it; a finished one is never replaced, because the source may have been changed since. */
export function hasRecord(dir: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(dir, "record.json"), "utf8")) as { status?: unknown }).status !== "incomplete";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/** The first cases that kept a record from finishing, with what to do about them. */
export const recordProblems = (r: { unstable?: { case?: string; flow?: string; witness: string; hint?: string }[]; refused?: { case?: string; flow?: string; reason: string }[] }): string =>
  [
    ...(r.unstable ?? []).map((u) => `${u.case ?? u.flow} is unstable: ${u.witness}${u.hint ? ` (${u.hint})` : ""}`),
    ...(r.refused ?? []).map((x) => `${x.case ?? x.flow} was refused: ${x.reason}`),
  ].slice(0, 3).join("; ").slice(0, 600);

export interface RecordOptions {
  configPath: string;
  out?: string;
  log?: (line: string) => void;
  now?: () => Date;
}

export async function recordApp(o: RecordOptions): Promise<RecordOutcome> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadAppConfig(o.configPath);
  const cases = loadCases(config);
  const source = resolveCommand(config.dir, config.source.run, "source.run");
  const out = o.out === undefined ? defaultRecordDir(config) : resolve(o.out);
  prepareOut(config, out);
  const stored: { name: string; sha256: string }[] = [];
  const unstable: Unstable[] = [];
  const refused: { case: string; reason: string }[] = [];
  const times: Record<string, number> = {};
  for (const [i, runs] of (await withProgram(source.argv, (argv) => runTwice(config, argv, cases))).entries()) {
    const c = cases[i];
    if ("refusal" in runs) {
      refused.push({ case: c.name, reason: runs.refusal });
      log(`${c.name}: refused (${runs.refusal})`);
      continue;
    }
    const { one, two } = runs;
    if (one.exit === "timeout" || two.exit === "timeout") {
      refused.push({ case: c.name, reason: `the source did not finish within ${config.limits.timeoutMs} ms` });
      log(`${c.name}: refused (timeout)`);
      continue;
    }
    const a = observe(one, config.normalize);
    const b = observe(two, config.normalize);
    const diffs: Difference[] = compareObservations(a, b, ["run 1", "run 2"]);
    if (diffs.length > 0) {
      const hint = stabilizingHint(config, one, two);
      unstable.push({ case: c.name, witness: diffs[0].witness, ...(hint ? { hint } : {}) });
      log(`${c.name}: unstable (${diffs[0].witness})`);
      continue;
    }
    const s = storeCase(out, c, a);
    stored.push({ name: c.name, sha256: canonicalDigest(s) });
    times[c.name] = Math.min(one.ms, two.ms);
    log(`${c.name}: recorded`);
  }
  const status = unstable.length === 0 && refused.length === 0 ? "complete" : "incomplete";
  const record: RecordFile = {
    schema: RECORD_SCHEMA,
    status,
    createdAt: (o.now ?? (() => new Date()))().toISOString(),
    rewa: rewaVersion(),
    inputsSha256: inputsDigest(config, source),
    originalSha256: originalDigest(config, source),
    source: { run: config.source.run, cwd: config.source.cwd, files: commandFiles(source), node: process.version },
    normalize: config.normalize,
    limits: config.limits,
    cases: stored,
    casesSha256: canonicalDigest(stored),
    times,
    unstable,
    refused,
  };
  const recordFile = join(out, "record.json");
  writeFileSync(recordFile, JSON.stringify(record, null, 2) + "\n");
  return {
    status,
    exitCode: status === "complete" ? 0 : 3,
    dir: out,
    recordFile,
    total: cases.length,
    recorded: stored.length,
    unstable,
    refused,
    ms: Date.now() - started,
  };
}

/** The case as it was recorded, for one that the cases file no longer has. */
export const caseOf = ({ name, args, stdin, stdinBase64 }: StoredCase): AppCase => ({ name, args, ...(stdin === undefined ? {} : { stdin }), ...(stdinBase64 === undefined ? {} : { stdinBase64 }) });

/** A recorded case as the comparison reads it. Throws AppRefusal when a record file changed. */
export function loadStoredCase(dir: string, name: string, sha256: string): { stored: StoredCase; expected: Comparable } {
  const base = join(dir, "cases", name);
  let stored: StoredCase;
  try {
    stored = JSON.parse(readFileSync(base + ".json", "utf8")) as StoredCase;
  } catch {
    throw new AppRefusal(`the record has no readable case ${name}`);
  }
  if (canonicalDigest(stored) !== sha256 || stored.schema !== CASE_SCHEMA || stored.name !== name)
    throw new AppRefusal(`record case ${name} changed after recording`);
  const read = (file: string, want: string): Buffer => {
    let b: Buffer;
    try {
      b = readFileSync(file);
    } catch {
      throw new AppRefusal(`record file ${file} is missing`);
    }
    if (sha256Hex(b) !== want) throw new AppRefusal(`record file ${file} changed after recording`);
    return b;
  };
  const files = (m: Record<string, StoredFile>) =>
    new Map(Object.entries(m).map(([p, s]) => [p, { sha256: s.sha256, size: s.size, ...(s.stored ? { bytes: read(join(base + ".out", ...p.split("/")), s.sha256) } : {}) }] as const));
  return {
    stored,
    expected: {
      exit: stored.exit,
      stdout: read(base + ".stdout", stored.stdout.sha256),
      stderr: read(base + ".stderr", stored.stderr.sha256),
      effects: { written: files(stored.written), modified: files(stored.modified), removed: stored.removed },
    },
  };
}
