import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";
import { goOnPath } from "../helpers/toolchains.js";

const root = resolve(__dirname, "../..");
const env = process.env as Record<string, string>;
const tsx = pathToFileURL(createRequire(join(root, "package.json")).resolve("tsx")).href;
const hasGo = goOnPath();
// Each guard call builds and reviews a Go candidate. Alone a call takes a few seconds, but the full
// suite on a loaded machine made the first test take 71 s against its 60 s limit, and the MCP SDK's
// default request timeout is 60 s. These limits leave room for that load.
const CALL_TIMEOUT_MS = 180_000;

it.skipIf(!hasGo)("scores trusted Go candidates through CLI and MCP and retains the same stored candidate", async () => {
  const work = mkdtempSync(join(tmpdir(), "rewa-guard-entrypoints-"));
  const cwd = join(work, "project"), runs = join(work, "runs");
  const store = join(runs, "repair-guard", "port");
  mkdirSync(join(cwd, "good"), {recursive: true});
  mkdirSync(join(cwd, "bad"));
  const good = readFileSync(join(root, "review/escape/good/escape.go"));
  const bad = Buffer.from('package port\nfunc Escape(value string) string { return value }\n');
  writeFileSync(join(cwd, "good", "escape.go"), good);
  writeFileSync(join(cwd, "bad", "escape.go"), bad);
  const invoke = (name: string) => spawnSync(process.execPath,
    ["--import", "tsx", join(root, "src/rewa-cli.ts"), "guard", "accept", join(cwd, name), "--suite", "escape", "--store", store],
    {cwd: root, env, encoding: "utf8", timeout: 120000, windowsHide: true});
  const connect = async (approve: boolean) => {
    const client = new Client({name: "guard-test", version: "1.0.0"});
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ["--import", tsx,
        join(root, "src/mcp/rewa-mcp.ts"), "--tools", "all", "--runs-dir", runs, ...(approve ? ["--approve"] : [])],
      cwd, env, stderr: "pipe",
    }));
    return client;
  };
  const call = (client: Client, candidate: string) => client.callTool({
    name: "guard", arguments: {candidate, suite: "escape", pool: "port"},
  }, undefined, {timeout: CALL_TIMEOUT_MS});
  let client: Client | undefined;
  try {
    const accepted = invoke("good");
    expect(accepted.status, accepted.stderr + accepted.stdout).toBe(0);
    const baseline = JSON.parse(accepted.stdout).best;
    client = await connect(false);
    const blocked = await call(client, "bad");
    expect(blocked.structuredContent).toMatchObject({status: "approval required"});
    await client.close();

    client = await connect(true);
    const rejected = await call(client, "bad");
    expect(rejected.structuredContent).toMatchObject({
      status: "ok", accepted: false, best: {digest: baseline.digest}, reason: expect.stringMatching(/regressed/),
    });
    const tied = invoke("good");
    expect(tied.status, tied.stderr + tied.stdout).toBe(0);
    expect(JSON.parse(tied.stdout)).toMatchObject({accepted: true, best: {digest: baseline.digest}});
    expect(readFileSync(join(baseline.path, "escape.go"))).toEqual(good);
  } finally {
    await client?.close();
    rmSync(work, {recursive: true, force: true, maxRetries: 3});
  }
}, 300000);

const escapeGo = (replacements: string) =>
  'package port\n\nimport "strings"\n\nvar htmlEscapes = strings.NewReplacer(\n\t"&", "&amp;",\n\t"<", "&lt;",\n\t">", "&gt;",\n\t`"`, "&quot;",\n' +
  replacements + ')\n\nfunc Escape(value string) string {\n\treturn htmlEscapes.Replace(value)\n}\n';

it.skipIf(!hasGo)("CLI and MCP reject a repair that lowers the failure count but breaks a passing case (bug 2)", async () => {
  const work = mkdtempSync(join(tmpdir(), "rewa-guard-retention-"));
  const cwd = join(work, "project"), runs = join(work, "runs");
  // A escapes ' as &#x27; (wrong); B fixes it but also escapes the backtick, breaking a case A passed.
  for (const [name, extra] of [["a", '\t"\'", "&#x27;",\n'], ["b", '\t"\'", "&#39;",\n\t"`", "&#96;",\n']] as const) {
    mkdirSync(join(cwd, name), {recursive: true});
    writeFileSync(join(cwd, name, "escape.go"), escapeGo(extra));
  }
  const store = join(runs, "repair-guard", "cli");
  const invoke = (name: string) => spawnSync(process.execPath,
    ["--import", "tsx", join(root, "src/rewa-cli.ts"), "guard", "accept", join(cwd, name), "--suite", "escape", "--store", store],
    {cwd: root, env, encoding: "utf8", timeout: 120000, windowsHide: true});
  let client: Client | undefined;
  try {
    const a = invoke("a");
    expect(a.status, a.stderr + a.stdout).toBe(0);
    const b = invoke("b");
    expect(b.status, b.stderr + b.stdout).toBe(1);
    const out = JSON.parse(b.stdout);
    expect(out).toMatchObject({accepted: false, retention: "case", broken: {count: expect.any(Number)}});
    expect(out.score.table).toBeLessThan(JSON.parse(a.stdout).score.table);
    // Fixed bounds for a store path of up to 80 characters; the response names the store in two paths.
    const longer = (path: string) => Math.max(0, path.length - 80) * 2;
    console.log(`guard reject CLI stdout ${Buffer.byteLength(b.stdout)} bytes, store ${store.length} chars`);
    expect(Buffer.byteLength(b.stdout)).toBeLessThanOrEqual(1024 + longer(store));
    expect(out.best).toEqual({digest: expect.stringMatching(/^[a-f0-9]{64}$/), path: expect.any(String)});
    const detail = JSON.parse(readFileSync(out.broken.detail, "utf8"));
    expect(detail.broken.length).toBe(out.broken.count);
    expect(JSON.stringify(detail.broken)).toContain("`");

    client = new Client({name: "guard-retention", version: "1.0.0"});
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: ["--import", tsx, join(root, "src/mcp/rewa-mcp.ts"), "--tools", "all", "--runs-dir", runs, "--approve"],
      cwd, env, stderr: "pipe",
    }));
    const call = (candidate: string) => client!.callTool({name: "guard", arguments: {candidate, suite: "escape", pool: "mcp"}}, undefined, {timeout: CALL_TIMEOUT_MS});
    expect((await call("a")).structuredContent).toMatchObject({status: "ok", accepted: true});
    const rejected = await call("b");
    expect(rejected.structuredContent).toMatchObject({status: "ok", accepted: false, broken: {count: out.broken.count}});
    // The whole tool result (structuredContent plus its text copy) stays within 2.5 KB.
    const mcpStore = join(runs, "repair-guard", "mcp");
    const whole = Buffer.byteLength(JSON.stringify(rejected));
    console.log(`guard reject MCP result ${whole} bytes, store ${mcpStore.length} chars`);
    expect(whole).toBeLessThanOrEqual(2560 + longer(mcpStore) * 2);
  } finally {
    await client?.close();
    rmSync(work, {recursive: true, force: true, maxRetries: 3});
  }
}, 300000);