// `rewa doctor`: which toolchains are here, where, whether they can do their
// job, and one command per problem. Without a task it checks every toolchain
// the registered language pairs need, so a new language appears by itself.
// `doctorReport` has no side effect beyond running version and link probes, so
// the CLI and an MCP tool can share it.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createDefaultRegistry } from "../adapters/index.js";
import { linkingToolchain, rustLinkProbe } from "../adapters/lang/rust.js";
import { languageName } from "../toolkit-cli/languages.js";
import type { Style } from "../ui.js";
import { readSetupState, type ManagedFile, type StateProblem } from "./installer.js";
import { withLocalPaths } from "./launch.js";
import { readTrustState, trustedProjectStates, type TrustedProject } from "./trust.js";

export const DOCTOR_TASKS = ["review-go", "review-rust", "review-python", "project", "hooks"] as const;
export type DoctorTask = (typeof DOCTOR_TASKS)[number];

export interface DoctorCheck {
  name: string;
  /** Found and usable. */
  ok: boolean;
  version?: string;
  path?: string;
  /** Found, but it cannot do its job, for example a rustc that cannot link. */
  problem?: string;
  /** The command, or the step, that solves it. */
  fix?: string;
  /** Languages that need the tool. */
  languages?: string[];
}

export interface SetupState {
  /** The folder that holds the records: ~/.rewa/setup-v1 */
  dir: string;
  files: ManagedFile[];
  problems: StateProblem[];
}

export interface TrustedHooksState {
  /** The trust file: ~/.rewa/trusted-hooks.json */
  path: string;
  projects: TrustedProject[];
  problems: StateProblem[];
}

export interface ConfigCheck {
  path: string;
  ok: boolean;
  schema?: string;
  problem?: string;
}

export interface DoctorState {
  setup: SetupState;
  trustedHooks: TrustedHooksState;
  configs: ConfigCheck[];
}

export interface DoctorReport {
  /** With a task: everything it needs is here. Without: at least one language pair can run and nothing found is broken. */
  ok: boolean;
  /** The task the report covers; absent for the check of every language. */
  task?: DoctorTask;
  checks: DoctorCheck[];
  /** Languages whose toolchains are all here; absent with a task. */
  ready?: string[];
  setup?: SetupState;
  trustedHooks?: TrustedHooksState;
  configs?: ConfigCheck[];
}

export interface DoctorOptions {
  task?: DoctorTask;
  home: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** The folder whose run configurations are checked. Default: the current folder. */
  cwd?: string;
  /** Also check setup state, trusted hooks and run configurations. */
  state?: boolean;
  /** Replaces the version probe in tests: returns the first output line, or undefined when the tool is missing. */
  probe?: (command: string, args: string[], env: NodeJS.ProcessEnv) => string | undefined;
  /** Replaces the rustc link probe in tests: undefined when rustc links, else the reason. */
  linkProbe?: () => Promise<string | undefined>;
  /** Replaces the search for another Rust toolchain that links. */
  linkingToolchain?: () => string | undefined;
}

type Tool = "node" | "go" | "rustc" | "rustc-link" | "python" | "npx";

/** Exit code of `doctor` when something needed is missing. */
export const DOCTOR_MISSING = 3;

const TOOLS: Record<DoctorTask, readonly Tool[]> = {
  "review-go": ["node", "go"],
  "review-rust": ["node", "rustc", "rustc-link"],
  "review-python": ["node", "python"],
  project: ["node", "go"],
  hooks: ["node", "npx", "go"],
};

/** Install commands by tool for Windows, macOS and Linux. A tool that is not here has the registry's hint. */
const INSTALL: Record<string, readonly [win32: string, darwin: string, linux: string]> = {
  node: ["winget install OpenJS.NodeJS.LTS", "brew install node", "Install Node.js 22+ from https://nodejs.org/en/download"],
  npx: ["winget install OpenJS.NodeJS.LTS", "brew install node", "Install Node.js 22+ from https://nodejs.org/en/download"],
  go: ["winget install GoLang.Go", "brew install go", "Install Go from https://go.dev/doc/install"],
  rustc: ["winget install Rustlang.Rustup", "brew install rustup && rustup default stable", "Install Rust from https://rust-lang.org/tools/install/"],
  python: ["winget install Python.Python.3.12", "brew install python", "Install Python 3 from https://www.python.org/downloads/"],
  javac: ["winget install EclipseAdoptium.Temurin.21.JDK", "brew install openjdk@21", "Install a JDK 21+ from https://adoptium.net/"],
  dotnet: ["winget install Microsoft.DotNet.SDK.8", "brew install --cask dotnet-sdk", "Install the .NET SDK 8+ from https://dotnet.microsoft.com/download"],
};

function install(tool: string, platform: NodeJS.Platform, hint = ""): string {
  const os = platform === "win32" ? 0 : platform === "darwin" ? 1 : 2;
  if (tool === "rustc-link") {
    return os === 0 ? "install the MSVC C++ build tools or select a GNU toolchain" : "install a C linker (cc), for example build-essential or the Xcode command line tools";
  }
  return INSTALL[tool]?.[os] ?? hint.split(". ")[0]!;
}

function defaultProbe(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
  // npx is a .cmd shim on Windows; it needs the shell. The arguments are fixed strings.
  const shell = process.platform === "win32" && command === "npx";
  return new Promise((resolve) => {
    execFile(command, args, { env, encoding: "utf8", timeout: 10000, windowsHide: true, shell }, (error, stdout, stderr) =>
      resolve(error ? undefined : (stdout || stderr).trim().split(/\r?\n/)[0] || undefined));
  });
}

/** The Python 3 version on PATH, or undefined. */
export async function probePython(
  env: NodeJS.ProcessEnv,
  probe: (command: string, args: string[], env: NodeJS.ProcessEnv) => string | undefined | Promise<string | undefined> = defaultProbe,
): Promise<string | undefined> {
  const tries: [string, string[]][] = [["python3", ["--version"]], ["python", ["--version"]], ["py", ["-3", "--version"]]];
  for (const [command, args] of tries) {
    const version = await probe(command, args, env);
    if (version !== undefined && /^Python 3\./.test(version)) return version;
  }
  return undefined;
}

/** The file that `command` starts, looked up on PATH like the system does. */
function locate(command: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | undefined {
  if (isAbsolute(command)) return command;
  const path = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
  const files = platform === "win32" ? [`${command}.exe`, `${command}.cmd`, `${command}.bat`] : [command];
  return path.split(platform === "win32" ? ";" : ":").flatMap((dir) => files.map((f) => join(dir, f))).find((f) => existsSync(f));
}

/** How to set a variable in the shell that most likely reads this. */
function setVariable(name: string, value: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  return platform === "win32" && env.MSYSTEM === undefined ? `$env:${name} = "${value}"` : `export ${name}="${value}"`;
}

interface Need {
  name: string;
  command: string;
  args: string[];
  hint: string;
  probe?: () => Promise<string | undefined>;
  languages: Set<string>;
}

/** Every toolchain of the registered pairs, with the languages that need it. */
function needs(): { needs: Map<string, Need>; pairs: { source: string; target: string; tools: string[] }[] } {
  const registry = createDefaultRegistry();
  const all = new Map<string, Need>();
  const pairs = registry.names().map((name) => {
    const p = registry.get(name);
    for (const t of p.toolchains) {
      const need = all.get(t.name) ?? { name: t.name, command: t.versionQuery.command, args: [...t.versionQuery.args], hint: t.installHint, ...(t.probe === undefined ? {} : { probe: t.probe }), languages: new Set<string>() };
      need.languages.add(languageName(t.adapter === "source" ? p.sourceLang : p.targetLang));
      all.set(t.name, need);
    }
    return { source: p.sourceLang, target: p.targetLang, tools: p.toolchains.map((t) => t.name) };
  });
  return { needs: all, pairs };
}

const oldNode = (platform: NodeJS.Platform): string | undefined =>
  Number(process.versions.node.split(".")[0]) >= 22 ? undefined : "Node.js " + process.version + " is too old; " + install("node", platform);

/** `rewa.app.json`, `rewa.http.json`, `rewa.web.json` and suffixed variants such as `rewa.app.admin.json`. */
const RUN_CONFIG = /^rewa\.(app|http|web)(?:\.[\w-]+)?\.json$/;

function checkConfigs(cwd: string): ConfigCheck[] {
  let names: string[];
  try { names = readdirSync(cwd).filter((name) => RUN_CONFIG.test(name)).sort(); }
  catch { return []; }
  return names.map((name): ConfigCheck => {
    const path = join(cwd, name);
    try {
      const value: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (value === null || typeof value !== "object" || Array.isArray(value)) return { path, ok: false, problem: "not a JSON object" };
      const schema = (value as Record<string, unknown>).schema;
      if (typeof schema !== "string") return { path, ok: false, problem: "no schema string" };
      return { path, ok: true, schema };
    } catch {
      return { path, ok: false, problem: "not valid JSON" };
    }
  });
}

/** Reads setup state, trusted hooks and run configurations without changing anything. */
export function readDoctorState(home: string, cwd: string): DoctorState {
  const setup = readSetupState(home);
  const trust = readTrustState(home);
  const trustedHooks: TrustedHooksState = {
    path: trust.path,
    projects: trust.state === "ok" ? trustedProjectStates(trust.trust) : [],
    problems: trust.state === "invalid" ? [{ path: trust.path, problem: trust.problem }] : [],
  };
  return { setup, trustedHooks, configs: checkConfigs(cwd) };
}

/** Checks what `task` needs, or every toolchain of the registered language pairs. */
export async function doctorReport(options: DoctorOptions): Promise<DoctorReport> {
  const env = withLocalPaths({ home: options.home, env: options.env, platform: options.platform });
  const probe = options.probe ?? defaultProbe;
  const at = (command: string): { path?: string } => {
    const path = locate(command, env, options.platform);
    return path === undefined ? {} : { path };
  };
  const state = options.state === true ? readDoctorState(options.home, options.cwd ?? process.cwd()) : undefined;
  /** What to do about a rustc that does not link. */
  const linkFix = (reason: string): string => {
    const other = options.linkingToolchain === undefined ? linkingToolchain(env) : options.linkingToolchain();
    // Current versions of `windows-sys`, and with it `tokio`, are built with this tool, and the toolchain has no working one.
    const more = other?.endsWith("-gnu") && at("dlltool").path === undefined ? "\n    Crates such as tokio also need dlltool.exe: winget install --id BrechtSanders.WinLibs.POSIX.UCRT" : "";
    if (other !== undefined) return `${other} is installed and links. Select it with: ${setVariable("RUSTUP_TOOLCHAIN", other, options.env, options.platform)}${more}`;
    return reason.includes("MSVC") ? reason : reason + "; " + install("rustc-link", options.platform);
  };
  if (options.task === undefined) return every();
  const checks: DoctorCheck[] = [];
  for (const tool of TOOLS[options.task]) {
    if (tool === "node") {
      const fix = oldNode(options.platform);
      checks.push(fix === undefined ? { name: tool, ok: true, version: process.version, path: process.execPath } : { name: tool, ok: false, fix });
      continue;
    }
    if (tool === "rustc-link") {
      const reason = checks.find((c) => c.name === "rustc")?.ok ? await (options.linkProbe ?? rustLinkProbe)() : "install rustc first";
      checks.push(reason === undefined ? { name: tool, ok: true, version: "rustc links a program" } : { name: tool, ok: false, ...(reason === "install rustc first" ? { fix: reason } : { problem: linkProblem(reason), fix: linkFix(reason) }) });
      continue;
    }
    const tries: [string, string[]][] = tool === "python" ? [["python3", ["--version"]], ["python", ["--version"]], ["py", ["-3", "--version"]]] : [[tool, [tool === "go" ? "version" : "--version"]]];
    let found: { version: string; path?: string } | undefined;
    for (const [command, args] of tries) {
      const version = await probe(command, args, env);
      if (version === undefined || (tool === "python" && !/^Python 3\./.test(version))) continue;
      found = { version, ...at(command) };
      break;
    }
    checks.push(found === undefined ? { name: tool, ok: false, fix: install(tool, options.platform) } : { name: tool, ok: true, ...found });
  }
  return { ok: checks.every((c) => c.ok), task: options.task, checks, ...(state ?? {}) };

  async function every(): Promise<DoctorReport> {
    const { needs: all, pairs } = needs();
    const checks = await Promise.all([...all.values()].map(async (n): Promise<DoctorCheck> => {
      const base = { name: n.name, languages: [...n.languages] };
      if (n.name === "node") {
        const fix = oldNode(options.platform);
        return { ...base, ok: fix === undefined, version: process.version, path: process.execPath, ...(fix === undefined ? {} : { problem: "it is too old", fix }) };
      }
      const version = await probe(n.command, n.args, env);
      if (version === undefined) return { ...base, ok: false, fix: install(n.name, options.platform, n.hint) };
      const problem = n.name === "rustc" ? await (options.linkProbe ?? rustLinkProbe)() : await n.probe?.();
      if (problem === undefined) return { ...base, ok: true, version, ...at(n.command) };
      // A toolchain whose version query is only a stand-in has no path of its own to show.
      if (n.name !== "rustc") return { ...base, ok: false, fix: install(n.name, options.platform, n.hint) };
      return { ...base, ok: false, version, ...at(n.command), problem: linkProblem(problem), fix: linkFix(problem) };
    }));
    // What works, then what is broken, then what is not here.
    const rank = (c: DoctorCheck): number => (c.ok ? 0 : c.problem === undefined ? 2 : 1);
    checks.sort((a, b) => rank(a) - rank(b));
    const usable = new Set(checks.filter((c) => c.ok).map((c) => c.name));
    const ready = [...new Set(pairs.filter((p) => p.tools.every((t) => usable.has(t))).flatMap((p) => [p.source, p.target]))].map(languageName).sort();
    return { ok: ready.length > 0 && checks.every((c) => c.ok || c.problem === undefined), checks, ready, ...(state ?? {}) };
  }
}

/** The linker's own message is a page long; the fix below it says what to do. */
const linkProblem = (reason: string): string =>
  /link\.exe/i.test(reason) ? "It cannot link: the Microsoft linker is missing or does not work." : /\bcc\b|linker/i.test(reason) ? "It cannot link: the C linker is missing or does not work." : `It cannot link: ${reason.slice(0, 160)}`;

const number = (version: string): string => /\d+(?:\.\d+)+\S*/.exec(version)?.[0] ?? version;

export interface DoctorTextOptions {
  /** Use ASCII signs only: +, x and ! instead of the check marks. */
  ascii?: boolean;
}

const signsOf = (ascii: boolean) => ascii ? { ok: "+", bad: "x", warn: "!" } : { ok: "✓", bad: "✗", warn: "!" };

/** The checks beyond toolchains, as short sections. Empty sections stay out of the report. */
function stateLines(report: DoctorReport, paint: (style: Style, text: string) => string): string[] {
  const out: string[] = [];
  const setup = report.setup;
  if (setup !== undefined && (setup.files.length > 0 || setup.problems.length > 0)) {
    out.push("", "Setup files:");
    for (const file of setup.files) {
      const line = `  ${file.state.padEnd(7)}  ${file.kind.padEnd(6)}  ${file.path}  (${file.agent})`;
      out.push(file.state === "ok" ? line : paint("warn", line) + (file.problem === undefined ? "" : `  ${file.problem}`));
    }
    for (const problem of setup.problems) out.push(`  !  ${problem.path}: ${problem.problem}`);
  }
  const trust = report.trustedHooks;
  if (trust !== undefined && (trust.projects.length > 0 || trust.problems.length > 0)) {
    out.push("", "Trusted hook projects:");
    for (const project of trust.projects) {
      const line = `  ${project.state.padEnd(7)}  ${project.path}`;
      out.push(project.state === "ok" ? line : paint("warn", line));
    }
    for (const problem of trust.problems) out.push(`  !  ${problem.path}: ${problem.problem}`);
  }
  const configs = report.configs ?? [];
  if (configs.length > 0) {
    out.push("", "Run configurations:");
    for (const config of configs) {
      const line = config.ok ? `  ok       ${config.path}  ${config.schema ?? ""}`.trimEnd() : `  !        ${config.path}  ${config.problem ?? ""}`.trimEnd();
      out.push(config.ok ? line : paint("warn", line));
    }
  }
  return out;
}

/** The report as one line per tool, its problem below it, and the languages that are ready. */
export function doctorText(report: DoctorReport, paint: (style: Style, text: string) => string, options: DoctorTextOptions = {}): string {
  const signs = signsOf(options.ascii === true);
  // The bundled TypeScript compiler needs a line only when something is wrong with it.
  const shown = report.checks.filter((c) => !(c.ok && c.name === "tsc"));
  const wide = Math.max(...shown.map((c) => c.name.length));
  const version = Math.max(...shown.map((c) => (c.version === undefined ? 0 : number(c.version).length)));
  const out = shown.flatMap((c) => {
    const name = c.name.padEnd(wide);
    if (c.version === undefined) {
      const why = c.languages === undefined ? "" : `only needed for ${c.languages.join(" and ")}: `;
      return [`${report.task === undefined ? "-" : paint("bad", signs.bad)} ${name}  ${c.problem ?? "not found"}   ${why}${c.fix ?? ""}`];
    }
    const line = `${c.ok ? paint("good", signs.ok) : paint("warn", signs.warn)} ${name}  ${number(c.version).padEnd(version)}${c.path === undefined ? "" : `   ${paint("dim", c.path)}`}`;
    return c.ok ? [line] : [line, ...[c.problem, c.fix].flatMap((t) => (t === undefined ? [] : [`    ${t}`]))];
  });
  if (report.task === undefined) out.push(...stateLines(report, paint));
  if (report.ready !== undefined) out.push("", `Ready for: ${report.ready.length === 0 ? "nothing yet" : report.ready.join(", ")}`);
  return `${out.join("\n")}\n`;
}

/** One line per tool, then the languages that are ready. No fixes and no paths. */
export function doctorSummary(report: DoctorReport, paint: (style: Style, text: string) => string, options: DoctorTextOptions = {}): string {
  const signs = signsOf(options.ascii === true);
  const shown = report.checks.filter((c) => !(c.ok && c.name === "tsc"));
  const wide = Math.max(0, ...shown.map((c) => c.name.length));
  const version = Math.max(0, ...shown.map((c) => (c.version === undefined ? 0 : number(c.version).length)));
  const lines = shown.map((c) => {
    const name = c.name.padEnd(wide);
    if (c.version === undefined) return `${paint("bad", signs.bad)} ${name}  not found`.trimEnd();
    const sign = c.ok ? paint("good", signs.ok) : paint("warn", signs.warn);
    const extra = c.ok ? "" : `  ${c.problem ?? c.fix ?? ""}`.trimEnd();
    return `${sign} ${name}  ${number(c.version).padEnd(version)}${extra}`.trimEnd();
  });
  if (report.ready !== undefined) lines.push("", `Ready for: ${report.ready.length === 0 ? "nothing yet" : report.ready.join(", ")}`);
  return `${lines.join("\n")}\n`;
}
