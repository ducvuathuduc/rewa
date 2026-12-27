// The MCP tools for a whole project (rewrite) and for what it becomes
// (compare): the same text as the commands, a complete example when the
// configuration is missing, and no code that runs without permission.

import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type TwinportMcp, callProgress, createTwinportMcp } from "../../src/mcp/server.js";
import { removeTemp } from "../../src/temp.js";

const FIXTURES = join(import.meta.dirname, "../fixtures");
const work = mkdtempSync(join(tmpdir(), "rewa-mcp-rewrite-"));
const servers: TwinportMcp[] = [];
afterAll(async () => {
  for (const s of servers) await s.close();
  removeTemp(work);
});

let made = 0;
/** A server in a copy of a fixture. */
function open(fixture: string, approved: boolean): { dir: string; call(name: string, args: object): Promise<{ text: string; facts: Record<string, unknown> }> } {
  const dir = join(work, `${++made}`);
  cpSync(join(FIXTURES, fixture), dir, { recursive: true });
  const mcp = createTwinportMcp({ approved, cwd: dir, runsDir: join(work, `runs-${made}`), keyValues: [], log: () => undefined });
  servers.push(mcp);
  return {
    dir,
    async call(name, args) {
      const r = await mcp.handleCall(name, args);
      return { text: (r.content as { text: string }[])[0]!.text, facts: r.structuredContent as Record<string, unknown> };
    },
  };
}

describe("rewrite", () => {
  it("leads a project from the plan to a package that passes", async () => {
    const { dir, call } = open("rewrite/tiny", true);
    const start = await call("rewrite", { action: "start", to: "typescript" });
    expect(start.text).toContain("packages in");
    expect(start.text).toContain("Next: npx -y rewa-agents rewrite next");
    const next = await call("rewrite", { action: "next" });
    const id = /npx -y rewa-agents rewrite brief (\S+)/.exec(next.text)![1]!;
    const brief = await call("rewrite", { action: "brief", package: id });
    expect(brief.text.split("\n")[0]).toMatch(new RegExp(`^${id}: package \\d+ of \\d+, wave 1\\.`));
    const again = await call("rewrite", { action: "brief", package: id });
    expect(again.facts.exitCode).not.toBe(0);
    expect((await call("rewrite", { action: "brief", package: id, again: true })).facts.exitCode).toBe(0);

    const missing = await call("rewrite", { action: "check", package: id });
    expect(missing.facts).toMatchObject({ status: "ok", accepted: false });
    cpSync(join(FIXTURES, "rewrite/tiny-typescript"), join(dir, "typescript"), { recursive: true });
    const checked = await call("rewrite", { action: "check", package: id });
    expect(checked.facts, checked.text).toMatchObject({ status: "ok", accepted: true, exitCode: 0 });

    await call("rewrite", { action: "note", text: "Money is a whole number of cents" });
    expect(readFileSync(join(dir, ".rewa/rewrite/notes.md"), "utf8")).toContain("Money is a whole number of cents");
    expect((await call("rewrite", { action: "note", for: id, text: "takes cents" })).text).toContain("Noted for the writers of ");
    expect((await call("rewrite", { action: "note", skip: "nothing", why: "gone" })).text).toContain("the original has no route, command, option or compared function");
    const other = /rewrite brief (\S+)/.exec((await call("rewrite", { action: "next" })).text)![1]!;
    await call("rewrite", { action: "block", package: other, text: "needs a library" });
    expect((await call("rewrite", { action: "status" })).text).toContain(`${other}: needs a library`);
  });

  it("plans without permission to run code, and asks for it before a check", async () => {
    const { call } = open("rewrite/tiny", false);
    expect((await call("rewrite", { action: "start", to: "typescript" })).facts.exitCode).toBe(0);
    const { facts } = await call("rewrite", { action: "check", all: true });
    expect(facts).toMatchObject({ status: "approval required", tool: "rewrite", next: expect.stringContaining("npx -y rewa-agents rewrite check --all --approve") });
  });

  it("names a folder that is not there", async () => {
    const { call } = open("rewrite/tiny", true);
    expect((await call("rewrite", { action: "status", repoRoot: "nowhere" })).facts).toMatchObject({ status: "not found", errors: [{ field: "repoRoot" }] });
  });
});

describe("compare", () => {
  const server = (more: object = {}): object => ({ schema: "rewa.http/1", source: { run: ["node", "server.mjs"], env: { PORT: "{port}" } }, candidate: { run: ["node", "server.mjs"], env: { PORT: "{port}", ...more } }, fresh: ["data"], requests: "requests.jsonl" });

  it("compares a web server and says accepted first", async () => {
    const { dir, call } = open("http/posts", true);
    writeFileSync(join(dir, "rewa.http.json"), JSON.stringify(server()));
    const right = await call("compare", { config: "rewa.http.json" });
    expect(right.text).toMatch(/^accepted: true\n✓ PASSED {3}13 requests/);
    expect(right.facts).toMatchObject({ accepted: true, decision: "passed", exitCode: 0 });

    // Another program: it answers every request with the same page.
    writeFileSync(join(dir, "wrong.mjs"), 'import http from "node:http";\nhttp.createServer((_, a) => a.end("no")).listen(process.env.PORT);\n');
    writeFileSync(join(dir, "rewa.http.json"), JSON.stringify({ ...server(), candidate: { run: ["node", "wrong.mjs"], env: { PORT: "{port}" } } }));
    const wrong = await call("compare", { config: "rewa.http.json" });
    expect(wrong.text).toMatch(/^accepted: false\n✗/);
    expect(wrong.facts).toMatchObject({ accepted: false, decision: "failed", exitCode: 1 });
  });

  it.each([
    ["rewa.http.json", "rewa.http/1"],
    ["rewa.web.json", "rewa.web/1"],
    ["rewa.app.json", "rewa.app/1"],
    ["checks/server.json", "rewa.http/1"],
  ])("shows a complete example when %s is missing", async (config, schema) => {
    const { facts } = await open("http/posts", true).call("compare", { config });
    expect(facts).toMatchObject({ status: "not found", errors: [{ field: "config", message: expect.stringContaining(`{"schema":"${schema}"`) }] });
  });

  it("refuses an unknown kind, a file outside the folder and a run without permission", async () => {
    const { dir, call } = open("http/posts", true);
    writeFileSync(join(dir, "rewa.http.json"), JSON.stringify({ ...server(), schema: "rewa.htp/1" }));
    expect((await call("compare", { config: "rewa.http.json" })).facts).toMatchObject({ status: "invalid arguments", errors: [{ message: expect.stringContaining("rewa.http/1, rewa.web/1, rewa.app/1") }] });
    writeFileSync(join(work, "rewa.http.json"), JSON.stringify(server()));
    expect((await call("compare", { config: "../rewa.http.json" })).facts.status).toBe("denied");
    const closed = open("http/posts", false);
    writeFileSync(join(closed.dir, "rewa.http.json"), JSON.stringify(server()));
    expect((await closed.call("compare", { config: "rewa.http.json" })).facts).toMatchObject({ status: "approval required", next: expect.stringContaining("npx -y rewa-agents http check --config rewa.http.json") });
    expect(existsSync(join(closed.dir, ".rewa"))).toBe(false);
  });
});

describe("progress of a call that only says what it does", () => {
  it("sends each step with a higher number and no total", () => {
    const sent: { progress: number; total?: number; message: string }[] = [];
    const p = callProgress("compare", (s) => sent.push(s), 60_000);
    p.told({ type: "progress", message: "Building the port" });
    p.told({ type: "progress", message: "Asking the port" });
    p.stop();
    expect(sent.map((s) => s.message)).toEqual(["Building the port", "Asking the port"]);
    expect(sent[1]!.progress).toBeGreaterThan(sent[0]!.progress);
    expect(sent.every((s) => !("total" in s))).toBe(true);
  });
});
