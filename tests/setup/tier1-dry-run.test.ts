/**
 * One-command install across agents: `rewa setup --agent <id> --dry-run` for
 * every tier-1 catalog agent proposes a config entry under the `rewa` server
 * key, prints no twinport name, and writes nothing.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { agents } from "../../src/setup/catalog.js";
import { removeTemp } from "../../src/temp.js";

const cli = resolve("dist/rewa-cli.js");
const root = mkdtempSync(join(tmpdir(), "rewa-tier1-"));
afterAll(() => removeTemp(root));

const tier1 = agents.filter((agent) => agent.tier === 1 && agent.available !== false);

describe("setup --dry-run for every tier-1 agent", () => {
  it("covers the agents the install docs name", () => {
    expect(tier1.map((a) => a.id)).toEqual(expect.arrayContaining(["claude-code", "codex", "cursor", "kiro", "gemini-cli", "opencode", "windsurf"]));
  });

  for (const agent of tier1) {
    it(agent.id, () => {
      const home = join(root, agent.id, "home");
      const cwd = join(root, agent.id, "project");
      mkdirSync(home, { recursive: true });
      mkdirSync(cwd, { recursive: true });
      const env = {
        ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"),
        CODEX_HOME: join(home, ".codex"), XDG_CONFIG_HOME: join(home, ".config"),
        CLINE_MCP_SETTINGS_PATH: join(home, ".cline", "data", "settings", "cline_mcp_settings.json"),
      };
      const result = spawnSync(process.execPath, [cli, "setup", "--agent", agent.id, "--dry-run"], { cwd, env, encoding: "utf8", timeout: 60000 });
      expect(result.status, result.stdout + result.stderr).toBe(0);
      const entries = result.stdout.split(/\r?\n/).filter((line) => line.startsWith("+ ") && line.includes(" = "));
      expect(entries.length, result.stdout).toBe(1);
      expect(entries[0]).toMatch(/ -> rewa = \{/);
      const skills = result.stdout
        .split(/\r?\n/)
        .filter((line) => line.startsWith("+ skill "))
        .map((line) => line.slice("+ skill ".length));
      expect(skills.sort(), result.stdout).toEqual(["rewa-port", "rewa-rewrite", "rewa-setup"]);
      // The folder this repository is checked out in may have any name.
      expect(result.stdout.replace(/"[^"]*[\\/]dist[\\/]/g, "").toLowerCase()).not.toContain("twinport");
      expect(readdirSync(home)).toEqual([]);
      expect(readdirSync(cwd)).toEqual([]);
    }, 70000);
  }

  it("installs the rewa-port skill text with no twinport name", () => {
    expect(readFileSync(resolve("plugins/rewa-port/SKILL.md"), "utf8").toLowerCase()).not.toContain("twinport");
  });
});
