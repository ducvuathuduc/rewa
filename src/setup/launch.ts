import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export type Launch = { command: string; args: string[] };

/** Node.js major version REWA needs. */
export const NODE_MAJOR = 22;

/** Exit code when Node.js is older than the version REWA needs. */
export const NODE_TOO_OLD_EXIT = 3;

/** One line for a Node.js older than 22, or undefined when `version` is new enough. */
export function nodeVersionProblem(version: string): string | undefined {
  const major = Number(/^v?(\d+)/.exec(version)?.[1]);
  if (Number.isInteger(major) && major >= NODE_MAJOR) return undefined;
  return `REWA needs Node.js ${NODE_MAJOR} or later; this is Node.js ${version}. Install it from https://nodejs.org/en/download`;
}

type CacheManager = "npm" | "pnpm" | "yarn" | "bun";

function pathParts(path: string): string[] {
  return path.split(/[\\/]+/).filter((part) => part.length > 0);
}

function isNpmNpx(installed: string): boolean {
  const modules = dirname(installed);
  const cacheEntry = dirname(modules);
  return basename(modules) === "node_modules" && basename(dirname(cacheEntry)) === "_npx";
}

/** `.../dlx/<hash>/<id>/node_modules/<package>` or its resolved `.pnpm` form. */
function isPnpmDlx(installed: string): boolean {
  const parts = pathParts(installed);
  const at = parts.findIndex((part) => part.toLowerCase() === "dlx");
  return at !== -1 && parts[at + 1] !== undefined && parts[at + 2] !== undefined && parts[at + 3]?.toLowerCase() === "node_modules";
}

/** Yarn runs a dlx package from `xfs-.../dlx-.../` or from inside a cache zip. */
function isYarnDlx(installed: string): boolean {
  const parts = pathParts(installed);
  return parts.some((part) => /^xfs-/i.test(part))
    || parts.some((part) => /^dlx-\d+$/i.test(part))
    || (parts.some((part) => /\.zip$/i.test(part)) && parts.some((part) => part.toLowerCase() === "node_modules"));
}

/** Bun runs bunx from a `bunx-*` folder or from its global cache. */
function isBunx(installed: string, env: NodeJS.ProcessEnv): boolean {
  const parts = pathParts(installed);
  if (parts.some((part) => /^bunx-/i.test(part))) return true;
  const cache = env.BUN_INSTALL_CACHE_DIR;
  if (cache !== undefined && cache.trim() !== "") {
    const root = resolve(cache);
    if (installed === root || installed.startsWith(root + sep)) return true;
  }
  for (let i = 0; i + 2 < parts.length; i++) {
    if (parts[i] === ".bun" && parts[i + 1] === "install" && parts[i + 2] === "cache") return true;
  }
  return false;
}

function cacheManager(installed: string, env: NodeJS.ProcessEnv): CacheManager | undefined {
  if (isNpmNpx(installed)) return "npm";
  if (isPnpmDlx(installed)) return "pnpm";
  if (isYarnDlx(installed)) return "yarn";
  if (isBunx(installed, env)) return "bun";
  return undefined;
}

/** The package name and version to name in a command, when the package folder can be read. */
function packageSpec(installed: string): string {
  try {
    const pkg = JSON.parse(readFileSync(join(installed, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
    if (typeof pkg.name === "string" && typeof pkg.version === "string") return pkg.name + "@" + pkg.version;
    if (typeof pkg.name === "string") return pkg.name;
  } catch {
    // A path inside a zip archive has no readable package.json.
  }
  return "rewa-agents";
}

/** Use the installed distribution directly, except when running from a cache whose path can be removed. */
export function mcpLaunch(
  env: NodeJS.ProcessEnv,
  packageDir = fileURLToPath(new URL("../../", import.meta.url)),
): Launch {
  const installed = resolve(packageDir);
  const manager = cacheManager(installed, env);
  if (manager === "npm") {
    const modules = dirname(installed);
    const cacheEntry = dirname(modules);
    const npm = env.npm_execpath;
    if (!npm || !isAbsolute(npm) || !/^(npm|npx)-cli\.js$/i.test(basename(npm)) || !existsSync(npm)) {
      throw new Error("npm cache install requires npm exec to configure a portable launch. Run setup through npx or a persistent install.");
    }
    const lock = JSON.parse(readFileSync(join(cacheEntry, "package-lock.json"), "utf8"));
    const name = basename(installed);
    const entry = lock.packages?.["node_modules/" + name];
    const locked: unknown = entry?.resolved;
    const version: unknown = entry?.version;
    let spec: string;
    if (typeof locked === "string" && locked.startsWith("file:") && locked.endsWith(".tgz")) {
      spec = resolve(cacheEntry, locked.slice("file:".length));
    } else if ((name === "rewa-agents" || name === "rewa-mcp") &&
        typeof version === "string" && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) &&
        locked === "https://registry.npmjs.org/" + name + "/-/" + name + "-" + version + ".tgz") {
      spec = name + "@" + version;
    } else if (typeof locked === "string" && /^https:\/\/github\.com\/ducvuathuduc\/(?:rewa|twinport)\/releases\/download\/[^/?#]+\/[^/?#]+\.tgz$/i.test(locked)) {
      spec = locked;
    } else {
      throw new Error("cannot identify the cached REWA tarball. Run setup from a persistent install.");
    }
    return { command: process.execPath, args: [join(dirname(npm), "npm-cli.js"), "exec", "--yes", "--ignore-scripts", "--package=" + spec, "--", "rewa-mcp"] };
  }
  const setup = "Run setup from a persistent install: npx -y " + packageSpec(installed) + " setup";
  if (manager === "yarn") {
    // Yarn deletes the dlx folder when the command ends, so a path into it cannot start the server later.
    throw new Error("REWA is running from a temporary yarn dlx folder that yarn removes when the command ends. " + setup);
  }
  const binary = join(installed, "dist", "mcp", "rewa-mcp.js");
  if (!existsSync(binary)) {
    const where = manager === "pnpm" ? "pnpm dlx cache" : manager === "bun" ? "bunx folder" : "install";
    throw new Error(`REWA cannot find its MCP server in the ${where}: ${binary} is missing. ${setup}`);
  }
  return { command: process.execPath, args: [binary] };
}

export function rewaLaunch(env: NodeJS.ProcessEnv): Launch {
  const launch = mcpLaunch(env);
  const args = launch.args.at(-1) === "rewa-mcp"
    ? [...launch.args.slice(0, -1), "rewa"]
    : [fileURLToPath(new URL("../rewa-cli.js", import.meta.url))];
  return { command: launch.command, args };
}

/** A directory that holds a copy a package manager made for one command. */
const CACHE_PATH = /[\\/](?:_npx[\\/][^\\/]+|dlx[\\/][^\\/]+[\\/][^\\/]+|xfs-[^\\/]+|dlx-\d+|bunx-[^\\/]+)[\\/]/i;

/** True when a program of this name is on the PATH of `ctx`. */
export function onPath(name: string, ctx: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform }): boolean {
  const path = Object.entries(ctx.env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const extensions = ctx.platform === "win32" ? (ctx.env.PATHEXT ?? ".exe;.cmd;.bat").split(";") : [""];
  return path.split(delimiter).filter(Boolean).some((directory) => {
    // npx, pnpm dlx, yarn dlx and bunx put their own copy on the PATH while they run. It is gone afterwards.
    if (CACHE_PATH.test(directory)) return false;
    const base = join(directory.replace(/^"|"$/g, ""), name);
    return extensions.some((extension) => existsSync(base + extension));
  });
}

/** Installs the `rewa` command for the user, with the npm that started this process or the one on the PATH. */
export function installCommand(spec: string, ctx: { env: NodeJS.ProcessEnv; home: string; platform: NodeJS.Platform }): boolean {
  const started = ctx.env.npm_execpath;
  const own = started !== undefined && isAbsolute(started) && /^(npm|npx)-cli\.js$/i.test(basename(started)) ? join(dirname(started), "npm-cli.js") : undefined;
  const args = ["install", "--global", "--no-audit", "--no-fund", spec];
  const [command, argv] = own !== undefined && existsSync(own) ? [process.execPath, [own, ...args]] : ["npm", args];
  // npm is a .cmd file on Windows, which only a shell runs. Every argument is fixed or a name and a version.
  const r = spawnSync(command, argv, { cwd: ctx.home, env: ctx.env, stdio: ["ignore", "ignore", "inherit"], shell: command === "npm" && ctx.platform === "win32", windowsHide: true, timeout: 300_000 });
  return r.status === 0;
}

/** What the toolchain resolver reads. `exists` is injectable for tests. */
export interface ToolchainContext {
  home: string;
  env: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
}

/**
 * Directories that may hold Go or Cargo, in the order REWA tries them:
 * `GO_BIN` (a directory, or the go executable itself), `~/.local/go/bin`,
 * `/usr/local/go/bin`, `/opt/homebrew/bin` and `/usr/lib/go/bin` (macOS and
 * Linux), `%ProgramFiles%\Go\bin` (Windows), `~/go/bin` for installed Go tools,
 * then `~/.cargo/bin`. Only directories that exist are returned, each once.
 */
export function toolchainDirs(ctx: ToolchainContext): string[] {
  const platform = ctx.platform ?? process.platform;
  const exists = ctx.exists ?? existsSync;
  const candidates: string[] = [];
  const goBin = (ctx.env.GO_BIN ?? "").trim();
  if (goBin) candidates.push(/^go(?:\.exe)?$/i.test(basename(goBin)) ? dirname(goBin) : goBin);
  candidates.push(join(ctx.home, ".local", "go", "bin"));
  if (platform !== "win32") candidates.push("/usr/local/go/bin", "/opt/homebrew/bin", "/usr/lib/go/bin");
  const programFiles = Object.entries(ctx.env).find(([key]) => key.toLowerCase() === "programfiles")?.[1];
  if (platform === "win32" && programFiles) candidates.push(join(programFiles, "Go", "bin"));
  candidates.push(join(ctx.home, "go", "bin"), join(ctx.home, ".cargo", "bin"));
  const seen = new Set<string>();
  return candidates.filter((dir) => {
    const key = platform === "win32" ? dir.toLowerCase() : dir;
    if (seen.has(key) || !exists(dir)) return false;
    seen.add(key);
    return true;
  });
}

/** `env` with the toolchain directories put in front of PATH. */
export function withLocalPaths(ctx: ToolchainContext): NodeJS.ProcessEnv {
  const folders = toolchainDirs(ctx);
  if (!folders.length) return ctx.env;
  const inherited = Object.entries(ctx.env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const env = Object.fromEntries(Object.entries(ctx.env).filter(([key]) => key.toLowerCase() !== "path"));
  env.PATH = [...folders, inherited].join(delimiter);
  return env;
}
