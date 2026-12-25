// `rewa doctor`: which toolchains a task needs, which are present, and how to
// install the missing ones. `doctorReport` has no side effect beyond running
// version probes, so the CLI and an MCP tool can share it.
import { spawnSync } from "node:child_process";
import { rustLinkProbe } from "../adapters/lang/rust.js";
import { withLocalPaths } from "./launch.js";

export const DOCTOR_TASKS = ["review-go", "review-rust", "review-python", "project", "hooks"] as const;
export type DoctorTask = (typeof DOCTOR_TASKS)[number];

export interface DoctorCheck {
  name: string;
  ok: boolean;
  version?: string;
  fix?: string;
}

export interface DoctorReport {
  ok: boolean;
  /** The task the report covers; absent for the default Node, Go and Cargo check. */
  task?: DoctorTask;
  checks: DoctorCheck[];
}

export interface DoctorOptions {
  task?: DoctorTask;
  home: string;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** Replaces the version probe in tests: returns the first output line, or undefined when the tool is missing. */
  probe?: (command: string, args: string[], env: NodeJS.ProcessEnv) => string | undefined;
  /** Replaces the rustc link probe in tests: undefined when rustc links, else the reason. */
  linkProbe?: () => Promise<string | undefined>;
}

type Tool = "node" | "go" | "cargo" | "rustc" | "rustc-link" | "python" | "npx";

/** Exit code of `doctor --task` and `doctor --json` when a needed toolchain is missing. */
export const DOCTOR_MISSING = 5;

const TOOLS: Record<"default" | DoctorTask, readonly Tool[]> = {
  default: ["node", "go", "cargo"],
  "review-go": ["node", "go"],
  "review-rust": ["node", "rustc", "rustc-link"],
  "review-python": ["node", "python"],
  project: ["node", "go"],
  hooks: ["node", "npx", "go"],
};

function install(tool: Tool, platform: NodeJS.Platform): string {
  const os = platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : "linux";
  const table: Record<Exclude<Tool, "rustc-link">, Record<typeof os, string>> = {
    node: { win32: "winget install OpenJS.NodeJS.LTS", darwin: "brew install node", linux: "Install Node.js 22+ from https://nodejs.org/en/download" },
    npx: { win32: "winget install OpenJS.NodeJS.LTS", darwin: "brew install node", linux: "Install Node.js 22+ from https://nodejs.org/en/download" },
    go: { win32: "winget install GoLang.Go", darwin: "brew install go", linux: "Install Go from https://go.dev/doc/install" },
    cargo: { win32: "winget install Rustlang.Rustup", darwin: "brew install rustup && rustup default stable", linux: "Install Cargo from https://rust-lang.org/tools/install/" },
    rustc: { win32: "winget install Rustlang.Rustup", darwin: "brew install rustup && rustup default stable", linux: "Install Rust from https://rust-lang.org/tools/install/" },
    python: { win32: "winget install Python.Python.3.12", darwin: "brew install python", linux: "Install Python 3 from https://www.python.org/downloads/" },
  };
  if (tool === "rustc-link") {
    return os === "win32" ? "install the MSVC C++ build tools or select a GNU toolchain" : "install a C linker (cc), for example build-essential or the Xcode command line tools";
  }
  return table[tool][os];
}

function defaultProbe(command: string, args: string[], env: NodeJS.ProcessEnv): string | undefined {
  // npx is a .cmd shim on Windows; it needs the shell. The arguments are fixed strings.
  const shell = process.platform === "win32" && command === "npx";
  const r = spawnSync(command, args, { env, encoding: "utf8", timeout: 10000, windowsHide: true, shell });
  if (r.status !== 0) return undefined;
  return (r.stdout || r.stderr).trim().split(/\r?\n/)[0] || undefined;
}

/** Checks only the toolchains `task` needs (Node, Go and Cargo without a task). */
export async function doctorReport(options: DoctorOptions): Promise<DoctorReport> {
  const env = withLocalPaths({ home: options.home, env: options.env, platform: options.platform });
  const probe = options.probe ?? defaultProbe;
  const checks: DoctorCheck[] = [];
  for (const tool of TOOLS[options.task ?? "default"]) {
    let version: string | undefined;
    let fix: string | undefined;
    switch (tool) {
      case "node": {
        const major = Number(process.versions.node.split(".")[0]);
        if (major >= 22) version = process.version;
        else fix = "Node.js " + process.version + " is too old; " + install("node", options.platform);
        break;
      }
      case "go":
        version = probe("go", ["version"], env);
        break;
      case "cargo":
        version = probe("cargo", ["--version"], env);
        break;
      case "rustc":
        version = probe("rustc", ["--version"], env);
        break;
      case "rustc-link": {
        if (!checks.find((c) => c.name === "rustc")?.ok) {
          fix = "install rustc first";
          break;
        }
        const reason = await (options.linkProbe ?? rustLinkProbe)();
        if (reason === undefined) version = "rustc links a program";
        else fix = reason.includes("MSVC") ? reason : reason + "; " + install("rustc-link", options.platform);
        break;
      }
      case "python":
        version = probe("python3", ["--version"], env) ?? probe("python", ["--version"], env) ?? probe("py", ["-3", "--version"], env);
        if (version !== undefined && !/^Python 3\./.test(version)) version = undefined;
        break;
      case "npx":
        version = probe("npx", ["--version"], env);
        break;
    }
    const ok = version !== undefined;
    checks.push(ok ? { name: tool, ok, version } : { name: tool, ok, fix: fix ?? install(tool, options.platform) });
  }
  const ok = checks.every((c) => c.ok);
  return options.task ? { ok, task: options.task, checks } : { ok, checks };
}
