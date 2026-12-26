/**
 * Codex_Plugin `.mcp.json` offline start test (task 17.5; Requirement 15.5).
 *
 * Reads the single server entry in plugins/codex/.mcp.json and starts the
 * MCP_Server from it over stdio. The entry is `npx -y rewa-agents@<version> mcp`.
 * That exact version may not be published yet and tests run offline, so the
 * npx package spec is mapped to this checkout's `rewa-agents` bin
 * (dist/rewa-cli.js) run by this Node, or to src/rewa-cli.ts through tsx when
 * dist has not been built. The arguments after the spec (`mcp`) are passed
 * unchanged. The home directory points at a temp dir so the default runs dir
 * is not written on the real machine.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CORE_TOOLS } from "../../src/mcp/tools.js";

const ROOT = resolve(__dirname, "..", "..");

interface CodexEntry {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  env_vars?: string[];
}

function readEntry(): { name: string; entry: CodexEntry } {
  const json = JSON.parse(readFileSync(join(ROOT, "plugins", "codex", ".mcp.json"), "utf8")) as { mcpServers: Record<string, CodexEntry> };
  const names = Object.keys(json.mcpServers);
  expect(names).toHaveLength(1);
  return { name: names[0]!, entry: json.mcpServers[names[0]!]! };
}

/** Maps a package bin name to `node <target>` (built) or `node --import tsx <src>.ts`. */
function resolveBin(command: string): { command: string; prefix: string[] } {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { bin: Record<string, string> };
  const target = pkg.bin[command];
  expect(target, `package.json bin "${command}"`).toBeTypeOf("string");
  const built = join(ROOT, target!);
  if (existsSync(built)) return { command: process.execPath, prefix: [built] };
  const src = join(ROOT, target!.replace(/^dist\//, "src/").replace(/\.js$/, ".ts"));
  expect(existsSync(src), `source for ${target}`).toBe(true);
  return { command: process.execPath, prefix: ["--import", "tsx", src] };
}

const temps: string[] = [];
let client: Client | undefined;

afterAll(async () => {
  await client?.close();
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe("Codex_Plugin .mcp.json entry (Req 15.5)", () => {
  it("is one stdio entry named rewa that launches npx -y rewa-agents@<version> mcp with no environment", () => {
    const { name, entry } = readEntry();
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { name: string; version: string };
    expect(name).toBe("rewa");
    expect(entry.command).toBe("npx");
    expect(entry.args).toEqual(["-y", `${pkg.name}@${pkg.version}`, "mcp"]);
    expect((entry as { url?: unknown }).url).toBeUndefined();
    expect(entry.env).toBeUndefined();
    expect(entry.env_vars).toBeUndefined();
  });

  it("starts the MCP_Server from the entry and lists the core tools within 10 s", async () => {
    const { entry } = readEntry();
    const [yes, spec, ...rest] = entry.args ?? [];
    expect(yes).toBe("-y");
    const bin = resolveBin(spec!.slice(0, spec!.lastIndexOf("@")));
    const home = mkdtempSync(join(tmpdir(), "rewa-codex-home-"));
    temps.push(home);
    const env: Record<string, string> = { HOME: home, USERPROFILE: home };
    if (process.env.PATH !== undefined) env.PATH = process.env.PATH;

    // Warm-up outside the timed window: `--version` loads the module graph and
    // exits, so a tsx run has its transform cache filled before the timed start.
    const warm = spawnSync(bin.command, [...bin.prefix, "--version"], { cwd: ROOT, env: { ...process.env, ...env }, timeout: 60_000 });
    expect(warm.status, warm.stderr?.toString()).toBe(0);

    const started = Date.now();
    const transport = new StdioClientTransport({ command: bin.command, args: [...bin.prefix, ...rest], env, cwd: ROOT, stderr: "pipe" });
    let stderr = "";
    transport.stderr?.on("data", (d: Buffer) => {
      stderr += d.toString("utf8");
    });
    client = new Client({ name: "codex-entry", version: "0.0.0" });
    await client.connect(transport);
    const { tools } = await client.listTools();
    const elapsed = Date.now() - started;

    expect(tools.map((t) => t.name).sort(), stderr).toEqual([...CORE_TOOLS].sort());
    expect(elapsed).toBeLessThan(10_000);
  }, 90_000);
});
