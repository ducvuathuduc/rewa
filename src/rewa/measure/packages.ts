// Which files of a program its package manager would install, and which
// packages it needs with theirs. A checkout holds much more: tests, documents,
// tools and the port itself. None of that goes to another computer.

import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { parse as parseToml } from "smol-toml";

export interface File {
  /** Below the folder it was looked for in, with `/`. */
  path: string;
  bytes: number;
}

/** Folders for the work on a program. */
const FOR_WORK = new Set(["node_modules", "__pycache__", "venv", "env", "test", "tests", "__tests__", "__fixtures__", "__mocks__", "coverage", "doc", "docs", "example", "examples", "bench", "benchmark", "benchmarks"]);
/** Files that REWA reads or writes next to a program. */
const OF_REWA = /^\.?rewa\b/i;

/** All files below `folder`. `skip` gets the full path and the name of each entry. */
export function filesBelow(folder: string, skip: (path: string, name: string) => boolean = () => false, rel = ""): File[] {
  return readdirSync(folder).flatMap((name): File[] => {
    const path = join(folder, name);
    if (skip(path, name)) return [];
    const st = lstatSync(path);
    if (st.isDirectory()) return filesBelow(path, skip, `${rel}${name}/`);
    return st.isFile() ? [{ path: `${rel}${name}`, bytes: st.size }] : [];
  });
}
export const total = (files: readonly { bytes: number }[]): number => files.reduce((sum, f) => sum + f.bytes, 0);

/** `bin, lib and 3 files`: what stands at the top of a list of files. */
export function topOf(files: readonly File[]): string {
  const folders = [...new Set(files.filter((f) => f.path.includes("/")).map((f) => f.path.split("/")[0]!))].sort();
  const single = files.filter((f) => !f.path.includes("/"));
  return listed([...folders, ...(single.length > 2 ? [`${single.length} files`] : single.map((f) => f.path))]);
}
/** `a, b and c`, with at most `most` names. */
export function listed(names: readonly string[], most = 8): string {
  const shown = names.length > most ? [...names.slice(0, most - 1), `${names.length - most + 1} more`] : names;
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)!}`;
}

// ---------------------------------------------------------------------------
// package.json

interface Manifest {
  files?: unknown;
  main?: unknown;
  bin?: unknown;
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

/** A pattern of "files": `lib`, `lib/`, `lib/**` and `*.js`. A folder stands for all that is in it. */
function pattern(glob: string): RegExp {
  const parts = glob.replace(/^\.?\//, "").replace(/(?:\/|\/\*\*\/?)+$/, "").split("/");
  const text = parts.map((p) => (p === "**" ? "(?:[^/]+/)*" : `${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, "[^/]*").replace(/\?/g, "[^/]")}/`)).join("").replace(/\/$/, "");
  return new RegExp(`^${text}(?:/.*)?$`);
}

/** What npm packs whatever "files" says. */
const ALWAYS = /^(?:package\.json|readme(?:\..*)?|licen[cs]e(?:\..*)?|copying(?:\..*)?)$/i;
/** What npm never packs. */
const NEVER = /(?:^|\/)(?:\.git|\.svn|\.hg|CVS|node_modules|\.npmrc|\.DS_Store|package-lock\.json|npm-debug\.log|\..*\.swp|\._.*|.*\.orig)(?:\/|$)/;

/** The files that npm would pack, for a package.json with "files". */
function packed(root: string): File[] | undefined {
  const { files, main, bin } = manifest(root);
  if (!Array.isArray(files) || !files.every((f) => typeof f === "string")) return undefined;
  const rules = files.map((f) => ({ takes: !f.startsWith("!"), fits: pattern(f.replace(/^!/, "")) }));
  const named = [main, ...(typeof bin === "object" && bin !== null ? Object.values(bin) : [bin])].filter((f) => typeof f === "string").map((f) => f.replace(/^\.?\//, ""));
  const isPacked = (path: string): boolean => ALWAYS.test(path) || named.some((n) => path === n || path === `${n}.js`) || rules.filter((r) => r.fits.test(path)).at(-1)?.takes === true;
  return filesBelow(root, (path) => NEVER.test(relative(root, path).split(sep).join("/"))).filter((f) => isPacked(f.path));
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

// ---------------------------------------------------------------------------
// Python

interface PyProject {
  project?: { dependencies?: unknown; dynamic?: unknown };
  tool?: { poetry?: { dependencies?: Record<string, unknown> } };
}

const read = (path: string): string | undefined => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

function pyproject(root: string): PyProject | undefined {
  try {
    const text = read(join(root, "pyproject.toml"));
    return text === undefined ? undefined : (parseToml(text) as PyProject);
  } catch {
    return undefined;
  }
}

const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);

/** What a Python program needs to run, as its own files name it. Undefined when they do not tell. */
export function pythonNeeds(root: string): string[] | undefined {
  const { project, tool } = pyproject(root) ?? {};
  if (project !== undefined && !texts(project.dynamic).includes("dependencies")) return texts(project.dependencies);
  const poetry = tool?.poetry?.dependencies;
  if (poetry !== undefined) return Object.entries(poetry).flatMap(([name, v]) => (name === "python" || (v as { optional?: unknown } | null)?.optional === true ? [] : [name]));
  const setup = read(join(root, "setup.py"));
  const settings = /^install_requires\s*=(.*(?:\n[ \t]+.*)*)/m.exec(read(join(root, "setup.cfg")) ?? "")?.[1];
  if (settings !== undefined) return settings.split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (project === undefined && setup !== undefined && !setup.includes("install_requires")) return [];
  const literal = /install_requires\s*=\s*\[([^\]]*)\]/.exec(setup ?? "")?.[1];
  if (literal !== undefined) return [...literal.matchAll(/(["'])(.*?)\1/g)].map((m) => m[2]!);
  return read(join(root, "requirements.txt"))?.split("\n").map((l) => l.trim()).filter((l) => /^[A-Za-z0-9]/.test(l));
}

/** The files that pip would install for a project with a build file: its packages, or its modules when it has none. */
function pythonPackage(root: string): File[] | undefined {
  const project = pyproject(root);
  if (project?.project === undefined && project?.tool?.poetry === undefined && !["setup.py", "setup.cfg"].some((f) => existsSync(join(root, f)))) return undefined;
  const isWork = (_: string, name: string): boolean => name.startsWith(".") || FOR_WORK.has(name) || /\.(?:egg-info|dist-info|pyc)$/.test(name);
  const below = (folder: string): File[] => filesBelow(join(root, folder), isWork, `${folder}/`);
  for (const place of ["src", "lib"]) if (existsSync(join(root, place)) && below(place).some((f) => f.path.endsWith(".py"))) return below(place);
  const folders = readdirSync(root).filter((n) => !isWork("", n) && existsSync(join(root, n, "__init__.py")));
  if (folders.length > 0) return folders.flatMap(below);
  return filesBelow(root, (path, name) => isWork(path, name) || statSync(path).isDirectory() || !name.endsWith(".py") || /^(?:setup|conftest|test_.*|.*_test|noxfile|tasks)\.py$/.test(name));
}

// ---------------------------------------------------------------------------

/**
 * The program's own files. Its package manager knows them best. Without that,
 * they are all files of the folder except those that are for the work on it.
 * `out`: what stands there and belongs to nobody or to the other side.
 */
export function ownFiles(root: string, language: "node" | "python" | "other", script: string | undefined, out: ReadonlySet<string>): File[] {
  const isOut = (path: string): boolean => [...out].some((o) => path === o || path.startsWith(o + sep));
  const known = (language === "node" ? packed(root) : language === "python" ? pythonPackage(root) : undefined)?.filter((f) => !isOut(join(root, f.path)));
  const all = (): File[] => filesBelow(root, (path, name) => name.startsWith(".") || FOR_WORK.has(name) || OF_REWA.test(name) || isOut(path));
  if (known === undefined || known.length === 0) return all();
  const own = script === undefined || !statSync(script).isFile() ? undefined : relative(root, script).split(sep).join("/");
  if (own === undefined || known.some((f) => f.path === own) || OF_REWA.test(basename(own))) return known;
  // The command starts a file that the package does not hold: for Node.js that is another program than the one npm packs.
  return language === "node" ? all() : [...known, { path: own, bytes: statSync(script!).size }];
}
