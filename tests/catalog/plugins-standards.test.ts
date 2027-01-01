/**
 * Current coding-agent plugin standards:
 * - Agent Plugins 1.1.0 portable package at plugins/portable/.
 * - Claude Code plugin icon, network.hosts and README install line.
 * - Sub-agent tools allowlists.
 * - Gemini CLI and Cursor slash commands.
 * - VS Code / Copilot MCP configs and the Codex marketplace entry.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { describe, expect, it } from "vitest";
import { buildCatalogTree } from "../../src/catalog/build.js";

const ROOT = resolve(__dirname, "..", "..");
const read = (file: string): string => readFileSync(join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const json = (file: string): Record<string, unknown> => JSON.parse(read(file)) as Record<string, unknown>;
const pkg = JSON.parse(read("package.json")) as { name: string; version: string };
const launch = { command: "npx", args: ["-y", `${pkg.name}@${pkg.version}`, "mcp"] };

function frontmatter(text: string): { fields: Record<string, string>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  expect(m, "frontmatter").not.toBeNull();
  const fields: Record<string, string> = {};
  for (const line of m![1]!.split("\n")) {
    const kv = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]!] = kv[2]!.trim();
  }
  return { fields, body: m![2]! };
}

function serverEntry(file: string, key: string): Record<string, unknown> {
  const config = json(file);
  const servers = config[key] as Record<string, Record<string, unknown>>;
  expect(Object.keys(servers), `${file} server name`).toEqual(["rewa"]);
  const entry = servers.rewa!;
  expect(entry.command, `${file} command`).toBe(launch.command);
  expect(entry.args, `${file} args`).toEqual(launch.args);
  expect(entry.env, `${file} env`).toBeUndefined();
  expect(entry.env_vars, `${file} env_vars`).toBeUndefined();
  return entry;
}

describe("portable Agent Plugins package (1.1.0)", () => {
  it("has a plugin.json with the schema URL and required metadata", () => {
    const manifest = json("plugins/portable/plugin.json");
    expect(manifest.$schema).toBe("https://agent-plugins.org/schemas/1.1.0/plugin.schema.json");
    expect(manifest.name).toBe("rewa");
    expect(manifest.version).toBe(pkg.version);
    expect(typeof manifest.description).toBe("string");
    expect((manifest.description as string).length).toBeGreaterThan(0);
    expect(manifest.author).toEqual({ name: "REWA contributors" });
    expect(typeof manifest.homepage).toBe("string");
    expect(typeof manifest.repository).toBe("string");
    expect(manifest.license).toBe("MIT");
    expect(Array.isArray(manifest.keywords)).toBe(true);
    expect((manifest.keywords as string[]).length).toBeGreaterThan(0);
  });

  it("has mcp.json with the schema URL, a stdio server and the shared npx launch", () => {
    const mcp = json("plugins/portable/mcp.json");
    expect(mcp.$schema).toBe("https://agent-plugins.org/schemas/1.1.0/mcp.schema.json");
    const entry = serverEntry("plugins/portable/mcp.json", "mcpServers");
    expect(entry.type).toBe("stdio");
  });

  it("has the same four skill names and bytes as the other plugins", () => {
    const names = ["rewa-gate", "rewa-port", "rewa-rewrite", "rewa-setup"];
    for (const dir of ["plugins/claude/skills", "plugins/codex/skills", "plugins/cursor/skills", "skills"]) {
      for (const name of names) {
        expect(read(`plugins/portable/skills/${name}/SKILL.md`), `${dir}/${name}`).toBe(read(`${dir}/${name}/SKILL.md`));
      }
    }
  });

  it("carries no hooks folder, because the portable hook format does not support the REWA hooks", () => {
    expect(existsSync(join(ROOT, "plugins", "portable", "hooks.json"))).toBe(false);
    expect(existsSync(join(ROOT, "plugins", "portable", "hooks"))).toBe(false);
  });
});

describe("every plugin launches the same MCP entry", () => {
  it("uses npx -y rewa-agents@version mcp with no environment everywhere", () => {
    serverEntry("plugins/claude/.claude-plugin/plugin.json", "mcpServers");
    serverEntry("plugins/codex/.mcp.json", "mcpServers");
    serverEntry("plugins/cursor/mcp.json", "mcpServers");
    serverEntry("plugins/portable/mcp.json", "mcpServers");
    serverEntry("gemini-extension.json", "mcpServers");
    serverEntry(".mcp.json", "mcpServers");
    serverEntry(".vscode/mcp.json", "servers");
  });
});

describe("Claude Code plugin fixes", () => {
  it("names the square PNG icon between 512 and 2048 pixels and under 2 MB", () => {
    const manifest = json("plugins/claude/.claude-plugin/plugin.json");
    expect(manifest.icon).toBe("./.claude-plugin/icon.png");
    const file = join(ROOT, "plugins", "claude", ".claude-plugin", "icon.png");
    expect(existsSync(file)).toBe(true);
    const bytes = readFileSync(file);
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes[24]).toBe(8);
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    expect(width).toBe(height);
    expect(width).toBeGreaterThanOrEqual(512);
    expect(width).toBeLessThanOrEqual(2048);
    expect(statSync(file).size).toBeLessThan(2 * 1024 * 1024);
  });

  it("lists the hosts the plugin reaches in network.hosts", () => {
    const manifest = json("plugins/claude/.claude-plugin/plugin.json");
    const network = manifest.network as { hosts?: unknown };
    expect(Array.isArray(network?.hosts)).toBe(true);
    expect(network!.hosts as string[]).toContain("registry.npmjs.org");
    for (const host of network!.hosts as unknown[]) expect(typeof host).toBe("string");
  });

  it("has a README with an install line that validation counts", () => {
    const readme = read("plugins/claude/README.md");
    expect(readme).toMatch(/plugin\s+(?:install|i)\s+rewa\s+--marketplace\s+\S+/);
  });
});

describe("sub-agent front matter", () => {
  it("limits reviewer and scout to read, search and shell tools", () => {
    // Both run REWA commands, so they need a shell. The porter has every tool.
    for (const name of ["rewa-reviewer", "rewa-scout"]) {
      const { fields } = frontmatter(read(`plugins/claude/agents/${name}.md`));
      expect(fields.tools, name).toBe("Read, Grep, Glob, Bash");
    }
  });

  it("leaves porter with the full tool set", () => {
    const { fields } = frontmatter(read("plugins/claude/agents/rewa-porter.md"));
    expect(fields.tools).toBeUndefined();
  });

  it("keeps the agent bodies", () => {
    expect(frontmatter(read("plugins/claude/agents/rewa-reviewer.md")).body).toContain("You review code that somebody else wrote.");
    expect(frontmatter(read("plugins/claude/agents/rewa-scout.md")).body).toContain("You record how a program behaves before it is rewritten.");
    expect(frontmatter(read("plugins/claude/agents/rewa-porter.md")).body).toContain("You write one part of a rewrite.");
  });
});

describe("slash commands", () => {
  const commands = [
    ["port", "rewa-port"],
    ["gate", "rewa-gate"],
    ["rewrite", "rewa-rewrite"],
    ["status", "rewa-rewrite"],
  ] as const;

  it("Cursor has four markdown commands with a description and the matching skill", () => {
    for (const [name, skill] of commands) {
      const { fields, body } = frontmatter(read(`plugins/cursor/commands/${name}.md`));
      expect(fields.name, name).toBe(name);
      expect(fields.description, name).toBeTruthy();
      expect(body, name).toContain(`\`${skill}\``);
    }
  });

  it("Gemini CLI has four TOML commands with a description and the matching skill", () => {
    for (const [name, skill] of commands) {
      const parsed = parseToml(read(`commands/${name}.toml`)) as { description?: unknown; prompt?: unknown };
      expect(typeof parsed.description, name).toBe("string");
      expect((parsed.description as string).length, name).toBeGreaterThan(0);
      expect(typeof parsed.prompt, name).toBe("string");
      expect(parsed.prompt as string, name).toContain(`\`${skill}\``);
    }
  });
});

describe("VS Code, Copilot and Codex manifests", () => {
  it("root .mcp.json uses mcpServers and .vscode/mcp.json uses servers", () => {
    expect(Object.keys(json(".mcp.json"))).toEqual(["mcpServers"]);
    expect(Object.keys(json(".vscode/mcp.json"))).toEqual(["servers"]);
  });

  it("the Codex marketplace entry lists the plugin with a ./ source path", () => {
    const market = json(".agents/plugins/marketplace.json");
    expect(typeof market.name).toBe("string");
    expect((market.interface as { displayName?: unknown }).displayName).toBe("REWA");
    const plugins = market.plugins as Array<{ name: string; source: { source: string; path: string }; policy: Record<string, string>; category: string }>;
    expect(plugins).toHaveLength(1);
    expect(plugins[0]!.name).toBe("rewa");
    expect(plugins[0]!.source.source).toBe("local");
    expect(plugins[0]!.source.path.startsWith("./")).toBe(true);
    expect(plugins[0]!.policy.installation).toBeTruthy();
    expect(plugins[0]!.policy.authentication).toBeTruthy();
    expect(plugins[0]!.category).toBeTruthy();
  });
});

describe("generation is deterministic with binary files", () => {
  it("builds the same bytes twice, including the icon", () => {
    const a = buildCatalogTree({ root: ROOT });
    const b = buildCatalogTree({ root: ROOT });
    expect(a.files.map((f) => f.path)).toEqual(b.files.map((f) => f.path));
    for (let i = 0; i < a.files.length; i++) {
      const left = typeof a.files[i]!.content === "string" ? Buffer.from(a.files[i]!.content as string) : (a.files[i]!.content as Buffer);
      const right = typeof b.files[i]!.content === "string" ? Buffer.from(b.files[i]!.content as string) : (b.files[i]!.content as Buffer);
      expect(left.equals(right), a.files[i]!.path).toBe(true);
    }
  });
});
