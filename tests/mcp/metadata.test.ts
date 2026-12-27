// Tool metadata over a real SDK client (W04): every tool has a title and
// annotations, every tool that answers with data has an output schema and the
// ones that answer with text have none, the server sends gate-loop instructions,
// and the client's own output-schema validation accepts real results.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { type TwinportMcp, createTwinportMcp } from "../../src/mcp/server.js";
import { TEXT_TOOLS, TOOL_NAMES, type ToolName, toolCommand } from "../../src/mcp/tools.js";
import { REWA_COMMANDS } from "../../src/toolkit-cli.js";
import { findCommand, parseFlags } from "../../src/toolkit-cli/command.js";

const DiscoverResult = z.object({ supportedVersions: z.array(z.string()), resultType: z.string(), serverInfo: z.object({ name: z.string(), version: z.string() }) });

const WRITE_TOOLS = ["rewrite", "compare", "record", "replay", "fuzz", "gate", "review", "guard", "project", "check", "selftest", "app_replay", "web_check"];

let dir: string;
let runs: string;
let mcp: TwinportMcp;
let client: Client;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "rewa-mcp-meta-"));
  runs = mkdtempSync(join(tmpdir(), "rewa-mcp-meta-runs-"));
  mcp = createTwinportMcp({ approved: false, cwd: dir, runsDir: runs, keyValues: [], log: () => {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.server.connect(a);
  client = new Client({ name: "meta-test", version: "0.0.0" });
  await client.connect(b);
});

afterAll(async () => {
  await client?.close();
  await mcp?.close();
  for (const d of [dir, runs]) rmSync(d, { recursive: true, force: true });
});

describe("tool metadata", () => {
  it("gives every tool a title and annotations, and an output schema unless it answers with text", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    for (const t of tools) {
      expect(t.title, t.name).toBeTypeOf("string");
      expect(t.annotations, t.name).toMatchObject({ destructiveHint: false, openWorldHint: false });
      expect(t.annotations?.readOnlyHint, t.name).toBe(!WRITE_TOOLS.includes(t.name));
      if ((TEXT_TOOLS as readonly string[]).includes(t.name)) expect(t.outputSchema, t.name).toBeUndefined();
      else expect(t.outputSchema, t.name).toMatchObject({ type: "object", required: ["status", "tool"] });
    }
    const idempotent = tools.filter((t) => t.annotations?.idempotentHint).map((t) => t.name);
    expect(idempotent.sort()).toEqual(tools.filter((t) => !WRITE_TOOLS.includes(t.name)).map((t) => t.name).sort());
  });

  it("sends 400 to 600 characters of gate-loop instructions", () => {
    const text = client.getInstructions() ?? "";
    expect(text.length).toBeGreaterThanOrEqual(400);
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text).toContain("call gate");
    expect(text).toContain("notChecked");
    expect(text).toContain("Stop when accepted is true");
  });

  it("answers plan, gate and doctor once, as text, and asks the person when gate may not run code", async () => {
    writeFileSync(join(dir, "add.py"), "def add(a: int, b: int) -> int:\n    return a + b\n");
    const plan = await client.callTool({ name: "plan", arguments: { pair: "python->rust" } });
    expect(plan).not.toHaveProperty("structuredContent");
    expect((plan.content as { text: string }[])[0]!.text).toMatch(/^REWA plan {2}python->rust[\s\S]*pub fn add\([\s\S]*Next: write the whole port, then call gate with portDir\.\n$/);
    mkdirSync(join(dir, "go port"));
    const gate = await client.callTool({ name: "gate", arguments: { portDir: "go port", pair: "python->go" } });
    expect(gate).not.toHaveProperty("structuredContent");
    expect(gate.isError).toBe(true);
    expect(JSON.parse((gate.content as { text: string }[])[0]!.text)).toEqual({
      status: "approval required",
      ruleId: "G-GATE-7",
      reason: "gate runs the original and the port on this computer. This server was started without permission to run code.",
      userActionRequired: true,
      next: 'Run this in the terminal, where the user is asked for permission: npx -y rewa-agents gate --repo . --port-dir "go port" --pair "python->go" --approve',
      tool: "gate",
    });
  });

  it("prints commands the CLI accepts for every tool that needs approval", () => {
    const calls: [ToolName, Record<string, unknown>][] = [
      ["rewrite", { action: "check", package: "cart", repoRoot: "src" }],
      ["rewrite", { action: "check", all: true }],
      ["compare", { config: "rewa.http.json" }],
      ["compare", { config: "rewa.web.json" }],
      ["compare", { config: "rewa.app.json" }],
      ["compare", { config: "rewa.app.json", speed: true }],
      ["gate", { portDir: "port", repoRoot: "src", unit: "src/a.ts#add", tracePath: "t.jsonl", seed: 3, configPath: "c.json", pair: "typescript->go" }],
      ["record", { pair: "typescript->go", unit: "src/a.ts#add", configPath: "c.json", fixturePath: "f.jsonl" }],
      ["replay", { pair: "typescript->go", unit: "src/a.ts#add", tracePath: "t.jsonl", portDir: "port" }],
      ["fuzz", { pair: "typescript->go", unit: "src/a.ts#add", portDir: "port", seed: 1, budget: 2 }],
      ["app_replay", { config: "rewa.app.json", recorded: "rec" }],
      ["web_check", { config: "rewa.web.json", recorded: "rec" }],
      ["review", { suite: "escape", candidate: "port", target: "rust", randomCalls: 5, shrinkRuns: 2 }],
      ["guard", { candidate: "port", heldOut: "h.json", pool: "main" }],
      ["project", { manifest: "m.json", sha256: "0".repeat(64), preflight: true }],
      ["check", { contract: "c.json", candidate: "port", only: ["a", "b"], runsDir: "runs" }],
      ["selftest", {}],
    ];
    for (const d of ["port", "src", "rec", "runs"]) mkdirSync(join(dir, d), { recursive: true });
    for (const f of ["t.jsonl", "c.json", "f.jsonl", "rewa.app.json", "rewa.web.json", "rewa.http.json", "h.json", "m.json"]) writeFileSync(join(dir, f), "{}");
    for (const [name, args] of calls) {
      const command = toolCommand(name, args)!;
      expect(command, name).toMatch(/^npx -y rewa-agents /);
      const argv = [...command.slice("npx -y rewa-agents ".length).matchAll(/"([^"]*)"|\S+/g)].map((m) => m[1] ?? m[0]);
      const found = findCommand(REWA_COMMANDS, argv)!;
      expect(parseFlags(found.spec, found.rest, dir), command).toMatchObject({ ok: true });
    }
    expect(toolCommand("gate", { portDir: "$(rm -rf x)" })).toBeUndefined();
  });

  it("returns results the client validates against the output schema", async () => {
    const ok = await client.callTool({ name: "list_pairs", arguments: {} });
    expect(ok.structuredContent).toMatchObject({ status: "ok", tool: "list_pairs" });
    const missing = await client.callTool({ name: "audit_verify", arguments: { auditPath: join(dir, "none.jsonl") } });
    expect(missing.isError).toBe(true);
    expect(missing.structuredContent).toMatchObject({ status: "not found", tool: "audit_verify" });
  });

  it("answers server/discover with only the revisions the SDK speaks, and initialize still works", async () => {
    const r = await client.request({ method: "server/discover", params: {} } as never, DiscoverResult);
    expect(r).toMatchObject({ resultType: "complete", serverInfo: { name: "rewa-mcp" } });
    expect(r.supportedVersions).toEqual([...SUPPORTED_PROTOCOL_VERSIONS]);
    expect(r.supportedVersions).not.toContain("2026-07-28");
    expect(client.getServerVersion()?.name).toBe("rewa-mcp");
  });

  it("tells agents that recording is how the gate learns source behavior", async () => {
    const { tools } = await client.listTools();
    const record = tools.find((t) => t.name === "record")!;
    expect(record.description).toContain("report the unit as unchecked");
    expect(record.description).not.toContain("Optional");
  });
});
