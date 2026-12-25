// `rewa selftest`: plant candidates REWA must reject and one it must accept,
// run each through the real REWA path in a temporary folder, and report
// whether every plant got the expected decision. A plant whose toolchain is
// missing is skipped, and a skipped plant makes the exit code 3, never 0.
// Idea and table shape after Go Anything internal/selftest and Rust Anything
// src/selftest.rs (MIT).

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultRegistry } from "../adapters/index.js";
import { recordApp } from "./app/record.js";
import { verifyAppReceipt } from "./app/receipt.js";
import { replayApp } from "./app/replay.js";
import { runCheck } from "./check.js";
import { contractDigest, parseContract } from "./contract.js";
import { review } from "./review.js";

export const SELFTEST_SCHEMA = "rewa.selftest/1";

export interface PlantResult {
  plant: string;
  /** What the plant is. */
  about: string;
  expected: string;
  observed: string;
  /** null when the plant was skipped. */
  caught: boolean | null;
  ms: number;
}

export interface SelftestResult {
  schema: typeof SELFTEST_SCHEMA;
  decision: "passed" | "failed" | "incomplete";
  exitCode: 0 | 1 | 3;
  plants: PlantResult[];
}

/** Review settings for the bundled-port plants: the full review path with a smaller schedule. */
const SMALL_REVIEW = { budget: 600, sessions: 8, randomCalls: 32, shrinkRuns: 0 };

const asset = (path: string): string => fileURLToPath(new URL("../../review/" + path, import.meta.url));

const MV_SOURCE = `import { renameSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
renameSync(src, dst);
console.log("moved " + src + " -> " + dst);
`;
const MV_COPY = `import { copyFileSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
copyFileSync(src, dst);
console.log("moved " + src + " -> " + dst);
`;
const MV_GOOD = `import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
const [src, dst] = process.argv.slice(2);
writeFileSync(dst, readFileSync(src));
unlinkSync(src);
console.log("moved " + src + " -> " + dst);
`;

function appProject(root: string, name: string, candidate: string): string {
  const dir = join(root, name);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "data", "in.txt"), "hello\n");
  writeFileSync(join(dir, "cli.mjs"), MV_SOURCE);
  writeFileSync(join(dir, "candidate.mjs"), candidate);
  writeFileSync(join(dir, "cases.jsonl"), JSON.stringify({ name: "move", args: ["data/in.txt", "data/out.txt"] }) + "\n");
  const config = join(dir, "rewa.app.json");
  writeFileSync(config, JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.mjs"] }, candidate: { run: ["node", "candidate.mjs"] }, fresh: ["data"], cases: "cases.jsonl" }));
  return config;
}

async function appReplay(root: string, name: string, candidate: string) {
  const config = appProject(root, name, candidate);
  const rec = await recordApp({ configPath: config });
  if (rec.exitCode !== 0) return { decision: "record " + rec.status, receipt: undefined, witness: undefined };
  const r = await replayApp({ configPath: config, runsDir: join(root, "runs"), runId: name });
  return { decision: r.decision, receipt: r.receiptFile, witness: r.cases[0]?.differences[0]?.witness };
}

function reviewPlant(root: string, suite: "escape" | "integer", target: "go" | "python", candidate: string): string {
  const r = review({ suite, target, candidate, runsDir: join(root, "runs"), ...SMALL_REVIEW });
  if (r.failure?.kind === "toolchain-unavailable") return "skipped: " + (target === "go" ? "go" : "python") + " missing";
  // A failure must come from the comparison, not from a build or an asset problem.
  return r.decision === "failed" && r.failure?.kind !== "behavioral-mismatch" ? "failed (" + String(r.failure?.kind) + ")" : String(r.decision);
}

/** A contract whose only obligation lost its oracle; `rewa check` must not pass it. */
async function loosenedCheck(root: string): Promise<string> {
  const dir = join(root, "loose");
  const commit = "0".repeat(39) + "1";
  mkdirSync(join(dir, "src", ".git"), { recursive: true });
  writeFileSync(join(dir, "src", ".git", "HEAD"), commit + "\n");
  writeFileSync(join(dir, "src", "index.ts"), "export function f(x: number): number { return x + 1; }\n");
  mkdirSync(join(dir, "port"));
  writeFileSync(join(dir, "port", "port.go"), "package port\n\nfunc F(x float64) float64 { return x + 1 }\n");
  const raw = {
    schema: "rewa.contract/1", id: "selftest.loose", version: 1, job: "port",
    owner: { name: "selftest", may: [] },
    source: { repo: "src", commit, language: "typescript" },
    target: { language: "go", toolchain: { name: "go", min: "1.21" } },
    replaceSource: true,
    policy: { id: "selftest", version: 1, setOn: "2026-12-25", numeric: { mode: "exact", nanEqualsNan: true, signedZero: true, typeTagObservable: false }, errorMap: "pair-default", messages: "ignore", rationale: "Selftest plant." },
    env: { zones: ["UTC"], locales: ["en-US"], clock: "fixed:2026-01-15T12:00:00.000Z", seed: 1 },
    obligations: [{ id: "F-001", criticality: "required", surface: "function", entry: "index.ts#f", observe: ["outcome", "return.value"], oracle: null, check: "replay", note: "The oracle trace was removed from this contract." }],
    exclude: [], deltas: [],
  };
  const parsed = parseContract(raw);
  if (!parsed.ok) return "contract rejected: " + parsed.issues.map((i) => i.message).join("; ");
  writeFileSync(join(dir, "rewa.contract.json"), JSON.stringify(raw));
  let registry: ReturnType<typeof createDefaultRegistry> | undefined;
  try {
    const out = await runCheck({
      contract: parsed.contract, contractDigest: contractDigest(raw), contractPath: join(dir, "rewa.contract.json"),
      candidateDir: join(dir, "port"), root: dir, runsDir: join(root, "runs"), runId: "loose",
      registry: () => (registry ??= createDefaultRegistry()), cliArgv: ["rewa"],
    });
    const ob = out.result.obligations[0];
    return out.result.status === "incomplete" && ob?.reasons[0] !== "missing-oracle" ? "incomplete (" + ob?.reasons.join(", ") + ")" : out.result.status;
  } finally {
    registry?.disposeAll();
  }
}

/** `parent` holds the temporary working folder (default: the OS temp directory); it is removed afterwards. */
export async function runSelftest(log: (line: string) => void = () => undefined, parent: string = tmpdir()): Promise<SelftestResult> {
  mkdirSync(parent, { recursive: true });
  const root = mkdtempSync(join(parent, "rewa-selftest-"));
  const results: PlantResult[] = [];
  const plant = async (name: string, about: string, expected: string, run: () => Promise<string> | string): Promise<void> => {
    const t0 = Date.now();
    let observed: string;
    try {
      observed = await run();
    } catch (e) {
      observed = "error: " + (e instanceof Error ? e.message.split("\n")[0].slice(0, 200) : String(e));
    }
    const caught = observed.startsWith("skipped: ") ? null : observed === expected;
    results.push({ plant: name, about, expected, observed, caught, ms: Date.now() - t0 });
    log(`${name}: expected ${expected}, observed ${observed}`);
  };
  try {
    await plant("escape-go-entity", "bundled Go escape port with a wrong HTML entity (review --suite escape)", "failed",
      () => reviewPlant(root, "escape", "go", asset("escape/bad")));
    await plant("integer-python-float", "bundled Python integer port that rounds 2^53+1 through float (review --suite integer)", "failed",
      () => reviewPlant(root, "integer", "python", asset("integer/python/bad")));
    await plant("app-copy-not-move", "Node CLI port that copies instead of moving (app record + replay)", "failed", async () => {
      const r = await appReplay(root, "copy", MV_COPY);
      return r.decision === "failed" && r.witness !== "removed: data/in.txt (source) vs kept (candidate)" ? "failed with another witness: " + r.witness : r.decision;
    });
    let goodReceipt: string | undefined;
    await plant("app-correct-move", "Node CLI port that moves the file (app record + replay)", "passed", async () => {
      const r = await appReplay(root, "good", MV_GOOD);
      goodReceipt = r.receipt;
      return r.decision;
    });
    await plant("app-receipt-tampered", "one flipped byte in the passing app receipt (app verify)", "invalid", async () => {
      if (goodReceipt === undefined) return "error: the correct app candidate wrote no receipt";
      const text = readFileSync(goodReceipt, "utf8");
      const at = text.indexOf('"sha256": "') + '"sha256": "'.length;
      const tampered = join(root, "tampered-receipt.json");
      writeFileSync(tampered, text.slice(0, at) + (text[at] === "0" ? "1" : "0") + text.slice(at + 1));
      return (await verifyAppReceipt(tampered)).decision;
    });
    await plant("check-loosened-contract", "contract whose only obligation lost its oracle (check)", "incomplete", () => loosenedCheck(root));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  const decision = results.some((p) => p.caught === false) ? "failed" : results.some((p) => p.caught === null) ? "incomplete" : "passed";
  return { schema: SELFTEST_SCHEMA, decision, exitCode: decision === "passed" ? 0 : decision === "failed" ? 1 : 3, plants: results };
}
