// `rewa app record`: run the source program twice per case and keep what it
// did. A case whose two runs differ in any field after the configured
// normalizers is unstable, and the record is incomplete (exit 3). An answer of
// an earlier record takes the place of one of the two runs.
//
// Layout of the record folder, after Go Anything's app cases (MIT):
//   record.json                    status, digests, cases and their digests
//   cases/<name>.json              exit, output digests, file effects
//   cases/<name>.stdout / .stderr  output as compared
//   cases/<name>.removed           removed paths, one per line (when any)
//   cases/<name>.out/<path>        bytes of written and modified files (when stored)

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { inParallel } from "../../engine/parallel.js";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import { candidateDigest } from "../digest.js";
import { type Comparable, type Difference, compareObservations } from "./compare.js";
import { type AppCase, type AppConfig, AppUsageError, NORMALIZERS, type Normalizer, forSide, insideRel, loadAppConfig, loadCases } from "./config.js";
import { type Observation, type RawRun, type ResolvedCommand, observe, resolveCommand, runCase, withProgram } from "./run.js";
import { AppRefusal, type FileState, type FreshCopies, walkTree, withCopies } from "./snapshot.js";

export const RECORD_SCHEMA = "rewa.app-record/1";
export const CASE_SCHEMA = "rewa.app-case/1";

/** Default record folder, next to the configuration. One named `rewa.app.admin.json` is another program and keeps its record in `app-record-admin`. */
export function defaultRecordDir(config: Pick<AppConfig, "dir" | "file">): string {
  const name = basename(config.file, ".json");
  return join(config.dir, ".rewa", name === "rewa.app" ? "app-record" : `app-record-${name.replace(/^rewa\.app\./, "")}`);
}

/** The way outputs are read. A record from before stack traces and warnings of a runtime were left out is made again. */
const READING = 3;

/** What a folder named in a command may hold besides the program: installed packages, history and REWA's own records. */
const NOT_PROGRAM = ["node_modules/", ".git/", ".rewa/"];

/** Digests of the files a command names, by the word as written. A folder has one digest for all files in it. */
export function commandFiles(cmd: ResolvedCommand): Record<string, string> {
  return Object.fromEntries(Object.entries(cmd.files).map(([w, p]) => [w, statSync(p).isDirectory() ? candidateDigest(p, NOT_PROGRAM).sha256 : sha256Hex(readFileSync(p))]));
}

/** The original itself: its command with the files it names, and the fresh folders. */
interface Original {
  source: { run: string[]; cwd: string; files: Record<string, string>; env?: Record<string, string> };
  /** Fresh folder -> path in it -> digest. */
  fresh: Record<string, Record<string, string>>;
}

function original(config: AppConfig, source: ResolvedCommand): Original {
  const { env } = forSide(config, "source");
  return {
    source: { run: config.source.run, cwd: config.source.cwd, files: commandFiles(source), ...(Object.keys(env).length === 0 ? {} : { env }) },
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
    reading: READING,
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
  env?: Record<string, string>;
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
  /** The runtime wrote warnings about itself, which are not stored. */
  warned?: true;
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
  source: Original["source"] & { node: string };
  /** A record from before 0.3.0-beta.2 has none, and its answers are not kept. */
  fresh?: Original["fresh"];
  reading?: number;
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
  /** Recorded cases whose answer comes from the earlier record. */
  kept: number;
  /** Unchanged cases to which the original has another answer now. */
  changed: string[];
  unstable: Unstable[];
  refused: { case: string; reason: string }[];
  ms: number;
}

const sideState = (s: FileState): StoredFile => ({ sha256: s.sha256, size: s.size, stored: s.bytes !== undefined });

/** Everything that stands in the record about one case: these endings behind its name. */
const CASE_FILES = [".json", ".stdout", ".stderr", ".removed", ".out"];
const removeCase = (dir: string, name: string): void => CASE_FILES.forEach((end) => rmSync(join(dir, "cases", name + end), { recursive: true, force: true }));

function storeCase(dir: string, c: AppCase, o: Observation): StoredCase {
  removeCase(dir, c.name);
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
    ...(c.env === undefined ? {} : { env: c.env }),
    ...(c.stdin === undefined ? {} : { stdin: c.stdin }),
    ...(c.stdinBase64 === undefined ? {} : { stdinBase64: c.stdinBase64 }),
    exit: o.exit,
    stdout: { sha256: sha256Hex(o.stdout), size: o.stdout.length },
    stderr: { sha256: sha256Hex(o.stderr), size: o.stderr.length },
    written: files(o.effects.written),
    modified: files(o.effects.modified),
    removed: o.effects.removed,
    ...(o.traced ? { traced: true } : {}),
    ...(o.warned ? { warned: true } : {}),
  };
  writeFileSync(base + ".json", JSON.stringify(stored, null, 2) + "\n");
  return stored;
}

/** An answer of an earlier record. */
interface Answer {
  sha256: string;
  expected: Comparable;
  ms?: number;
}

/** The answers in `out` to cases that are as they were, by name. None when the original, the settings or the way to read outputs changed. */
function earlierAnswers(out: string, config: AppConfig, now: Original, cases: readonly AppCase[]): Map<string, Answer> {
  const answers = new Map<string, Answer>();
  const old = readJson(join(out, "record.json")) as RecordFile | undefined;
  if (old?.schema !== RECORD_SCHEMA || old.reading !== READING || !Array.isArray(old.cases)) return answers;
  if (canonicalDigest([sourceIn(old), old.normalize, old.limits]) !== canonicalDigest([now.source, config.normalize, config.limits])) return answers;
  const digests = new Map(old.cases.map((c) => [c.name, c.sha256]));
  for (const c of cases) {
    const sha256 = digests.get(c.name);
    if (sha256 === undefined) continue;
    try {
      const { stored, expected } = loadStoredCase(out, c.name, sha256);
      const ms = old.times?.[c.name];
      if (canonicalDigest(caseOf(stored)) === canonicalDigest(caseOf(c))) answers.set(c.name, { sha256, expected, ...(ms === undefined ? {} : { ms }) });
    } catch (e) {
      if (!(e instanceof AppRefusal)) throw e;
    }
  }
  return answers;
}

/** The original as a record describes it. */
const sourceIn = ({ source: { node: _node, ...source } }: RecordFile): Original["source"] => source;

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
};

/** Writes a file in one step: who stops the program in between leaves the old one. */
function replaceFile(file: string, text: string): void {
  writeFileSync(`${file}.new`, text);
  try {
    renameSync(`${file}.new`, file);
  } catch {
    // Another program reads it at this moment.
    writeFileSync(file, text);
    rmSync(`${file}.new`, { force: true });
  }
}

const MOST_NAMED = 3;

/** What is different from the time of the record, in words: `data/in.txt changed`. */
export function changesSince(record: RecordFile, config: AppConfig, source: ResolvedCommand): string {
  const now = original(config, source);
  const flat = (o: Pick<Original, "source" | "fresh">): Map<string, string> => new Map([...Object.entries(o.source.files), ...Object.entries(o.fresh).flatMap(([f, files]) => Object.entries(files).map(([p, sha]) => [`${f}/${p}`, sha] as const))]);
  if (JSON.stringify([record.source.run, record.source.cwd]) !== JSON.stringify([now.source.run, now.source.cwd])) return "the command of the original changed";
  if (canonicalDigest(record.source.env ?? {}) !== canonicalDigest(now.source.env ?? {})) return "the variables of the original changed";
  if (record.fresh === undefined) return "the original, its files or the fresh folders changed";
  const [before, after] = [flat({ source: record.source, fresh: record.fresh }), flat(now)];
  const all = [
    ...[...before].flatMap(([p, sha]) => (after.get(p) === sha ? [] : [`${p} ${after.has(p) ? "changed" : "is gone"}`])),
    ...[...after.keys()].filter((p) => !before.has(p)).map((p) => `${p} is new`),
  ];
  if (all.length === 0) return record.reading === READING ? "the cases or the settings changed" : "the record comes from another version of REWA";
  return `${all.slice(0, MOST_NAMED).join(", ")}${all.length > MOST_NAMED ? ` and ${all.length - MOST_NAMED} more` : ""}`;
}

/** Whether the original is the same and the fresh folders only got more files. */
export function onlyNewFiles(record: RecordFile, config: AppConfig, source: ResolvedCommand): boolean {
  const now = original(config, source);
  return canonicalDigest(sourceIn(record)) === canonicalDigest(now.source) && record.fresh !== undefined &&
    Object.entries(record.fresh).every(([f, old]) => Object.entries(old).every(([p, sha]) => now.fresh[f]?.[p] === sha));
}

/** Clears `out` of all but the answers that stay. Refuses a folder that is no record, unless it is `own`, the one that only REWA writes. */
function prepareOut(config: AppConfig, out: string, own: boolean, stays: (name: string) => boolean): void {
  for (const f of config.fresh) {
    const rel = insideRel(join(config.dir, ...f.split("/")), out);
    if (rel !== undefined) throw new AppUsageError(`--out ${out} is inside the fresh folder ${f}; every sandbox would copy it`);
  }
  if (existsSync(out)) {
    const ours = own || (readJson(join(out, "record.json")) as RecordFile | undefined)?.schema === RECORD_SCHEMA;
    if (!ours && readdirSync(out).length > 0) throw new AppUsageError(`--out ${out} exists and is not a REWA app record; choose an empty or new folder`);
    for (const f of readdirSync(out)) if (f !== "cases") rmSync(join(out, f), { recursive: true, force: true });
  }
  mkdirSync(join(out, "cases"), { recursive: true });
  for (const f of readdirSync(join(out, "cases"))) if (!CASE_FILES.some((end) => f.endsWith(end) && stays(f.slice(0, -end.length)))) rmSync(join(out, "cases", f), { recursive: true, force: true });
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

/** Without `two` the first run gave the answer of the earlier record. */
type Runs = { one: RawRun; two?: RawRun } | { refusal: string };

interface Asking {
  earlier: ReadonlyMap<string, Answer>;
  /** Called for each case as soon as its runs count, and once more when all run alone. */
  done(c: AppCase, runs: Runs): void;
  /** Called before these cases run again alone. */
  alone(again: readonly AppCase[]): void;
}

/** So many failing cases, and as many others, run once more alone after all have run beside others. */
const ALONE = 5;
const evenly = <T>(list: readonly T[], most: number): T[] => list.filter((_, i) => Math.floor((i * most) / list.length) !== Math.floor(((i - 1) * most) / list.length));

/**
 * Both runs of every case, several cases at a time. A case that looks unstable,
 * timed out or was refused beside others is run again alone, in new copies of
 * the fresh folders; when that settles one, the program disturbs itself (a
 * port, a shared file) and all run alone. Beside others it may also say twice
 * that the port is in use, so a few cases have to give the same answer alone.
 */
async function askAll(settings: AppConfig, argv: readonly string[], cases: readonly AppCase[], { earlier, done, alone }: Asking): Promise<void> {
  const config = forSide(settings, "source");
  const ask = async (c: AppCase, copies?: FreshCopies): Promise<Runs> => {
    try {
      const one = await runCase(config, argv, c, config.source.cwd, copies);
      const before = earlier.get(c.name);
      if (before !== undefined && compareObservations(before.expected, observe(one, config.normalize), ["before", "now"]).length === 0) return { one };
      return { one, two: await runCase(config, argv, c, config.source.cwd, copies, one) };
    } catch (e) {
      if (!(e instanceof AppRefusal)) throw e;
      return { refusal: e.message };
    }
  };
  const settled = (r: Runs): boolean =>
    !("refusal" in r) && (r.two === undefined || (r.one.exit !== "timeout" && r.two.exit !== "timeout" &&
    compareObservations(observe(r.one, config.normalize), observe(r.two, config.normalize), ["run 1", "run 2"]).length === 0));
  const doubtful = new Set<AppCase>();
  const answered = new Map<AppCase, Observation>();
  await withCopies(config, (copies) => inParallel(cases, async (c) => {
    const runs = await ask(c, copies);
    if (!settled(runs)) return void doubtful.add(c);
    if (!("refusal" in runs) && runs.two !== undefined) answered.set(c, observe(runs.one, config.normalize));
    done(c, runs);
  }));
  let disturbed = false;
  for (const c of doubtful) {
    const runs = await ask(c);
    disturbed ||= settled(runs);
    done(c, runs);
  }
  if (!disturbed && cases.length > 1) {
    const failing = (c: AppCase): boolean => answered.get(c)!.exit !== "0";
    const few = [...evenly([...answered.keys()].filter(failing), ALONE), ...evenly([...answered.keys()].filter((c) => !failing(c)), ALONE)];
    disturbed = await withCopies(config, async (copies) => {
      for (const c of few) {
        const alone = await runCase(config, argv, c, config.source.cwd, copies).catch((e: unknown) => {
          if (e instanceof AppRefusal) return undefined;
          throw e;
        });
        if (alone === undefined || compareObservations(answered.get(c)!, observe(alone, config.normalize), ["beside others", "alone"]).length > 0) return true;
      }
      return false;
    });
  }
  if (!disturbed) return;
  const again = cases.filter((c) => !doubtful.has(c));
  alone(again);
  for (const c of again) done(c, await ask(c));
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
  /** Records every case again and keeps no answer of an earlier record. */
  fresh?: boolean;
  /**
   * Keeps earlier answers without a run while no file of the command and no fresh file changed, as a replay trusts
   * them. Without it the original answers each old case once: it may load files that its command does not name.
   */
  trust?: boolean;
  /** Called after each case, with the number of finished ones. */
  onCase?: (done: number, total: number) => void;
  log?: (line: string) => void;
  now?: () => Date;
}

/** What a case gave: an answer, which is in the record now, or the reason why there is none. */
type Result = { sha256: string; ms?: number; is: "kept" | "changed" | "new" } | { unstable: Unstable } | { refused: string };

/** An unfinished record is written this often, for somebody who stops the command and starts it again. */
const SAVE_MS = 1_000;

export async function recordApp(o: RecordOptions): Promise<RecordOutcome> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadAppConfig(o.configPath);
  const cases = loadCases(config);
  const source = resolveCommand(config.dir, config.source.run, "source.run");
  const out = o.out === undefined ? defaultRecordDir(config) : resolve(o.out);
  const recordFile = join(out, "record.json");
  const now = original(config, source);
  const inputs = { inputsSha256: inputsDigest(config, source), originalSha256: canonicalDigest(now) };
  const earlier = o.fresh === true ? new Map<string, Answer>() : earlierAnswers(out, config, now, cases);
  const trusted = o.trust === true && (readJson(recordFile) as RecordFile | undefined)?.originalSha256 === inputs.originalSha256;
  prepareOut(config, out, o.out === undefined, (name) => earlier.has(name));

  const results = new Map<string, Result>();
  const kept = ({ sha256, ms }: Answer, now?: number): Result => ((time) => ({ sha256, is: "kept", ...(time === undefined ? {} : { ms: time }) }))(ms ?? now);
  /** The record of the cases that are done, in the order of the cases file. */
  const write = (finished: boolean): RecordFile => {
    const all = cases.flatMap((c) => ((r) => (r === undefined ? [] : [{ name: c.name, r }]))(results.get(c.name)));
    const stored = all.flatMap(({ name, r }) => ("sha256" in r ? [{ name, sha256: r.sha256 }] : []));
    const unstable = all.flatMap(({ r }) => ("unstable" in r ? [r.unstable] : []));
    const refused = all.flatMap(({ name, r }) => ("refused" in r ? [{ case: name, reason: r.refused }] : []));
    const record: RecordFile = {
      schema: RECORD_SCHEMA,
      status: finished && stored.length === cases.length ? "complete" : "incomplete",
      createdAt: (o.now ?? (() => new Date()))().toISOString(),
      rewa: rewaVersion(),
      ...inputs,
      source: { ...now.source, node: process.version },
      fresh: now.fresh,
      reading: READING,
      normalize: config.normalize,
      limits: config.limits,
      cases: stored,
      casesSha256: canonicalDigest(stored),
      times: Object.fromEntries(all.flatMap(({ name, r }) => ("sha256" in r && r.ms !== undefined ? [[name, r.ms]] : []))),
      unstable,
      refused,
    };
    replaceFile(recordFile, JSON.stringify(record, null, 2) + "\n");
    return record;
  };

  /** Keeps the answer of a case, or the reason why it has none. */
  const judge = (c: AppCase, runs: Runs): Result => {
    if ("refusal" in runs) return { refused: runs.refusal };
    const { one, two } = runs;
    if (two === undefined) return kept(earlier.get(c.name)!, one.ms);
    if (one.exit === "timeout" || two.exit === "timeout") return { refused: `the source did not finish within ${config.limits.timeoutMs} ms` };
    const a = observe(one, config.normalize);
    const diffs: Difference[] = compareObservations(a, observe(two, config.normalize), ["run 1", "run 2"]);
    if (diffs.length > 0) {
      const hint = stabilizingHint(config, one, two);
      return { unstable: { case: c.name, witness: diffs[0].witness, ...(hint ? { hint } : {}) } };
    }
    return { sha256: canonicalDigest(storeCase(out, c, a)), ms: Math.min(one.ms, two.ms), is: earlier.has(c.name) ? "changed" : "new" };
  };

  if (trusted) for (const [name, a] of earlier) results.set(name, kept(a));
  const asked = cases.filter((c) => !results.has(c.name));
  write(false);
  let saved = Date.now();
  await withProgram(source.argv, (argv) => askAll(config, argv, asked, {
    earlier,
    done(c, runs) {
      const r = judge(c, runs);
      results.set(c.name, r);
      if (!("sha256" in r)) removeCase(out, c.name);
      if (Date.now() - saved >= SAVE_MS) {
        write(false);
        saved = Date.now();
      }
      o.onCase?.(results.size, cases.length);
    },
    alone(again) {
      log("the cases disturb each other when several run at once: each one runs alone now");
      for (const c of again) results.delete(c.name);
    },
  }));

  const { status, cases: stored, unstable, refused } = write(true);
  for (const u of unstable) log(`${u.case}: unstable (${u.witness})`);
  for (const r of refused) log(`${r.case}: refused (${r.reason})`);
  const names = (is: string): string[] => cases.map((c) => c.name).filter((name) => ((r) => r !== undefined && "is" in r && r.is === is)(results.get(name)));
  return {
    status,
    exitCode: status === "complete" ? 0 : 3,
    dir: out,
    recordFile,
    total: cases.length,
    recorded: stored.length,
    kept: names("kept").length,
    changed: names("changed"),
    unstable,
    refused,
    ms: Date.now() - started,
  };
}

/** The case as it was recorded, for one that the cases file no longer has. */
export const caseOf = ({ name, args, env, stdin, stdinBase64 }: AppCase): AppCase => ({ name, args, ...(env === undefined ? {} : { env }), ...(stdin === undefined ? {} : { stdin }), ...(stdinBase64 === undefined ? {} : { stdinBase64 }) });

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
