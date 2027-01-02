import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { expect, test } from "vitest";
import { mcpLaunch, onPath, toolchainDirs, withLocalPaths } from "../../src/setup/launch.js";
import { removeTemp } from "../../src/temp.js";

function writePackage(dir: string, version = "0.3.0-beta.9"): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "rewa-agents", version }));
}

function writeBinary(dir: string): string {
  const binary = join(dir, "dist", "mcp", "rewa-mcp.js");
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, "");
  return binary;
}

test("npm cache setup records a release tarball instead of a temporary binary path", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-npx-"));
  try {
    const cache = join(root, "_npx", "abc");
    const installed = join(cache, "node_modules", "rewa-mcp");
    const cli = join(root, "npm-cli.js");
    const original = "https://github.com/ducvuathuduc/twinport/releases/download/v1.2.3/rewa-1.2.3.tgz";
    mkdirSync(installed, { recursive: true });
    writeFileSync(cli, "");
    const lock = join(cache, "package-lock.json");
    const write = (url: string) => writeFileSync(lock, JSON.stringify({
      packages: { "node_modules/rewa-mcp": { resolved: url } },
    }));
    write(original);
    const launch = mcpLaunch({ npm_execpath: cli }, installed);
    expect(launch).toEqual({
      command: process.execPath, args: [cli, "exec", "--yes", "--ignore-scripts", "--package=" + original, "--", "rewa-mcp"],
    });
    // The repository has a new name, and packages from before still name the old one.
    const renamed = original.replace("twinport", "rewa");
    write(renamed);
    expect(mcpLaunch({ npm_execpath: cli }, installed).args).toContain("--package=" + renamed);
    write("file:../a folder/rewa.tgz");
    expect(mcpLaunch({ npm_execpath: cli }, installed).args).toContain("--package=" + join(root, "_npx", "a folder", "rewa.tgz"));
    write("https://example.com/rewa.tgz?token=private");
    expect(() => mcpLaunch({ npm_execpath: cli }, installed)).toThrow("cannot identify");
  } finally {
    removeTemp(root);
  }
});

test("npx rewa-agents setup pins the public package and ignores unrelated cached packages", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-registry-"));
  try {
    const cache = join(root, "_npx", "abc");
    const installed = join(cache, "node_modules", "rewa-agents");
    const cli = join(root, "npm-cli.js");
    mkdirSync(installed, { recursive: true });
    writeFileSync(cli, "");
    const lock = join(cache, "package-lock.json");
    function write(url: string) {
      writeFileSync(lock, JSON.stringify({packages:{
        "node_modules/rewa-agents": {resolved:url, version:"0.2.0-beta.1"},
        "node_modules/rewa-mcp": {resolved:"https://registry.npmjs.org/rewa-mcp/-/rewa-mcp-0.1.0.tgz"},
      }}));
    }
    write("https://registry.npmjs.org/rewa-agents/-/rewa-agents-0.2.0-beta.1.tgz");
    expect(mcpLaunch({npm_execpath:cli},installed).args).toEqual([
      cli,"exec","--yes","--ignore-scripts","--package=rewa-agents@0.2.0-beta.1","--","rewa-mcp",
    ]);
    write("https://registry.npmjs.org/rewa-agents/-/rewa-agents-0.1.0.tgz");
    expect(() => mcpLaunch({npm_execpath:cli},installed)).toThrow();
    write("https://example.com/rewa-agents/-/rewa-agents-0.2.0-beta.1.tgz");
    expect(() => mcpLaunch({npm_execpath:cli},installed)).toThrow();
  } finally {
    removeTemp(root);
  }
});

test("pnpm dlx cache records the installed binary directly when it exists", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-pnpm-dlx-"));
  try {
    // The resolved real path inside pnpm's virtual store.
    const installed = join(root, "pnpm-cache", "dlx", "a".repeat(64), "1a2b3c-1234", "node_modules", ".pnpm", "rewa-agents@0.3.0-beta.9", "node_modules", "rewa-agents");
    const binary = writeBinary(installed);
    expect(mcpLaunch({}, installed)).toEqual({ command: process.execPath, args: [binary] });
    // The link pnpm puts in the dlx folder's node_modules.
    const linked = join(root, "pnpm-cache", "dlx", "a".repeat(64), "1a2b3c-1234", "node_modules", "rewa-agents");
    const linkedBinary = writeBinary(linked);
    expect(mcpLaunch({}, linked)).toEqual({ command: process.execPath, args: [linkedBinary] });
  } finally {
    removeTemp(root);
  }
});

test("pnpm dlx cache without the binary names the command to run", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-pnpm-dlx-"));
  try {
    const installed = join(root, "pnpm-cache", "dlx", "a".repeat(64), "1a2b3c-1234", "node_modules", "rewa-agents");
    writePackage(installed);
    expect(() => mcpLaunch({}, installed)).toThrow("Run setup from a persistent install: npx -y rewa-agents@0.3.0-beta.9 setup");
  } finally {
    removeTemp(root);
  }
});

test("yarn dlx folders ask for setup from a persistent install", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-yarn-dlx-"));
  try {
    // Yarn deletes the temporary folder when the command ends, even when the binary is there now.
    const installed = join(root, "xfs-abc123", "dlx-4321", "node_modules", "rewa-agents");
    writePackage(installed);
    writeBinary(installed);
    expect(() => mcpLaunch({}, installed)).toThrow("Run setup from a persistent install: npx -y rewa-agents@0.3.0-beta.9 setup");
    // Plug'n'Play loads the package from inside a cache zip, where no binary path exists.
    const zipped = join(root, ".yarn", "berry", "cache", "rewa-agents-npm-0.3.0-beta.9-abc.zip", "node_modules", "rewa-agents");
    expect(() => mcpLaunch({}, zipped)).toThrow("Run setup from a persistent install: npx -y rewa-agents setup");
  } finally {
    removeTemp(root);
  }
});

test("bunx folders record the installed binary directly when it exists", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-bunx-"));
  try {
    const installed = join(root, "bunx-236140311-rewa-agents@0.3.0-beta.9", "node_modules", "rewa-agents");
    const binary = writeBinary(installed);
    expect(mcpLaunch({}, installed)).toEqual({ command: process.execPath, args: [binary] });
    // Bun's global cache holds <package>@<version> folders.
    const cached = join(root, ".bun", "install", "cache", "rewa-agents@0.3.0-beta.9@@@1");
    const cachedBinary = writeBinary(cached);
    expect(mcpLaunch({}, cached)).toEqual({ command: process.execPath, args: [cachedBinary] });
  } finally {
    removeTemp(root);
  }
});

test("bunx folder without the binary names the command to run", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-bunx-"));
  try {
    const installed = join(root, "bunx-236140311-rewa-agents@0.3.0-beta.9", "node_modules", "rewa-agents");
    writePackage(installed);
    expect(() => mcpLaunch({}, installed)).toThrow("Run setup from a persistent install: npx -y rewa-agents@0.3.0-beta.9 setup");
  } finally {
    removeTemp(root);
  }
});

test("a persistent install records the binary when it exists and names the command when it does not", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-install-"));
  try {
    const installed = join(root, "node_modules", "rewa-agents");
    writePackage(installed);
    expect(() => mcpLaunch({}, installed)).toThrow("Run setup from a persistent install: npx -y rewa-agents@0.3.0-beta.9 setup");
    const binary = writeBinary(installed);
    expect(mcpLaunch({}, installed)).toEqual({ command: process.execPath, args: [binary] });
  } finally {
    removeTemp(root);
  }
});

test("onPath ignores copies that package managers keep in their caches", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-onpath-"));
  try {
    const executable = "rewa" + (process.platform === "win32" ? ".cmd" : "");
    const dirs = [
      join(root, "_npx", "abc", "node_modules", ".bin"),
      join(root, "pnpm-cache", "dlx", "hash", "id", "node_modules", ".bin"),
      join(root, "xfs-abc", "dlx-1234", "node_modules", ".bin"),
      join(root, "bunx-123-rewa-agents@latest", "node_modules", ".bin"),
      join(root, "installed", "bin"),
    ];
    for (const dir of dirs) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, executable), "");
    }
    const path = dirs.slice(0, 4).join(delimiter);
    expect(onPath("rewa", { env: { PATH: path }, platform: process.platform })).toBe(false);
    expect(onPath("rewa", { env: { PATH: join(root, "installed", "bin") }, platform: process.platform })).toBe(true);
  } finally {
    removeTemp(root);
  }
});

test("toolchain directories follow the documented order and keep only existing ones", () => {
  const root = mkdtempSync(join(tmpdir(), "rewa-toolchains-"));
  try {
    const home = join(root, "home");
    const programFiles = join(root, "Program Files");
    const goBin = join(root, "custom-go", "bin");
    for (const dir of [join(home, ".local", "go", "bin"), join(home, "go", "bin"), join(home, ".cargo", "bin"), join(programFiles, "Go", "bin"), goBin]) {
      mkdirSync(dir, { recursive: true });
    }
    expect(toolchainDirs({ home, env: { GO_BIN: goBin, ProgramFiles: programFiles }, platform: "win32" })).toEqual([
      goBin, join(home, ".local", "go", "bin"), join(programFiles, "Go", "bin"), join(home, "go", "bin"), join(home, ".cargo", "bin"),
    ]);
    // GO_BIN may name the go executable; its directory is used.
    expect(toolchainDirs({ home, env: { GO_BIN: join(goBin, "go.exe") }, platform: "win32" })[0]).toBe(goBin);
    // macOS and Linux add the system install directories that exist, never Program Files.
    const present = new Set(["/usr/local/go/bin", "/opt/homebrew/bin", join(home, ".cargo", "bin")]);
    expect(toolchainDirs({ home, env: { ProgramFiles: programFiles }, platform: "darwin", exists: (dir) => present.has(dir) })).toEqual([
      "/usr/local/go/bin", "/opt/homebrew/bin", join(home, ".cargo", "bin"),
    ]);
    expect(toolchainDirs({ home: join(root, "empty"), env: {}, platform: "linux", exists: () => false })).toEqual([]);
    const env = withLocalPaths({ home, env: { Path: "inherited" }, platform: "win32" });
    expect(env.PATH!.split(delimiter)).toEqual([join(home, ".local", "go", "bin"), join(home, "go", "bin"), join(home, ".cargo", "bin"), "inherited"]);
    expect(Object.keys(env).filter((key) => key.toLowerCase() === "path")).toEqual(["PATH"]);
  } finally {
    removeTemp(root);
  }
});
