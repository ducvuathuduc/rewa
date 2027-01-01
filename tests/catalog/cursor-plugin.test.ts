/**
 * Offline Cursor_Plugin check (task 17.5; Requirements 16.1, 16.4, 16.5).
 *
 * Fails when plugins/cursor/mcp.json or a Docs_Site Install page snippet does
 * not parse as JSON, when the `.mdc` rule is loaded in every request or does not
 * state the gate rule, when it lacks a description, or when the Cursor Skill or
 * Subagent names differ from the Claude_Code_Plugin's.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..", "..");
const CURSOR = join(ROOT, "plugins", "cursor");
const CLAUDE = join(ROOT, "plugins", "claude");
const INSTALL_PAGE = join(ROOT, "docs", "legacy", "cursor-configuration.md");

interface ServerEntry {
  command?: unknown;
  args?: unknown;
  env?: unknown;
  url?: unknown;
  type?: unknown;
}

/** Minimal front matter reader: `key: value` lines between the first two `---` lines. */
function frontMatter(src: string): { data: Record<string, string>; body: string } | null {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end < 0) return null;
  const data: Record<string, string> = {};
  for (const line of lines.slice(1, end)) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (m) data[m[1]!] = m[2]!.trim().replace(/^["'](.*)["']$/, "$1");
  }
  return { data, body: lines.slice(end + 1).join("\n") };
}

/** True when the rule body states the gate rule and its one command. */
function statesParityRule(body: string): boolean {
  return /correct only after the gate prints PASSED/.test(body) && /\bgate --repo <original> --port-dir <port> --approve\b/.test(body);
}

function skillNames(pluginDir: string): string[] {
  const dir = join(pluginDir, "skills");
  return readdirSync(dir)
    .filter((n) => statSync(join(dir, n)).isDirectory() && existsSync(join(dir, n, "SKILL.md")))
    .sort();
}

function agentNames(pluginDir: string): string[] {
  return readdirSync(join(pluginDir, "agents"))
    .filter((n) => n.endsWith(".md"))
    .map((n) => n.slice(0, -3))
    .sort();
}

function mcpServers(json: unknown): Record<string, ServerEntry> {
  const servers = (json as { mcpServers?: unknown }).mcpServers;
  expect(servers, "mcpServers object").toBeTypeOf("object");
  return servers as Record<string, ServerEntry>;
}

/** A stdio entry has a command and no url (Cursor treats `url` entries as remote). */
function isStdio(e: ServerEntry): boolean {
  return typeof e.command === "string" && e.command !== "" && e.url === undefined && (e.type === undefined || e.type === "stdio");
}

/** Fenced ```json / ```jsonc blocks that hold an `mcpServers` object. */
function jsonSnippets(md: string): string[] {
  const out: string[] = [];
  const re = /^```(json|jsonc)?[ \t]*\n([\s\S]*?)^```[ \t]*$/gm;
  for (const m of md.replace(/\r\n/g, "\n").matchAll(re)) if (m[2]!.includes("mcpServers")) out.push(m[2]!);
  return out;
}

const cursorMcp = (): Record<string, ServerEntry> => mcpServers(JSON.parse(readFileSync(join(CURSOR, "mcp.json"), "utf8")));

describe("Cursor_Plugin layout (Req 16.1)", () => {
  it("has .cursor-plugin/plugin.json that parses and names the plugin", () => {
    const manifest = JSON.parse(readFileSync(join(CURSOR, ".cursor-plugin", "plugin.json"), "utf8")) as Record<string, unknown>;
    expect(manifest.name).toBe("rewa");
    expect(typeof manifest.description).toBe("string");
    expect((manifest.description as string).length).toBeGreaterThan(0);
  });

  it("mcp.json parses and defines exactly one stdio entry named rewa launching npx rewa-agents mcp", () => {
    const servers = cursorMcp();
    expect(Object.keys(servers)).toEqual(["rewa"]);
    const entry = servers.rewa!;
    expect(isStdio(entry)).toBe(true);
    expect(entry.command).toBe("npx");
    const version = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;
    expect(entry.args).toEqual(["-y", `rewa-agents@${version}`, "mcp"]);
    expect(entry.env).toBeUndefined();
  });

  it("has skills/ and agents/ directories with Catalog entries", () => {
    expect(skillNames(CURSOR).length).toBeGreaterThan(0);
    expect(agentNames(CURSOR).length).toBeGreaterThan(0);
  });
});

describe("Cursor_Plugin rules (Req 16.1, 16.5)", () => {
  const rulesDir = join(CURSOR, "rules");
  const rules = readdirSync(rulesDir).filter((n) => n.endsWith(".mdc"));

  it("rules/rewa-gate.mdc is present", () => {
    expect(rules).toEqual(["rewa-gate.mdc"]);
  });

  it("every .mdc rule has front matter with a non-empty description", () => {
    expect(rules.length).toBeGreaterThan(0);
    for (const name of rules) {
      const fm = frontMatter(readFileSync(join(rulesDir, name), "utf8"));
      expect(fm, `${name} front matter`).not.toBeNull();
      expect(fm!.data.description ?? "", `${name} description`).not.toBe("");
    }
  });

  it("rewa-gate.mdc is loaded only for a port and states the gate rule with its one command", () => {
    const fm = frontMatter(readFileSync(join(rulesDir, "rewa-gate.mdc"), "utf8"))!;
    expect(fm.data.alwaysApply).toBe("false");
    expect(fm.data.description).toMatch(/\bport, conversion or rewrite\b/);
    expect(statesParityRule(fm.body)).toBe(true);
  });

  it("the detector rejects a rule without the verdict or the command", () => {
    const rule = "Call a port correct only after the gate prints PASSED.";
    const command = "rewa gate --repo <original> --port-dir <port> --approve";
    expect(statesParityRule(`${rule}\n${command}`)).toBe(true);
    expect(statesParityRule(`Ports are nice.\n${command}`)).toBe(false);
    expect(statesParityRule(rule)).toBe(false);
  });
});

describe("Cursor_Plugin catalog matches the Claude_Code_Plugin (Req 16.4, 16.5)", () => {
  it("has the same Skill names", () => {
    expect(skillNames(CURSOR)).toEqual(skillNames(CLAUDE));
  });

  it("has the same Subagent names", () => {
    expect(agentNames(CURSOR)).toEqual(agentNames(CLAUDE));
  });
});

describe("Manual Cursor configuration snippets (Req 16.2, 16.5)", () => {
  // The page shows the entry as a person writes it by hand; the plugin pins the
  // version and launches the same server. No snippet names a command that the
  // package no longer ships.
  it("every mcpServers snippet parses as JSON and starts rewa-agents with npx as stdio", () => {
    const md = readFileSync(INSTALL_PAGE, "utf8");
    const snippets = jsonSnippets(md);
    const bins = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { bin: Record<string, string> }).bin;
    expect(bins["rewa-agents"]).toBeTypeOf("string");
    expect(bins["twinport-mcp"]).toBeUndefined();
    for (const s of snippets) {
      let parsed: unknown;
      expect(() => (parsed = JSON.parse(s)), `snippet parses:\n${s}`).not.toThrow();
      const entries = Object.values(mcpServers(parsed));
      expect(entries.length, "snippet has an entry").toBeGreaterThan(0);
      for (const e of entries) {
        expect(e.command).toBe("npx");
        expect(e.args).toEqual(["-y", "rewa-agents", "mcp"]);
        expect(isStdio(e)).toBe(true);
      }
    }
    expect(md).toContain(".cursor/mcp.json");
    expect(md).toContain("~/.cursor/mcp.json");
    expect(snippets.length).toBeGreaterThanOrEqual(2);
  });

  it("the snippet extractor finds json blocks that hold mcpServers", () => {
    const md = "Intro\n\n```json\n{ \"mcpServers\": {} }\n```\n\n```sh\nnpm i\n```\n\n```json\n{ \"a\": 1 }\n```\n";
    expect(jsonSnippets(md)).toEqual(['{ "mcpServers": {} }\n']);
  });
});
