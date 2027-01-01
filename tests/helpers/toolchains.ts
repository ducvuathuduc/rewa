// Locates the Python 3 and Go toolchains the harness tests need (task 4.5;
// Requirement 11.7). A missing toolchain is an error that names it: the tests
// that need it fail with that message and are never skipped.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach } from "vitest";
import { linkingToolchain } from "../../src/adapters/lang/rust.js";
import { toolchainDirs, withLocalPaths } from "../../src/setup/launch.js";

/**
 * The environment the product gives its child processes: PATH with the
 * toolchain directories `rewa doctor` and the hooks use put in front. Tests
 * that spawn `go` or `cargo` pass it so they find Go exactly like the product.
 */
export function toolchainEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return withLocalPaths({ home: homedir(), env });
}

/**
 * True when a working `go` is found on PATH or in a product toolchain
 * directory. With REWA_REQUIRE_TOOLCHAINS=1 (CI) a missing Go throws
 * MissingToolchainError instead, so a test that would skip fails.
 */
export function goAvailable(): boolean {
  try {
    findGo();
    return true;
  } catch (e) {
    if (toolchainsRequired()) throw e;
    return false;
  }
}

/** REWA_REQUIRE_TOOLCHAINS=1: Go and Python must be present; the CI test job sets it. */
export function toolchainsRequired(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.REWA_REQUIRE_TOOLCHAINS === "1";
}

/**
 * True when `go version` runs from PATH, as the CLI under test finds it.
 * With REWA_REQUIRE_TOOLCHAINS=1 a missing Go throws, so CI never skips the Go tests silently.
 */
export function goOnPath(): boolean {
  if (spawnSync("go", ["version"], { windowsHide: true, timeout: 30_000 }).status === 0) return true;
  if (toolchainsRequired()) throw new MissingToolchainError("go on PATH (REWA_REQUIRE_TOOLCHAINS=1)", ["go"]);
  return false;
}

/** True when a Python 3 interpreter is found; throws under REWA_REQUIRE_TOOLCHAINS=1 when it is missing. */
export function pythonAvailable(): boolean {
  try {
    findPython();
    return true;
  } catch (e) {
    if (toolchainsRequired()) throw e;
    return false;
  }
}

/** Thrown when a toolchain a test needs cannot be found. */
export class MissingToolchainError extends Error {
  constructor(
    readonly toolchain: string,
    tried: readonly string[],
  ) {
    super(`missing toolchain: ${toolchain} (tried ${tried.join(", ")})`);
    this.name = "MissingToolchainError";
  }
}

let python: string | MissingToolchainError | undefined;
let go: string | MissingToolchainError | undefined;

/**
 * Absolute path of a Python 3 interpreter (`sys.executable`). Tries
 * `PYTHON` from the environment, then `python`, `py -3` and `python3`.
 */
export function findPython(): string {
  if (python === undefined) {
    const candidates: [string, string[]][] = [];
    const configured = (process.env.PYTHON ?? "").trim();
    if (configured !== "") candidates.push([configured, []]);
    candidates.push(["python", []], ["py", ["-3"]], ["python3", []]);
    const tried: string[] = [];
    for (const [cmd, pre] of candidates) {
      tried.push([cmd, ...pre].join(" "));
      const res = spawnSync(cmd, [...pre, "-c", "import sys; print(sys.version_info[0], sys.executable)"], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 30_000,
      });
      const m = /^3 (.+)$/.exec(res.stdout?.trim() ?? "");
      if (res.status === 0 && m) {
        python = m[1]!;
        break;
      }
    }
    if (python === undefined) python = new MissingToolchainError("python (Python 3)", tried);
  }
  if (python instanceof Error) throw python;
  return python;
}

/**
 * Path of a working Go toolchain, found like the product finds it
 * (src/setup/launch.ts toolchainDirs): `GO_BIN`, `~/.local/go/bin`, the
 * system install directories, `%ProgramFiles%\Go\bin`, then `go` on PATH.
 */
export function findGo(): string {
  if (go === undefined) {
    const exe = process.platform === "win32" ? "go.exe" : "go";
    const candidates: string[] = [];
    const configured = (process.env.GO_BIN ?? "").trim();
    if (configured !== "" && !existsSync(join(configured, exe))) candidates.push(configured);
    for (const dir of toolchainDirs({ home: homedir(), env: process.env })) {
      if (existsSync(join(dir, exe))) candidates.push(join(dir, exe));
    }
    candidates.push("go");
    for (const cmd of candidates) {
      const res = spawnSync(cmd, ["version"], { encoding: "utf8", windowsHide: true, timeout: 30_000 });
      if (res.status === 0 && /^go version /.test(res.stdout ?? "")) {
        go = cmd;
        break;
      }
    }
    if (go === undefined) go = new MissingToolchainError("go (set GO_BIN)", candidates);
  }
  if (go instanceof Error) throw go;
  return go;
}

let rustLink: boolean | undefined;

/**
 * True when rustc can compile and link `fn main(){}` here, with the default
 * toolchain or with another installed one that the product falls back to.
 * rustc without a native linker (MSVC link.exe) still answers `--version`; on
 * such machines the Rust build tests are replaced by the test that the gate
 * reports a missing toolchain (src/adapters/lang/rust.ts rustLinkProbe).
 */
export function rustLinks(): boolean {
  if (rustLink === undefined) {
    const dir = mkdtempSync(join(tmpdir(), "rewa-rust-links-"));
    try {
      writeFileSync(join(dir, "probe.rs"), "fn main() {}\n");
      const exe = join(dir, process.platform === "win32" ? "probe.exe" : "probe");
      const res = spawnSync("rustc", ["--edition=2021", "probe.rs", "-o", exe], {
        cwd: dir, encoding: "utf8", windowsHide: true, timeout: 90_000,
      });
      rustLink = res.status === 0 && existsSync(exe);
      // The product falls back to another installed toolchain when the default one cannot link.
      if (!rustLink) rustLink = linkingToolchain(process.env) !== undefined;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return rustLink;
}

/**
 * Runs `setup` once for the enclosing `describe` (finding the toolchain,
 * building a binary). If it throws, every test of the block fails with that
 * error, naming the missing toolchain; vitest would otherwise mark the tests
 * of a block whose `beforeAll` failed as skipped (Requirement 11.7).
 */
export function requireToolchain(setup: () => void, timeoutMs?: number): void {
  let failure: unknown;
  beforeAll(() => {
    try {
      setup();
    } catch (e) {
      failure = e;
    }
  }, timeoutMs);
  beforeEach(() => {
    if (failure !== undefined) throw failure;
  });
}
