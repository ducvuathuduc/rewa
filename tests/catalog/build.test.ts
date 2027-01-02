import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DOCS_PAGE, buildCatalogTree, isEnvReference, writeCatalogTree, type CatalogBuild } from "../../src/catalog/build.js";
import { countsLine, generateCatalog } from "../../src/catalog/generator.js";
import { REWA, type Product } from "../../src/product.js";

const ROOT = process.cwd();
const temps: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "catalog-build-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function byPath(build: CatalogBuild): Map<string, string> {
  return new Map(build.files.map((file) => [file.path, typeof file.content === "string" ? file.content : file.content.toString("latin1")]));
}

function bytesOf(content: string | Buffer): Buffer {
  return typeof content === "string" ? Buffer.from(content, "utf8") : content;
}

function namesUnder(files: Map<string, string>, dir: string, kind: "skills" | "agents"): string[] {
  const prefix = `plugins/${dir}/${kind}/`;
  const names = [...files.keys()]
    .filter((path) => path.startsWith(prefix))
    .map((path) => {
      const rest = path.slice(prefix.length);
      return kind === "skills" ? rest.split("/")[0]! : rest.replace(/\.md$/, "");
    });
  return [...new Set(names)].sort();
}

describe("Catalog_Build determinism (Req 17.4)", () => {
  it("builds the same file list and contents twice", () => {
    const a = buildCatalogTree({ root: ROOT });
    const b = buildCatalogTree({ root: ROOT });
    expect(a.files.map((file) => file.path)).toEqual(b.files.map((file) => file.path));
    expect(a.files.length).toBeGreaterThan(0);
    for (let i = 0; i < a.files.length; i++) {
      expect(bytesOf(a.files[i]!.content).equals(bytesOf(b.files[i]!.content)), a.files[i]!.path).toBe(true);
    }
  });
});

describe("Catalog_Build plugin sets (Req 15.3, 16.4)", () => {
  it("holds the same Skill names for all agents and the same Subagent names for claude and cursor", () => {
    const files = byPath(buildCatalogTree({ root: ROOT }));
    const catalog = generateCatalog({ templatesDir: join(ROOT, "templates"), agent: "claude" });
    const claudeSkills = namesUnder(files, "claude", "skills");
    const codexSkills = namesUnder(files, "codex", "skills");
    const cursorSkills = namesUnder(files, "cursor", "skills");
    const portableSkills = namesUnder(files, "portable", "skills");
    expect(codexSkills).toEqual(claudeSkills);
    expect(cursorSkills).toEqual(claudeSkills);
    expect(portableSkills).toEqual(claudeSkills);
    expect(claudeSkills).toEqual(catalog.skills.map((skill) => skill.name).sort());
    expect(claudeSkills).toHaveLength(catalog.skills.length);
    const claudeAgents = namesUnder(files, "claude", "agents");
    expect(namesUnder(files, "cursor", "agents")).toEqual(claudeAgents);
    expect(claudeAgents).toEqual(catalog.agents.map((agent) => agent.name).sort());
    expect(claudeAgents).toHaveLength(catalog.agents.length);
    expect([...files.keys()].some((path) => path.startsWith("plugins/codex/agents/"))).toBe(false);
    expect([...files.keys()].some((path) => path.startsWith("plugins/portable/agents/"))).toBe(false);
  });

  it("holds the same Skill files in every plugin and in skills/", () => {
    const files = byPath(buildCatalogTree({ root: ROOT }));
    const under = (dir: string): Array<[string, string]> =>
      [...files].filter(([path]) => path.startsWith(`${dir}/`)).map(([path, content]) => [path.slice(dir.length), content]);
    const own = under("skills");
    expect(own.length).toBeGreaterThan(0);
    for (const dir of ["claude", "codex", "cursor", "portable"]) expect(under(`plugins/${dir}/skills`), dir).toEqual(own);
  });

  it("writes the one file `rewa setup` installs, with no link to a page it does not have", () => {
    const text = byPath(buildCatalogTree({ root: ROOT })).get("plugins/rewa-port/SKILL.md");
    expect(text).toContain("name: rewa-port\n");
    expect(text).toContain("rewa gate --repo <original> --port-dir <port> --approve");
    expect(text).not.toContain("references/");
  });
});

describe("Catalog_Build manifests (Req 14.1, 14.7, 15.1, 15.2, 16.1, 32.6)", () => {
  it("has no CLAUDE.md and a Claude manifest with one server", () => {
    const files = byPath(buildCatalogTree({ root: ROOT }));
    expect(files.has("plugins/claude/CLAUDE.md")).toBe(false);
    const manifest = JSON.parse(files.get("plugins/claude/.claude-plugin/plugin.json")!) as {
      name: string;
      mcpServers: Record<string, { command: string; args: string[] }>;
    };
    expect(manifest.name).toBe("rewa");
    expect(Object.keys(manifest.mcpServers)).toEqual(["rewa"]);
    const version = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;
    expect(manifest.mcpServers.rewa).toEqual({ command: "npx", args: ["-y", `rewa-agents@${version}`, "mcp"] });
  });

  it("wires the Codex manifest, both targets and the AGENTS.md block", () => {
    const files = byPath(buildCatalogTree({ root: ROOT }));
    const manifest = JSON.parse(files.get("plugins/codex/.codex-plugin/plugin.json")!) as {
      skills: string;
      mcpServers: string;
    };
    expect(manifest.skills).toBe("./skills/");
    expect(manifest.mcpServers).toBe("./.mcp.json");
    // openai/codex#39895: hooks load only through .codex-plugin/plugin.json, never with a root plugin.json.
    expect((manifest as { hooks?: string }).hooks).toBe("./hooks/hooks.json");
    expect(files.has("plugins/codex/plugin.json")).toBe(false);
    for (const dir of ["claude", "codex"]) {
      const hooks = JSON.parse(files.get(`plugins/${dir}/hooks/hooks.json`)!) as {
        description?: string;
        hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ command: string; timeout?: number }> }>>;
      };
      expect(Object.keys(hooks.hooks).sort()).toEqual(dir === "claude" ? ["PreToolUse", "SessionStart", "Stop", "SubagentStop"] : ["SessionStart", "Stop", "SubagentStop"]);
      expect(hooks.hooks.SessionStart![0]!.matcher).toBe("startup|resume|clear|compact|fork");
      if (dir === "claude") {
        expect(hooks.hooks.PreToolUse![0]!.matcher).toBe("Write|Edit|MultiEdit|apply_patch");
        expect(hooks.hooks.PreToolUse![0]!.hooks[0]!.timeout).toBe(120);
        expect(hooks.description).toContain("cold npx download");
      }
      expect(files.get(`plugins/${dir}/hooks/stop.mjs`)).toContain('".rewa", "hook.json"');
    }
    expect([...files.keys()].some((path) => path.startsWith("plugins/codex/skills/"))).toBe(true);
    expect(files.has("plugins/codex/.mcp.json")).toBe(true);
    const codexMcp = JSON.parse(files.get("plugins/codex/.mcp.json")!) as { mcpServers: Record<string, unknown> };
    expect(codexMcp.mcpServers.rewa).toMatchObject({ tool_timeout_sec: 600 });

    const agents = files.get("plugins/codex/AGENTS.md")!;
    const start = `<!-- ${REWA.cliName}:gate:start -->`;
    const end = `<!-- ${REWA.cliName}:gate:end -->`;
    expect(agents.split(start).length - 1).toBe(1);
    expect(agents.split(end).length - 1).toBe(1);
    const from = agents.indexOf(start);
    const to = agents.indexOf(end);
    expect(from).toBeGreaterThan(-1);
    expect(to).toBeGreaterThan(from);
    const block = agents.slice(from, to);
    expect(block).toContain("`npx -y rewa-agents gate --repo <original> --port-dir <port> --approve`");
  });

  it("teaches every agent the same loop: one gate call, repair every failed function, gate again", () => {
    const files = byPath(buildCatalogTree({ root: ROOT }));
    for (const path of ["plugins/codex/AGENTS.md", "plugins/cursor/rules/rewa-gate.mdc", "plugins/gemini/GEMINI.md", "plugins/claude/hooks/session-start.mjs", "plugins/codex/hooks/session-start.mjs"]) {
      const text = files.get(path)!;
      expect(text, path).toContain("gate --repo <original> --port-dir <port> --approve");
      expect(text, path).toContain("Repair every function listed as failed, then gate once more.");
      expect(text, path).not.toMatch(/\brewa (?:record|check|evidence|verify)\b/);
    }
  });

  it("ships the Cursor rule and its one-server mcp.json", () => {
    const files = byPath(buildCatalogTree({ root: ROOT }));
    const rule = files.get("plugins/cursor/rules/rewa-gate.mdc");
    expect(rule).toBeDefined();
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(rule!);
    expect(frontMatter).not.toBeNull();
    expect(frontMatter![1]!).toMatch(/^alwaysApply: false$/m);
    const description = /^description: (.+)$/m.exec(frontMatter![1]!);
    expect(description).not.toBeNull();
    expect(description![1]!.trim().length).toBeGreaterThan(0);
    const mcp = JSON.parse(files.get("plugins/cursor/mcp.json")!) as { mcpServers: Record<string, unknown> };
    expect(Object.keys(mcp.mcpServers)).toHaveLength(1);
  });

  it("launches the same npx entry in every plugin with no environment, and rejects any other shape", () => {
    const files = byPath(buildCatalogTree({ root: ROOT }));
    const version = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;
    const expected = { command: "npx", args: ["-y", `rewa-agents@${version}`, "mcp"] };
    for (const path of ["plugins/claude/.claude-plugin/plugin.json", "plugins/codex/.mcp.json", "plugins/cursor/mcp.json", ".mcp.json"]) {
      const config = JSON.parse(files.get(path)!) as { mcpServers: Record<string, unknown> };
      expect(config.mcpServers, path).toEqual({ rewa: path === "plugins/codex/.mcp.json" ? { ...expected, tool_timeout_sec: 600 } : expected });
    }
    for (const path of ["plugins/portable/mcp.json"]) {
      const config = JSON.parse(files.get(path)!) as { mcpServers: Record<string, unknown> };
      expect(config.mcpServers, path).toEqual({ rewa: { type: "stdio", ...expected } });
    }
    {
      const config = JSON.parse(files.get(".vscode/mcp.json")!) as { servers: Record<string, unknown> };
      expect(config.servers).toEqual({ rewa: expected });
    }
    const temp = tempDir();
    cpSync(join(ROOT, "templates"), join(temp, "templates"), { recursive: true });
    copyFileSync(join(ROOT, "package.json"), join(temp, "package.json"));
    const codexMcp = join(temp, "templates", "plugins", "codex", ".mcp.json");
    const shipped = readFileSync(codexMcp, "utf8");
    writeFileSync(codexMcp, shipped.replace('"mcp"]', '"mcp"], "env_vars": ["SIE_API_KEY"]'));
    expect(() => buildCatalogTree({ root: temp })).toThrow(/must not pass environment variables/);
    writeFileSync(codexMcp, '{ "mcpServers": { "twinport": { "command": "twinport-mcp", "args": [] } } }\n');
    expect(() => buildCatalogTree({ root: temp })).toThrow(/server key must be "rewa"/);
    writeFileSync(codexMcp, shipped.replace('"mcp"]', '"mcp", "--approve"]'));
    expect(() => buildCatalogTree({ root: temp })).toThrow(/args/);
    expect(isEnvReference("abc123literal")).toBe(false);
    expect(isEnvReference("${SIE_API_KEY:-}")).toBe(true);
    expect(isEnvReference("${env:SIE_API_KEY}")).toBe(true);
  });

  it("holds no confirmed product name when given a test product (Req 23.3)", () => {
    const test: Product = { displayName: "Zzprod", cliName: "zzprod" };
    const build = buildCatalogTree({ root: ROOT, product: test, version: "9.9.9", packageName: "zzprod-pkg" });
    for (const file of build.files) {
      // Schema identifiers such as rewa.contract/1, rewa.app/1, the .rewa/ state directory and REWA_* environment variables name a format, not the product.
      const raw = bytesOf(file.content);
      const text = (typeof file.content === "string" ? raw.toString("utf8") : raw.toString("latin1"))
        .replace(/\brewa\.(?:contract|project|receipt|check|verify|hook|app|web|http)\b|\.rewa\b|\bREWA_[A-Z_]+\b/g, "");
      expect(file.path.toLowerCase(), file.path).not.toContain(REWA.cliName);
      expect(text.toLowerCase(), file.path).not.toContain(REWA.cliName);
      expect(text.toLowerCase(), file.path).not.toContain(REWA.displayName.toLowerCase());
    }
    expect(build.files.some((file) => file.path === "plugins/cursor/rules/zzprod-gate.mdc")).toBe(true);
  });
});

describe("Catalog_Build workflow, commands and Gemini Subagents", () => {
  const files = byPath(buildCatalogTree({ root: ROOT }));

  it("ships one workflow script whose head is plain data and which names the Subagents of the plugin", () => {
    const script = files.get("plugins/claude/workflows/rewrite.js")!;
    // The script runs inside a function, where `return` and `await` stand at the top.
    const body = script.replace(/^export const meta = /, "const meta = ");
    expect(() => new Function(`return (async () => {${body}\n})`)).not.toThrow();
    const meta = new Function(`return (${/^export const meta = (\{[\s\S]*?\n\})/.exec(script)![1]!})`)() as { name: string; phases: { title: string }[] };
    expect(meta.name).toBe("rewrite");
    for (const { title } of meta.phases) expect(script).toContain(`phase('${title}')`);
    const [, prefix] = /agentType: '([^']+)' \+ kind/.exec(script)!;
    const kinds = [...script.matchAll(/\bask\(\s*'([a-z]+)'/g)].map((m) => m[1]!);
    expect([...new Set(kinds)].sort()).toEqual(["porter", "reviewer", "scout"]);
    for (const kind of kinds) expect(files.has(`plugins/claude/agents/${`${prefix}${kind}`.replace("rewa:", "")}.md`), kind).toBe(true);
  });

  it("puts `rewa` on the PATH of Claude Code, in the version of the plugin", () => {
    const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
    expect(files.get("plugins/claude/bin/rewa")).toMatch(new RegExp(`^#!/bin/sh\n[\\s\\S]*exec npx -y rewa-agents@${version.replaceAll(".", "\\.")} "\\$@"\n$`));
    expect(files.get("plugins/claude/bin/rewa.cmd")).toBe(`@npx -y rewa-agents@${version} %*\n`);
  });

  it("gives Gemini CLI the same Subagents with room for a long part", () => {
    const names = [...files.keys()].filter((path) => path.startsWith("agents/")).map((path) => path.slice(7, -3));
    expect(names).toEqual(namesUnder(files, "claude", "agents"));
    for (const name of names) {
      const own = files.get(`agents/${name}.md`)!;
      expect(own).toMatch(/^---\nname: .+\ndescription: .+\nfront-agent: true\nkind: local\nmax_turns: 200\ntimeout_mins: 120\n---\n\nYou /);
      expect(own.split("---\n")[2]!.trim()).toBe(files.get(`plugins/claude/agents/${name}.md`)!.split("---\n")[2]!.trim());
    }
  });
});

describe("Catalog_Build writes (Req 17.9)", () => {
  it("writes only changed files, removes a stray file and then writes nothing", () => {
    const temp = tempDir();
    cpSync(join(ROOT, "templates"), join(temp, "templates"), { recursive: true });
    copyFileSync(join(ROOT, "package.json"), join(temp, "package.json"));

    const first = buildCatalogTree({ root: temp });
    const one = writeCatalogTree(temp, first);
    expect(one.written.length).toBe(first.files.length);
    expect(one.removed).toEqual([]);
    expect(one.unchanged).toBe(0);

    writeFileSync(join(temp, "plugins", "codex", "stray.txt"), "stray\n");
    const two = writeCatalogTree(temp, buildCatalogTree({ root: temp }));
    expect(two.removed).toEqual(["plugins/codex/stray.txt"]);
    expect(two.written).toEqual([]);
    expect(two.unchanged).toBe(first.files.length);

    const three = writeCatalogTree(temp, buildCatalogTree({ root: temp }));
    expect(three.written).toEqual([]);
    expect(three.removed).toEqual([]);
    expect(three.unchanged).toBe(first.files.length);
  });
});

describe("Catalog_Build docs page (Req 17.6)", () => {
  it("lists every Skill and Subagent exactly once and prints the counts line", () => {
    const build = buildCatalogTree({ root: ROOT });
    const catalog = generateCatalog({ templatesDir: join(ROOT, "templates"), agent: "claude" });
    expect(build.countsLine).toBe(countsLine(catalog));
    expect(build.skillCount).toBe(catalog.skills.length);
    expect(build.agentCount).toBe(catalog.agents.length);

    const page = byPath(build).get(DOCS_PAGE);
    expect(page).toBeDefined();
    const lines = page!.split("\n");
    expect(lines).toContain(build.countsLine);
    const skillsAt = lines.indexOf("## Skills");
    const agentsAt = lines.indexOf("## Subagents");
    expect(skillsAt).toBeGreaterThan(-1);
    expect(agentsAt).toBeGreaterThan(skillsAt);
    const row = /^\| `[^`]+` \|/;
    expect(lines.slice(skillsAt, agentsAt).filter((line) => row.test(line))).toHaveLength(build.skillCount);
    expect(lines.slice(agentsAt).filter((line) => row.test(line))).toHaveLength(build.agentCount);
  });
});
