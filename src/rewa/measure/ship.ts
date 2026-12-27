// What must be on another computer so that a program runs there: the program
// with its own files, the packages it needs, and the language runtime. A part
// that REWA cannot find is named, and the sum is then only "at least".

import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { currentKeyValues } from "../../config.js";
import { childEnv, runChild } from "../../engine/child-runner.js";
import { insideRel } from "../app/config.js";
import { BUILD_ENV_VARS, type ResolvedCommand, resolveCommand } from "../app/run.js";

export interface Part {
  what: string;
  bytes: number;
}

export interface Shipment {
  bytes: number;
  parts: Part[];
  /** What is not in the sum. */
  missing?: string;
}

/** One side as its configuration names it. */
export interface Side {
  dir: string;
  run: readonly string[];
  build?: readonly string[];
  cmd: ResolvedCommand;
}

/** A folder can have two names, such as a short one on Windows or a link on macOS. The files of a command stand under the real one. */
const real = (path: string): string => (existsSync(path) ? realpathSync.native(path) : resolve(path));

/** `python3.12` and `python.exe` are both `python`. */
export const programName = (path: string): string => basename(path).toLowerCase().replace(/\.exe$/, "").replace(/(?<=[a-z])[\d.]+$/, "");

/** Runtimes of one file. */
const ONE_FILE: Record<string, string> = { node: "Node.js", deno: "Deno", bun: "Bun" };
const PYTHON = new Set(["python", "py", "pypy"]);
/** Runtimes of many files whose place REWA does not know. */
const LARGE: Record<string, string> = { ruby: "Ruby", php: "PHP", perl: "Perl", java: "Java", javaw: "Java", dotnet: ".NET", dart: "Dart", lua: "Lua", rscript: "R", julia: "Julia", elixir: "Elixir", erl: "Erlang", escript: "Erlang", tclsh: "Tcl", pwsh: "PowerShell", powershell: "PowerShell", bash: "Bash", sh: "the shell" };

const NOT_SHIPPED = new Set(["node_modules", "__pycache__", "venv", "env", "test", "tests", "__tests__", "coverage"]);

/** Bytes of all files below `path`. `skip` gets the full path of each entry. */
export function sizeOf(path: string, skip: (path: string, name: string) => boolean = () => false): number {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st === undefined || st.isSymbolicLink()) return 0;
  if (!st.isDirectory()) return st.size;
  return readdirSync(path).reduce((sum, name) => (skip(join(path, name), name) ? sum : sum + sizeOf(join(path, name), skip)), 0);
}

const MANIFESTS = ["package.json", "deno.json", "pyproject.toml", "requirements.txt", "setup.py", "Gemfile", "composer.json"];

/** The folder with the program's own files: the nearest one with a manifest, else that of the script. */
function rootOf(side: Side): string {
  const script = side.run.slice(1).map((w) => side.cmd.files[w]).find((p) => p !== undefined);
  const top = real(side.dir);
  if (script === undefined) return top;
  const first = statSync(script).isDirectory() ? script : dirname(script);
  for (let at = first; insideRel(top, at) !== undefined; at = dirname(at)) {
    if (MANIFESTS.some((m) => existsSync(join(at, m)))) return at;
    if (dirname(at) === at) break;
  }
  return first;
}

interface Manifest {
  dependencies?: object;
  optionalDependencies?: object;
  peerDependencies?: object;
}

function manifest(dir: string): Manifest {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as Manifest;
  } catch {
    return {};
  }
}

/** Folders of the installed packages that `root` needs to run, and what those need: no development tools. */
export function nodePackages(root: string): string[] {
  const found = new Set<string>();
  const place = (from: string, name: string): string | undefined => {
    for (let at = from; ; at = dirname(at)) {
      const p = join(at, "node_modules", name);
      if (existsSync(join(p, "package.json"))) return realpathSync(p);
      if (dirname(at) === at) return undefined;
    }
  };
  const visit = (dir: string): void => {
    const { dependencies, optionalDependencies, peerDependencies } = manifest(dir);
    for (const name of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies })) {
      const p = place(dir, name);
      if (p === undefined || found.has(p)) continue;
      found.add(p);
      visit(p);
    }
  };
  visit(root);
  return [...found];
}

/** Runs a known tool and returns what it prints. */
async function ask(argv: readonly string[]): Promise<string | undefined> {
  const r = await runChild({ command: argv[0]!, args: argv.slice(1), cwd: dirname(argv[0]!) }, { stdin: "", env: childEnv({ toolchainVars: BUILD_ENV_VARS, keyValues: currentKeyValues(), vars: {} }), timeoutMs: 20_000 });
  return r.kind === "exited" && r.code === 0 ? `${r.stdout.toString("utf8")}\n${r.stderr}`.trim() : undefined;
}

interface PythonPlaces {
  exe: string;
  base: string;
  stdlib: string;
  site: string;
  venv: boolean;
}

const ASK_PYTHON = "import json,os,sys,sysconfig;p=sysconfig.get_path;print(json.dumps(dict(exe=os.path.realpath(sys.executable),base=sys.base_prefix,stdlib=p('stdlib'),site=p('purelib'),venv=sys.prefix!=sys.base_prefix)))";
const TOOLS = /^(?:pip|setuptools|wheel|_distutils_hack|distutils-precedence\.pth|README\.txt|__pycache__)(?:-.*)?$/;

async function pythonParts(program: string): Promise<{ parts: Part[]; missing?: string }> {
  const said = await ask([program, "-I", "-c", ASK_PYTHON]);
  if (said === undefined) return { parts: [], missing: "Python itself" };
  const p = JSON.parse(said.split("\n")[0]!) as PythonPlaces;
  const own = (path: string, name: string): boolean => name === "site-packages" || name === "dist-packages" || name === "__pycache__" || name === "test" || path === p.site;
  // On Windows the interpreter's libraries stand next to it.
  const near = process.platform === "win32" ? readdirSync(p.base).filter((n) => /\.(?:dll|exe)$/i.test(n) || n === "DLLs").reduce((sum, n) => sum + sizeOf(join(p.base, n)), 0) : sizeOf(p.exe);
  const packages = existsSync(p.site) ? readdirSync(p.site).filter((n) => !TOOLS.test(n)) : [];
  const parts = [{ what: "Python", bytes: near + sizeOf(p.stdlib, own) }];
  if (packages.length === 0) return { parts };
  if (!p.venv) return { parts, missing: "the packages that are installed for this Python" };
  return { parts: [...parts, { what: "packages", bytes: packages.reduce((sum, n) => sum + sizeOf(join(p.site, n), (_, name) => name === "__pycache__"), 0) }] };
}

/**
 * The files of one side. `leaveOut` holds what stands in the same folder and
 * belongs to nobody or to the other side: the data, the requests, the port.
 */
export async function shipment(side: Side, leaveOut: readonly string[]): Promise<Shipment> {
  const program = side.cmd.argv[0]!;
  const name = programName(program);
  const python = PYTHON.has(name);
  const runtime = ONE_FILE[name] ?? (python ? "Python" : LARGE[name]);
  const total = (parts: Part[], missing?: string): Shipment => ({ bytes: parts.reduce((s, p) => s + p.bytes, 0), parts: parts.filter((p) => p.bytes > 0), ...(missing === undefined ? {} : { missing }) });
  const out = new Set(leaveOut.map(real));
  if (runtime === undefined) {
    const named = Object.values(side.cmd.files).filter((p) => p !== program && !out.has(p));
    return total([{ what: "the program", bytes: statSync(program).size }, { what: "files it names", bytes: named.reduce((s, p) => s + sizeOf(p), 0) }]);
  }
  const root = rootOf(side);
  const own: Part = { what: "its own files", bytes: sizeOf(root, (path, n) => n.startsWith(".") || NOT_SHIPPED.has(n) || out.has(path)) };
  if (python) {
    const { parts, missing } = await pythonParts(program);
    return total([own, ...parts], missing);
  }
  const packages: Part = { what: "packages", bytes: name in ONE_FILE ? nodePackages(root).reduce((s, p) => s + sizeOf(p, (_, n) => n === "node_modules"), 0) : 0 };
  return name in ONE_FILE ? total([own, packages, { what: runtime, bytes: statSync(realpathSync(program)).size }]) : total([own], `${runtime} itself`);
}

/** How a known tool says its version. No other program is started for it: it may be a server. */
const VERSION: Record<string, string[]> = {
  node: ["--version"], deno: ["--version"], bun: ["--version"], python: ["--version"], py: ["--version"], pypy: ["--version"], ruby: ["--version"], php: ["--version"], perl: ["--version"],
  java: ["-version"], dotnet: ["--version"], dart: ["--version"], go: ["version"], cargo: ["--version"], rustc: ["--version"], gcc: ["--version"], clang: ["--version"], "g++": ["--version"], zig: ["version"], swift: ["--version"], ghc: ["--version"],
};

/** The language and its version: that of the runtime, or of the compiler for a program of its own. */
export async function versionOf(side: Side): Promise<string> {
  const own = programName(side.cmd.argv[0]!);
  const [name, path] = own in VERSION || own in LARGE ? [own, side.cmd.argv[0]!] : side.build === undefined ? [undefined, ""] : [programName(side.build[0]!), side.build[0]!];
  if (name === undefined) return `the program ${relative(real(side.dir), side.cmd.argv[0]!).replaceAll("\\", "/")}`;
  const args = VERSION[name];
  const said = args === undefined ? undefined : name === "node" && path === process.execPath ? process.version : await ask([resolveCommand(side.dir, [path], "build").argv[0]!, ...args]).catch(() => undefined);
  if (said === undefined) return `built with ${name}`;
  const line = said.split("\n")[0]!.trim().slice(0, 80);
  if (/^v?\d/.test(line)) return `${ONE_FILE[name] ?? name} ${line.replace(/^v/, "")}`;
  return line.replace(/^go version go(\S+).*/, "Go $1").replace(/^((?:cargo|rustc) \S+).*/, "$1");
}
