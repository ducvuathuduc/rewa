// What must be on another computer so that a program runs there: the program
// with its own files, the packages it needs, and the language runtime. A part
// that REWA cannot find is named, and the sum is then only "at least".

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { currentKeyValues } from "../../config.js";
import { childEnv, runChild } from "../../engine/child-runner.js";
import { insideRel } from "../app/config.js";
import { BUILD_ENV_VARS, type ResolvedCommand, programName, resolveCommand } from "../app/run.js";
import type { Pair } from "./metric.js";
import { filesBelow, listed, nodePackages, ownFiles, pythonNeeds, topOf, total } from "./packages.js";

export interface Part {
  what: string;
  bytes: number;
  /** The folders and files, or the names of the packages. */
  from?: string;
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

/** Runtimes of one file. */
const ONE_FILE: Record<string, string> = { node: "Node.js", deno: "Deno", bun: "Bun" };
const PYTHON = new Set(["python", "py", "pypy"]);
/** Runtimes of many files whose place REWA does not know. */
const LARGE: Record<string, string> = { ruby: "Ruby", php: "PHP", perl: "Perl", java: "Java", javaw: "Java", dotnet: ".NET", dart: "Dart", lua: "Lua", rscript: "R", julia: "Julia", elixir: "Elixir", erl: "Erlang", escript: "Erlang", tclsh: "Tcl", pwsh: "PowerShell", powershell: "PowerShell", bash: "Bash", sh: "the shell" };

/** Bytes of a file, or of all files below a folder. `skip` gets the full path and the name of each entry. */
const sizeOf = (path: string, skip?: (path: string, name: string) => boolean): number => (statSync(path).isDirectory() ? total(filesBelow(path, skip)) : statSync(path).size);

const MANIFESTS = ["package.json", "deno.json", "pyproject.toml", "requirements.txt", "setup.py", "Gemfile", "composer.json"];

/** The script that a runtime starts. */
const scriptOf = (side: Side): string | undefined => side.run.slice(1).map((w) => side.cmd.files[w]).find((p) => p !== undefined);

/** The folder with the program's own files: the nearest one with a manifest, else that of the script. */
function rootOf(side: Side): string {
  const script = scriptOf(side);
  const top = real(side.dir);
  if (script === undefined) return top;
  const first = statSync(script).isDirectory() ? script : dirname(script);
  for (let at = first; insideRel(top, at) !== undefined; at = dirname(at)) {
    if (MANIFESTS.some((m) => existsSync(join(at, m)))) return at;
    if (dirname(at) === at) break;
  }
  return first;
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
  /** Bytes of each package that was asked for and of those that it needs; null when Python does not know its files. */
  needs: Record<string, number | null>;
}

/** Tells where Python is, and what the packages named behind it and their own ones hold. An extra such as `requests[socks]` is not followed. */
const ASK_PYTHON = `
import json, os, re, sys, sysconfig
from importlib.metadata import PackageNotFoundError, distribution
place = sysconfig.get_path
needs, todo = {}, sys.argv[1:]
while todo:
    name = re.sub(r"[-_.]+", "-", re.match(r"[\\w.-]*", todo.pop()).group()).lower()
    if not name or name in needs:
        continue
    try:
        found = distribution(name)
    except PackageNotFoundError:
        continue
    files = None if found.files is None else [str(f.locate()) for f in found.files if f.suffix != ".pyc"]
    needs[name] = None if files is None else sum(os.path.getsize(f) for f in files if os.path.isfile(f))
    todo += [r for r in found.requires or [] if "extra ==" not in r]
print(json.dumps(dict(exe=os.path.realpath(sys.executable), base=sys.base_prefix, stdlib=place("stdlib"), site=place("purelib"), venv=sys.prefix != sys.base_prefix, needs=needs)))
`;
const TOOLS = /^(?:pip|setuptools|wheel|_distutils_hack|distutils-precedence\.pth|README\.txt|__pycache__)(?:-.*)?$/;

/** Python and the packages that a program needs. When its files do not name them, all that are installed for it alone. */
async function pythonParts(program: string, wanted: readonly string[] | undefined): Promise<{ parts: Part[]; missing?: string }> {
  const said = await ask([program, "-I", "-c", ASK_PYTHON, ...(wanted ?? [])]);
  if (said === undefined) return { parts: [], missing: "Python itself" };
  const p = JSON.parse(said.split(/\r?\n/)[0]!) as PythonPlaces;
  const own = (path: string, name: string): boolean => name === "site-packages" || name === "dist-packages" || name === "__pycache__" || name === "test" || path === p.site;
  // On Windows the interpreter's libraries stand next to it.
  const near = process.platform === "win32" ? readdirSync(p.base).filter((n) => /\.(?:dll|exe)$/i.test(n) || n === "DLLs").reduce((sum, n) => sum + sizeOf(join(p.base, n)), 0) : sizeOf(p.exe);
  const python: Part = { what: "Python", bytes: near + sizeOf(p.stdlib, own) };
  if (wanted !== undefined) {
    const unknown = Object.keys(p.needs).filter((n) => p.needs[n] === null);
    const packages: Part = { what: "packages", bytes: Object.values(p.needs).reduce<number>((sum, n) => sum + (n ?? 0), 0), from: listed(Object.keys(p.needs).sort()) };
    return { parts: [packages, python], ...(unknown.length === 0 ? {} : { missing: `the packages ${listed(unknown)}` }) };
  }
  const packages = existsSync(p.site) ? readdirSync(p.site).filter((n) => !TOOLS.test(n)) : [];
  if (packages.length === 0) return { parts: [python] };
  if (!p.venv) return { parts: [python], missing: "the packages that are installed for this Python" };
  return { parts: [{ what: "packages", bytes: packages.reduce((sum, n) => sum + sizeOf(join(p.site, n), (_, name) => name === "__pycache__"), 0), from: "all that are installed for it" }, python] };
}

/**
 * The files of one side. `leaveOut` holds what stands in the same folder and
 * belongs to nobody or to the other side: the data, the requests, the port.
 */
export async function shipment(side: Side, leaveOut: readonly string[]): Promise<Shipment> {
  const program = side.cmd.argv[0]!;
  const name = programName(program);
  const runtime = ONE_FILE[name] ?? (PYTHON.has(name) ? "Python" : LARGE[name]);
  const sum = (parts: Part[], missing?: string): Shipment => ({ bytes: total(parts), parts: parts.filter((p) => p.bytes > 0), ...(missing === undefined ? {} : { missing }) });
  const out = new Set(leaveOut.map(real));
  if (runtime === undefined) {
    const named = Object.values(side.cmd.files).filter((p) => p !== program && !out.has(p));
    return sum([{ what: "the program", bytes: statSync(program).size }, { what: "files it names", bytes: named.reduce((s, p) => s + sizeOf(p), 0) }]);
  }
  const root = rootOf(side);
  const files = ownFiles(root, name in ONE_FILE ? "node" : PYTHON.has(name) ? "python" : "other", scriptOf(side), out);
  const own: Part = { what: "its own files", bytes: total(files), from: topOf(files) };
  if (PYTHON.has(name)) {
    const { parts, missing } = await pythonParts(program, pythonNeeds(root));
    return sum([own, ...parts], missing);
  }
  if (!(name in ONE_FILE)) return sum([own], `${runtime} itself`);
  const packages = nodePackages(root).map((path) => {
    const installed = path.split(/[\\/]node_modules[\\/]/).slice(1).at(-1);
    // A package of the same repository is a folder with its tests, linked into node_modules.
    return installed === undefined ? { name: basename(path), bytes: total(ownFiles(path, "node", undefined, out)) } : { name: installed.replaceAll("\\", "/"), bytes: sizeOf(path, (_, n) => n === "node_modules") };
  });
  return sum([
    own,
    { what: "packages", bytes: total(packages), from: listed([...new Set(packages.map((p) => p.name))].sort()) },
    { what: runtime, bytes: statSync(realpathSync(program)).size },
  ]);
}

/** The paths that a side names, in its command and its build. */
const named = (side: Side): string[] => [...Object.values(side.cmd.files), ...(side.build ?? []).slice(1).flatMap((w) => (w.startsWith("-") || !existsSync(resolve(side.dir, w)) ? [] : [real(resolve(side.dir, w))]))];

/** The paths of `other`, each as high up as nothing of `own` lies below it: `rust` for `rust/target/release/cli`. */
function apart(other: Side, own: Side): string[] {
  const dir = real(own.dir);
  const mine = named(own);
  const isOnlyTheirs = (path: string): boolean => insideRel(dir, path) !== "" && !mine.some((m) => insideRel(path, m) !== undefined);
  return named(other).filter(isOnlyTheirs).map((path) => {
    let top = path;
    for (let at = dirname(path); insideRel(dir, at) !== undefined && isOnlyTheirs(at); at = dirname(at)) top = at;
    return top;
  });
}

/** What both sides have to ship. `data`: files next to them that belong to neither. */
export async function shipments({ source, candidate }: Pair<Side>, data: readonly string[]): Promise<Pair<Shipment>> {
  // A port in a folder of its own ends there: a package.json above it is that of the original.
  const script = scriptOf(candidate);
  const folder = script === undefined ? undefined : apart({ ...candidate, build: [], cmd: { argv: [], files: { script } } }, source).find((p) => statSync(p).isDirectory());
  return {
    source: await shipment(source, [...data, ...apart(candidate, source)]),
    candidate: await shipment({ ...candidate, dir: folder ?? candidate.dir }, [...data, ...apart(source, candidate)]),
  };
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
