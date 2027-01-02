// `rewa web check`: build the candidate once, run every recorded flow on it
// in the same pinned browser and compare each checkpoint with the record.
//
// Fail closed: a missing, incomplete or stale record, a missing browser, a
// different Chromium, a service that does not start, or a page REWA cannot
// compare is incomplete (exit 3), never passed. A run that compared no
// checkpoint is never passed.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import { hasRecord, recordProblems, rewaVersion } from "../app/record.js";
import { type OpenedBrowser, type PlaywrightLoader, WebRefusal, openBrowser } from "./browser.js";
import { type Checkpoint, type FlowRun, normalizeRun } from "./capture.js";
import { type Difference, compareFlowRuns } from "./compare.js";
import { type WebConfig, loadFlows, loadWebConfig } from "./config.js";
import { runFlow } from "./flow.js";
import { RECORD_SCHEMA, type StoredFlow, type WebRecordFile, defaultWebRecordDir, loadStoredFlow, recordWeb, webInputsDigest } from "./record.js";
import { RECEIPT_SCHEMA, type WebReceipt, candidateEvidence, sealWebReceipt } from "./receipt.js";
import { ServerNotReady, type WebBuildResult, resolveWebCommand, runWebBuild } from "./servers.js";

export const CHECK_SCHEMA = "rewa.web-check/1";

export type WebDecision = "passed" | "failed" | "incomplete";
export const WEB_EXIT: Record<WebDecision, 0 | 1 | 3> = { passed: 0, failed: 1, incomplete: 3 };

export interface WebFlowResult {
  name: string;
  status: WebDecision;
  differences: Difference[];
  uncomparable: string[];
  stepFailure?: FlowRun["stepFailure"];
  ms: number;
}

export interface WebCheckOutcome {
  schema: typeof CHECK_SCHEMA;
  decision: WebDecision;
  exitCode: 0 | 1 | 3;
  reason?: string;
  config: string;
  recorded: string;
  browser?: { version: string; playwright: string };
  build?: WebBuildResult;
  flows: WebFlowResult[];
  totals: { flows: number; passed: number; failed: number; incomplete: number; checkpoints: number; checkpointsMatched: number };
  runDir: string;
  reportFile: string;
  receiptFile?: string;
  ms: number;
}

export interface WebCheckOptions {
  configPath: string;
  recorded?: string;
  runsDir: string;
  runId: string;
  /** Verification reruns the candidate as sealed and never rebuilds it. */
  skipBuild?: boolean;
  log?: (line: string) => void;
  now?: () => Date;
  loader?: PlaywrightLoader;
}

export function readRecord(dir: string): WebRecordFile {
  const file = join(dir, "record.json");
  if (!existsSync(file)) throw new WebRefusal(`no web record in ${dir}; run rewa web record first`);
  let r: WebRecordFile;
  try {
    r = JSON.parse(readFileSync(file, "utf8")) as WebRecordFile;
  } catch {
    throw new WebRefusal(`${file} is not JSON`);
  }
  if (r.schema !== RECORD_SCHEMA || !Array.isArray(r.flows)) throw new WebRefusal(`${file} is not a ${RECORD_SCHEMA} file`);
  if (r.status !== "complete")
    throw new WebRefusal(`the record is incomplete (${r.unstable?.length ?? 0} unstable, ${r.refused?.length ?? 0} refused flows); fix the source app, the flows or the normalizers and try again. ${recordProblems(r)}`);
  if (r.flows.length === 0) throw new WebRefusal("the record holds no flow");
  if (canonicalDigest(r.flows) !== r.flowsSha256) throw new WebRefusal("record.json flows changed after recording");
  return r;
}

const safe = (s: string): string => s.replace(/[^A-Za-z0-9._-]/g, "_");

function writeArtifacts(runDir: string, flow: string, expected: FlowRun, actual: FlowRun, differences: readonly Difference[]): void {
  const names = [...new Set(differences.map((d) => d.checkpoint).filter((c): c is string => c !== undefined))];
  if (names.length === 0) return;
  const dir = join(runDir, "flows", safe(flow));
  mkdirSync(dir, { recursive: true });
  const write = (c: Checkpoint | undefined, side: string) => {
    if (c === undefined) return;
    const base = join(dir, `${safe(c.name)}.${side}`);
    writeFileSync(base + ".aria.yml", c.aria.endsWith("\n") || c.aria === "" ? c.aria : c.aria + "\n");
    if (c.dom !== undefined) writeFileSync(base + ".dom.html", c.dom);
    if (c.network !== undefined) writeFileSync(base + ".network.json", JSON.stringify(c.network, null, 2) + "\n");
  };
  for (const n of names) {
    write(expected.checkpoints.find((c) => c.name === n), "source");
    write(actual.checkpoints.find((c) => c.name === n), "candidate");
  }
}

export async function checkWeb(o: WebCheckOptions): Promise<WebCheckOutcome> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadWebConfig(o.configPath);
  const flows = loadFlows(config);
  resolveWebCommand(config.dir, config.candidate.serve.run, "candidate.serve.run");
  const recorded = o.recorded === undefined ? defaultWebRecordDir(config) : resolve(o.recorded);
  const runDir = join(o.runsDir, o.runId);
  if (existsSync(runDir)) throw new WebRefusal(`run directory already exists: ${runDir}`);
  mkdirSync(join(runDir, "flows"), { recursive: true });
  const reportFile = join(runDir, "web-check.json");
  const base = { schema: CHECK_SCHEMA, config: config.file, recorded, runDir, reportFile } as const;
  let expectedCheckpoints = 0;
  const finish = (r: { decision: WebDecision; reason?: string; browser?: WebCheckOutcome["browser"]; build?: WebBuildResult; flows: WebFlowResult[]; matched?: number }): WebCheckOutcome => {
    const count = (s: WebDecision) => r.flows.filter((f) => f.status === s).length;
    const totals = { flows: r.flows.length, passed: count("passed"), failed: count("failed"), incomplete: count("incomplete"), checkpoints: expectedCheckpoints, checkpointsMatched: r.matched ?? 0 };
    let decision = r.decision;
    let reason = r.reason;
    if (decision === "passed" && (totals.checkpoints === 0 || totals.checkpointsMatched !== totals.checkpoints)) {
      decision = "incomplete";
      reason = totals.checkpoints === 0 ? "no checkpoint was compared" : `only ${totals.checkpointsMatched} of ${totals.checkpoints} checkpoints were compared`;
    }
    const out: WebCheckOutcome = {
      ...base,
      decision,
      exitCode: WEB_EXIT[decision],
      ...(reason === undefined ? {} : { reason }),
      ...(r.browser ? { browser: r.browser } : {}),
      ...(r.build ? { build: r.build } : {}),
      flows: r.flows,
      totals,
      ms: Date.now() - started,
    };
    writeFileSync(reportFile, JSON.stringify(out, null, 2) + "\n");
    return out;
  };

  let record: WebRecordFile;
  const expected: StoredFlow[] = [];
  try {
    if (o.recorded === undefined && !hasRecord(recorded)) {
      log("no finished record yet: recording the source app first");
      await recordWeb({ configPath: o.configPath, log, ...(o.loader === undefined ? {} : { loader: o.loader }) });
    }
    record = readRecord(recorded);
    for (const f of record.flows) expected.push(loadStoredFlow(recorded, f.name, f.sha256));
    expectedCheckpoints = expected.reduce((n, f) => n + f.checkpoints.length, 0);
    if (webInputsDigest(config) !== record.inputsSha256)
      throw new WebRefusal("the record is stale: the source app, its build, the services, the flows or the browser, capture, normalizer or limit settings changed since recording; record again");
  } catch (e) {
    if (!(e instanceof WebRefusal)) throw e;
    return finish({ decision: "incomplete", reason: e.message, flows: [] });
  }

  let opened: OpenedBrowser;
  try {
    opened = await openBrowser(o.loader);
  } catch (e) {
    if (!(e instanceof WebRefusal)) throw e;
    return finish({ decision: "incomplete", reason: e.message, flows: [] });
  }
  const browser = { version: opened.version, playwright: opened.playwright };
  try {
    if (opened.version !== record.browser.version)
      return finish({ decision: "incomplete", reason: `Chromium ${opened.version} differs from the recorded ${record.browser.version}; record again with this browser`, browser, flows: [] });

    let build: WebBuildResult | undefined;
    if (config.candidate.build !== undefined && o.skipBuild !== true) {
      build = await runWebBuild(config, config.candidate.build, "candidate.build");
      log(`candidate build: ${build.ok ? "ok" : "failed"} (${build.ms} ms)`);
      if (!build.ok) {
        const out = finish({ decision: "failed", reason: `the candidate build failed (exit ${build.exit})`, browser, build, flows: [] });
        return withReceipt(out, o, config, record, recorded);
      }
    }

    const results: WebFlowResult[] = [];
    let matched = 0;
    for (const want of expected) {
      const flow = flows.find((f) => f.name === want.flow);
      const t0 = Date.now();
      if (flow === undefined) {
        results.push({ name: want.flow, status: "incomplete", differences: [], uncomparable: [`flow ${want.flow} is not in the flows file`], ms: 0 });
        continue;
      }
      let actual: FlowRun;
      try {
        actual = normalizeRun(await runFlow(opened.browser, config, flow, "candidate"), config.normalize);
      } catch (e) {
        if (!(e instanceof WebRefusal || e instanceof ServerNotReady)) throw e;
        results.push({ name: flow.name, status: "incomplete", differences: [], uncomparable: [e.message], ms: Date.now() - t0 });
        log(`${flow.name}: incomplete (${e.message})`);
        continue;
      }
      const differences = compareFlowRuns(want, actual, ["source", "candidate"]);
      const differing = new Set(differences.map((d) => d.checkpoint));
      matched += want.checkpoints.filter((c) => !differing.has(c.name) && actual.checkpoints.some((x) => x.name === c.name)).length;
      const status: WebDecision = differences.length > 0 ? "failed" : actual.uncomparable.length > 0 ? "incomplete" : "passed";
      if (differences.length > 0) writeArtifacts(runDir, flow.name, want, actual, differences);
      results.push({
        name: flow.name,
        status,
        differences,
        uncomparable: actual.uncomparable,
        ...(actual.stepFailure === undefined ? {} : { stepFailure: actual.stepFailure }),
        ms: Date.now() - t0,
      });
      log(`${flow.name}: ${status}${differences.length > 0 ? ` (${differences[0].witness})` : status === "incomplete" ? ` (${actual.uncomparable[0]})` : ""}`);
    }
    const decision: WebDecision = results.some((r) => r.status === "failed") ? "failed" : results.some((r) => r.status === "incomplete") ? "incomplete" : "passed";
    const out = finish({ decision, browser, ...(build ? { build } : {}), flows: results, matched });
    return withReceipt(out, o, config, record, recorded);
  } finally {
    await opened.browser.close().catch(() => undefined);
  }
}

function withReceipt(out: WebCheckOutcome, o: WebCheckOptions, config: WebConfig, record: WebRecordFile, recorded: string): WebCheckOutcome {
  if (out.decision === "incomplete") return out;
  const receipt: Omit<WebReceipt, "seal"> = {
    schema: RECEIPT_SCHEMA,
    decision: out.decision,
    createdAt: (o.now ?? (() => new Date()))().toISOString(),
    rewa: rewaVersion(),
    config: { file: config.file, sha256: sha256Hex(config.bytes) },
    flowsFile: { file: config.flowsFile, sha256: sha256Hex(readFileSync(config.flowsFile)) },
    record: { dir: recorded, sha256: sha256Hex(readFileSync(join(recorded, "record.json"))), flowsSha256: record.flowsSha256, inputsSha256: record.inputsSha256 },
    browser: { version: record.browser.version },
    candidate: candidateEvidence(config),
    flows: Object.fromEntries(out.flows.map((f) => [f.name, f.status])),
    counts: { total: out.totals.flows, passed: out.totals.passed, failed: out.totals.failed },
    report: { file: out.reportFile, sha256: sha256Hex(readFileSync(out.reportFile)) },
  };
  const receiptFile = join(out.runDir, "receipt.json");
  writeFileSync(receiptFile, JSON.stringify(sealWebReceipt(receipt), null, 2) + "\n");
  return { ...out, receiptFile };
}
