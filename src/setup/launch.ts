import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type Launch = { command: string; args: string[] };

/** Use the installed distribution directly, except when running from an evictable npm exec cache. */
export function mcpLaunch(
  env: NodeJS.ProcessEnv,
  packageDir = fileURLToPath(new URL("../../", import.meta.url)),
): Launch {
  const installed = resolve(packageDir);
  const modules = dirname(installed);
  const cacheEntry = dirname(modules);
  const npm = env.npm_execpath;
  if (basename(dirname(cacheEntry)) !== "_npx" || basename(modules) !== "node_modules") {
    return { command: process.execPath, args: [join(installed, "dist", "mcp", "rewa-mcp.js")] };
  }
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

export function rewaLaunch(env: NodeJS.ProcessEnv): Launch {
  const launch = mcpLaunch(env);
  const args = launch.args.at(-1) === "rewa-mcp"
    ? [...launch.args.slice(0, -1), "rewa"]
    : [fileURLToPath(new URL("../rewa-cli.js", import.meta.url))];
  return { command: launch.command, args };
}

/** True when a program of this name is on the PATH of `ctx`. */
export function onPath(name: string, ctx: { env: NodeJS.ProcessEnv; platform: NodeJS.Platform }): boolean {
  const path = Object.entries(ctx.env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
  const extensions = ctx.platform === "win32" ? (ctx.env.PATHEXT ?? ".exe;.cmd;.bat").split(";") : [""];
  return path.split(delimiter).filter(Boolean).some((directory) => {
    // npx puts its own copy of the package on the PATH while it runs. It is gone afterwards.
    if (/[\\/]_npx[\\/]/.test(directory)) return false;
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
