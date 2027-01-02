import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import { NODE_MAJOR, NODE_TOO_OLD_EXIT, nodeVersionProblem } from "../../src/setup/launch.js";
import { removeTemp } from "../../src/temp.js";

const ROOT = resolve(__dirname, "..", "..");
const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) removeTemp(roots.pop()!);
});

const line = (version: string): string =>
  `REWA needs Node.js 22 or later; this is Node.js ${version}. Install it from https://nodejs.org/en/download`;

test("refuses Node.js below 22 with one exact line and exit code 3", () => {
  expect(NODE_MAJOR).toBe(22);
  expect(NODE_TOO_OLD_EXIT).toBe(3);
  for (const version of ["v16.20.2", "v18.20.4", "v20.11.0", "v21.7.3"]) {
    expect(nodeVersionProblem(version)).toBe(line(version));
  }
  expect(nodeVersionProblem("v20.11.0")).toBe(
    "REWA needs Node.js 22 or later; this is Node.js v20.11.0. Install it from https://nodejs.org/en/download",
  );
});

test("accepts Node.js 22 and later", () => {
  for (const version of ["v22.0.0", "v22.23.5", "v23.0.0", "22.0.0"]) expect(nodeVersionProblem(version)).toBeUndefined();
});

function runWithVersion(version: string | undefined, entry: string, args: string[]): ReturnType<typeof spawnSync> {
  const root = mkdtempSync(join(tmpdir(), "rewa-node-version-"));
  roots.push(root);
  const argv = ["--import", "tsx"];
  if (version !== undefined) {
    const patch = join(root, "version.mjs");
    writeFileSync(patch, `Object.defineProperty(process, "version", { value: ${JSON.stringify(version)} });\n`);
    argv.push("--import", pathToFileURL(patch).href);
  }
  argv.push(join(ROOT, entry), ...args);
  return spawnSync(process.execPath, argv, { cwd: ROOT, encoding: "utf8", timeout: 60_000, windowsHide: true });
}

test("both entry points stop with the line and code 3 on old Node.js", () => {
  const entries: readonly [string, readonly string[]][] = [
    ["src/rewa-cli.ts", ["--version"]],
    ["src/mcp/rewa-mcp.ts", ["--help"]],
  ];
  for (const [entry, args] of entries) {
    const result = runWithVersion("v20.11.0", entry, [...args]);
    expect(result.status, entry).toBe(NODE_TOO_OLD_EXIT);
    expect(result.stderr, entry).toBe(line("v20.11.0") + "\n");
    expect(result.stdout, entry).toBe("");
  }
});

test("both entry points run on Node.js 22 and later", () => {
  const version = runWithVersion(undefined, "src/rewa-cli.ts", ["--version"]);
  expect(version.status, String(version.stderr)).toBe(0);
  expect(version.stdout).toMatch(/^rewa \d+\.\d+\.\d+/);
  const help = runWithVersion(undefined, "src/mcp/rewa-mcp.ts", ["--help"]);
  expect(help.status, String(help.stderr)).toBe(0);
  expect(help.stderr + help.stdout).toContain("rewa-mcp [--approve]");
});
