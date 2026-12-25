// Tool metadata over a real SDK client (W04): every tool has a title,
// annotations and an output schema, the server sends gate-loop instructions,
// and the client's own output-schema validation accepts real results.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { type TwinportMcp, createTwinportMcp } from "../../src/mcp/server.js";
import { TOOL_NAMES } from "../../src/mcp/tools.js";

const DiscoverResult = z.object({ supportedVersions: z.array(z.string()), resultType: z.string(), serverInfo: z.object({ name: z.string(), version: z.string() }) });

const WRITE_TOOLS = ["record", "replay", "fuzz", "gate", "review", "guard", "project", "check", "selftest", "app_replay"];

let dir: string;
let mcp: TwinportMcp;
let client: Client;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "rewa-mcp-meta-"));
  mcp = createTwinportMcp({ approved: false, cwd: dir, runsDir: join(dir, "runs"), keyValues: [], log: () => {} });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.server.connect(a);
  client = new Client({ name: "meta-test", version: "0.0.0" });
  await client.connect(b);
});

afterAll(async () => {
  await client?.close();
  await mcp?.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("tool metadata", () => {
  it("gives every tool a title, annotations and an output schema", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
    for (const t of tools) {
      expect(t.title, t.name).toBeTypeOf("string");
      expect(t.annotations, t.name).toMatchObject({ destructiveHint: false, openWorldHint: false });
      expect(t.annotations?.readOnlyHint, t.name).toBe(!WRITE_TOOLS.includes(t.name));
      expect(t.outputSchema, t.name).toMatchObject({ type: "object", required: ["status", "tool"] });
    }
    const idempotent = tools.filter((t) => t.annotations?.idempotentHint).map((t) => t.name);
    expect(idempotent.sort()).toEqual(tools.filter((t) => !WRITE_TOOLS.includes(t.name)).map((t) => t.name).sort());
  });

  it("sends 400 to 600 characters of gate-loop instructions", () => {
    const text = client.getInstructions() ?? "";
    expect(text.length).toBeGreaterThanOrEqual(400);
    expect(text.length).toBeLessThanOrEqual(600);
    expect(text).toContain("record");
    expect(text).toContain("verify");
    expect(text).toContain("status ok only means the tool ran");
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
