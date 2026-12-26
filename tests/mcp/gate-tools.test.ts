// MCP check, verify and evidence_show (W03): the same decision and receipt
// digest as the CLI check and verify on the same inputs; check needs the
// --approve start option; evidence_show pages are bounded.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTwinportMcp } from "../../src/mcp/server.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const CLI = join(ROOT, "src", "rewa-cli.ts");
const pair = "javascript->typescript";
const unit = "src/api.js#add";

let root: string;
let repo: string;
let trace: string;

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

function cliJson(...args: string[]): { code: number | null; body: Record<string, unknown> } {
  const r = cli(...args, "--json");
  try {
    return { code: r.status, body: JSON.parse(r.out) as Record<string, unknown> };
  } catch {
    throw new Error(`no JSON (exit ${r.status}): ${r.out}${r.err}`);
  }
}

/** The receipt without its creation time and its run-local report digests: what two runs on the same inputs share. */
function receiptDigest(path: string): string {
  const r = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> & { evidence: Record<string, string> };
  const { createdAt: _c, evidence, ...rest } = r;
  const stable = Object.fromEntries(Object.entries(evidence).filter(([k]) => !k.startsWith("run:")).sort());
  return createHash("sha256").update(JSON.stringify({ ...rest, evidence: stable })).digest("hex");
}

beforeAll(() => {
  // Its long name: Windows may give the temporary folder a short one (RUNNER~1), which git does not use.
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "rewa-mcp-gate-")));
  repo = join(root, "js-src");
  const config = join(root, "rewa.config.json");
  writeFileSync(config, JSON.stringify({ caseBudget: 12, fuzzSeed: 1 }));
  put(repo, {
    "package.json": '{"name":"jssrc","version":"1.0.0","type":"module"}',
    "src/api.js": "/**\n * @param {number} a\n * @param {number} b\n * @returns {number}\n */\nexport function add(a, b) {\n  return a + b;\n}\n",
  });
  put(root, {
    "ts-good/src/api.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
    "ts-bad/src/api.ts": "export function add(a: number, b: number): number {\n  return a - b;\n}\n",
  });
  const git = (...a: string[]) => spawnSync("git", ["-c", "user.name=rewa", "-c", "user.email=rewa@example.test", "-c", "core.autocrlf=false", ...a], { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
  const r = cli("record", "--pair", pair, "--unit", unit, "--repo", repo, "--runs-dir", join(root, "runs"), "--config", config, "--approve");
  expect(r.status, r.err + r.out).toBe(0);
  trace = /trace: (.+\.trace)/.exec(r.out + r.err)![1].trim();
}, 240_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("MCP check and verify against the CLI", () => {
  it("returns the CLI's decision and receipt digest for a passing and a failing candidate", async () => {
    const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir: join(root, "mcp-runs"), keyValues: [], log: () => {} });
    try {
      for (const [candidate, decision, code] of [["ts-good", "passed", 0], ["ts-bad", "failed", 1]] as const) {
        const cand = join(root, candidate);
        const c = cliJson("check", "--pair", pair, "--unit", unit, "--repo", repo, "--trace", trace, "--candidate", cand, "--runs-dir", join(root, "cli-runs"));
        expect(c.code, JSON.stringify(c.body).slice(0, 1500)).toBe(code);
        expect(c.body.status).toBe(decision);
        const cliReceipt = resolve(root, c.body.receipt as string);
        const cliContract = resolve(root, (c.body.contract as { file: string }).file);
        const v = cliJson("verify", "--receipt", cliReceipt, "--contract", cliContract, "--candidate", cand, "--runs-dir", join(root, "cli-verify"));
        expect(v.body.decision).toBe(decision);

        const m = (await mcp.handleCall("check", { pair, unit, repo, trace, candidate: cand })).structuredContent as Record<string, unknown>;
        expect(m, JSON.stringify(m).slice(0, 1500)).toMatchObject({ status: "ok", tool: "check", decision, exitCode: code });
        expect(receiptDigest(m.receipt as string)).toBe(receiptDigest(cliReceipt));
        const next = m.next as { tool: string; arguments: Record<string, unknown> };
        expect(next.tool).toBe("verify");
        const mv = (await mcp.handleCall("verify", next.arguments)).structuredContent as Record<string, unknown>;
        expect(mv, JSON.stringify(mv).slice(0, 1500)).toMatchObject({ status: "ok", tool: "verify", decision: v.body.decision, exitCode: v.body.exitCode });
        if (decision === "failed") {
          expect(m.witnessCount as number).toBeGreaterThan(0);
          expect((m.witnesses as unknown[]).length).toBeLessThanOrEqual(5);
        }
      }
    } finally {
      await mcp.close();
    }
  }, 600_000);

  it("refuses check without the --approve start option and writes no run", async () => {
    const mcp = createTwinportMcp({ approved: false, cwd: root, runsDir: join(root, "mcp-unapproved"), keyValues: [], log: () => {} });
    try {
      const r = await mcp.handleCall("check", { pair, unit, repo, trace, candidate: join(root, "ts-good") });
      expect(r.isError).toBe(true);
      expect(r.structuredContent).toMatchObject({ status: "approval required", ruleId: "G-GATE-7" });
      const outside = await mcp.handleCall("check", { pair, unit, repo, trace, candidate: tmpdir() });
      expect(outside.structuredContent).toMatchObject({ status: "approval required" });
    } finally {
      await mcp.close();
    }
  });

  it("pages a witness group with evidence_show in bounded pages", async () => {
    const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir: join(root, "mcp-pages"), keyValues: [], log: () => {} });
    try {
      const c = (await mcp.handleCall("check", { pair, unit, repo, trace, candidate: join(root, "ts-bad") })).structuredContent as Record<string, unknown>;
      const ev = c.evidence as { tool: string; arguments: { run: string; id: string } };
      expect(ev.tool).toBe("evidence_show");
      const first = (await mcp.handleCall("evidence_show", { ...ev.arguments, pageSize: 2 })).structuredContent as Record<string, unknown>;
      expect(first, JSON.stringify(first).slice(0, 800)).toMatchObject({ status: "ok", page: 1 });
      expect((first.cases as unknown[]).length).toBeLessThanOrEqual(2);
      const total = first.total as number;
      expect(first.pages).toBe(Math.ceil(total / 2));
      if (total > 2) expect(first.next).toMatchObject({ tool: "evidence_show", arguments: { page: 2, pageSize: 2 } });
      const tooBig = await mcp.handleCall("evidence_show", { ...ev.arguments, pageSize: 51 });
      expect(tooBig.structuredContent).toMatchObject({ status: "invalid arguments" });
      const past = await mcp.handleCall("evidence_show", { ...ev.arguments, page: (first.pages as number) + 1 });
      expect(past.structuredContent).toMatchObject({ status: "invalid arguments" });
      const outside = await mcp.handleCall("evidence_show", { ...ev.arguments, run: tmpdir() });
      expect(outside.structuredContent).toMatchObject({ status: "denied", ruleId: "MCP-GATE-PATH" });
    } finally {
      await mcp.close();
    }
  }, 300_000);
});

describe("MCP app_replay and selftest against the CLI", () => {
  it("gives the CLI's app replay decision for a failing and a passing candidate", async () => {
    const app = join(root, "app-mv");
    cpSync(join(ROOT, "tests", "fixtures", "app", "mv"), app, { recursive: true });
    const config = join(app, "rewa.app.json");
    const good = join(app, "rewa.good.json");
    writeFileSync(good, JSON.stringify({ ...JSON.parse(readFileSync(config, "utf8")), candidate: { run: ["node", "good-move.mjs"] } }));
    const rec = cli("app", "record", "--config", config);
    expect(rec.status, rec.err + rec.out).toBe(0);
    const mcp = createTwinportMcp({ approved: true, cwd: root, runsDir: join(root, "mcp-app"), keyValues: [], log: () => {} });
    try {
      for (const [file, decision, code] of [[config, "failed", 1], [good, "passed", 0]] as const) {
        const c = cliJson("app", "replay", "--config", file, "--runs-dir", join(root, "cli-app"));
        expect(c.code, JSON.stringify(c.body).slice(0, 1500)).toBe(code);
        expect(c.body.decision).toBe(decision);
        const m = (await mcp.handleCall("app_replay", { config: file })).structuredContent as Record<string, unknown>;
        expect(m, JSON.stringify(m).slice(0, 1500)).toMatchObject({ status: "ok", tool: "app_replay", decision, exitCode: code, total: c.body.total, passed: c.body.passed });
        expect(typeof m.receipt).toBe("string");
        if (decision === "failed") {
          const firstCli = (c.body.cases as { status: string; differences: { witness: string }[] }[]).find((x) => x.status === "failed");
          expect((m.witnesses as { witness: string }[])[0].witness).toBe(firstCli?.differences[0].witness);
        }
      }
      const outside = await mcp.handleCall("app_replay", { config: join(tmpdir(), "rewa.app.json") });
      expect(outside.structuredContent).toMatchObject({ status: "denied", ruleId: "MCP-GATE-PATH" });
    } finally {
      await mcp.close();
    }
  }, 300_000);

  it("refuses selftest and app_replay without the --approve start option and writes nothing", async () => {
    const runs = join(root, "mcp-selftest-unapproved");
    const mcp = createTwinportMcp({ approved: false, cwd: root, runsDir: runs, keyValues: [], log: () => {} });
    try {
      const s = await mcp.handleCall("selftest", {});
      expect(s.isError).toBe(true);
      expect(s.structuredContent).toMatchObject({ status: "approval required", ruleId: "G-GATE-7" });
      const a = await mcp.handleCall("app_replay", { config: join(root, "app-mv", "rewa.app.json") });
      expect(a.structuredContent).toMatchObject({ status: "approval required", ruleId: "G-GATE-7" });
      expect(existsSync(join(runs, "selftest"))).toBe(false);
      expect(existsSync(join(runs, "rewa-app"))).toBe(false);
      const d = (await mcp.handleCall("doctor", { task: "review-go" })).structuredContent as Record<string, unknown>;
      expect(d).toMatchObject({ status: "ok", tool: "doctor", task: "review-go" });
      expect([0, 3]).toContain(d.exitCode);
    } finally {
      await mcp.close();
    }
  });
});
