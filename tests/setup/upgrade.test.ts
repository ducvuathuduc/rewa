import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { setup, type Target } from "../../src/setup/installer.js";

const roots: string[] = [];
afterEach(() => {
  for (const path of roots.splice(0))
    rmSync(path, { recursive: true, force: true });
});

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "rewa-managed-"));
  roots.push(home);
  const config = join(home, ".claude.json");
  const file = join(home, ".claude", "skills", "rewa-port", "SKILL.md");
  const context = { home, cwd: home, platform: process.platform, env: {} };
  const agent = "claude-code";
  const targets = (v: string): Target[] => [
    {
      id: agent,
      kind: "config",
      format: "json",
      file: config,
      path: ["mcpServers", "rewa"],
      value: { command: "node", args: [v] },
    },
    { id: agent, kind: "text", file, standalone: true, text: "skill " + v },
  ];
  const run = (v: string, dryRun = false, uninstall = false) =>
    setup({ context, agent, targets: targets(v), dryRun, uninstall });
  return { config, file, run };
}

it("previews and upgrades the managed MCP launch and skill without losing other settings", () => {
  const { config, file, run } = fixture();
  const original = '{"other":42}\n';
  writeFileSync(config, original);
  expect(run("old").failed).toBe(false);
  expect(run("new", true).failed).toBe(false);
  expect(readFileSync(file, "utf8")).toBe("skill old");
  expect(run("new").failed).toBe(false);
  expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({
    other: 42,
    mcpServers: { rewa: { args: ["new"] } },
  });
  expect(readFileSync(file, "utf8")).toBe("skill new");
  expect(run("new").lines.every((line) => line.includes("unchanged"))).toBe(
    true,
  );
  expect(run("new", false, true).failed).toBe(false);
  expect(readFileSync(config, "utf8")).toBe(original);
});

it("refuses an edited skill and leaves the corresponding MCP entry alone", () => {
  const { config, file, run } = fixture();
  run("old");
  writeFileSync(file, "custom");
  expect(run("new").failed).toBe(true);
  expect(readFileSync(file, "utf8")).toBe("custom");
  expect(JSON.parse(readFileSync(config, "utf8")).mcpServers.rewa.args).toEqual(
    ["old"],
  );
});
