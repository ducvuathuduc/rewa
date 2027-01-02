/**
 * Distribution manifests (written, never published here): the MCP Registry
 * server.json (schema 2025-12-11, checked against the live schema when it was
 * written) and the Gemini CLI gemini-extension.json. Their versions and launch
 * must match package.json, and package.json must ship them and name the server.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..", "..");
const json = (file: string) => JSON.parse(readFileSync(join(ROOT, file), "utf8"));
const pkg = json("package.json") as { name: string; version: string; mcpName: string; files: string[] };

describe("MCP Registry server.json", () => {
  const server = json("server.json");

  it("names the server like package.json mcpName and matches the package version", () => {
    expect(server.$schema).toBe("https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json");
    expect(server.name).toBe("io.github.ducvuathuduc/rewa");
    expect(pkg.mcpName).toBe(server.name);
    expect(server.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(server.version).toBe(pkg.version);
    expect(server.description.length).toBeGreaterThan(0);
    expect(server.description.length).toBeLessThanOrEqual(100);
    expect(server.repository).toEqual({ url: "https://github.com/ducvuathuduc/rewa", source: "github" });
  });

  it("launches the npm package over stdio with the mcp argument", () => {
    expect(server.packages).toEqual([
      {
        registryType: "npm",
        registryBaseUrl: "https://registry.npmjs.org",
        identifier: pkg.name,
        version: pkg.version,
        runtimeHint: "npx",
        transport: { type: "stdio" },
        packageArguments: [{ type: "positional", value: "mcp" }],
      },
    ]);
  });
});

describe("Gemini CLI gemini-extension.json", () => {
  const extension = json("gemini-extension.json");

  it("matches the package version and launches the same npx entry as the plugins", () => {
    expect(extension.name).toBe("rewa");
    expect(extension.version).toBe(pkg.version);
    expect(extension.mcpServers).toEqual({ rewa: { command: "npx", args: ["-y", `${pkg.name}@${pkg.version}`, "mcp"] } });
    // The Codex plugin entry may carry its own timeout; the launch must be the same.
    const codex = json("plugins/codex/.mcp.json").mcpServers.rewa;
    expect({ command: codex.command, args: codex.args }).toEqual(extension.mcpServers.rewa);
  });

  it("loads a short text in every session; Gemini finds the Skills by itself", () => {
    expect(extension.contextFileName).toBe("plugins/gemini/GEMINI.md");
    const text = readFileSync(join(ROOT, extension.contextFileName), "utf8");
    expect(text).toContain(`npx -y ${pkg.name} gate --repo <original> --port-dir <port> --approve`);
    expect(text.length).toBeLessThan(1000);
    expect(existsSync(join(ROOT, "skills", "rewa-port", "SKILL.md"))).toBe(true);
  });
});

describe("package.json ships the manifests", () => {
  it("lists server.json and gemini-extension.json in files", () => {
    expect(pkg.files).toContain("server.json");
    expect(pkg.files).toContain("gemini-extension.json");
  });
});
