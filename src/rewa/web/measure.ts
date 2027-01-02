// `rewa web measure`: how fast the original web app and its port load.
//
// The behaviour check runs first and is the gate for behaviour: a port that
// does not pass it is not measured. Then every flow runs on both sides in
// turn, each run in a new browser context. A metric is called worse only when
// the spreads of both sides do not touch and the candidate is on the slow or
// large side. Hard limits in the `performance` block of the configuration
// fail the port even when the original was slower. Every number is a lab
// value of this computer, not field data.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sha256Hex } from "../canonical.js";
import { rewaVersion } from "../app/record.js";
import { MOST_BUSY, type Calm, calm } from "../measure/calm.js";
import { inTurn } from "../measure/metric.js";
import { LEAST_RUNS, type Series, type Sort, type Verdict, digits, exact, series, value, verdict, withSpread } from "../measure/stats.js";
import { type OpenedBrowser, type PlaywrightLoader, WebRefusal, openBrowser } from "./browser.js";
import type { FlowRun } from "./capture.js";
import { type WebCheckOutcome, checkWeb, readRecord } from "./check.js";
import { type WebConfig, type WebPerformanceLimits, loadFlows, loadWebConfig } from "./config.js";
import { runFlow } from "./flow.js";
import type { PerfMetrics } from "./perf.js";
import { RECEIPT_SCHEMA, type WebReceipt, candidateEvidence, sealWebReceipt } from "./receipt.js";
import { defaultWebRecordDir, type WebRecordFile } from "./record.js";
import { ServerNotReady } from "./servers.js";

export const WEB_MEASURE_SCHEMA = "rewa.web-measure/1";
export const DEFAULT_WEB_RUNS = 10;
export const MOST_WEB_RUNS = 200;

export type WebMetricId = "ttfb" | "fcp" | "lcp" | "cls" | "interaction" | "domNodes" | "requests" | "transferredBytes" | "scriptBytes";
export type WebMetricUnit = "ms" | "bytes" | "count" | "cls";
type PerfField = "ttfbMs" | "fcpMs" | "lcpMs" | "cls" | "interactionMs" | "domNodes" | "requests" | "transferredBytes" | "scriptBytes";

interface MetricMeta {
  id: WebMetricId;
  name: string;
  unit: WebMetricUnit;
  sort: Sort;
  timing: boolean;
  field: PerfField;
}

/** The metrics in the order they are printed. */
const METRICS: readonly MetricMeta[] = [
  { id: "ttfb", name: "TTFB", unit: "ms", sort: "time", timing: true, field: "ttfbMs" },
  { id: "fcp", name: "FCP", unit: "ms", sort: "time", timing: true, field: "fcpMs" },
  { id: "lcp", name: "LCP", unit: "ms", sort: "time", timing: true, field: "lcpMs" },
  { id: "cls", name: "CLS", unit: "cls", sort: "size", timing: false, field: "cls" },
  { id: "interaction", name: "Interaction delay", unit: "ms", sort: "time", timing: true, field: "interactionMs" },
  { id: "domNodes", name: "DOM nodes", unit: "count", sort: "count", timing: false, field: "domNodes" },
  { id: "requests", name: "Requests", unit: "count", sort: "count", timing: false, field: "requests" },
  { id: "transferredBytes", name: "Transferred bytes", unit: "bytes", sort: "size", timing: false, field: "transferredBytes" },
  { id: "scriptBytes", name: "Script bytes", unit: "bytes", sort: "size", timing: false, field: "scriptBytes" },
];

export interface WebThresholdResult {
  name: string;
  limit: number;
  unit: "ms" | "bytes" | "ratio";
  exceeded: boolean;
  detail: string;
}

export interface WebMetric {
  id: WebMetricId;
  name: string;
  unit: WebMetricUnit;
  original: Series | null;
  candidate: Series | null;
  port: "better" | "worse" | "same";
  factor: number;
  said: string;
  measured: boolean;
  judged: boolean;
  thresholds: WebThresholdResult[];
  note?: string;
}

/** One value per run for both sides, null when that run did not measure it. */
export interface WebMetricInput {
  id: WebMetricId;
  original: readonly (number | null)[];
  candidate: readonly (number | null)[];
  /** Sources of the interaction delay, one per measured side and run. */
  interactionSources?: readonly ("event" | "longtask" | null)[];
}

function seriesOf(values: readonly number[]): Series {
  return values.length === 1 ? exact(values[0]!) : series(values);
}

/** A zero on one side gives an infinite ratio; say the direction in words instead. */
function finiteVerdict(v: Verdict, original: Series, candidate: Series, sort: Sort): Verdict {
  if (Number.isFinite(v.factor)) return v;
  const better = candidate.median < original.median !== (sort === "rate");
  const word =
    sort === "time"
      ? better
        ? "faster"
        : "slower"
      : sort === "size"
        ? better
          ? "smaller"
          : "larger"
        : sort === "count"
          ? better
            ? "fewer"
            : "more"
          : better
            ? "more"
            : "fewer";
  return { port: v.port, factor: 1, said: word };
}

const countText = (x: number): string => digits(x, 3).replace(/\.0+$/, "");

/** One number with its unit for a reader: `5.70 s`, `170 kB`, `20`, `0.100`. */
export function formatWebValue(x: number, unit: WebMetricUnit): string {
  if (unit === "ms") return value(x, "ms");
  if (unit === "bytes") return value(x, "bytes");
  if (unit === "count") return countText(x);
  return x.toFixed(3);
}

/** A median with its spread: `5.70 s (5.40-6.00)`. */
export function formatWebSeries(s: Series | null, unit: WebMetricUnit): string {
  if (s === null) return "not measured";
  if (unit === "cls" || unit === "count") {
    const [median, low, high] = [s.median, s.low, s.high].map((x) => formatWebValue(x, unit)) as [string, string, string];
    return s.low === s.high ? median : `${median} (${low}-${high})`;
  }
  return withSpread(s, unit === "ms" ? "ms" : "bytes");
}

function thresholdResult(name: string, limit: number, unit: "ms" | "bytes" | "ratio", candidate: Series): WebThresholdResult {
  const text = (x: number): string => (unit === "ratio" ? x.toFixed(3) : value(x, unit === "ms" ? "ms" : "bytes"));
  return {
    name,
    limit,
    unit,
    exceeded: candidate.median > limit,
    detail: `${name} ${text(candidate.median)} is above the ${text(limit)} threshold`,
  };
}

function thresholdsFor(meta: MetricMeta, original: Series, candidate: Series, limits: WebPerformanceLimits, input: WebMetricInput | undefined): { list: WebThresholdResult[]; note?: string } {
  if (meta.id === "ttfb") return { list: [thresholdResult("TTFB", limits.ttfbMs, "ms", candidate)] };
  if (meta.id === "fcp") return { list: [thresholdResult("FCP", limits.fcpMs, "ms", candidate)] };
  if (meta.id === "lcp") return { list: [thresholdResult("LCP", limits.lcpMs, "ms", candidate)] };
  if (meta.id === "cls") return { list: [thresholdResult("CLS", limits.cls, "ratio", candidate)] };
  if (meta.id === "interaction") {
    const sources = (input?.interactionSources ?? []).filter((s): s is "event" | "longtask" => s !== null);
    if (sources.length === 0 || sources.some((s) => s !== "event"))
      return { list: [], note: "timed as total blocking time; the INP threshold does not apply" };
    return { list: [thresholdResult("INP", limits.inpMs, "ms", candidate)] };
  }
  if (meta.id === "scriptBytes") {
    const relative: WebThresholdResult = {
      name: "Script bytes <= original",
      limit: original.median,
      unit: "bytes",
      exceeded: candidate.median > original.median,
      detail: `Script bytes ${value(candidate.median, "bytes")} are more than the original's ${value(original.median, "bytes")}`,
    };
    const absolute: WebThresholdResult = {
      name: "Script bytes",
      limit: limits.scriptBytes,
      unit: "bytes",
      exceeded: candidate.median > limits.scriptBytes,
      detail: `Script bytes ${value(candidate.median, "bytes")} are above the ${value(limits.scriptBytes, "bytes")} threshold`,
    };
    return { list: [relative, absolute] };
  }
  return { list: [] };
}

/**
 * Turns per-run values into metric lines: the relative verdict of `verdict`
 * and the hard limits. A busy machine makes the timing lines "not clear".
 */
export function judgeWebMetrics(inputs: readonly WebMetricInput[], limits: WebPerformanceLimits, busy: number): WebMetric[] {
  const byId = new Map(inputs.map((i) => [i.id, i]));
  const busyMachine = busy > MOST_BUSY;
  return METRICS.map((meta) => {
    const input = byId.get(meta.id);
    const originalValues = (input?.original ?? []).filter((v): v is number => v !== null);
    const candidateValues = (input?.candidate ?? []).filter((v): v is number => v !== null);
    if (originalValues.length === 0 || candidateValues.length === 0) {
      return {
        id: meta.id,
        name: meta.name,
        unit: meta.unit,
        original: null,
        candidate: null,
        port: "same",
        factor: 1,
        said: "not measured",
        measured: false,
        judged: false,
        thresholds: [],
      };
    }
    const original = seriesOf(originalValues);
    const candidate = seriesOf(candidateValues);
    const disturbed = busyMachine && meta.timing;
    const raw = finiteVerdict(verdict(original, candidate, meta.sort), original, candidate, meta.sort);
    const v = disturbed ? { port: "same" as const, factor: 1, said: "not clear" } : raw;
    if (disturbed) {
      return {
        id: meta.id,
        name: meta.name,
        unit: meta.unit,
        original,
        candidate,
        port: v.port,
        factor: v.factor,
        said: v.said,
        measured: true,
        judged: false,
        thresholds: [],
        note: "not clear: other programs used most of the processors",
      };
    }
    const { list, note } = thresholdsFor(meta, original, candidate, limits, input);
    return {
      id: meta.id,
      name: meta.name,
      unit: meta.unit,
      original,
      candidate,
      port: v.port,
      factor: v.factor,
      said: v.said,
      measured: true,
      judged: true,
      thresholds: list,
      ...(note === undefined ? {} : { note }),
    };
  });
}

/** Why a measured port fails: a worse line or an exceeded threshold. */
export function webMetricFailures(metrics: readonly WebMetric[]): string[] {
  const out: string[] = [];
  for (const m of metrics) {
    if (m.port === "worse") out.push(`${m.name} ${formatWebSeries(m.original, m.unit)} -> ${formatWebSeries(m.candidate, m.unit)}: ${m.said}`);
    for (const t of m.thresholds) if (t.exceeded) out.push(t.detail);
  }
  return out;
}

interface RunPair {
  source: Map<string, FlowRun>;
  candidate: Map<string, FlowRun>;
}

function perfByCheckpoint(runs: Map<string, FlowRun>): Map<string, PerfMetrics> {
  const out = new Map<string, PerfMetrics>();
  for (const [flow, run] of runs) for (const cp of run.checkpoints) if (cp.perf !== undefined) out.set(`${flow}/${cp.name}`, cp.perf);
  return out;
}

/**
 * Per-run worst value of each metric across the checkpoints that every run
 * measured on both sides. Undefined when no checkpoint is comparable.
 */
export function metricInputsFromRuns(runs: readonly RunPair[]): WebMetricInput[] | undefined {
  if (runs.length === 0) return undefined;
  const maps = runs.map((r) => ({ source: perfByCheckpoint(r.source), candidate: perfByCheckpoint(r.candidate) }));
  const first = maps[0]!;
  const keys = [...first.source.keys()].filter((k) => first.candidate.has(k) && maps.every((m) => m.source.has(k) && m.candidate.has(k)));
  if (keys.length === 0) return undefined;
  return METRICS.map((meta) => {
    const original: (number | null)[] = [];
    const candidate: (number | null)[] = [];
    const interactionSources: ("event" | "longtask" | null)[] = [];
    for (const m of maps) {
      const worst = (side: Map<string, PerfMetrics>): { value: number; source: "event" | "longtask" | null } | undefined => {
        let best: { value: number; source: "event" | "longtask" | null } | undefined;
        for (const key of keys) {
          const perf = side.get(key)!;
          const v = perf[meta.field];
          if (v === null) continue;
          if (best === undefined || v > best.value) best = { value: v, source: meta.id === "interaction" ? perf.interactionSource : null };
        }
        return best;
      };
      const a = worst(m.source);
      const b = worst(m.candidate);
      original.push(a === undefined ? null : a.value);
      candidate.push(b === undefined ? null : b.value);
      if (meta.id === "interaction") {
        if (a?.source != null) interactionSources.push(a.source);
        if (b?.source != null) interactionSources.push(b.source);
      }
    }
    return { id: meta.id, original, candidate, ...(meta.id === "interaction" ? { interactionSources } : {}) };
  });
}

export interface WebMeasureOptions {
  configPath: string;
  recorded?: string;
  runsDir: string;
  runId: string;
  runs?: number;
  log?: (line: string) => void;
  now?: () => Date;
  loader?: PlaywrightLoader;
  /** Replaces the processor load check in tests. */
  quiet?: Calm;
}

export interface WebMeasureOutcome {
  schema: typeof WEB_MEASURE_SCHEMA;
  decision: "passed" | "failed" | "incomplete";
  exitCode: 0 | 1 | 3;
  reason?: string;
  config: string;
  recorded: string;
  runDir: string;
  reportFile: string;
  receiptFile?: string;
  browser?: { version: string; playwright: string };
  check?: { decision: string; exitCode: number; reportFile: string; receiptFile?: string; reason?: string };
  runs: number;
  busy: number;
  lab: true;
  thresholds: WebPerformanceLimits;
  metrics: WebMetric[];
  flows: { name: string; status: "passed" | "failed" | "incomplete" }[];
  ms: number;
}

const EXIT: Record<WebMeasureOutcome["decision"], 0 | 1 | 3> = { passed: 0, failed: 1, incomplete: 3 };

export async function measureWeb(o: WebMeasureOptions): Promise<WebMeasureOutcome> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadWebConfig(o.configPath);
  const flows = loadFlows(config);
  const recorded = o.recorded === undefined ? defaultWebRecordDir(config) : resolve(o.recorded);
  const runDir = join(o.runsDir, o.runId);
  if (existsSync(runDir)) throw new WebRefusal(`run directory already exists: ${runDir}`);
  mkdirSync(join(runDir, "flows"), { recursive: true });
  const reportFile = join(runDir, "web-measure.json");
  const runs = o.runs ?? DEFAULT_WEB_RUNS;
  const base = {
    schema: WEB_MEASURE_SCHEMA,
    config: config.file,
    recorded,
    runDir,
    reportFile,
    runs,
    lab: true,
    thresholds: { ...config.performance },
  } as const;

  const finish = (r: {
    decision: WebMeasureOutcome["decision"];
    reason?: string;
    browser?: WebMeasureOutcome["browser"];
    check?: WebMeasureOutcome["check"];
    busy?: number;
    metrics?: WebMetric[];
    flows?: WebMeasureOutcome["flows"];
    receiptFile?: string;
  }): WebMeasureOutcome => {
    const out: WebMeasureOutcome = {
      ...base,
      decision: r.decision,
      exitCode: EXIT[r.decision],
      ...(r.reason === undefined ? {} : { reason: r.reason }),
      ...(r.browser === undefined ? {} : { browser: r.browser }),
      ...(r.check === undefined ? {} : { check: r.check }),
      busy: r.busy ?? 0,
      metrics: r.metrics ?? [],
      flows: r.flows ?? [],
      ms: Date.now() - started,
      ...(r.receiptFile === undefined ? {} : { receiptFile: r.receiptFile }),
    };
    writeFileSync(reportFile, JSON.stringify(out, null, 2) + "\n");
    return out;
  };

  if (!Number.isInteger(runs) || runs < LEAST_RUNS || runs > MOST_WEB_RUNS)
    return finish({
      decision: "incomplete",
      reason: `runs must be a whole number from ${LEAST_RUNS} to ${MOST_WEB_RUNS}; fewer than ${LEAST_RUNS} cannot tell a difference from chance`,
    });

  log("First the behaviour check: a port that does not behave like the original is not measured ...");
  const check: WebCheckOutcome = await checkWeb({
    configPath: o.configPath,
    ...(o.recorded === undefined ? {} : { recorded: o.recorded }),
    runsDir: runDir,
    runId: "check",
    log,
    ...(o.now === undefined ? {} : { now: o.now }),
    ...(o.loader === undefined ? {} : { loader: o.loader }),
  });
  const checkInfo: NonNullable<WebMeasureOutcome["check"]> = {
    decision: check.decision,
    exitCode: check.exitCode,
    reportFile: check.reportFile,
    ...(check.receiptFile === undefined ? {} : { receiptFile: check.receiptFile }),
    ...(check.reason === undefined ? {} : { reason: check.reason }),
  };
  if (check.decision !== "passed") {
    return finish({
      decision: check.decision,
      reason: check.reason ?? "the behaviour check did not pass",
      check: checkInfo,
      flows: check.flows.map((f) => ({ name: f.name, status: f.status })),
    });
  }

  let record: WebRecordFile;
  try {
    record = readRecord(recorded);
  } catch (e) {
    if (!(e instanceof WebRefusal)) throw e;
    return finish({ decision: "incomplete", reason: e.message, check: checkInfo });
  }

  let opened: OpenedBrowser;
  try {
    opened = await openBrowser(o.loader);
  } catch (e) {
    if (!(e instanceof WebRefusal)) throw e;
    return finish({ decision: "incomplete", reason: e.message, check: checkInfo });
  }
  const browser = { version: opened.version, playwright: opened.playwright };
  if (opened.version !== record.browser.version) {
    await opened.browser.close().catch(() => undefined);
    return finish({
      decision: "incomplete",
      reason: `Chromium ${opened.version} differs from the recorded ${record.browser.version}; record again with this browser`,
      browser,
      check: checkInfo,
    });
  }

  const quiet = o.quiet ?? calm(log);
  const perRun: RunPair[] = [];
  let failure: string | undefined;
  try {
    for (let i = 0; i < runs && failure === undefined; i++) {
      const pair: RunPair = { source: new Map(), candidate: new Map() };
      for (const side of inTurn(i)) {
        await quiet.before();
        for (const flow of flows) {
          log(`run ${i + 1} of ${runs}, ${side}: ${flow.name} ...`);
          let r: FlowRun;
          try {
            r = await runFlow(opened.browser, config, flow, side);
          } catch (e) {
            if (e instanceof WebRefusal || e instanceof ServerNotReady) {
              failure = e.message;
              break;
            }
            throw e;
          }
          if (r.stepFailure !== undefined) {
            failure = `${side} flow ${flow.name} step ${r.stepFailure.index + 1} ${r.stepFailure.step}: ${r.stepFailure.message}`;
            break;
          }
          if (r.uncomparable.length > 0) {
            failure = `${side} flow ${flow.name}: ${r.uncomparable[0]}`;
            break;
          }
          pair[side].set(flow.name, r);
        }
        if (failure !== undefined) break;
      }
      if (failure === undefined) perRun.push(pair);
    }
  } finally {
    await opened.browser.close().catch(() => undefined);
  }
  if (failure !== undefined) return finish({ decision: "incomplete", reason: failure, browser, check: checkInfo });

  const busy = quiet.busy();
  const inputs = metricInputsFromRuns(perRun);
  if (inputs === undefined) return finish({ decision: "incomplete", reason: "no comparable checkpoint was measured", browser, check: checkInfo, busy });
  const metrics = judgeWebMetrics(inputs, config.performance, busy);
  if (!metrics.some((m) => m.measured))
    return finish({ decision: "incomplete", reason: "no metric was measured", browser, check: checkInfo, busy, metrics });

  const failures = webMetricFailures(metrics);
  const decision: WebMeasureOutcome["decision"] = failures.length > 0 ? "failed" : "passed";
  const out = finish({
    decision,
    ...(failures.length === 0 ? {} : { reason: failures.join("; ") }),
    browser,
    check: checkInfo,
    busy,
    metrics,
    flows: check.flows.map((f) => ({ name: f.name, status: f.status })),
  });
  return withMeasureReceipt(out, o, config, record, recorded);
}

function withMeasureReceipt(out: WebMeasureOutcome, o: WebMeasureOptions, config: WebConfig, record: WebRecordFile, recorded: string): WebMeasureOutcome {
  if (out.decision === "incomplete") return out;
  const flows = Object.fromEntries(out.flows.map((f) => [f.name, f.status]));
  const counted = Object.values(flows);
  const receipt: Omit<WebReceipt, "seal"> = {
    schema: RECEIPT_SCHEMA,
    decision: out.decision,
    createdAt: (o.now ?? (() => new Date()))().toISOString(),
    rewa: rewaVersion(),
    config: { file: config.file, sha256: sha256Hex(config.bytes) },
    flowsFile: { file: config.flowsFile, sha256: sha256Hex(readFileSync(config.flowsFile)) },
    record: {
      dir: recorded,
      sha256: sha256Hex(readFileSync(join(recorded, "record.json"))),
      flowsSha256: record.flowsSha256,
      inputsSha256: record.inputsSha256,
    },
    browser: { version: record.browser.version },
    candidate: candidateEvidence(config),
    flows,
    counts: { total: counted.length, passed: counted.filter((s) => s === "passed").length, failed: counted.filter((s) => s === "failed").length },
    report: { file: out.reportFile, sha256: sha256Hex(readFileSync(out.reportFile)) },
    performance: {
      decision: out.decision,
      runs: out.runs,
      busy: out.busy,
      lab: true,
      thresholds: { ...config.performance },
      metrics: out.metrics,
    },
  };
  const receiptFile = join(out.runDir, "receipt.json");
  writeFileSync(receiptFile, JSON.stringify(sealWebReceipt(receipt), null, 2) + "\n");
  return { ...out, receiptFile };
}
