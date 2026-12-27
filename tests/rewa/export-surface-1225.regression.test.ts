// End-to-end regressions through the real CLI (rewa-cli.ts under tsx) and the
// MCP server for javascript->typescript: aliased exports can be recorded
// (bug 6) and a candidate that stops exporting the checked function fails
// (bug 7).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTwinportMcp } from "../../src/mcp/server.js";
import { readFileSync } from "node:fs";
import type { Canonical } from "../../src/engine/canonical.js";
import { parseTrace, printTrace } from "../../src/engine/trace-codec.js";
import type { TraceEntry } from "../../src/engine/types.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const CLI = join(ROOT, "src", "rewa-cli.ts");
const pair = "javascript->typescript";

let root: string;
let repo: string;
let runs: string;
let config: string;

function put(base: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    writeFileSync(join(base, file), text);
  }
}

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ["--import", TSX, CLI, ...args], { cwd: root, encoding: "utf8", timeout: 240_000 });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

function record(unit: string): string {
  const r = cli("record", "--pair", pair, "--unit", unit, "--repo", repo, "--runs-dir", runs, "--config", config, "--approve");
  expect(r.status, r.err + r.out).toBe(0);
  const trace = /trace: (.+\.trace)/.exec(r.out + r.err)?.[1]?.trim();
  if (!trace) throw new Error("no trace path in record output: " + r.out + r.err);
  return trace;
}

function check(unit: string, trace: string, candidate: string) {
  const r = cli("check", "--pair", pair, "--unit", unit, "--repo", repo, "--trace", trace,
    "--candidate", join(root, candidate), "--runs-dir", join(root, "check-runs"), "--json");
  try {
    return { code: r.status, ...JSON.parse(r.out) } as { code: number | null; status: string; [k: string]: unknown };
  } catch {
    throw new Error(`check printed no JSON (exit ${r.status}): ${r.out}${r.err}`);
  }
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "rewa-surface-"));
  repo = join(root, "js-src");
  runs = join(root, "runs");
  config = join(root, "rewa.config.json");
  writeFileSync(config, JSON.stringify({ caseBudget: 12, fuzzSeed: 1 }));
  put(repo, {
    "package.json": '{"name":"jssrc","version":"1.0.0","type":"module"}',
    "src/alias.js": "/**\n * @param {number} x\n * @returns {number}\n */\nfunction inc(x) {\n  return x + 1;\n}\nexport { inc as plusOne };\nexport default inc;\n",
    "src/api.js": "/**\n * @param {number} a\n * @param {number} b\n * @returns {number}\n */\nexport function add(a, b) {\n  return a + b;\n}\n",
    "src/arr.js": "/**\n * @param {number} n\n * @returns {Array<number | undefined>}\n */\nexport function holes(n) {\n  const k = Math.min(Math.max(Math.trunc(n) || 0, 0), 5);\n  const a = new Array(k);\n  if (k > 1) a[1] = 1;\n  return a;\n}\n",
    "src/big.js": "/**\n * @param {number} n\n * @returns {number}\n */\nexport function big(n) {\n  return 2 ** 53 + (n - n || 0);\n}\n",
  });
  put(root, {
    "ts-alias/src/alias.ts": "function inc(x: number): number {\n  return x + 1;\n}\nexport { inc as plusOne };\nexport default inc;\n",
    "ts-exported/src/api.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
    "ts-unexported/src/api.ts": "function add(a: number, b: number): number {\n  return a + b;\n}\nexport const unused = 0;\n",
    "ts-holes-undefined/src/arr.ts": "export function holes(n: number): Array<number | undefined> {\n  const k = Math.min(Math.max(Math.trunc(n) || 0, 0), 5);\n  const a: Array<number | undefined> = [];\n  for (let i = 0; i < k; i++) a.push(i === 1 ? 1 : undefined);\n  return a;\n}\n",
    "ts-holes/src/arr.ts": "export function holes(n: number): Array<number | undefined> {\n  const k = Math.min(Math.max(Math.trunc(n) || 0, 0), 5);\n  const a: Array<number | undefined> = new Array(k);\n  if (k > 1) a[1] = 1;\n  return a;\n}\n",
    "ts-renamed/src/api.ts": "function add(a: number, b: number): number {\n  return a + b;\n}\nexport { add as sum };\n",
    "ts-big-exact/src/big.ts": "export function big(n: number): number {\n  return 2 ** 53 + (n - n || 0);\n}\n",
    "ts-big-plus-one/src/big.ts": "export function big(n: number): number {\n  return (BigInt(2 ** 53) + 1n) as unknown as number;\n}\n",
  });
  const git = (...a: string[]) => spawnSync("git", ["-c", "user.name=rewa", "-c", "user.email=rewa@example.test", "-c", "core.autocrlf=false", ...a], { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
}, 60_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("aliased and default exports (bug 6)", () => {
  it("records and checks src/alias.js#plusOne and #default through CLI and MCP", async () => {
    for (const unit of ["src/alias.js#plusOne", "src/alias.js#default"]) {
      const trace = record(unit);
      const result = check(unit, trace, "ts-alias");
      expect(result, JSON.stringify(result).slice(0, 2000)).toMatchObject({ code: 0, status: "passed" });
    }
    const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir: join(root, "mcp-runs"), keyValues: [], log: () => {} });
    try {
      const response = await mcp.handleCall("record", { pair, unit: "src/alias.js#plusOne", repoRoot: repo, configPath: config });
      expect(response.structuredContent, JSON.stringify(response.structuredContent)).toMatchObject({ status: "ok" });
    } finally {
      await mcp.close();
    }
  }, 300_000);
});

describe("public API surface (bug 7)", () => {
  it("fails a TypeScript candidate that stops exporting the checked function (CLI check and MCP gate)", async () => {
    const unit = "src/api.js#add";
    const trace = record(unit);
    expect(check(unit, trace, "ts-exported")).toMatchObject({ code: 0, status: "passed" });
    for (const candidate of ["ts-unexported", "ts-renamed"]) {
      const result = check(unit, trace, candidate);
      expect(result.status, candidate + " " + JSON.stringify(result).slice(0, 2000)).toBe("failed");
      expect(result.code).toBe(1);
      expect(JSON.stringify(result)).toContain("public API");
    }
    const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir: join(root, "mcp-runs"), keyValues: [], log: () => {} });
    try {
      const gate = await mcp.handleCall("gate", { pair, unit, tracePath: trace, portDir: join(root, "ts-unexported"), repoRoot: repo });
      expect(gate.structuredContent, JSON.stringify(gate.structuredContent)).toMatchObject({
        verdict: "failed", accepted: false, failingCheck: "build",
      });
      expect(String(gate.structuredContent?.buildTail)).toContain("does not export");
      const good = await mcp.handleCall("gate", { pair, unit, tracePath: trace, portDir: join(root, "ts-exported"), repoRoot: repo });
      expect(good.structuredContent).toMatchObject({ verdict: "parity", accepted: true });
    } finally {
      await mcp.close();
    }
  }, 300_000);
});

/** What a recorder before format 2 wrote: every hole as an explicit undefined, format 1. */
function legacyTrace(text: string): string {
  const parsed = parseTrace(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const strip = (c: Canonical): Canonical => (c.t === "list" ? { t: "list", v: c.v.map(strip) } : c);
  const entries = parsed.entries.map((e): TraceEntry => ("obs" in e && e.obs.kind === "return" ? { ...e, obs: { ...e.obs, value: strip(e.obs.value) } } : e));
  const { v: _v, counts: _c, digest: _d, ...header } = parsed.meta;
  const printed = printTrace(header, entries, { keyValues: [] });
  return printed.replace('{"v":2,', '{"v":1,');
}

describe("sparse array holes (bug 3)", () => {
  it("fails a TypeScript candidate that fills holes with undefined (CLI check and MCP gate); an old v1 trace is incomplete", async () => {
    const unit = "src/arr.js#holes";
    const trace = record(unit);
    const text = readFileSync(trace, "utf8");
    expect(text.startsWith('{"v":2,')).toBe(true);
    expect(text).toMatch(/"holes":\[0[,\]]/);
    const bad = check(unit, trace, "ts-holes-undefined");
    expect(bad, JSON.stringify(bad).slice(0, 1500)).toMatchObject({ code: 1, status: "failed" });
    expect(check(unit, trace, "ts-holes")).toMatchObject({ code: 0, status: "passed" });
    const old = join(root, "legacy-holes.trace");
    writeFileSync(old, legacyTrace(text));
    const legacy = check(unit, old, "ts-holes");
    expect(legacy, JSON.stringify(legacy).slice(0, 1500)).toMatchObject({ code: 3, status: "incomplete" });
    const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir: join(root, "mcp-runs"), keyValues: [], log: () => {} });
    try {
      const gate = await mcp.handleCall("gate", { pair, unit, tracePath: trace, portDir: join(root, "ts-holes-undefined"), repoRoot: repo });
      expect(gate.structuredContent, JSON.stringify(gate.structuredContent)).toMatchObject({ accepted: false, failingCheck: "divergence" });
      const good = await mcp.handleCall("gate", { pair, unit, tracePath: trace, portDir: join(root, "ts-holes"), repoRoot: repo });
      expect(good.structuredContent).toMatchObject({ verdict: "parity", accepted: true });
      const stale = await mcp.handleCall("gate", { pair, unit, tracePath: old, portDir: join(root, "ts-holes"), repoRoot: repo });
      expect(stale.structuredContent, JSON.stringify(stale.structuredContent)).toMatchObject({ accepted: false, failingCheck: "no cases" });
      expect(String(stale.structuredContent?.reason)).toContain("cannot tell an array hole from undefined");
    } finally {
      await mcp.close();
    }
  }, 300_000);
});
describe("integers past 2^53 (retag must not round)", () => {
  it("fails a TypeScript candidate that returns 2^53+1n where the source returns 2^53 (CLI check and MCP gate)", async () => {
    const unit = "src/big.js#big";
    const trace = record(unit);
    expect(check(unit, trace, "ts-big-exact")).toMatchObject({ code: 0, status: "passed" });
    const bad = check(unit, trace, "ts-big-plus-one");
    expect(bad, JSON.stringify(bad).slice(0, 1500)).toMatchObject({ code: 1, status: "failed" });
    const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir: join(root, "mcp-runs"), keyValues: [], log: () => {} });
    try {
      const gate = await mcp.handleCall("gate", { pair, unit, tracePath: trace, portDir: join(root, "ts-big-plus-one"), repoRoot: repo });
      expect(gate.structuredContent, JSON.stringify(gate.structuredContent)).toMatchObject({ accepted: false });
      // The function gives one answer to every input, so a match alone does not accept the port.
      const good = await mcp.handleCall("gate", { pair, unit, tracePath: trace, portDir: join(root, "ts-big-exact"), repoRoot: repo });
      expect(good.structuredContent).toMatchObject({ verdict: "parity", accepted: false, decision: "incomplete" });
    } finally {
      await mcp.close();
    }
  }, 300_000);
});describe("--repo . from inside the source checkout", () => {
  it("checks with --repo . run from the checkout instead of exiting 2 on an empty source.repo", () => {
    const unit = "src/api.js#add";
    const trace = record(unit);
    const r = spawnSync(process.execPath, ["--import", TSX, CLI, "check", "--pair", pair, "--unit", unit, "--repo", ".", "--trace", trace,
      "--candidate", join(root, "ts-exported"), "--runs-dir", join(root, "check-runs-dot"), "--json"], { cwd: repo, encoding: "utf8", timeout: 240_000 });
    expect(r.status, (r.stderr ?? "") + (r.stdout ?? "").slice(0, 1500)).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ status: "passed" });
  }, 300_000);
});describe("verify after the source changed (W27)", () => {
  it("keeps decision invalid and names the receipt stale when the source changed since the check", () => {
    const unit = "src/api.js#add";
    const trace = record(unit);
    const c = check(unit, trace, "ts-exported");
    expect(c).toMatchObject({ code: 0, status: "passed" });
    const receipt = join(root, c.receipt as string);
    const contract = join(root, (c.contract as { file: string }).file);
    const file = join(repo, "src", "api.js");
    const before = readFileSync(file, "utf8");
    writeFileSync(file, before.replace("return a + b;", "return b + a;"));
    try {
      const r = cli("verify", "--receipt", receipt, "--contract", contract, "--candidate", join(root, "ts-exported"), "--runs-dir", join(root, "verify-runs"), "--json");
      expect(r.status, r.out.slice(0, 1500)).toBe(4);
      const body = JSON.parse(r.out) as { decision: string; reason: string };
      expect(body.decision).toBe("invalid");
      expect(body.reason).toContain("the Receipt is stale");
    } finally {
      writeFileSync(file, before);
    }
  }, 300_000);
});