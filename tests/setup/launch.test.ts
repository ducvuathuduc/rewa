import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test } from "vitest";
import { mcpLaunch, toolchainDirs, withLocalPaths } from "../../src/setup/launch.js";
import { removeTemp } from "../../src/temp.js";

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
