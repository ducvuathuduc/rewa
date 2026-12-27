// `rewa measure`: what a port saves. The port has to pass its check for these
// very files first: the speed of a program that answers wrongly says nothing.

import { readFileSync } from "node:fs";
import { availableParallelism, cpus, release, totalmem, type, version } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { APP_SCHEMA, loadAppConfig } from "../app/config.js";
import { rewaVersion } from "../app/record.js";
import { replayApp } from "../app/replay.js";
import { type ResolvedCommand, resolveCommand } from "../app/run.js";
import { checkHttp } from "../http/check.js";
import { HTTP_SCHEMA, HttpUsageError, loadHttpConfig } from "../http/config.js";
import { keepOut } from "../http/record.js";
import { whatDiffers } from "../http/report.js";
import { ServerDown, keepPrograms, sideCommand } from "../http/servers.js";
import { measureProgram } from "./app.js";
import { MOST_BUSY, calm } from "./calm.js";
import { memoryMeter } from "./memory.js";
import { type Bound, type Metric, type Numbers, type Pair, SIDES, disturbed, inOrder, metric } from "./metric.js";
import { DEFAULT_LOAD, measureServer } from "./server.js";
import { type Shipment, type Side, shipment, versionOf } from "./ship.js";
import { LEAST_RUNS, exact } from "./stats.js";

export const MEASURE_SCHEMA = "rewa.measure/1";
export const DEFAULT_RUNS = 10;
export const MOST_RUNS = 200;

export interface MeasureOptions {
  /** Runs of each side, at least 5. */
  runs?: number;
  /** Folder for the report and receipt of the check; `.rewa/runs` next to the configuration by default. */
  runsDir?: string;
  runId?: string;
  /** Milliseconds of load before the clock runs, and for each number. */
  load?: { warmUp: number; window: number };
  log?: (line: string) => void;
  now?: () => Date;
}

export interface MeasureResult {
  schema: typeof MEASURE_SCHEMA;
  /** "failed": the port does not pass its check, or it breaks down under load. */
  decision: "measured" | "failed" | "incomplete";
  exitCode: 0 | 1 | 3;
  reason?: string;
  /** Last lines of the program that broke down. */
  log?: string[];
  next?: string;
  kind: "program" | "server";
  config: string;
  createdAt: string;
  rewa: string;
  /** The check that the port passed, or did not. */
  check: { command: string; decision: string; receiptFile?: string };
  runs: number;
  computer: { processor: string; threads: number; memory: number; system: string };
  /** Share of the processors that other programs used, 0 to 1. Above one half, no time and no rate is called better or worse. */
  busy: number;
  versions: { original: string; port: string };
  shipped: { original?: Shipment; port?: Shipment };
  metrics: Metric[];
  notes: string[];
  ms: number;
}

const sentence = (s: string): string => `${s[0]!.toUpperCase()}${s.slice(1).replace(/\.?$/, ".")}`;

/** The computer without its name. */
function computer(): MeasureResult["computer"] {
  // `version()` is a build number everywhere but on Windows.
  const system = process.platform === "win32" ? version() : `${type() === "Darwin" ? "macOS, Darwin" : type()} ${release()}`;
  return { processor: (cpus()[0]?.model ?? "unknown processor").replace(/\s+/g, " ").trim(), threads: availableParallelism(), memory: totalmem(), system: `${system} ${process.arch}` };
}

function schemaOf(file: string): unknown {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new HttpUsageError(`cannot read the configuration ${file}`);
  }
  try {
    return (JSON.parse(text.replace(/^\ufeff/, "")) as { schema?: unknown } | null)?.schema;
  } catch {
    throw new HttpUsageError(`${file} is not JSON`);
  }
}

/** What the two kinds of configuration have in common, and how each is checked and measured. */
interface Subject {
  kind: MeasureResult["kind"];
  command: string;
  sides: () => Pair<Side>;
  /** Files next to the programs that belong to neither. */
  data: string[];
  check: () => Promise<{ decision: "passed" | "failed" | "incomplete"; reason?: string; receiptFile?: string }>;
  measure: (o: Parameters<typeof measureProgram>[1]) => Promise<Numbers>;
}

function subject(file: string, runsDir: string, runId: string, log: (line: string) => void): Subject {
  const schema = schemaOf(file);
  const where = (dir: string, names: readonly string[]): string[] => names.map((n) => join(dir, ...n.split("/")));
  if (schema === HTTP_SCHEMA) {
    const c = loadHttpConfig(file);
    const side = (name: "source" | "candidate"): Side => ({ dir: c.dir, run: c[name].run, ...(c[name].build === undefined ? {} : { build: c[name].build }), cmd: sideCommand(c, c[name], name) });
    return {
      kind: "server",
      command: `rewa http check --config ${basename(file)}`,
      sides: () => ({ source: side("source"), candidate: side("candidate") }),
      data: [...where(c.dir, c.fresh), c.file, c.requestsFile],
      check: async () => {
        const r = await checkHttp(file, { runsDir, runId, log });
        return r.decision === "failed" && r.reason === undefined ? { ...r, reason: whatDiffers(r) } : r;
      },
      measure: (o) => measureServer(c, o),
    };
  }
  if (schema === APP_SCHEMA) {
    const c = loadAppConfig(file);
    return {
      kind: "program",
      command: `rewa app replay --config ${basename(file)}`,
      sides: () => ({ source: { dir: c.dir, run: c.source.run, cmd: resolveCommand(c.dir, c.source.run, "source.run") }, candidate: { dir: c.dir, ...c.candidate, cmd: resolveCommand(c.dir, c.candidate.run, "candidate.run") } }),
      data: [...where(c.dir, c.fresh), c.file, c.casesFile],
      check: async () => {
        const r = await replayApp({ configPath: file, runsDir, runId });
        const wrong = r.cases.find((x) => x.status === "failed");
        return { decision: r.decision, ...(r.receiptFile === undefined ? {} : { receiptFile: r.receiptFile }), ...(r.reason !== undefined ? { reason: r.reason } : wrong !== undefined ? { reason: `${r.failed} of ${r.total} cases differ, the first one is ${wrong.name}` } : {}) };
      },
      measure: (o) => measureProgram(c, o),
    };
  }
  throw new HttpUsageError(`${file} is neither a ${APP_SCHEMA} nor a ${HTTP_SCHEMA} configuration`);
}

/** What stands next to a program and is not its own: the data, and the other side with its folder. */
function foreign(own: ResolvedCommand, other: ResolvedCommand, dir: string, data: readonly string[]): string[] {
  const mine = Object.values(own.files).map((f) => dirname(f));
  const theirs = Object.values(other.files);
  return [...data, ...theirs, ...theirs.map((f) => dirname(f)).filter((d) => d !== dir && !mine.includes(d))];
}

/** Measures a port that passes its check. Throws HttpUsageError or AppUsageError for a wrong configuration. */
export const measure = (configPath: string, o: MeasureOptions = {}): Promise<MeasureResult> => keepPrograms(() => checkAndMeasure(configPath, o));

async function checkAndMeasure(configPath: string, o: MeasureOptions): Promise<MeasureResult> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const runs = o.runs ?? DEFAULT_RUNS;
  if (!Number.isInteger(runs) || runs < LEAST_RUNS || runs > MOST_RUNS) throw new HttpUsageError(`runs must be a number from ${LEAST_RUNS} to ${MOST_RUNS}: fewer than ${LEAST_RUNS} cannot tell a difference from chance`);
  const file = resolve(configPath);
  const s = subject(file, o.runsDir ?? join(dirname(file), ".rewa", "runs"), o.runId ?? `measure-${started}-${process.pid}`, log);
  if (o.runsDir === undefined) keepOut(join(dirname(file), ".rewa"));
  const base = { schema: MEASURE_SCHEMA, kind: s.kind, config: file, createdAt: (o.now ?? (() => new Date()))().toISOString(), rewa: rewaVersion(), runs, computer: computer() } as const;

  log("First the check: only a port that answers like the original is measured ...");
  const checked = await s.check();
  const check = { command: s.command, decision: checked.decision, ...(checked.receiptFile === undefined ? {} : { receiptFile: checked.receiptFile }) };
  const stop = (failed: boolean, why: { reason: string; next: string; log?: string[] }): MeasureResult => ({ ...base, decision: failed ? "failed" : "incomplete", exitCode: failed ? 1 : 3, ...why, check, versions: { original: "", port: "" }, shipped: {}, busy: 0, metrics: [], notes: [], ms: Date.now() - started });
  if (checked.decision !== "passed") {
    const failed = checked.decision === "failed";
    const why = checked.reason === undefined ? "" : ` ${sentence(checked.reason)}`;
    return stop(failed, { reason: `${failed ? "The port does not pass its check" : "The port could not be checked"}, so it was not measured.${why}`, next: `Run ${s.command} and do what it says. Then measure again.` });
  }

  const sides = s.sides();
  const meter = memoryMeter();
  const quiet = calm(log);
  let numbers: Numbers;
  try {
    numbers = await s.measure({ runs, meter, calm: quiet, log, load: o.load ?? DEFAULT_LOAD });
  } catch (e) {
    if (!(e instanceof ServerDown)) throw e;
    return stop(e.side === "candidate", { reason: sentence(e.message), log: e.log, next: e.next });
  } finally {
    meter.close();
  }
  if (numbers.failed !== undefined) return stop(true, numbers.failed);
  log("Looking at the files that must be shipped ...");
  const ship = (name: "source" | "candidate", other: "source" | "candidate"): Promise<Shipment> => shipment(sides[name], foreign(sides[name].cmd, sides[other].cmd, sides[name].dir, s.data));
  const shipped: Pair<Shipment> = { source: await ship("source", "candidate"), candidate: await ship("candidate", "source") };
  const open: Bound = { sides: SIDES.filter((x) => shipped[x].missing !== undefined), true: "higher" };
  const metrics = inOrder([...numbers.metrics, metric("size", { source: exact(shipped.source.bytes), candidate: exact(shipped.candidate.bytes) }, { bound: open })]);
  const busy = quiet.busy();
  return {
    ...base,
    decision: "measured",
    exitCode: 0,
    check,
    versions: { original: await versionOf(sides.source), port: await versionOf(sides.candidate) },
    shipped: { original: shipped.source, port: shipped.candidate },
    busy,
    metrics: busy > MOST_BUSY ? metrics.map(disturbed) : metrics,
    notes: numbers.notes,
    ms: Date.now() - started,
  };
}
