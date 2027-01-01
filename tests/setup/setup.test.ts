import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, expect, test } from "vitest";
import { agents } from "../../src/setup/catalog.js";
import { entry } from "../../src/setup/config.js";
import { removeTemp } from "../../src/temp.js";

const roots: string[] = [];
const cli = resolve("dist/rewa-cli.js");

function sandbox() {
  const home = mkdtempSync(join(tmpdir(), "rewa-setup-test-"));
  roots.push(home);
  const cwd = join(home, "project");
  mkdirSync(cwd);
  const env = {
    ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"), CODEX_HOME: join(home, ".codex"),
    XDG_CONFIG_HOME: join(home, ".config"), CLAUDE_CONFIG_DIR: join(home, ".claude"),
    XDG_DATA_HOME: join(home, ".local", "share"), COPILOT_HOME: join(home, ".copilot"),
    CLINE_MCP_SETTINGS_PATH: join(home, ".cline", "data", "settings", "cline_mcp_settings.json"),
  };
  return { home, cwd, env, platform: process.platform };
}

function run(ctx: ReturnType<typeof sandbox>, args: string[], code: number | number[] = 0) {
  const result = spawnSync(process.execPath, [cli, ...args], { ...ctx, encoding: "utf8", timeout: 30000 });
  expect(Array.isArray(code) ? code : [code], result.stderr + result.stdout).toContain(result.status);
  return result.stdout;
}

afterEach(() => {
  for (const root of roots.splice(0)) removeTemp(root);
});

test("setup dry run writes nothing and doctor reports the current Node", () => {
  const ctx = sandbox();
  expect(run(ctx, ["setup", "--agent", "all", "--dry-run"])).toContain("+");
  expect(existsSync(join(ctx.home, ".rewa"))).toBe(false);
  // Keep the Go version probe from starting a telemetry process in the
  // disposable Windows profile. Its open directory handle prevents cleanup.
  if (process.platform === "win32") {
    const dir = join(ctx.env.APPDATA, "go", "telemetry");
    mkdirSync(dir, {recursive: true});
    writeFileSync(join(dir, "mode"), "off\n");
  }
  expect(run(ctx, ["doctor"], [0, 3])).toContain(process.versions.node);
});

for (const agent of agents.filter(x => x.available !== false)) {
  test(agent.name + " round-trips an isolated config", async () => {
    const ctx = sandbox();
    const file = agent.file(ctx);
    const folder = agent.skills?.(ctx);
    const skills = folder === undefined ? [] : ["rewa-rewrite", "rewa-port"].map(name => ({ name, path: join(folder, name, "SKILL.md") }));
    const format = agent.format;
    const key = [...(agent.keyPath ?? agent.key?.split(".") ?? [])];
    const supplied = { anExistingSetting: true };
    const initial = format === "toml" ? "# Existing settings\nmodel = \"demo\"\n"
      : format === "yaml" ? "# Existing settings\nanExistingSetting: true\n"
      : format === "jsonc" ? '{\n  // Keep this comment\n  "anExistingSetting":true,\n}\n'
      : format === "instructions" ? "# Keep existing instructions\n" : JSON.stringify(supplied) + "\n";
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, initial);
    const args = ["setup", "--agent", agent.id];
    expect(run(ctx, args)).toContain("+++");
    const installed = readFileSync(file, "utf8");
    expect(installed).not.toBe(initial);
    if (format === "instructions") {
      expect(installed).toContain(initial);
      expect(installed).toContain("rewa gate");
    } else {
      const config = entry(format, installed, [...key, "rewa"]) as {
        command?: string | string[]; args?: string[]; cmd?: string;
      };
      expect(config).toBeDefined();
      if (format !== "toml") expect(entry(format, installed, ["anExistingSetting"])).toBe(true);
      if (format === "toml") expect(entry(format, installed, ["model"])).toBe("demo");
      if (["claude-code", "codex", "gemini-cli", "opencode"].includes(agent.id)) {
        const argv = Array.isArray(config.command) ? config.command : [config.command ?? config.cmd!, ...(config.args ?? [])];
        const transport = new StdioClientTransport({
          command: argv[0], args: argv.slice(1), cwd: ctx.cwd,
          env: { HOME: ctx.home, USERPROFILE: ctx.home, APPDATA: ctx.env.APPDATA },
        });
        const client = new Client({ name: "rewa-setup-test", version: "1.0.0" });
        try {
          await client.connect(transport, { timeout: 10000 });
          const result = await client.listTools({}, { timeout: 10000 });
          expect(result.tools.map(tool => tool.name)).toContain("gate");
        } finally {
          await client.close();
          await transport.close();
        }
      }
    }
    for (const { name, path } of skills) expect(readFileSync(path, "utf8")).toContain(`name: ${name}\n`);
    expect(run(ctx, args)).toContain("unchanged");
    expect(readFileSync(file, "utf8")).toBe(installed);
    expect(run(ctx, ["setup", "--uninstall"])).toContain("- ");
    const restored = readFileSync(file, "utf8");
    if (format === "yaml") {
      expect(entry("yaml", restored, ["anExistingSetting"])).toBe(true);
      expect(entry("yaml", restored, [...key, "rewa"])).toBeUndefined();
    } else {
      expect(restored).toBe(initial);
    }
    for (const { path } of skills) expect(existsSync(path)).toBe(false);
    expect(run(ctx, ["setup", "--uninstall"])).toContain("No managed");
  }, 20000);
}

test("Claude Code gets the workflow and the sub-agents under names without the plugin", () => {
  const ctx = sandbox();
  run(ctx, ["setup", "--agent", "claude-code"]);
  const at = (...parts: string[]) => readFileSync(join(ctx.home, ".claude", ...parts), "utf8");
  const script = at("workflows", "rewa-rewrite.js");
  expect(script).toContain("name: 'rewa-rewrite',");
  expect(script).toContain("agentType: 'rewa-' + kind");
  expect(script).not.toContain("rewa:");
  expect(at("skills", "rewa-rewrite", "SKILL.md")).toContain("start the workflow `rewa-rewrite`");
  for (const name of ["porter", "scout", "reviewer"]) expect(at("agents", `rewa-${name}.md`)).toMatch(new RegExp(`^---\\nname: rewa-${name}\\ndescription: `));
});

test("a skill that several clients read stays until the last of them is removed", () => {
  const ctx = sandbox();
  const skill = join(ctx.home, ".agents", "skills", "rewa-rewrite", "SKILL.md");
  run(ctx, ["setup", "--agent", "codex"]);
  expect(run(ctx, ["setup", "--agent", "warp"])).toContain("unchanged");
  run(ctx, ["setup", "--uninstall", "--agent", "codex"]);
  expect(existsSync(skill)).toBe(true);
  expect(existsSync(join(ctx.home, ".codex", "agents", "rewa-porter.toml"))).toBe(false);
  run(ctx, ["setup", "--uninstall", "--agent", "warp"]);
  expect(existsSync(skill)).toBe(false);
});

test("setup preserves a pre-existing conflicting server and a modified managed server", () => {
  const ctx = sandbox();
  const file = join(ctx.home, ".cursor", "mcp.json");
  mkdirSync(dirname(file));
  const original = '{"mcpServers":{"rewa":{"command":"custom"},"keep":{"command":"other"}}}';
  writeFileSync(file, original);
  const install = ["setup", "--agent", "cursor"];
  run(ctx, install, 1);
  expect(readFileSync(file, "utf8")).toBe(original);
  run(ctx, ["setup", "--uninstall"]);
  expect(readFileSync(file, "utf8")).toBe(original);

  writeFileSync(file, '{"mcpServers":{"keep":{"command":"other"}}}');
  run(ctx, install);
  const edited = JSON.parse(readFileSync(file, "utf8"));
  edited.mcpServers.rewa.command = "changed-by-user";
  writeFileSync(file, JSON.stringify(edited));
  run(ctx, ["setup", "--uninstall"], 1);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(edited);
});

test("uninstall removes a generated server but preserves configuration added later", () => {
  const ctx = sandbox();
  const file = join(ctx.home, ".cursor", "mcp.json");
  run(ctx, ["setup", "--agent", "cursor"]);
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.mcpServers.newServer = { command: "keep" };
  writeFileSync(file, JSON.stringify(config));
  run(ctx, ["setup", "--uninstall"]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ mcpServers: { newServer: { command: "keep" } } });
});

test("malformed JSONC, duplicate keys and a foreign skill are left intact", () => {
  const ctx = sandbox();
  const cfg = join(ctx.home, ".cursor", "mcp.json");
  mkdirSync(dirname(cfg));
  for (const ambiguous of ['{"mcpServers":{}', '{"mcpServers":{},"mcpServers":{}}']) {
    writeFileSync(cfg, ambiguous);
    run(ctx, ["setup", "--agent", "cursor"], 1);
    expect(readFileSync(cfg, "utf8")).toBe(ambiguous);
  }
  const skill = join(ctx.home, ".claude", "skills", "rewa-port", "SKILL.md");
  mkdirSync(dirname(skill), { recursive: true });
  writeFileSync(skill, "Private skill\n");
  run(ctx, ["setup", "--agent", "claude-code"], 1);
  run(ctx, ["setup", "--uninstall"]);
  expect(readFileSync(skill, "utf8")).toBe("Private skill\n");
});

test("project setup leaves a configuration outside a linked project folder alone", () => {
  const ctx = sandbox();
  const external = join(ctx.home, "outside-project");
  mkdirSync(external);
  const config = join(external, "settings.json");
  const initial = '{"other":true}';
  writeFileSync(config, initial);
  symlinkSync(external, join(ctx.cwd, ".zed"), process.platform === "win32" ? "junction" : "dir");
  run(ctx, ["setup", "--agent", "zed"], 1);
  expect(readFileSync(config, "utf8")).toBe(initial);
});

test("setup --list prints one clear line when nothing is set up and changes nothing", () => {
  const ctx = sandbox();
  const out = run(ctx, ["setup", "--list"]);
  expect(out.trim().split(/\r?\n/)).toHaveLength(1);
  expect(out).toContain("Nothing is set up");
  expect(existsSync(join(ctx.home, ".rewa"))).toBe(false);
  const listed = JSON.parse(run(ctx, ["setup", "--list", "--json"])) as {
    agents: unknown[]; files: unknown[]; trustedProjects: unknown[]; runtime: { node: string; python: string | null };
  };
  expect(Object.keys(listed).sort()).toEqual(["agents", "files", "runtime", "trustedProjects"]);
  expect(listed.files).toEqual([]);
  expect(listed.trustedProjects).toEqual([]);
  expect(listed.runtime.node).toBe(process.version);
  expect(listed.runtime.python === null || /^Python 3\./.test(listed.runtime.python)).toBe(true);
});

test("setup --list shows detected agents and managed files as ok, edited or missing", () => {
  const ctx = sandbox();
  run(ctx, ["setup", "--agent", "codex"]);
  const config = join(ctx.home, ".codex", "config.toml");
  const listed = JSON.parse(run(ctx, ["setup", "--list", "--json"])) as {
    agents: Array<{ id: string; name: string }>;
    files: Array<{ path: string; kind: string; state: string; agent: string }>;
    runtime: { node: string; python: string | null };
  };
  expect(listed.agents.map((a) => a.id)).toContain("codex");
  expect(listed.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: config, kind: "config", state: "ok", agent: "codex" })]));
  expect(listed.runtime.node).toBe(process.version);
  expect(listed.runtime.python === null || /^Python 3\./.test(listed.runtime.python)).toBe(true);
  const text = run(ctx, ["setup", "--list"]);
  expect(text).toContain("Codex CLI (codex)");
  expect(text).toContain(config);
  expect(text).toContain("ok");
  expect(text).toContain("Node " + process.version);
  // Listing changes nothing.
  const before = readFileSync(config, "utf8");
  run(ctx, ["setup", "--list"]);
  expect(readFileSync(config, "utf8")).toBe(before);
  writeFileSync(config, before + "\n# edit\n");
  const edited = JSON.parse(run(ctx, ["setup", "--list", "--json"])) as typeof listed;
  expect(edited.files.find((f) => f.path === config)!.state).toBe("edited");
  unlinkSync(config);
  const missing = JSON.parse(run(ctx, ["setup", "--list", "--json"])) as typeof listed;
  expect(missing.files.find((f) => f.path === config)!.state).toBe("missing");
});

test("setup --list names allowed hook projects and their state", () => {
  const ctx = sandbox();
  const project = join(ctx.cwd, "hooked");
  mkdirSync(join(project, ".rewa"), { recursive: true });
  const hook = join(project, ".rewa", "hook.json");
  writeFileSync(hook, JSON.stringify({ schema: "rewa.hook/1", suite: "escape" }));
  const digest = createHash("sha256").update(readFileSync(hook)).digest("hex");
  const gone = join(ctx.cwd, "gone");
  mkdirSync(join(ctx.home, ".rewa"), { recursive: true });
  writeFileSync(join(ctx.home, ".rewa", "trusted-hooks.json"), JSON.stringify({
    schema: "rewa.trusted-hooks/1", projects: { [project]: digest, [gone]: "a".repeat(64) },
  }));
  let listed = JSON.parse(run(ctx, ["setup", "--list", "--json"])) as { trustedProjects: Array<{ path: string; state: string }> };
  expect(listed.trustedProjects).toEqual(expect.arrayContaining([
    { path: project, state: "ok" },
    { path: gone, state: "missing" },
  ]));
  writeFileSync(hook, JSON.stringify({ schema: "rewa.hook/1", suite: "date" }));
  listed = JSON.parse(run(ctx, ["setup", "--list", "--json"]));
  expect(listed.trustedProjects).toEqual(expect.arrayContaining([{ path: project, state: "changed" }]));
  const text = run(ctx, ["setup", "--list"]);
  expect(text).toContain("Allowed hook projects:");
  expect(text).toContain(project);
});

test("setup --list refuses flags that change files or setup", () => {
  const ctx = sandbox();
  for (const extra of [["--agent", "codex"], ["--dry-run"], ["--hooks"], ["--uninstall"]]) {
    const r = spawnSync(process.execPath, [cli, "setup", "--list", ...extra], { ...ctx, encoding: "utf8", timeout: 30000 });
    expect(r.status, r.stdout + r.stderr).toBe(2);
    expect(r.stderr).toContain("--list cannot be combined");
  }
  const jsonAlone = spawnSync(process.execPath, [cli, "setup", "--json"], { ...ctx, encoding: "utf8", timeout: 30000 });
  expect(jsonAlone.status).toBe(2);
  expect(existsSync(join(ctx.home, ".rewa"))).toBe(false);
});
