import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { setupCommand } from "../../src/setup/commands.js";
import { REWA } from "../../src/product.js";
import { run } from "../../src/toolkit-cli.js";
import { snapshot } from "../../src/port-project/analyze.js";
import { removeTemp } from "../../src/temp.js";

const roots: string[] = [];

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "rewa-guided-test-"));
  roots.push(home);
  const cwd = join(home, "project");
  mkdirSync(cwd);
  const env = { HOME: home, USERPROFILE: home, CODEX_HOME: join(home, ".codex") };
  const input = vi.fn<() => Promise<string | undefined>>();
  const close = vi.fn();
  const output: string[] = [];
  const prompt = { question: input, close };
  const cli = () => run(["setup"], { out: text => output.push(text), err: text => output.push(text) }, REWA, () => "test", {
    commands: [setupCommand], context: { cwd, env, services: { setupPrompt: prompt } },
  });
  return { home, cwd, env, input, close, output, cli };
}

afterEach(() => {
  for (const root of roots.splice(0)) removeTemp(root);
});

test("guided setup previews multiple selected clients before it changes either", async () => {
  const box = fixture();
  const cursor = join(box.home, ".cursor", "mcp.json");
  const codex = join(box.home, ".codex", "config.toml");
  box.input.mockResolvedValueOnce("codex,cursor").mockImplementationOnce(async () => {
    expect(box.output.join("")).toContain(cursor);
    expect(box.output.join("")).toContain(codex);
    expect(existsSync(cursor)).toBe(false);
    expect(existsSync(codex)).toBe(false);
    return "yes";
  });
  expect(await box.cli()).toBe(0);
  expect(readFileSync(cursor, "utf8")).toContain('"rewa"');
  expect(readFileSync(codex, "utf8")).toContain('"rewa"');
  expect(readFileSync(codex, "utf8")).toContain('"tool_timeout_sec" = 600');
  const shown = box.output.join("");
  expect(shown).toMatch(/config\.toml +MCP server\n/);
  expect(shown).toMatch(/\.agents[\\/]skills +skills rewa-rewrite, rewa-port\n/);
  expect(shown).toMatch(/\.codex[\\/]agents +sub-agents rewa-porter, rewa-scout, rewa-reviewer\n/);
  expect(readFileSync(join(box.home, ".codex", "agents", "rewa-porter.toml"), "utf8")).toMatch(/^name = "rewa-porter"\ndescription = "[^\n]+"\ndeveloper_instructions = '''\nYou write one part/);
  expect(readFileSync(join(box.home, ".cursor", "agents", "rewa-porter.md"), "utf8")).toMatch(/^---\nname: rewa-porter\n/);
  expect(box.output.join("")).toMatch(/Restart Codex CLI and Cursor.*\n/);
  expect(box.output.join("")).toContain("Use REWA to rewrite this project in Rust.");
  expect(box.output.join("")).toContain("Rewrite Anything");
  expect(box.output.join("")).toContain("▌ ▌");
  expect(box.close).toHaveBeenCalledOnce();
});

test("detected clients are selected by default and declining writes nothing", async () => {
  const box = fixture();
  const cursor = join(box.home, ".cursor", "mcp.json");
  const original = '{"keep":true}\n';
  mkdirSync(join(box.home, ".cursor"));
  writeFileSync(cursor, original);
  box.input.mockImplementationOnce(async () => {
    expect(box.output.join("")).not.toContain("Zed (zed)");
    return "more";
  }).mockImplementationOnce(async () => {
    expect(box.output.join("")).toContain("Zed (zed)");
    return "";
  }).mockResolvedValueOnce("");
  expect(await box.cli()).toBe(0);
  expect(box.output.join("")).toContain("1. Cursor (cursor) · detected");
  expect(box.output.join("")).toContain("Setup cancelled.");
  expect(readFileSync(cursor, "utf8")).toBe(original);
  expect(existsSync(join(box.home, ".rewa"))).toBe(false);
});

test("setup with redirected input changes nothing, exits 2 and names the command for a script", () => {
  const box = fixture();
  const result = spawnSync(process.execPath, [resolve("dist/rewa-cli.js"), "setup"], {
    env: { ...process.env, ...box.env }, cwd: box.cwd, input: "cursor\nyes\n", encoding: "utf8", timeout: 10000,
  });
  expect(result.status, result.stderr).toBe(2);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("nothing was set up");
  expect(result.stderr).toContain("rewa setup --agent codex");
  expect(result.stderr).toMatch(/Agents: .*claude-code.*cursor/);
  expect(existsSync(join(box.home, ".cursor"))).toBe(false);
});

test("Claude project checks require opt-in, bind to unchanged source and can be disabled", async () => {
  const box = fixture();
  writeFileSync(join(box.cwd, "package.json"), JSON.stringify({name:"arbitrary",main:"calc.ts"}));
  writeFileSync(join(box.cwd, "calc.ts"), "export const square = (n:number) => n*n;");
  const config = join(box.home, ".claude.json");
  const skill = join(box.home, ".claude", "skills", "rewa-port", "SKILL.md");
  const args = () => JSON.parse(readFileSync(config, "utf8")).mcpServers.rewa.args;
  const choose = async (value: string) => {
    box.input.mockResolvedValueOnce("claude-code").mockResolvedValueOnce(value).mockResolvedValueOnce("yes");
    expect(await box.cli()).toBe(0);
  };
  await choose("no");
  expect(args()).not.toContain("--go-project");
  await choose("yes");
  expect(args().slice(-3)).toEqual(["--go-project", expect.any(String),snapshot(box.cwd).digest]);
  expect(args()).not.toContain("--approve");
  expect(readFileSync(skill,"utf8")).toContain("allowed-tools: mcp__rewa__plan mcp__rewa__gate\n");
  expect(readFileSync(skill,"utf8")).not.toContain("verify_uuid_go");
  await choose("no");
  expect(args()).not.toContain("--go-project");
  expect(readFileSync(skill,"utf8")).not.toContain("allowed-tools:");
});
