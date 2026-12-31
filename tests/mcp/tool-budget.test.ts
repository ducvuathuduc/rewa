// The text of the MCP tools sits in the context of the coding agent on every turn.
// The default list stays at five tools and under its budget, and the full list stays
// under the size where agents start to pick the wrong tool.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TwinportMcp, createTwinportMcp } from "../../src/mcp/server.js";
import { CORE_TOOLS, TOOL_NAMES } from "../../src/mcp/tools.js";

/** Serialized characters of the tool list: about four characters to a token. */
const CORE_LIMIT = 8_000;
const ALL_LIMIT = 48_000;

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rewa-mcp-budget-"));
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function offered(tools: "core" | "all"): Promise<{ names: string[]; chars: number }> {
  const runs = mkdtempSync(join(dir, `runs-${tools}-`));
  const mcp: TwinportMcp = createTwinportMcp({ approved: false, cwd: dir, runsDir: runs, keyValues: [], log: () => {}, tools });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.server.connect(a);
  const client = new Client({ name: "budget-test", version: "0.0.0" });
  await client.connect(b);
  try {
    const { tools: list } = await client.listTools();
    return { names: list.map((t) => t.name), chars: JSON.stringify(list).length };
  } finally {
    await client.close();
    await mcp.close();
  }
}

describe("the text of the MCP tools", () => {
  it("offers the five core tools by default and keeps them under their budget", async () => {
    expect(CORE_TOOLS).toEqual(["rewrite", "plan", "gate", "compare", "doctor"]);
    const core = await offered("core");
    expect(core.names).toEqual([...CORE_TOOLS]);
    expect(core.chars).toBeLessThanOrEqual(CORE_LIMIT);
  });

  it("keeps the full list under the budget where agents start to pick the wrong tool", async () => {
    const all = await offered("all");
    expect(all.names).toEqual([...TOOL_NAMES]);
    expect(all.chars).toBeLessThanOrEqual(ALL_LIMIT);
  });
});
