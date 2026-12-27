// `rewa app replay`: build the candidate once, run it on every recorded case
// in a fresh sandbox and compare each field with the source's record.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { inParallel } from "../../engine/parallel.js";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import { type Difference, compareObservations } from "./compare.js";
import { loadAppConfig, loadCases } from "./config.js";
import { RECORD_SCHEMA, type RecordFile, commandFiles, defaultRecordDir, hasRecord, inputsDigest, loadStoredCase, originalDigest, recordApp, recordProblems, rewaVersion } from "./record.js";
import { type AppReceipt, RECEIPT_SCHEMA, sealReceipt } from "./receipt.js";
import { type BuildResult, observe, programName, resolveCommand, runBuild, runCase, withProgram } from "./run.js";
import { AppRefusal } from "./snapshot.js";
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
  /** Cases whose stack traces were left out: only the error with its message is compared there. */
  traced?: string[];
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
  if (r.status !== "complete") throw new AppRefusal(`the record is incomplete (${r.unstable.length} unstable, ${r.refused.length} refused cases); fix the source, the cases or the normalizers and try again. ${recordProblems(r)}`);
  if (canonicalDigest(r.cases) !== r.casesSha256) throw new AppRefusal("record.json cases changed after recording");
  return r;
}

export async function replayApp(o: ReplayOptions): Promise<ReplayOutcome> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadAppConfig(o.configPath);
  const cases = loadCases(config);
  const recorded = o.recorded === undefined ? defaultRecordDir(config) : resolve(o.recorded);
  const runDir = join(o.runsDir, o.runId);
  if (existsSync(runDir)) throw new AppRefusal(`run directory already exists: ${runDir}`);
  mkdirSync(join(runDir, "cases"), { recursive: true });
  const reportFile = join(runDir, "replay.json");
  const base = { schema: REPLAY_SCHEMA, config: config.file, recorded, runDir, reportFile } as const;
  const finish = (r: Omit<ReplayOutcome, keyof typeof base | "exitCode" | "ms" | "total" | "passed" | "failed">): ReplayOutcome => {
    const passed = r.cases.filter((c) => c.status === "passed").length;
    const out: ReplayOutcome = { ...base, ...r, exitCode: APP_EXIT[r.decision], total: cases.length, passed, failed: r.cases.length - passed, ms: Date.now() - started };
    writeFileSync(reportFile, JSON.stringify(out, null, 2) + "\n");
    return out;
  };

  let record: RecordFile;
  const source = resolveCommand(config.dir, config.source.run, "source.run");
  if (o.recorded === undefined && !hasRecord(recorded)) {
    log("no finished record yet: recording the source first");
    await recordApp({ configPath: o.configPath, log });
  }
  try {
    record = readRecord(recorded);
    if (inputsDigest(config, source) !== record.inputsSha256) {
      // New cases for the same original: its answers to them are what is missing.
      if (o.recorded === undefined && record.originalSha256 === originalDigest(config, source)) {
        log("the cases or the settings changed: recording the source again");
        await recordApp({ configPath: o.configPath, log });
        record = readRecord(recorded);
      } else
        throw new AppRefusal(`the record is stale: the source program, its files or the fresh folders changed since recording. When that change is meant, run rewa app record --config ${basename(config.file)}`);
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
  const stored: { entry: RecordFile["cases"][number]; expected: ReturnType<typeof loadStoredCase> }[] = [];
  for (const entry of record.cases) {
    try {
      stored.push({ entry, expected: loadStoredCase(recorded, entry.name, entry.sha256) });
    } catch (e) {
      if (!(e instanceof AppRefusal)) throw e;
      return finish({ decision: "incomplete", reason: e.message, cases: [], ...(build ? { build } : {}) });
    }
  }
  const traced = new Set<string>();
  let borrowed: ReplayOutcome["borrowed"];
  const check = async ({ entry, expected }: (typeof stored)[number], argv: readonly string[]): Promise<CaseResult> => {
    const c = cases.find((x) => x.name === entry.name) ?? { name: entry.name, args: expected.stored.args, ...(expected.stored.stdin === undefined ? {} : { stdin: expected.stored.stdin }) };
    const t0 = Date.now();
    let differences: Difference[];
    try {
      const raw = await runCase(config, argv, c, config.source.cwd);
      const actual = observe(raw, config.normalize);
      const line = actual.traced ? borrowedFrame(`${raw.stdout.toString("utf8")}\n${raw.stderr.toString("utf8")}`, programName(config.source.run[0]!), programName(config.candidate.run[0]!)) : undefined;
      if (line !== undefined) borrowed ??= { case: c.name, line };
      if (actual.traced || expected.stored.traced) traced.add(c.name);
      differences = compareObservations(expected.expected, actual, ["source", "candidate"]);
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
  const results = await withProgram(candidate.argv, async (argv) => {
    const all = await inParallel(stored, (s) => check(s, argv));
    // A case that failed beside others fails for good only when it also fails alone.
    for (const [i, r] of all.entries()) if (r.status === "failed" && stored.length > 1) all[i] = await check(stored[i], argv);
    return all;
  });
  for (const r of results) log(`${r.name}: ${r.status === "passed" ? "passed" : `failed (${r.differences[0].witness})`}`);
  const decision = results.every((r) => r.status === "passed") ? "passed" : "failed";
  const out = finish({ decision, cases: results, ...(traced.size === 0 ? {} : { traced: [...traced] }), ...(borrowed === undefined ? {} : { borrowed }), ...(build ? { build } : {}) });
  return withReceipt(out, o, config, record, recorded, source, candidate);
}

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
    report: { file: out.reportFile, sha256: sha256Hex(readFileSync(out.reportFile)) },
  };
  const receiptFile = join(out.runDir, "receipt.json");
  writeFileSync(receiptFile, JSON.stringify(sealReceipt(receipt), null, 2) + "\n");
  return { ...out, receiptFile };
}
