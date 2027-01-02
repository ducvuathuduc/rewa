// `rewa web record`: run every flow on the source app twice in a browser and
// keep what the page showed and sent. A flow whose two runs differ after the
// normalizers is unstable; a flow REWA cannot observe or compare is refused.
// Either makes the record incomplete (exit 3).
//
// Layout of the record folder:
//   record.json         status, digests, browser, flows and their digests
//   flows/<flow>.json   the checkpoints of run 1, after the normalizers

import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import { commandFiles, rewaVersion } from "../app/record.js";
import { AppRefusal, walkTree } from "../app/snapshot.js";
import { insideRel } from "../app/config.js";
import { type OpenedBrowser, type PlaywrightLoader, WebRefusal, openBrowser } from "./browser.js";
import { type FlowRun, normalizeRun } from "./capture.js";
import { compareFlowRuns } from "./compare.js";
import { type Flow, WEB_NORMALIZERS, type WebConfig, type WebNormalizer, type WebServer, WebUsageError, loadFlows, loadWebConfig } from "./config.js";
import { runFlow } from "./flow.js";
import { ServerNotReady, resolveWebCommand, runWebBuild } from "./servers.js";

export const RECORD_SCHEMA = "rewa.web-record/1";
export const FLOW_SCHEMA = "rewa.web-flow/1";

/** Default record folder, inside the configuration folder. */
export function defaultWebRecordDir(config: Pick<WebConfig, "dir">): string {
  return join(config.dir, ".rewa", "web-record");
}

/** SHA-256 of a bound file, or path -> SHA-256 of every file of a bound folder. */
export function treeDigest(dir: string, rel: string): string | Record<string, string> {
  const path = join(dir, ...rel.split("/"));
  let st;
  try {
    st = lstatSync(path);
  } catch {
    throw new WebRefusal(`bind path ${rel} does not exist`);
  }
  if (st.isSymbolicLink()) throw new WebRefusal(`bind path ${rel} is a link; REWA binds real folders and regular files`);
  if (st.isFile()) return sha256Hex(readFileSync(path));
  try {
    return Object.fromEntries([...walkTree(path, -1)].map(([p, s]) => [p, s.sha256]));
  } catch (e) {
    if (e instanceof AppRefusal) throw new WebRefusal(`bind path ${rel}: ${e.message}`);
    throw e;
  }
}

/** Bind path -> digest of what it holds now. */
export function bindDigests(dir: string, bind: readonly string[]): Record<string, string> {
  return Object.fromEntries(bind.map((b) => [b, canonicalDigest(treeDigest(dir, b))]));
}

function serverInputs(config: WebConfig, s: WebServer, field: string) {
  return {
    name: s.name,
    run: s.run,
    env: s.env,
    ready: s.ready,
    files: commandFiles(resolveWebCommand(config.dir, s.run, field)),
    fresh: Object.fromEntries(s.fresh.map((f) => [f, treeDigest(config.dir, f)])),
    bind: Object.fromEntries(s.bind.map((b) => [b, treeDigest(config.dir, b)])),
  };
}

/**
 * Digest of everything the recorded expectations depend on: the pair, the
 * source server and build with their files, the services, the source bind
 * trees (after the source build), the flows file and the browser, capture,
 * normalizer and limit settings. The candidate section is not part of it.
 * Page timing is not part of it either: it changes nothing in the comparison
 * of behaviour, so a record made before timing was captured stays valid.
 * Throws WebRefusal when a bind path is missing.
 */
export function webInputsDigest(config: WebConfig): string {
  const build = config.source.build;
  return canonicalDigest({
    pair: config.pair,
    source: {
      serve: serverInputs(config, config.source.serve, "source.serve.run"),
      build: build === undefined ? null : { run: build.run, cwd: build.cwd, env: build.env, files: commandFiles(resolveWebCommand(config.dir, build.run, "source.build.run")) },
    },
    services: config.services.map((s, i) => serverInputs(config, s, `services[${i}].run`)),
    flows: sha256Hex(readFileSync(config.flowsFile)),
    browser: config.browser,
    capture: config.capture,
    normalize: config.normalize,
    limits: config.limits,
  });
}

export interface WebUnstable {
  flow: string;
  checkpoint?: string;
  field: string;
  witness: string;
  hint?: string;
}

export interface WebRefused {
  flow: string;
  reason: string;
}

export interface WebRecordFile {
  schema: typeof RECORD_SCHEMA;
  status: "complete" | "incomplete";
  createdAt: string;
  rewa: string;
  pair: string | null;
  inputsSha256: string;
  browser: { name: "chromium"; version: string; playwright: string };
  flows: { name: string; sha256: string }[];
  flowsSha256: string;
  unstable: WebUnstable[];
  refused: WebRefused[];
}

export interface StoredFlow extends FlowRun {
  schema: typeof FLOW_SCHEMA;
}

export interface WebRecordOutcome {
  status: "complete" | "incomplete";
  exitCode: 0 | 3;
  dir: string;
  recordFile: string;
  total: number;
  recorded: number;
  unstable: WebUnstable[];
  refused: WebRefused[];
  ms: number;
}

/** Clears `out` when it is empty or an earlier web record; refuses any other folder and folders the servers copy or bind. */
function prepareOut(config: WebConfig, out: string): void {
  const servers = [config.source.serve, config.candidate.serve, ...config.services];
  for (const s of servers) {
    for (const f of [...s.fresh, ...s.bind]) {
      if (insideRel(join(config.dir, ...f.split("/")), out) !== undefined)
        throw new WebUsageError(`--out ${out} is inside ${f}, which ${s.name} copies or binds; choose a folder outside it`);
    }
  }
  if (existsSync(out)) {
    let ours = false;
    try {
      ours = (JSON.parse(readFileSync(join(out, "record.json"), "utf8")) as { schema?: unknown }).schema === RECORD_SCHEMA;
    } catch {
      ours = false;
    }
    if (!ours && readdirSync(out).length > 0) throw new WebUsageError(`--out ${out} exists and is not a REWA web record; choose an empty or new folder`);
    rmSync(out, { recursive: true, force: true });
  }
  mkdirSync(join(out, "flows"), { recursive: true });
}

/** Normalizers, beyond the configured ones, that make two differing runs equal. */
function stabilizingHint(config: WebConfig, one: FlowRun, two: FlowRun): string | undefined {
  const missing = WEB_NORMALIZERS.filter((n) => !config.normalize.includes(n));
  const tries: WebNormalizer[][] = [...missing.map((n) => [n]), missing];
  for (const extra of tries) {
    if (extra.length === 0) continue;
    const list = [...config.normalize, ...extra];
    if (compareFlowRuns(normalizeRun(one, list), normalizeRun(two, list), ["run 1", "run 2"]).length === 0)
      return `add ${extra.map((n) => JSON.stringify(n)).join(", ")} to "normalize" in the configuration`;
  }
  return undefined;
}

/** Why a source run cannot be recorded, or undefined. */
function refusalOf(r: FlowRun): string | undefined {
  if (r.stepFailure !== undefined) return `source step ${r.stepFailure.index + 1} ${r.stepFailure.step}: ${r.stepFailure.message}`;
  if (r.uncomparable.length > 0) return r.uncomparable.join("; ");
  return undefined;
}

export interface WebRecordOptions {
  configPath: string;
  out?: string;
  log?: (line: string) => void;
  now?: () => Date;
  loader?: PlaywrightLoader;
}

const tail = (s: string): string => s.trim().split(/\r?\n/).slice(-3).join(" | ").slice(-400);

export async function recordWeb(o: WebRecordOptions): Promise<WebRecordOutcome> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadWebConfig(o.configPath);
  const flows = loadFlows(config);
  for (const [i, s] of config.services.entries()) resolveWebCommand(config.dir, s.run, `services[${i}].run`);
  resolveWebCommand(config.dir, config.source.serve.run, "source.serve.run");
  if (config.source.build) resolveWebCommand(config.dir, config.source.build.run, "source.build.run");
  const out = o.out === undefined ? defaultWebRecordDir(config) : resolve(o.out);
  prepareOut(config, out);

  const stored: { name: string; sha256: string }[] = [];
  const unstable: WebUnstable[] = [];
  let refused: WebRefused[] = [];
  const browserInfo: WebRecordFile["browser"] = { name: "chromium", version: "", playwright: "" };
  const refuseAll = (reason: string) => {
    refused = [{ flow: "*", reason }];
    log(`refused: ${reason}`);
  };

  if (config.source.build !== undefined) {
    const b = await runWebBuild(config, config.source.build, "source.build");
    log(`source build: ${b.ok ? "ok" : "failed"} (${b.ms} ms)`);
    if (!b.ok) refused = flows.map((f) => ({ flow: f.name, reason: `source build failed (exit ${b.exit}): ${tail(b.output)}` }));
  }
  let inputsSha256 = "";
  if (refused.length === 0) {
    try {
      inputsSha256 = webInputsDigest(config);
    } catch (e) {
      if (!(e instanceof WebRefusal)) throw e;
      refuseAll(e.message);
    }
  }
  let opened: OpenedBrowser | undefined;
  if (refused.length === 0) {
    try {
      opened = await openBrowser(o.loader);
      browserInfo.version = opened.version;
      browserInfo.playwright = opened.playwright;
    } catch (e) {
      if (!(e instanceof WebRefusal)) throw e;
      refuseAll(e.message);
    }
  }
  if (opened !== undefined) {
    try {
      for (const flow of flows) await recordFlow(opened, config, flow, out, { stored, unstable, refused }, log);
    } finally {
      await opened.browser.close().catch(() => undefined);
    }
  }

  const status = unstable.length === 0 && refused.length === 0 && stored.length === flows.length ? "complete" : "incomplete";
  const record: WebRecordFile = {
    schema: RECORD_SCHEMA,
    status,
    createdAt: (o.now ?? (() => new Date()))().toISOString(),
    rewa: rewaVersion(),
    pair: config.pair,
    inputsSha256,
    browser: browserInfo,
    flows: stored,
    flowsSha256: canonicalDigest(stored),
    unstable,
    refused,
  };
  const recordFile = join(out, "record.json");
  writeFileSync(recordFile, JSON.stringify(record, null, 2) + "\n");
  return { status, exitCode: status === "complete" ? 0 : 3, dir: out, recordFile, total: flows.length, recorded: stored.length, unstable, refused, ms: Date.now() - started };
}

async function recordFlow(
  opened: OpenedBrowser,
  config: WebConfig,
  flow: Flow,
  out: string,
  acc: { stored: { name: string; sha256: string }[]; unstable: WebUnstable[]; refused: WebRefused[] },
  log: (line: string) => void,
): Promise<void> {
  const runs: FlowRun[] = [];
  for (let i = 0; i < 2; i++) {
    let r: FlowRun;
    try {
      r = await runFlow(opened.browser, config, flow, "source");
    } catch (e) {
      if (!(e instanceof WebRefusal || e instanceof ServerNotReady)) throw e;
      acc.refused.push({ flow: flow.name, reason: e.message });
      log(`${flow.name}: refused (${e.message})`);
      return;
    }
    const why = refusalOf(r);
    if (why !== undefined) {
      acc.refused.push({ flow: flow.name, reason: why });
      log(`${flow.name}: refused (${why})`);
      return;
    }
    runs.push(r);
  }
  const [one, two] = runs;
  const a = normalizeRun(one, config.normalize);
  const diffs = compareFlowRuns(a, normalizeRun(two, config.normalize), ["run 1", "run 2"]);
  if (diffs.length > 0) {
    const hint = stabilizingHint(config, one, two);
    const d = diffs[0];
    acc.unstable.push({ flow: flow.name, ...(d.checkpoint === undefined ? {} : { checkpoint: d.checkpoint }), field: d.field, witness: d.witness, ...(hint ? { hint } : {}) });
    log(`${flow.name}: unstable (${d.witness})`);
    return;
  }
  const s: StoredFlow = { schema: FLOW_SCHEMA, ...a };
  writeFileSync(join(out, "flows", flow.name + ".json"), JSON.stringify(s, null, 2) + "\n");
  acc.stored.push({ name: flow.name, sha256: canonicalDigest(s) });
  log(`${flow.name}: recorded (${a.checkpoints.length} checkpoints)`);
}

/** A recorded flow. Throws WebRefusal when its file is missing or changed after recording. */
export function loadStoredFlow(dir: string, name: string, sha256: string): StoredFlow {
  let s: StoredFlow;
  try {
    s = JSON.parse(readFileSync(join(dir, "flows", name + ".json"), "utf8")) as StoredFlow;
  } catch {
    throw new WebRefusal(`the record has no readable flow ${name}`);
  }
  if (canonicalDigest(s) !== sha256 || s.schema !== FLOW_SCHEMA || s.flow !== name) throw new WebRefusal(`record flow ${name} changed after recording`);
  return s;
}
