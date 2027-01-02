// `rewa.web-receipt/1` and `rewa web verify`.
//
// A receipt binds the decision to the configuration, the flows file, the
// record, the browser, the candidate's serve files and bind trees and the
// check report by SHA-256, and seals itself with the digest of its own
// canonical JSON. Verification recomputes every digest from the files on
// disk; any difference is `invalid` (exit 4). A `failed` receipt is reported
// as failed. A `passed` receipt is accepted only after REWA checks the sealed
// candidate again in the browser, without rebuilding it.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTemp } from "../../temp.js";
import { z } from "zod";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import { commandFiles } from "../app/record.js";
import type { PlaywrightLoader } from "./browser.js";
import { type WebConfig, loadWebConfig } from "./config.js";
import { RECORD_SCHEMA, bindDigests, webInputsDigest } from "./record.js";
import { resolveWebCommand } from "./servers.js";

export const RECEIPT_SCHEMA = "rewa.web-receipt/1";
export const WEB_VERIFY_SCHEMA = "rewa.web-verify/1";

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const seriesShape = z.object({ median: z.number(), low: z.number(), high: z.number(), runs: z.number().int() }).strict();
const thresholdShape = z
  .object({
    name: z.string(),
    limit: z.number(),
    unit: z.enum(["ms", "bytes", "ratio"]),
    exceeded: z.boolean(),
    detail: z.string(),
  })
  .strict();
const metricShape = z
  .object({
    id: z.enum(["ttfb", "fcp", "lcp", "cls", "interaction", "domNodes", "requests", "transferredBytes", "scriptBytes"]),
    name: z.string(),
    unit: z.enum(["ms", "bytes", "count", "cls"]),
    original: seriesShape.nullable(),
    candidate: seriesShape.nullable(),
    port: z.enum(["better", "worse", "same"]),
    factor: z.number(),
    said: z.string(),
    measured: z.boolean(),
    judged: z.boolean(),
    thresholds: z.array(thresholdShape),
    note: z.string().optional(),
  })
  .strict();
const performanceShape = z
  .object({
    decision: z.enum(["passed", "failed"]),
    runs: z.number().int(),
    busy: z.number(),
    lab: z.literal(true),
    thresholds: z
      .object({
        lcpMs: z.number(),
        inpMs: z.number(),
        cls: z.number(),
        ttfbMs: z.number(),
        fcpMs: z.number(),
        scriptBytes: z.number(),
      })
      .strict(),
    metrics: z.array(metricShape),
  })
  .strict();
const receiptShape = z
  .object({
    schema: z.literal(RECEIPT_SCHEMA),
    decision: z.enum(["passed", "failed"]),
    createdAt: z.string(),
    rewa: z.string(),
    config: z.object({ file: z.string(), sha256: hex }).strict(),
    flowsFile: z.object({ file: z.string(), sha256: hex }).strict(),
    record: z.object({ dir: z.string(), sha256: hex, flowsSha256: hex, inputsSha256: hex }).strict(),
    browser: z.object({ version: z.string() }).strict(),
    candidate: z
      .object({
        serve: z.object({ run: z.array(z.string()), files: z.record(hex) }).strict(),
        build: z.array(z.string()).optional(),
        bind: z.record(z.string()),
      })
      .strict(),
    flows: z.record(z.enum(["passed", "failed", "incomplete"])),
    counts: z.object({ total: z.number().int(), passed: z.number().int(), failed: z.number().int() }).strict(),
    report: z.object({ file: z.string(), sha256: hex }).strict(),
    performance: performanceShape.optional(),
    seal: hex,
  })
  .strict();

export type WebReceipt = z.infer<typeof receiptShape>;

export function sealWebReceipt(r: Omit<WebReceipt, "seal">): WebReceipt {
  return { ...r, seal: canonicalDigest(r) };
}

/** Candidate evidence a receipt binds: its serve command files and bind trees ("missing" for an absent bind path). */
export function candidateEvidence(config: WebConfig): WebReceipt["candidate"] {
  let files: Record<string, string> = {};
  try {
    files = commandFiles(resolveWebCommand(config.dir, config.candidate.serve.run, "candidate.serve.run"));
  } catch {
    files = {};
  }
  const bind: Record<string, string> = {};
  for (const b of config.candidate.serve.bind) {
    try {
      bind[b] = bindDigests(config.dir, [b])[b];
    } catch {
      bind[b] = "missing";
    }
  }
  return { serve: { run: config.candidate.serve.run, files }, ...(config.candidate.build ? { build: config.candidate.build.run } : {}), bind };
}

export interface InvalidField {
  field: string;
  expected: string;
  actual: string;
}

export interface WebVerifyResult {
  schema: typeof WEB_VERIFY_SCHEMA;
  decision: "passed" | "failed" | "incomplete" | "invalid";
  exitCode: 0 | 1 | 3 | 4;
  receipt: string;
  invalid: InvalidField[];
  reason: string;
  rerun?: { decision: string; passed: number; total: number };
}

const fileSha = (path: string): string => {
  try {
    return sha256Hex(readFileSync(path));
  } catch {
    return "missing";
  }
};

export async function verifyWebReceipt(receiptPath: string, log?: (line: string) => void, loader?: PlaywrightLoader): Promise<WebVerifyResult> {
  const base = { schema: WEB_VERIFY_SCHEMA, receipt: receiptPath } as const;
  const invalid = (reason: string, fields: InvalidField[] = []): WebVerifyResult => ({ ...base, decision: "invalid", exitCode: 4, invalid: fields, reason });
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch {
    return invalid("The receipt is missing or is not JSON.");
  }
  const parsed = receiptShape.safeParse(raw);
  if (!parsed.success) return invalid(`The receipt does not have the ${RECEIPT_SCHEMA} shape: ` + parsed.error.issues.slice(0, 3).map((i) => "/" + i.path.join("/") + " " + i.message).join("; "));
  const r = parsed.data;
  const { seal, ...body } = r;
  const fields: InvalidField[] = [];
  const same = (field: string, expected: string, actual: string) => {
    if (expected !== actual) fields.push({ field, expected, actual });
  };
  same("seal", seal, canonicalDigest(body));
  same("config.sha256", r.config.sha256, fileSha(r.config.file));
  same("flowsFile.sha256", r.flowsFile.sha256, fileSha(r.flowsFile.file));
  same("record.sha256", r.record.sha256, fileSha(join(r.record.dir, "record.json")));
  same("report.sha256", r.report.sha256, fileSha(r.report.file));
  let record: { schema?: unknown; flowsSha256?: unknown; inputsSha256?: unknown; flows?: unknown; browser?: { version?: unknown } } = {};
  try {
    record = JSON.parse(readFileSync(join(r.record.dir, "record.json"), "utf8"));
  } catch {
    record = {};
  }
  same("record.schema", RECORD_SCHEMA, String(record.schema));
  same("record.flowsSha256", r.record.flowsSha256, record.flows === undefined ? "missing" : canonicalDigest(record.flows));
  same("record.inputsSha256", r.record.inputsSha256, String(record.inputsSha256));
  same("browser.version", r.browser.version, String(record.browser?.version));
  const counted = Object.values(r.flows);
  same("counts", JSON.stringify(r.counts), JSON.stringify({ total: counted.length, passed: counted.filter((s) => s === "passed").length, failed: counted.filter((s) => s === "failed").length }));
  if (r.performance === undefined) {
    if (r.decision === "passed") same("decision", "passed", counted.length > 0 && counted.every((s) => s === "passed") ? "passed" : "failed");
  } else {
    const passed = counted.length > 0 && counted.every((s) => s === "passed") && r.performance.decision === "passed";
    same("decision", r.decision, passed ? "passed" : "failed");
    same("performance.decision", r.performance.decision, r.decision === "passed" ? "passed" : "failed");
    let report: { runs?: unknown; thresholds?: unknown; metrics?: unknown } = {};
    try {
      report = JSON.parse(readFileSync(r.report.file, "utf8"));
    } catch {
      report = {};
    }
    same("performance.runs", String(r.performance.runs), String(report.runs));
    same("performance.thresholds", canonicalDigest(r.performance.thresholds), report.thresholds === undefined ? "missing" : canonicalDigest(report.thresholds));
    same("performance.metrics", canonicalDigest(r.performance.metrics), report.metrics === undefined ? "missing" : canonicalDigest(report.metrics));
  }
  try {
    const config = loadWebConfig(r.config.file);
    same("flowsFile.file", r.flowsFile.file, config.flowsFile);
    let inputs: string;
    try {
      inputs = webInputsDigest(config);
    } catch (e) {
      inputs = e instanceof Error ? e.message.slice(0, 200) : String(e);
    }
    same("inputs", r.record.inputsSha256, inputs);
    const now = candidateEvidence(config);
    same("candidate.serve.run", JSON.stringify(r.candidate.serve.run), JSON.stringify(now.serve.run));
    same("candidate.serve.files", JSON.stringify(r.candidate.serve.files), JSON.stringify(now.serve.files));
    same("candidate.build", JSON.stringify(r.candidate.build ?? null), JSON.stringify(now.build ?? null));
    same("candidate.bind", canonicalDigest(r.candidate.bind), canonicalDigest(now.bind));
    if (r.performance !== undefined) same("performance.thresholds.config", canonicalDigest(r.performance.thresholds), canonicalDigest(config.performance));
  } catch (e) {
    fields.push({ field: "config", expected: "a readable rewa.web/1 configuration", actual: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  }
  if (fields.length > 0) {
    const sourceMoved = fields.some((f) => f.field === "inputs");
    return invalid(sourceMoved
      ? `The receipt is stale: the source app, its services, the flows or the settings changed since it was recorded. Record again with rewa web record --config ${r.config.file} and check the candidate again.`
      : "The receipt does not match the files on disk.", fields);
  }
  if (r.decision === "failed") return { ...base, decision: "failed", exitCode: 1, invalid: [], reason: "The receipt records a failed check; its digests match the files on disk." };

  const { checkWeb } = await import("./check.js");
  const runsDir = mkdtempSync(join(tmpdir(), "rewa-web-verify-"));
  try {
    const again = await checkWeb({ configPath: r.config.file, recorded: r.record.dir, runsDir, runId: "verify", skipBuild: true, ...(log ? { log } : {}), ...(loader ? { loader } : {}) });
    const rerun = { decision: again.decision, passed: again.totals.passed, total: again.totals.flows };
    if (again.decision === "passed") return { ...base, decision: "passed", exitCode: 0, invalid: [], reason: "Every digest matches and an independent check in the browser passed.", rerun };
    return { ...base, decision: again.decision, exitCode: again.exitCode, invalid: [], reason: "The digests match, but the independent check " + again.decision + (again.reason ? ": " + again.reason : "."), rerun };
  } finally {
    removeTemp(runsDir);
  }
}
