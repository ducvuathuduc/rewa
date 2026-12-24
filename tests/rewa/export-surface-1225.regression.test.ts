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
  });
  put(root, {
    "ts-alias/src/alias.ts": "function inc(x: number): number {\n  return x + 1;\n}\nexport { inc as plusOne };\nexport default inc;\n",
    "ts-exported/src/api.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
    "ts-unexported/src/api.ts": "function add(a: number, b: number): number {\n  return a + b;\n}\nexport const unused = 0;\n",
    "ts-renamed/src/api.ts": "function add(a: number, b: number): number {\n  return a + b;\n}\nexport { add as sum };\n",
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
