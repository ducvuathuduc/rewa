import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { benchToolchainEnv, toolchainPathDirs, withPathFirst } from "../../src/bench/toolchain-env.js";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function makeDirs(root: string, rels: readonly string[]): void {
  for (const rel of rels) mkdirSync(join(root, ...rel.split("/")), { recursive: true });
}

describe("toolchainPathDirs", () => {
  it("collects every toolchain folder from the environment, in order and once", () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-toolchain-env-"));
    makeDirs(dir, ["gobin", "jdk/bin", "cargo/bin", "venv/bin", "dotnet", "godir", "cc/bin", "rustup"]);
    const go = join(dir, "gobin", "go");
    writeFileSync(go, "");
    const clang = join(dir, "cc", "bin", "clang");
    writeFileSync(clang, "");
    const env: NodeJS.ProcessEnv = {
      GO_BIN: go,
      JAVA_HOME: join(dir, "jdk"),
      CARGO_HOME: join(dir, "cargo"),
      VIRTUAL_ENV: join(dir, "venv"),
      DOTNET_ROOT: join(dir, "dotnet"),
      GOBIN: join(dir, "godir"),
      CC: clang,
      RUSTUP_HOME: join(dir, "rustup"),
      REWA_PYTHON: "python3",
    };
    expect(toolchainPathDirs(env)).toEqual([
      join(dir, "gobin"),
      join(dir, "cc", "bin"),
      join(dir, "godir"),
      join(dir, "jdk", "bin"),
      join(dir, "cargo", "bin"),
      join(dir, "venv", "bin"),
      join(dir, "dotnet"),
    ]);
  });

  it("accepts GO_BIN as a directory", () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-toolchain-godir-"));
    const godir = join(dir, "go", "bin");
    mkdirSync(godir, { recursive: true });
    expect(toolchainPathDirs({ GO_BIN: godir })).toEqual([godir]);
  });
});

describe("benchToolchainEnv", () => {
  it("loads every toolchain variable from the environment and .env, and ignores other variables", () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-toolchain-bench-"));
    makeDirs(dir, ["root/go/bin", "root/jdk/bin", "root/rustup"]);
    const go = join(dir, "root", "go", "bin", "go");
    writeFileSync(go, "");
    writeFileSync(join(dir, "root", ".env"), [
      `GO_BIN=${go}`,
      `JAVA_HOME=${join(dir, "root", "jdk")}`,
      "SOME_SECRET=not-a-toolchain",
      "",
    ].join("\r\n"));
    const before = process.env.GO_BIN;
    const env = benchToolchainEnv({
      root: join(dir, "root"),
      base: { PATH: "/base", RUSTUP_HOME: join(dir, "root", "rustup") },
      applyToProcess: false,
    });
    expect(env.GO_BIN).toBe(go);
    expect(env.JAVA_HOME).toBe(join(dir, "root", "jdk"));
    expect(env.RUSTUP_HOME).toBe(join(dir, "root", "rustup"));
    expect(env.SOME_SECRET).toBeUndefined();
    const path = (env.PATH ?? "").split(delimiter);
    expect(path.slice(0, 3)).toEqual([join(dir, "root", "go", "bin"), join(dir, "root", "jdk", "bin"), "/base"]);
    expect(process.env.GO_BIN).toBe(before);
  });

  it("prefers the base environment over .env and falls back to the git common dir .env", () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-toolchain-precedence-"));
    makeDirs(dir, ["root", "root/go", "repo/.git", "base-jdk/bin", "common-jdk/bin", "root-jdk/bin"]);
    writeFileSync(join(dir, "root", ".env"), `JAVA_HOME=${join(dir, "root-jdk")}\n`);
    writeFileSync(join(dir, "repo", ".env"), `JAVA_HOME=${join(dir, "common-jdk")}\nGO_BIN=${join(dir, "root", "go")}\n`);
    const env = benchToolchainEnv({
      root: join(dir, "root"),
      commonDir: join(dir, "repo", ".git"),
      base: { PATH: "/base", JAVA_HOME: join(dir, "base-jdk") },
      applyToProcess: false,
    });
    expect(env.JAVA_HOME).toBe(join(dir, "base-jdk"));
    expect(env.GO_BIN).toBe(join(dir, "root", "go"));
    expect((env.PATH ?? "").split(delimiter).slice(0, 2)).toEqual([join(dir, "root", "go"), join(dir, "base-jdk", "bin")]);
  });

  it("puts a directory first on PATH whatever the case of the PATH name", () => {
    const out = withPathFirst({ Path: "C:\\base" }, "C:\\shim");
    expect(out.Path).toBe(`C:\\shim${delimiter}C:\\base`);
  });
});
