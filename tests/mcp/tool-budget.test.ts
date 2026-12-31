/**
 * The MCP surface stays small: the default `--tools core` set is five tools,
 * its descriptions stay under a token budget, and every field of those tools
 * says what it means. Agents pay for every tool and every field on each turn.
 */
import { describe, expect, it } from "vitest";
import { CORE_TOOLS, TOOL_SCHEMAS } from "../../src/mcp/tools.js";

/** A field description, also when the schema is optional or nullable around it. */
function described(schema: unknown): boolean {
  let cur = schema as { description?: unknown; _def?: { innerType?: unknown; typeName?: string } } | undefined;
  for (let i = 0; i < 6 && cur !== undefined && cur !== null; i++) {
    if (typeof cur.description === "string" && cur.description.trim() !== "") return true;
    cur = cur._def?.innerType as typeof cur;
  }
  return false;
}

describe("MCP tool budget", () => {
  it("keeps the default tool set to the five core tools", () => {
    expect([...CORE_TOOLS]).toEqual(["rewrite", "plan", "gate", "compare", "doctor"]);
  });

  it("keeps the core schemas within about 3,500 tokens and each description short", () => {
    let chars = 0;
    for (const name of CORE_TOOLS) {
      const spec = TOOL_SCHEMAS[name];
      chars += JSON.stringify(spec).length;
      expect(spec.description.length, name).toBeLessThan(500);
      expect(spec.title.length, name).toBeLessThan(60);
    }
    expect(chars).toBeLessThan(14_000);
  });

  it("describes every field of every core tool", () => {
    for (const name of CORE_TOOLS) {
      const shape = TOOL_SCHEMAS[name].shape as Record<string, unknown>;
      for (const [field, schema] of Object.entries(shape)) {
        expect(described(schema), `${name}.${field}`).toBe(true);
      }
    }
  });
});
