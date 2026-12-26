// Process isolation over a real stdio server (W11): `node dist/mcp/rewa-mcp.js
// --approve` runs code-running tools in a child process each, so ping answers
// during a long call, cancelling kills the call's process tree, concurrent
// calls leave an intact session Audit_Log, and two servers on one runs
// directory keep separate chains. Build first (`npm run build`).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AuditLog } from "../../src/audit.js";

const ROOT = resolve(__dirname, "..", "..");
const ENTRY = join(ROOT, "dist", "mcp", "rewa-mcp.js");

interface Started {
  client: Client;
  stderr: () => string;
}

let work: string;
let runsDir: string;
const started: Started[] = [];

async function start(): Promise<Started> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  env.REWA_TEST_SLOW_TOOL = "1";
  const transport = new StdioClientTransport({ command: process.execPath, args: [ENTRY, "--tools", "all", "--approve", "--runs-dir", runsDir, "--max-parallel", "3"], cwd: work, env, stderr: "pipe" });
  let stderr = "";
  transport.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString("utf8");
  });
  const client = new Client({ name: "isolation-test", version: "0.0.0" });
  await client.connect(transport);
  const s = { client, stderr: () => stderr };
  started.push(s);
  return s;
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until<T>(get: () => T | undefined, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const sessionAudits = (): string[] => readdirSync(runsDir).filter((d) => d.startsWith("mcp-")).map((d) => join(runsDir, d, "audit.jsonl")).filter((f) => existsSync(f));

beforeAll(() => {
  expect(existsSync(ENTRY), "run npm run build first").toBe(true);
  work = mkdtempSync(join(tmpdir(), "rewa-mcp-iso-"));
  runsDir = mkdtempSync(join(tmpdir(), "rewa-mcp-iso-runs-"));
});

afterAll(async () => {
  for (const s of started) await s.client.close().catch(() => undefined);
  for (const d of [work, runsDir]) if (d !== undefined) rmSync(d, { recursive: true, force: true, maxRetries: 3 });
});

describe("process isolation over stdio", () => {
  it("answers ping during a running call, reports progress, and cancelling kills the call's process tree", async () => {
    const s = await start();
    const controller = new AbortController();
    let progress = 0;
    const call = s.client.callTool({ name: "test_slow", arguments: { seconds: 120 } }, undefined, {
      signal: controller.signal,
      timeout: 180_000,
      onprogress: () => {
        progress++;
      },
    });
    call.catch(() => undefined);
    const worker = Number(await until(() => /call test_slow worker pid (\d+)/.exec(s.stderr())?.[1], 30_000, "the worker pid"));
    const grandchild = Number(await until(() => /test_slow grandchild pid (\d+)/.exec(s.stderr())?.[1], 30_000, "the grandchild pid"));
    expect(alive(worker)).toBe(true);
    expect(alive(grandchild)).toBe(true);

    const t0 = Date.now();
    await s.client.ping();
    expect(Date.now() - t0).toBeLessThan(1_000);

    await until(() => (progress > 0 ? true : undefined), 12_000, "a progress notification");

    const t1 = Date.now();
    controller.abort();
    await expect(call).rejects.toThrow();
    await until(() => (!alive(worker) && !alive(grandchild) ? true : undefined), 3_000, "the call's processes to stop");
    expect(Date.now() - t1).toBeLessThan(3_000);
    await until(() => (/worker pid \d+ stopped \(cancelled\)/.test(s.stderr()) ? true : undefined), 3_000, "the cancelled log line");
    // The server logs "stopped (cancelled)" before it appends the call's entry, and the session
    // Audit_Log file only exists after its first append: wait for the file, then for the entry.
    const audit = await until(() => sessionAudits()[0], 3_000, "the session Audit_Log");
    const entry = await until(() => AuditLog.readAll(audit).find((e) => e.type === "tool_call" && e.detail.tool === "test_slow"), 3_000, "the cancelled entry");
    expect(entry.detail.status).toBe("cancelled");
    expect(AuditLog.verifyChain(audit).ok).toBe(true);
  }, 60_000);

  it("runs 6 concurrent calls and keeps the session Audit_Log chain intact", async () => {
    const s = started[0] ?? (await start());
    const gate = { pair: "nope->nope", unit: "src/a.js#f", tracePath: "a.trace", portDir: "port" };
    const calls = [0, 1, 2].flatMap(() => [
      s.client.callTool({ name: "list_pairs", arguments: {} }),
      s.client.callTool({ name: "gate", arguments: gate }),
    ]);
    const results = await Promise.all(calls);
    const status = (r: (typeof results)[number]) => ((r.structuredContent ?? JSON.parse((r.content as { text: string }[])[0]!.text)) as { status: string }).status;
    expect(results.map(status).sort()).toEqual(["not found", "not found", "not found", "ok", "ok", "ok"]);
    const [audit] = sessionAudits();
    const v = await s.client.callTool({ name: "audit_verify", arguments: { auditPath: audit } });
    expect(v.structuredContent).toMatchObject({ status: "ok", intact: true, brokenLine: null });
    const tools = AuditLog.readAll(audit).filter((e) => e.type === "tool_call").map((e) => e.detail.tool);
    expect(tools.filter((t) => t === "gate")).toHaveLength(3);
    expect(tools.filter((t) => t === "list_pairs")).toHaveLength(3);
  }, 120_000);

  it("gives two servers on one runs directory separate sessions whose chains both verify", async () => {
    const other = await start();
    const first = started[0];
    await Promise.all([first, other].flatMap((s) => [
      s.client.callTool({ name: "gate", arguments: { pair: "nope->nope", unit: "src/a.js#f", tracePath: "a.trace", portDir: "port" } }),
      s.client.callTool({ name: "list_pairs", arguments: {} }),
    ]));
    const audits = sessionAudits();
    expect(new Set(audits).size).toBe(2);
    for (const a of audits) expect(AuditLog.verifyChain(a), a).toMatchObject({ ok: true });
  }, 120_000);
});
