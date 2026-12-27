// `rewa app drift`: does the app record still describe the source, and does
// the candidate still match it? Runs the source and the candidate on every
// recorded case and lists the cases whose answers changed, with a verdict per
// case. Unlike replay, drift runs on a stale record: that is what it is for.
//
// Verdicts and layout after Go Anything internal/drift/drift.go @ 7c8b43b and
// Rust Anything src/drift.rs @ 54160af (MIT).

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalDigest } from "../canonical.js";
import { type AppField, type Difference, compareObservations } from "./compare.js";
import { loadAppConfig, loadCases } from "./config.js";
import { RECORD_SCHEMA, type RecordFile, defaultRecordDir, inputsDigest, loadStoredCase } from "./record.js";
import { type BuildResult, observe, resolveCommand, runBuild, runCase, withProgram } from "./run.js";
import { AppRefusal } from "./snapshot.js";

export const DRIFT_SCHEMA = "rewa.app-drift/1";

export const VERDICTS = {
  sourceChanged: "source changed",
  bothDiffer: "source and candidate both differ",
  candidateStillOld: "source changed, candidate still old",
  candidateRegression: "candidate regression",
} as const;

export interface Drifted {
  case: string;
  args: string[];
  fields: AppField[];
  witness: string;
  verdict: (typeof VERDICTS)[keyof typeof VERDICTS];
}

export interface DriftOutcome {
  schema: typeof DRIFT_SCHEMA;
  /** passed: no drift; failed: a case changed; incomplete: the record cannot be read. */
  decision: "passed" | "failed" | "incomplete";
  exitCode: 0 | 1 | 3;
  reason?: string;
  config: string;
  recorded: string;
  /** The source command, its files, the cases, the normalizers or the limits changed since recording, so replay refuses the record. */
  stale: boolean;
  cases: number;
  /** Cases where the source no longer gives the recorded answer. */
  changed: Drifted[];
  /** Cases where the candidate no longer gives the recorded answer; empty with sourceOnly. */
  failing: Drifted[];
  candidateChecked: boolean;
  build?: BuildResult;
  ms: number;
}

export interface DriftOptions {
  configPath: string;
  recorded?: string;
  /** Run only the source, not the candidate. */
  sourceOnly?: boolean;
  log?: (line: string) => void;
}

function readRecord(dir: string): RecordFile {
  const file = join(dir, "record.json");
  if (!existsSync(file)) throw new AppRefusal(`no app record in ${dir}; run rewa app record first`);
  let r: RecordFile;
  try {
    r = JSON.parse(readFileSync(file, "utf8")) as RecordFile;
  } catch {
    throw new AppRefusal(`${file} is not JSON`);
  }
  if (r.schema !== RECORD_SCHEMA || !Array.isArray(r.cases)) throw new AppRefusal(`${file} is not a ${RECORD_SCHEMA} file`);
  if (r.status !== "complete") throw new AppRefusal("the record is incomplete; record again before checking drift");
  if (canonicalDigest(r.cases) !== r.casesSha256) throw new AppRefusal("record.json cases changed after recording");
  return r;
}

const summary = (d: Difference[]): { fields: AppField[]; witness: string } => ({ fields: [...new Set(d.map((x) => x.field))], witness: d[0]?.witness ?? "" });

export async function driftApp(o: DriftOptions): Promise<DriftOutcome> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadAppConfig(o.configPath);
  const recorded = o.recorded === undefined ? defaultRecordDir(config) : resolve(o.recorded);
  const base = { schema: DRIFT_SCHEMA, config: config.file, recorded } as const;
  const source = resolveCommand(config.dir, config.source.run, "source.run");
  let record: RecordFile;
  try {
    record = readRecord(recorded);
  } catch (e) {
    if (!(e instanceof AppRefusal)) throw e;
    return { ...base, decision: "incomplete", exitCode: 3, reason: e.message, stale: false, cases: 0, changed: [], failing: [], candidateChecked: false, ms: Date.now() - started };
  }
  const stale = inputsDigest(config, source) !== record.inputsSha256;
  const cases = loadCases(config);

  let build: BuildResult | undefined;
  let candidate: ReturnType<typeof resolveCommand> | undefined;
  if (o.sourceOnly !== true) {
    if (config.candidate.build !== undefined) {
      build = await runBuild(config, config.candidate.build);
      log(`build: ${build.ok ? "ok" : "failed"} (${build.ms} ms)`);
    }
    if (build === undefined || build.ok) candidate = resolveCommand(config.dir, config.candidate.run, "candidate.run");
  }

  const changed: Drifted[] = [];
  const failing: Drifted[] = [];
  const run = async (argv: readonly string[], c: Parameters<typeof runCase>[2], expected: Parameters<typeof compareObservations>[0], who: string): Promise<Difference[]> => {
    try {
      return compareObservations(expected, observe(await runCase(config, argv, c, config.source.cwd), config.normalize), ["recorded", who]);
    } catch (e) {
      if (!(e instanceof AppRefusal)) throw e;
      return [{ field: "exit", witness: `${who} run refused: ${e.message}` }];
    }
  };
  const each = async (entry: RecordFile["cases"][number], sourceArgv: readonly string[], candidateArgv: readonly string[] | undefined): Promise<DriftOutcome | undefined> => {
    let stored: ReturnType<typeof loadStoredCase>;
    try {
      stored = loadStoredCase(recorded, entry.name, entry.sha256);
    } catch (e) {
      if (!(e instanceof AppRefusal)) throw e;
      return { ...base, decision: "incomplete", exitCode: 3, reason: e.message, stale, cases: record.cases.length, changed, failing, candidateChecked: candidate !== undefined, ...(build ? { build } : {}), ms: Date.now() - started };
    }
    const c = cases.find((x) => x.name === entry.name) ?? { name: entry.name, args: stored.stored.args, ...(stored.stored.stdin === undefined ? {} : { stdin: stored.stored.stdin }) };
    const src = await run(sourceArgv, c, stored.expected, "source");
    const cand = candidateArgv === undefined ? undefined : await run(candidateArgv, c, stored.expected, "candidate");
    if (src.length > 0) {
      const verdict = cand === undefined ? VERDICTS.sourceChanged : cand.length > 0 ? VERDICTS.bothDiffer : VERDICTS.candidateStillOld;
      changed.push({ case: c.name, args: c.args, ...summary(src), verdict });
    }
    if (cand !== undefined && cand.length > 0) {
      failing.push({ case: c.name, args: c.args, ...summary(cand), verdict: src.length > 0 ? VERDICTS.bothDiffer : VERDICTS.candidateRegression });
    }
    log(`${c.name}: source ${src.length === 0 ? "same" : "changed"}${cand === undefined ? "" : `, candidate ${cand.length === 0 ? "same" : "differs"}`}`);
    return undefined;
  };
  const all = async (sourceArgv: readonly string[], candidateArgv?: readonly string[]): Promise<DriftOutcome | undefined> => {
    for (const entry of record.cases) {
      const stopped = await each(entry, sourceArgv, candidateArgv);
      if (stopped !== undefined) return stopped;
    }
    return undefined;
  };
  const stopped = await withProgram(source.argv, (s) => (candidate === undefined ? all(s) : withProgram(candidate.argv, (c) => all(s, c))));
  if (stopped !== undefined) return stopped;
  if (build !== undefined && !build.ok) {
    failing.push({ case: "(build)", args: config.candidate.build ?? [], fields: ["exit"], witness: `the candidate build failed (exit ${build.exit})`, verdict: VERDICTS.candidateRegression });
  }
  const drifted = changed.length > 0 || failing.length > 0;
  return {
    ...base,
    decision: drifted ? "failed" : "passed",
    exitCode: drifted ? 1 : 0,
    ...(stale && !drifted ? { reason: "The source files or settings changed since recording, but every recorded answer is the same. Record again so replay accepts the record." } : {}),
    stale, cases: record.cases.length, changed, failing, candidateChecked: candidate !== undefined, ...(build ? { build } : {}), ms: Date.now() - started,
  };
}
