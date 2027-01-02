/**
 * Toolchain paths of a benchmark run.
 *
 * A port is built and checked with many compilers, not only Go. The harness
 * reads every toolchain variable it knows from the environment and from `.env`
 * (repository root, then the folder that holds `.git`), passes it to both arms
 * and puts the toolchain's own folder first on PATH. The set is fixed: other
 * variables in `.env` are never loaded, so provider keys stay out of the arm
 * environment.
 */
import { existsSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { TOOLCHAIN_ENV_NAMES } from "./codex-driver.js";
import { readEnvFileValue } from "./held-out-vault.js";

/** Directory names that hold the executables of a toolchain home. */
const BIN_SUBDIRS: Readonly<Record<string, readonly string[]>> = {
  GOROOT: ["bin"],
  JAVA_HOME: ["bin"],
  KOTLIN_HOME: ["bin"],
  DART_SDK: ["bin"],
  CARGO_HOME: ["bin"],
  GEM_HOME: ["bin"],
  PUB_CACHE: ["bin"],
  VIRTUAL_ENV: ["bin", "Scripts"],
  DOTNET_ROOT: [""],
};

/** Variables whose value is an executable file or a folder that holds one. */
const EXECUTABLE_VARS: readonly string[] = ["GO_BIN", "REWA_PYTHON", "TWINPORT_PYTHON", "CC", "CXX"];

/** Variables whose value is a folder of installed tools. */
const TOOL_DIR_VARS: readonly string[] = ["GOBIN"];

export type DirExists = (path: string) => boolean;

const defaultDirExists: DirExists = (path) => {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** Environment with `dir` first on PATH (whatever the case of the PATH name). */
export function withPathFirst(env: NodeJS.ProcessEnv, dir: string): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  const name = Object.keys(out).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  out[name] = `${dir}${delimiter}${out[name] ?? ""}`;
  return out;
}

/** Directories that hold the toolchains named by the environment variables. */
export function toolchainPathDirs(env: NodeJS.ProcessEnv, dirExists: DirExists = defaultDirExists): string[] {
  const dirs: string[] = [];
  const seen = new Set<string>();
  const add = (path: string): void => {
    if (path === "" || !dirExists(path)) return;
    const key = process.platform === "win32" ? path.toLowerCase() : path;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(path);
  };
  const value = (name: string): string => (env[name] ?? "").trim();
  for (const name of EXECUTABLE_VARS) {
    const v = value(name);
    if (v === "" || !isAbsolute(v)) continue;
    if (dirExists(v)) add(v);
    else add(dirname(v));
  }
  for (const name of TOOL_DIR_VARS) {
    const v = value(name);
    if (v !== "" && isAbsolute(v)) add(v);
  }
  for (const [name, subs] of Object.entries(BIN_SUBDIRS)) {
    const v = value(name);
    if (v === "" || !isAbsolute(v)) continue;
    for (const sub of subs) add(sub === "" ? v : join(v, sub));
  }
  return dirs;
}

export interface ToolchainEnvOptions {
  /** Repository root holding `.env`. */
  root?: string;
  /** Absolute path of the git common directory; its parent may hold `.env`. */
  commonDir?: string;
  /** Environment to read first (default process.env). */
  base?: NodeJS.ProcessEnv;
  /** Also set the loaded variables on process.env (default true). */
  applyToProcess?: boolean;
  /** Test hook: which folders exist. */
  dirExists?: DirExists;
}

/**
 * The environment of a benchmark run: every known toolchain variable from
 * `base`, then `<root>/.env`, then `<git common dir>/../.env`, with the
 * toolchain folders first on PATH.
 */
export function benchToolchainEnv(o: ToolchainEnvOptions = {}): NodeJS.ProcessEnv {
  const base = o.base ?? process.env;
  const env: NodeJS.ProcessEnv = { ...base };
  const dotenvFiles: string[] = [];
  if (o.root !== undefined) dotenvFiles.push(join(o.root, ".env"));
  if (o.commonDir !== undefined) dotenvFiles.push(join(dirname(o.commonDir), ".env"));
  for (const name of TOOLCHAIN_ENV_NAMES) {
    let value = (env[name] ?? "").trim();
    if (value === "") {
      for (const file of dotenvFiles) {
        const found = readEnvFileValue(file, name)?.trim();
        if (found !== undefined && found !== "") {
          value = found;
          break;
        }
      }
    }
    if (value === "") continue;
    env[name] = value;
    if (o.applyToProcess !== false && (process.env[name] ?? "").trim() === "") process.env[name] = value;
  }
  let out = env;
  for (const dir of toolchainPathDirs(env, o.dirExists).reverse()) out = withPathFirst(out, dir);
  return out;
}
