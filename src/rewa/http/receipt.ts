// `rewa.http-receipt/1` and `rewa http verify`.
//
// As in rewa app: the receipt binds the decision to the configuration, the
// requests, the record, the files of both sides and the report by SHA-256,
// and seals itself with the digest of its own canonical JSON. A `passed`
// receipt is accepted only after REWA has sent all requests again.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { removeTemp } from "../../temp.js";
import type { InvalidField } from "../app/receipt.js";
import { rewaVersion } from "../app/record.js";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import type { HttpCheckResult } from "./check.js";
import { type HttpConfig, loadHttpConfig } from "./config.js";
import { type Expected, HTTP_RECORD_SCHEMA, filesOf, inputsDigest, sourceFiles } from "./record.js";

export const HTTP_RECEIPT_SCHEMA = "rewa.http-receipt/1";
export const HTTP_VERIFY_SCHEMA = "rewa.http-verify/1";

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const count = z.number().int().min(0);
const receiptShape = z
  .object({
    schema: z.literal(HTTP_RECEIPT_SCHEMA),
    decision: z.enum(["passed", "failed"]),
    createdAt: z.string(),
    rewa: z.string(),
    config: z.object({ file: z.string(), sha256: hex }).strict(),
    requests: z.object({ file: z.string(), sha256: hex }).strict(),
    /** The requests of each variant, by its name. */
    variants: z.record(hex).optional(),
    record: z.object({ dir: z.string(), sha256: hex, runsSha256: hex, inputsSha256: hex }).strict(),
    source: z.object({ run: z.array(z.string()), files: z.record(hex) }).strict(),
    candidate: z.object({ run: z.array(z.string()), build: z.array(z.string()).optional(), files: z.record(hex) }).strict(),
    counts: z.object({ requests: count, compared: count, differing: count, differingFiles: count, extra: count, differingExtra: count, leftOut: count }).strict(),
    extra: count,
    seed: z.number().int(),
    report: z.object({ file: z.string(), sha256: hex }).strict(),
    seal: hex,
  })
  .strict();

export type HttpReceipt = z.infer<typeof receiptShape>;

const candidateFiles = (config: HttpConfig): Record<string, string> => {
  try {
    return filesOf(config, "candidate");
  } catch {
    // A build that failed leaves no program.
    return {};
  }
};

const variantRequests = (config: HttpConfig): Record<string, string> => Object.fromEntries(config.variants.map((v) => [v.name, fileSha(v.requestsFile)]));

export function writeHttpReceipt(o: { config: HttpConfig; expected: Expected; result: HttpCheckResult; now?: () => Date }): string {
  const { config, expected, result } = o;
  const body: Omit<HttpReceipt, "seal"> = {
    schema: HTTP_RECEIPT_SCHEMA,
    decision: result.decision as "passed" | "failed",
    createdAt: (o.now ?? (() => new Date()))().toISOString(),
    rewa: rewaVersion(),
    config: { file: config.file, sha256: sha256Hex(config.bytes) },
    requests: { file: config.requestsFile, sha256: sha256Hex(readFileSync(config.requestsFile)) },
    ...(config.variants.length === 0 ? {} : { variants: variantRequests(config) }),
    record: { dir: expected.dir, sha256: sha256Hex(readFileSync(join(expected.dir, "record.json"))), runsSha256: expected.file.runsSha256, inputsSha256: expected.file.inputsSha256 },
    source: { run: config.source.run, files: sourceFiles(config) },
    candidate: { run: config.candidate.run, ...(config.candidate.build === undefined ? {} : { build: config.candidate.build }), files: candidateFiles(config) },
    counts: result.counts,
    extra: result.extra,
    seed: result.seed,
    report: { file: result.reportFile, sha256: sha256Hex(readFileSync(result.reportFile)) },
  };
  const file = join(result.runDir, "receipt.json");
  writeFileSync(file, JSON.stringify({ ...body, seal: canonicalDigest(body) }, null, 2) + "\n");
  return file;
}

export interface HttpVerifyResult {
  schema: typeof HTTP_VERIFY_SCHEMA;
  decision: "passed" | "failed" | "incomplete" | "invalid";
  exitCode: 0 | 1 | 3 | 4;
  receipt: string;
  invalid: InvalidField[];
  reason: string;
  rerun?: { decision: string; counts: HttpCheckResult["counts"] };
}

const fileSha = (path: string): string => {
  try {
    return sha256Hex(readFileSync(path));
  } catch {
    return "missing";
  }
};

/** Checks a receipt against the files on disk and, when it says passed, checks the port again. */
export async function verifyHttpReceipt(receiptPath: string, log?: (line: string) => void): Promise<HttpVerifyResult> {
  const base = { schema: HTTP_VERIFY_SCHEMA, receipt: receiptPath } as const;
  const invalid = (reason: string, fields: InvalidField[] = []): HttpVerifyResult => ({ ...base, decision: "invalid", exitCode: 4, invalid: fields, reason });
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch {
    return invalid("The receipt is missing or is not JSON.");
  }
  const parsed = receiptShape.safeParse(raw);
  if (!parsed.success) return invalid(`The receipt does not have the ${HTTP_RECEIPT_SCHEMA} shape: ` + parsed.error.issues.slice(0, 3).map((i) => `/${i.path.join("/")} ${i.message}`).join("; "));
  const r = parsed.data;
  const { seal, ...body } = r;
  const fields: InvalidField[] = [];
  const same = (field: string, expected: string, actual: string): void => {
    if (expected !== actual) fields.push({ field, expected, actual });
  };
  same("seal", seal, canonicalDigest(body));
  same("config.sha256", r.config.sha256, fileSha(r.config.file));
  same("requests.sha256", r.requests.sha256, fileSha(r.requests.file));
  same("record.sha256", r.record.sha256, fileSha(join(r.record.dir, "record.json")));
  same("report.sha256", r.report.sha256, fileSha(r.report.file));
  let record: { schema?: unknown; runs?: unknown; inputsSha256?: unknown } = {};
  try {
    record = JSON.parse(readFileSync(join(r.record.dir, "record.json"), "utf8"));
  } catch {
    record = {};
  }
  same("record.schema", HTTP_RECORD_SCHEMA, String(record.schema));
  same("record.runsSha256", r.record.runsSha256, record.runs === undefined ? "missing" : canonicalDigest(record.runs));
  if (r.decision === "passed") same("decision", "passed", r.counts.requests > 0 && r.counts.differing + r.counts.differingFiles + r.counts.differingExtra === 0 ? "passed" : "failed");
  try {
    const config = loadHttpConfig(r.config.file);
    same("inputs", r.record.inputsSha256, inputsDigest(config));
    same("variants", JSON.stringify(r.variants ?? {}), JSON.stringify(variantRequests(config)));
    same("source.files", JSON.stringify(r.source.files), JSON.stringify(sourceFiles(config)));
    same("candidate.run", JSON.stringify(r.candidate.run), JSON.stringify(config.candidate.run));
    same("candidate.files", JSON.stringify(r.candidate.files), JSON.stringify(candidateFiles(config)));
  } catch (e) {
    fields.push({ field: "config", expected: "a readable rewa.http/1 configuration", actual: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  }
  if (fields.length > 0) return invalid("The receipt does not match the files on disk. Run rewa http check again to get a new one.", fields);
  if (r.decision === "failed") return { ...base, decision: "failed", exitCode: 1, invalid: [], reason: "The receipt says that the port differs; its digests match the files on disk." };

  const { checkHttp } = await import("./check.js");
  const runsDir = mkdtempSync(join(tmpdir(), "rewa-http-verify-"));
  try {
    const again = await checkHttp(r.config.file, { recorded: r.record.dir, runsDir, runId: "verify", skipBuild: true, extra: r.extra, seed: r.seed, ...(log === undefined ? {} : { log }) });
    const rerun = { decision: again.decision, counts: again.counts };
    if (again.decision === "passed") return { ...base, decision: "passed", exitCode: 0, invalid: [], reason: "Every digest matches, and the port gave the same answers again.", rerun };
    const why = again.reason ?? (again.differences[0] === undefined ? "" : `${again.differences[0].requests[0]}: ${again.differences[0].part} ${again.differences[0].place}`.trim());
    return { ...base, decision: again.decision, exitCode: again.exitCode, invalid: [], reason: `The digests match, but the new check ${again.decision === "failed" ? "found a difference" : "could not finish"}: ${why}`, rerun };
  } finally {
    removeTemp(runsDir);
  }
}
