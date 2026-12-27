// `rewa app replay`: build the candidate once, run it on every recorded case
// in a fresh sandbox and compare each field with the source's record. Then run
// both programs on the extra cases that REWA makes from the recorded ones.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { inParallel } from "../../engine/parallel.js";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import { type Difference, compareObservations } from "./compare.js";
import { type AppConfig, forSide, loadAppConfig, loadCases } from "./config.js";
import { type Answers, type ExtraOutcome, type RecordedCase, answerOf, checkExtras } from "./extra-check.js";
import { checkKinds } from "./extra.js";
import { RECORD_SCHEMA, type RecordFile, caseOf, changesSince, commandFiles, defaultRecordDir, hasRecord, inputsDigest, loadStoredCase, onlyNewFiles, originalDigest, recordApp, recordProblems, rewaVersion } from "./record.js";
import { type AppReceipt, RECEIPT_SCHEMA, sealReceipt } from "./receipt.js";
import { type BuildResult, observe, programName, resolveCommand, runBuild, runCase, withProgram } from "./run.js";
import { AppRefusal, type FreshCopies, withCopies } from "./snapshot.js";
import { borrowedFrame } from "./traces.js";

export const REPLAY_SCHEMA = "rewa.app-replay/1";

export type AppDecision = "passed" | "failed" | "incomplete";
export const APP_EXIT: Record<AppDecision, 0 | 1 | 3> = { passed: 0, failed: 1, incomplete: 3 };

export interface CaseResult {
  name: string;
  status: "passed" | "failed";
  differences: Difference[];
  ms: number;
}

export interface ReplayOutcome {
  schema: typeof REPLAY_SCHEMA;
  decision: AppDecision;
  exitCode: 0 | 1 | 3;
  reason?: string;
  config: string;
  recorded: string;
  build?: BuildResult;
  cases: CaseResult[];
  total: number;
  passed: number;
  failed: number;
  runDir: string;
  reportFile: string;
  receiptFile?: string;
  /** What the extra cases showed. Missing when none ran: nobody wanted them, or most recorded cases differ. */
  extra?: ExtraOutcome;
  /** What the configuration leaves out. */
  ignore?: AppConfig["ignore"];
  /** Both answers, when only one case ran. */
  answers?: Answers;
  /** Cases whose stack traces were left out: only the error with its message is compared there. */
  traced?: string[];
  /** Cases in which a runtime wrote warnings about itself: those lines are not compared. */
  warned?: string[];
  /** The port runs on another runtime than the original and prints a frame of the original's one. */
  borrowed?: { case: string; line: string };
  ms: number;
}

export interface ReplayOptions {
  configPath: string;
  recorded?: string;
  runsDir: string;
  runId: string;
  /** Verification reruns the candidate as sealed and never rebuilds it. */
  skipBuild?: boolean;
  /** Number of extra cases; as many as the original answers in a few seconds when it is missing, none for 0. */
  extra?: number;
  /** Name of the only case that runs, recorded or extra. Such a run gives no receipt. */
  only?: string;
  /** Called after each case that is recorded first, with the number of finished ones. */
  onCase?: (done: number, total: number) => void;
  log?: (line: string) => void;
  now?: () => Date;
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
  if (r.status !== "complete" && r.unstable.length + r.refused.length === 0) throw new AppRefusal("the record is not finished. Run rewa app record again: it keeps the finished cases");
  if (r.status !== "complete") throw new AppRefusal(`the record is incomplete (${r.unstable.length} unstable, ${r.refused.length} refused cases); fix the source, the cases or the normalizers and try again. ${recordProblems(r)}`);
  if (canonicalDigest(r.cases) !== r.casesSha256) throw new AppRefusal("record.json cases changed after recording");
  return r;
}

export async function replayApp(o: ReplayOptions): Promise<ReplayOutcome> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadAppConfig(o.configPath);
  const cases = loadCases(config);
  checkKinds(config.ignore.extra);
  const isExtra = o.only !== undefined && !cases.some((c) => c.name === o.only);
  const total = o.only === undefined ? cases.length : isExtra ? 0 : 1;
  const recorded = o.recorded === undefined ? defaultRecordDir(config) : resolve(o.recorded);
  const runDir = join(o.runsDir, o.runId);
  if (existsSync(runDir)) throw new AppRefusal(`run directory already exists: ${runDir}`);
  mkdirSync(join(runDir, "cases"), { recursive: true });
  const reportFile = join(runDir, "replay.json");
  const base = { schema: REPLAY_SCHEMA, config: config.file, recorded, runDir, reportFile, ...(config.ignore.extra.length === 0 ? {} : { ignore: config.ignore }) } as const;
  const finish = (r: Omit<ReplayOutcome, keyof typeof base | "exitCode" | "ms" | "total" | "passed" | "failed">): ReplayOutcome => {
    const passed = r.cases.filter((c) => c.status === "passed").length;
    const out: ReplayOutcome = { ...base, ...r, exitCode: APP_EXIT[r.decision], total, passed, failed: r.cases.length - passed, ms: Date.now() - started };
    writeFileSync(reportFile, JSON.stringify(out, null, 2) + "\n");
    return out;
  };

  let record: RecordFile;
  const source = resolveCommand(config.dir, config.source.run, "source.run");
  if (o.recorded === undefined && !hasRecord(recorded)) {
    log("no finished record yet: recording the source first");
    await recordApp({ configPath: o.configPath, log, onCase: o.onCase });
  }
  try {
    record = readRecord(recorded);
    if (inputsDigest(config, source) !== record.inputsSha256) {
      // New cases and new files for the same original: its answers to them are what is missing.
      if (o.recorded === undefined && (record.originalSha256 === originalDigest(config, source) || onlyNewFiles(record, config, source))) {
        log(`${changesSince(record, config, source)}: recording what is new`);
        await recordApp({ configPath: o.configPath, trust: true, log, onCase: o.onCase });
        record = readRecord(recorded);
      } else throw new AppRefusal(`the record is stale: ${changesSince(record, config, source)}. When that is meant, run rewa app record --config ${basename(config.file)}`);
    }
  } catch (e) {
    if (!(e instanceof AppRefusal)) throw e;
    return finish({ decision: "incomplete", reason: e.message, cases: [] });
  }

  let build: BuildResult | undefined;
  if (config.candidate.build !== undefined && o.skipBuild !== true) {
    build = await runBuild(config, config.candidate.build);
    log(`build: ${build.ok ? "ok" : "failed"} (${build.ms} ms)`);
    if (!build.ok) {
      const out = finish({ decision: "failed", reason: `the candidate build failed (exit ${build.exit})`, build, cases: [] });
      return withReceipt(out, o, config, record, recorded, source, undefined);
    }
  }
  const candidate = resolveCommand(config.dir, config.candidate.run, "candidate.run");
  const all: { entry: RecordFile["cases"][number]; expected: ReturnType<typeof loadStoredCase> }[] = [];
  for (const entry of record.cases) {
    try {
      all.push({ entry, expected: loadStoredCase(recorded, entry.name, entry.sha256) });
    } catch (e) {
      if (!(e instanceof AppRefusal)) throw e;
      return finish({ decision: "incomplete", reason: e.message, cases: [], ...(build ? { build } : {}) });
    }
  }
  const stored = o.only === undefined ? all : all.filter((s) => s.entry.name === o.only);
  const traced = new Set<string>();
  const warned = new Set<string>();
  let borrowed: ReplayOutcome["borrowed"];
  let answers: Answers | undefined;
  const check = async ({ entry, expected }: (typeof stored)[number], argv: readonly string[], copies?: FreshCopies): Promise<CaseResult> => {
    const c = cases.find((x) => x.name === entry.name) ?? caseOf(expected.stored);
    const t0 = Date.now();
    let differences: Difference[];
    try {
      const raw = await runCase(forSide(config, "candidate"), argv, c, config.source.cwd, copies);
      const actual = observe(raw, config.normalize);
      const line = actual.traced ? borrowedFrame(`${raw.stdout.toString("utf8")}\n${raw.stderr.toString("utf8")}`, programName(config.source.run[0]!), programName(config.candidate.run[0]!)) : undefined;
      if (line !== undefined) borrowed ??= { case: c.name, line };
      if (actual.traced || expected.stored.traced) traced.add(c.name);
      if (actual.warned || expected.stored.warned) warned.add(c.name);
      differences = compareObservations(expected.expected, actual, ["source", "candidate"]);
      if (o.only !== undefined) answers = { ...c, source: answerOf(expected.expected), candidate: answerOf(actual) };
      if (differences.length > 0) {
        writeFileSync(join(runDir, "cases", c.name + ".candidate.stdout"), actual.stdout);
        writeFileSync(join(runDir, "cases", c.name + ".candidate.stderr"), actual.stderr);
      }
    } catch (e) {
      if (!(e instanceof AppRefusal)) throw e;
      differences = [{ field: "exit", witness: `candidate run refused: ${e.message}` }];
    }
    return { name: c.name, status: differences.length === 0 ? "passed" : "failed", differences, ms: Date.now() - t0 };
  };
  const { results, extra } = await withProgram(candidate.argv, async (argv) => {
    const results = await withCopies(config, (copies) => inParallel(stored, (s) => check(s, argv, copies)));
    // A case that failed beside others fails for good only when it also fails alone.
    for (const [i, r] of results.entries()) if (r.status === "failed" && stored.length > 1) results[i] = await check(stored[i], argv);
    for (const r of results) log(`${r.name}: ${r.status === "passed" ? "passed" : `failed (${r.differences[0].witness})`}`);
    // What differs in the recorded cases differs for every user, so most of them have to match first.
    const failed = new Set(results.filter((r) => r.status === "failed").map((r) => r.name));
    if (o.only === undefined ? o.extra === 0 || 2 * failed.size > stored.length : !isExtra) return { results };
    const known = all.map(({ entry, expected }): RecordedCase => ({ case: cases.find((c) => c.name === entry.name) ?? caseOf(expected.stored), ...expected, passed: !failed.has(entry.name) }));
    return { results, extra: await withProgram(source.argv, (from) => checkExtras({ config, source: from, candidate: argv, recorded: known, times: record.times ?? {}, ...(o.extra === undefined ? {} : { extra: o.extra }), ...(o.only === undefined ? {} : { only: o.only }), dir: join(runDir, "cases"), log })) };
  });
  const right = results.every((r) => r.status === "passed");
  const more = {
    cases: results,
    ...(extra === undefined ? {} : { extra }),
    ...(extra?.answers === undefined && answers === undefined ? {} : { answers: extra?.answers ?? answers }),
    ...(traced.size === 0 ? {} : { traced: [...traced] }), ...(warned.size === 0 ? {} : { warned: [...warned] }), ...(borrowed === undefined ? {} : { borrowed }), ...(build ? { build } : {}),
  };
  if (isExtra && extra?.compared === 0) return finish({ decision: "incomplete", reason: `${o.only} cannot be compared: the original does not end there, prints too much, or gives another answer each time`, ...more });
  const out = finish({ decision: right && (extra?.differing ?? 0) === 0 ? "passed" : "failed", ...(right && extra !== undefined && extra.differing > 0 ? { reason: `${extra.differing} of ${extra.compared} extra cases ${extra.differing === 1 ? "differs" : "differ"}, although ${results.length === 1 ? "the recorded one matches" : "all recorded ones match"}` } : {}), ...more });
  return o.only === undefined ? withReceipt(out, o, config, record, recorded, source, candidate) : out;
}

/** The result with the extra cases that differ in the list of all cases, for a reader who only knows that list. */
export const withExtraCases = (r: ReplayOutcome): ReplayOutcome => ({ ...r, cases: [...r.cases, ...(r.extra?.cases ?? []).map((e): CaseResult => ({ name: `${e.name} (${e.from} ${e.words})`, status: "failed", differences: e.differences, ms: 0 }))] });

function withReceipt(
  out: ReplayOutcome,
  o: ReplayOptions,
  config: ReturnType<typeof loadAppConfig>,
  record: RecordFile,
  recorded: string,
  source: ReturnType<typeof resolveCommand>,
  candidate: ReturnType<typeof resolveCommand> | undefined,
): ReplayOutcome {
  if (out.decision === "incomplete") return out;
  let files: Record<string, string> = {};
  try {
    files = commandFiles(candidate ?? resolveCommand(config.dir, config.candidate.run, "candidate.run"));
  } catch {
    files = {};
  }
  const receipt: Omit<AppReceipt, "seal"> = {
    schema: RECEIPT_SCHEMA,
    decision: out.decision,
    createdAt: (o.now ?? (() => new Date()))().toISOString(),
    rewa: rewaVersion(),
    config: { file: config.file, sha256: sha256Hex(config.bytes) },
    record: { dir: recorded, sha256: sha256Hex(readFileSync(join(recorded, "record.json"))), casesSha256: record.casesSha256, inputsSha256: record.inputsSha256 },
    source: { run: config.source.run, files: commandFiles(source) },
    candidate: { run: config.candidate.run, ...(config.candidate.build ? { build: config.candidate.build } : {}), files },
    cases: Object.fromEntries(out.cases.map((c) => [c.name, c.status])),
    counts: { total: out.total, passed: out.passed, failed: out.failed },
    ...(out.extra === undefined ? {} : { extra: { asked: out.extra.asked, compared: out.extra.compared, differing: out.extra.differing } }),
    report: { file: out.reportFile, sha256: sha256Hex(readFileSync(out.reportFile)) },
  };
  const receiptFile = join(out.runDir, "receipt.json");
  writeFileSync(receiptFile, JSON.stringify(sealReceipt(receipt), null, 2) + "\n");
  return { ...out, receiptFile };
}
