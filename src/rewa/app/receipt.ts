// `rewa.app-receipt/1` and `rewa app verify`.
//
// A receipt binds the decision to the configuration, the record, the source
// and candidate files and the replay report by SHA-256, and seals itself with
// the digest of its own canonical JSON. Verification recomputes every digest
// from the files on disk; any difference is `invalid` (exit 4). A `failed`
// receipt is reported as failed. A `passed` receipt is accepted only after
// REWA replays the sealed candidate again, without rebuilding it.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTemp } from "../../temp.js";
import { z } from "zod";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import { loadAppConfig } from "./config.js";
import { RECORD_SCHEMA, commandFiles, inputsDigest } from "./record.js";
import { resolveCommand } from "./run.js";

export const RECEIPT_SCHEMA = "rewa.app-receipt/1";
export const APP_VERIFY_SCHEMA = "rewa.app-verify/1";

const hex = z.string().regex(/^[0-9a-f]{64}$/);
const receiptShape = z
  .object({
    schema: z.literal(RECEIPT_SCHEMA),
    decision: z.enum(["passed", "failed"]),
    createdAt: z.string(),
    rewa: z.string(),
    config: z.object({ file: z.string(), sha256: hex }).strict(),
    record: z.object({ dir: z.string(), sha256: hex, casesSha256: hex, inputsSha256: hex }).strict(),
    source: z.object({ run: z.array(z.string()), files: z.record(hex) }).strict(),
    candidate: z.object({ run: z.array(z.string()), build: z.array(z.string()).optional(), files: z.record(hex) }).strict(),
    cases: z.record(z.enum(["passed", "failed"])),
    counts: z.object({ total: z.number().int(), passed: z.number().int(), failed: z.number().int() }).strict(),
    extra: z.object({ asked: z.number().int(), compared: z.number().int(), differing: z.number().int() }).strict().optional(),
    report: z.object({ file: z.string(), sha256: hex }).strict(),
    seal: hex,
  })
  .strict();

export type AppReceipt = z.infer<typeof receiptShape>;

export function sealReceipt(r: Omit<AppReceipt, "seal">): AppReceipt {
  return { ...r, seal: canonicalDigest(r) };
}

export interface InvalidField {
  field: string;
  expected: string;
  actual: string;
}

export interface AppVerifyResult {
  schema: typeof APP_VERIFY_SCHEMA;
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

export async function verifyAppReceipt(receiptPath: string, log?: (line: string) => void): Promise<AppVerifyResult> {
  const base = { schema: APP_VERIFY_SCHEMA, receipt: receiptPath } as const;
  const invalid = (reason: string, fields: InvalidField[] = []): AppVerifyResult => ({ ...base, decision: "invalid", exitCode: 4, invalid: fields, reason });
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch {
    return invalid("The receipt is missing or is not JSON.");
  }
  const parsed = receiptShape.safeParse(raw);
  if (!parsed.success) return invalid("The receipt does not have the rewa.app-receipt/1 shape: " + parsed.error.issues.slice(0, 3).map((i) => "/" + i.path.join("/") + " " + i.message).join("; "));
  const r = parsed.data;
  const { seal, ...body } = r;
  const fields: InvalidField[] = [];
  const same = (field: string, expected: string, actual: string) => {
    if (expected !== actual) fields.push({ field, expected, actual });
  };
  same("seal", seal, canonicalDigest(body));
  same("config.sha256", r.config.sha256, fileSha(r.config.file));
  same("record.sha256", r.record.sha256, fileSha(join(r.record.dir, "record.json")));
  same("report.sha256", r.report.sha256, fileSha(r.report.file));
  let record: { schema?: unknown; casesSha256?: unknown; inputsSha256?: unknown; cases?: unknown } = {};
  try {
    record = JSON.parse(readFileSync(join(r.record.dir, "record.json"), "utf8"));
  } catch {
    record = {};
  }
  same("record.schema", RECORD_SCHEMA, String(record.schema));
  same("record.casesSha256", r.record.casesSha256, record.cases === undefined ? "missing" : canonicalDigest(record.cases));
  same("record.inputsSha256", r.record.inputsSha256, String(record.inputsSha256));
  const counted = Object.values(r.cases);
  same("counts", JSON.stringify(r.counts), JSON.stringify({ total: counted.length, passed: counted.filter((s) => s === "passed").length, failed: counted.filter((s) => s === "failed").length }));
  if (r.decision === "passed") same("decision", "passed", counted.length > 0 && counted.every((s) => s === "passed") && (r.extra?.differing ?? 0) === 0 ? "passed" : "failed");
  try {
    const config = loadAppConfig(r.config.file);
    const source = resolveCommand(config.dir, config.source.run, "source.run");
    same("inputs", r.record.inputsSha256, inputsDigest(config, source));
    same("source.files", JSON.stringify(r.source.files), JSON.stringify(commandFiles(source)));
    same("candidate.run", JSON.stringify(r.candidate.run), JSON.stringify(config.candidate.run));
    same("candidate.files", JSON.stringify(r.candidate.files), JSON.stringify(commandFiles(resolveCommand(config.dir, config.candidate.run, "candidate.run"))));
  } catch (e) {
    fields.push({ field: "config", expected: "a readable rewa.app/1 configuration", actual: e instanceof Error ? e.message.slice(0, 200) : String(e) });
  }
  if (fields.length > 0) {
    // Same decision and exit code; the reason says when the source moved on, and where to see what changed.
    const sourceMoved = fields.some((f) => f.field === "inputs" || f.field === "source.files");
    return invalid(sourceMoved
      ? `The receipt is stale: the source changed since it was recorded. Run rewa app drift --config ${r.config.file} to see which recorded answers changed.`
      : "The receipt does not match the files on disk.", fields);
  }
  if (r.decision === "failed") return { ...base, decision: "failed", exitCode: 1, invalid: [], reason: "The receipt records a failed replay; its digests match the files on disk." };

  const { replayApp } = await import("./replay.js");
  const runsDir = mkdtempSync(join(tmpdir(), "rewa-app-verify-"));
  try {
    const again = await replayApp({ configPath: r.config.file, recorded: r.record.dir, runsDir, runId: "verify", skipBuild: true, extra: r.extra?.asked ?? 0, log });
    const rerun = { decision: again.decision, passed: again.passed, total: again.total };
    if (again.decision === "passed") return { ...base, decision: "passed", exitCode: 0, invalid: [], reason: "Every digest matches and an independent replay passed.", rerun };
    return { ...base, decision: again.decision, exitCode: again.exitCode, invalid: [], reason: "The digests match, but the independent replay " + again.decision + (again.reason ? ": " + again.reason : "."), rerun };
  } finally {
    removeTemp(runsDir);
  }
}
