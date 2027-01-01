// Every place that names the version by hand carries the version of package.json.
// A missed bump freezes plugin updates, because Claude Code compares only the
// version of plugin.json, and pins users to an older MCP server.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "..");
/** Line endings as they are on Linux, so that a Windows checkout reads the same. */
const read = (file: string): string => readFileSync(join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
const pkg = JSON.parse(read("package.json")) as { name: string; version: string };

describe("the version of package.json is in every file that names it by hand", () => {
  it("is in the action, the lock file and the release notes", () => {
    expect(read("action.yml")).toContain(`default: ${pkg.version}\n`);
    const lock = JSON.parse(read("package-lock.json")) as { version: string; packages: Record<string, { version?: string }> };
    expect([lock.version, lock.packages[""]!.version]).toEqual([pkg.version, pkg.version]);
    expect(read("CHANGELOG.md")).toMatch(new RegExp(`^# Changelog\\n\\n## ${pkg.version.replaceAll(".", "\\.")}\\n`));
    expect(existsSync(join(ROOT, "docs", "releases", `v${pkg.version}.md`))).toBe(true);
  });

  it("is in the upgrade page and the pin example of the docs", () => {
    expect(read("docs/upgrade.md").split("\n")[0]).toBe(`# Upgrade to ${pkg.version}`);
    expect(read("docs/README.md")).toContain(`to ${pkg.version}`);
    expect(read("site/docs-src/exit-codes.md")).toContain(`rewa-agents@${pkg.version}`);
  });

  it("is in the generated plugins, their launchers and their hooks", () => {
    for (const file of ["plugins/claude/.claude-plugin/plugin.json", "plugins/codex/.codex-plugin/plugin.json", "plugins/cursor/.cursor-plugin/plugin.json", "plugins/portable/plugin.json"]) {
      expect((JSON.parse(read(file)) as { version: string }).version, file).toBe(pkg.version);
    }
    for (const file of ["plugins/claude/bin/rewa.cmd", "plugins/claude/hooks/stop.mjs", "plugins/codex/hooks/stop.mjs"]) {
      expect(read(file), file).toContain(`${pkg.name}@${pkg.version}`);
    }
  });

  it("is in the portable and workspace MCP configs", () => {
    const expected = ["-y", `${pkg.name}@${pkg.version}`, "mcp"];
    for (const file of ["plugins/portable/mcp.json", ".mcp.json"]) {
      expect((JSON.parse(read(file)) as { mcpServers: { rewa: { args: string[] } } }).mcpServers.rewa.args, file).toEqual(expected);
    }
    expect((JSON.parse(read(".vscode/mcp.json")) as { servers: { rewa: { args: string[] } } }).servers.rewa.args).toEqual(expected);
  });
});
