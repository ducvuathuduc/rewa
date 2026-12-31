// What users of a package get. Its manifest says which files are shipped, and
// what these load comes with them. The other files, such as a demo page or a
// benchmark, only help the people who write the package. When a manifest leaves
// open what is shipped, every file counts as shipped.

import { posix } from "node:path";
import { parse as parseToml } from "smol-toml";
import { compiler } from "../compiler.js";

export interface ShippedFrom {
  /** The program files, each with the project files that it loads. */
  uses: ReadonlyMap<string, readonly string[]>;
  /** The text of each file that says what is shipped, by its path. */
  manifests: ReadonlyMap<string, string>;
  /** Files that start the program on a server, such as a Dockerfile. */
  deploys: readonly string[];
  /** Files that somebody asked for. */
  wanted: (path: string) => boolean;
}

/** Whether a file is shipped, by its path from the folder of the manifest. */
type Ships = (path: string) => boolean;
/** The manifest that leaves a file out, if one does. */
type LeftOutBy = (path: string) => string | undefined;
type Json = Record<string, unknown>;

/** Files that say what a package ships, besides the manifests that every part of a scan reads. */
export const SHIPPING = /^(?:\.npmignore|MANIFEST\.in)$/;
const SCRIPT = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;
/** A build makes what is shipped from these folders. */
const SOURCE = /^(?:src|source|sources)\//;

/** The program files that no user gets, each with the manifest that leaves it out. */
export function notShipped({ uses, manifests, deploys, wanted }: ShippedFrom): Map<string, string> {
  const left = new Map<string, string>();
  const read = (dir: string, file: string): string | undefined => manifests.get(posix.join(dir, file));
  const kinds = [
    { files: SCRIPT, by: /(?:^|\/)package\.json$/, leaves: npmPackage },
    { files: /\.py$/, by: /(?:^|\/)(?:pyproject\.toml|setup\.(?:cfg|py))$/, leaves: pythonPackage },
  ];
  for (const { files, by, leaves } of kinds) {
    const dirs = [...new Set([...manifests.keys()].filter((m) => by.test(m)).map((m) => posix.dirname(m)))].sort((a, b) => b.length - a.length);
    const homeOf = (path: string): string | undefined => dirs.find((d) => d === "." || path.startsWith(`${d}/`));
    for (const dir of dirs) {
      const own = [...uses.keys()].filter((p) => files.test(p) && homeOf(p) === dir).map((p) => posix.relative(dir, p));
      const leftOutBy = leaves((file) => read(dir, file), own);
      for (const p of own) {
        const manifest = leftOutBy?.(p);
        if (manifest !== undefined) left.set(posix.join(dir, p), posix.join(dir, manifest));
      }
    }
  }
  for (const path of left.keys()) if (wanted(path) || deploys.some((text) => starts(text, path))) left.delete(path);
  const shipped = [...uses.keys()].filter((p) => !left.has(p));
  for (const p of shipped) for (const u of uses.get(p) ?? []) if (left.delete(u)) shipped.push(u);
  return left;
}

/** Whether these lines name a file, or it as a module: `python benchmark.py`, `gunicorn wsgi:app`. */
function starts(text: string, path: string): boolean {
  const names = [path, path.replace(/\.\w+$/, "").replaceAll("/", ".")].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![\\w.-])(?:${names.join("|")})(?![\\w-])`).test(text);
}

const objectOf = (read: () => unknown): Json => {
  try {
    return (read() ?? {}) as Json;
  } catch {
    return {};
  }
};
const inside = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((v, k) => (typeof v === "object" && v !== null && Object.hasOwn(v, k) ? (v as Json)[k] : undefined), value);
/** Every text in a value, however deep. */
const textsIn = (value: unknown): string[] => (typeof value === "string" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(textsIn) : []);

// ---------------------------------------------------------------------------
// Patterns

/** `lib/{a,b}.js` as `lib/a.js` and `lib/b.js`. */
function withoutBraces(text: string): string[] {
  const m = /\{([^{}]*)\}/.exec(text);
  return m === null ? [text] : m[1]!.split(",").flatMap((x) => withoutBraces(text.slice(0, m.index) + x + text.slice(m.index + m[0].length)));
}

/** A path with stars as Git reads it: without a slash inside it fits in every folder, and a folder stands for all in it. */
function pattern(text: string): RegExp {
  const anywhere = !/^\.?\/|[^/]\/+[^/]/.test(text);
  const path = text.replace(/^\.?\/+|\/+$/g, "").replace(/\*\*\/|\*\*|\*|\?|\[!?[^\]/]+\]|[.+^${}()|\\[\]]/g, (w) => ({ "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" })[w] ?? (w.length > 1 ? w.replace(/^\[!/, "[^") : `\\${w}`));
  return new RegExp(`^${anywhere ? "(?:.*/)?" : ""}${path}(?:/.*)?$`);
}

/** The last pattern that fits decides; one with `!` in front says the opposite. `otherwise`: what holds when none fits. */
function rules(patterns: readonly string[], otherwise: boolean): Ships {
  const all = patterns.flatMap(withoutBraces).map((p) => ({ back: p.startsWith("!"), re: pattern(p.replace(/^!/, "")) }));
  return (path) => ((last) => (last === undefined ? otherwise : last.back === otherwise))(all.filter((r) => r.re.test(path)).at(-1));
}

// ---------------------------------------------------------------------------
// npm

/** What users load or start, each with the files that stand for it. Without a word about it, that is index.js. */
export function entriesOf(json: Json, own: readonly string[]): string[][] {
  const { exports, bin } = json;
  const paths = typeof exports === "object" && exports !== null && Object.keys(exports).some((k) => k.startsWith(".")) ? (exports as Json) : { ".": exports };
  const main = [json.main, json.module, paths["."]].flatMap(textsIn);
  const code = (p: string): boolean => (SCRIPT.test(p) && !/\.d\.[cm]?ts$/.test(p)) || !posix.basename(p).includes(".");
  return [main.length === 0 && own.includes("index.js") ? ["index.js"] : main, ...Object.entries(paths).filter(([k]) => k !== "." && !k.includes("*")).map(([, v]) => textsIn(v)), ...textsIn(bin).map((b) => [b])].map((of) => of.filter(code)).filter((of) => of.length > 0);
}

const ENDS = ["", ".js", ".cjs", ".mjs", ".ts", ".tsx", ".cts", ".mts", "/index.js", "/index.ts"];

/** The files of the project behind each thing that users load or start: itself, or what a build makes it from, by its name: `bin/tool.ts` or `src/bin/tool.ts` for `dist/bin/tool.js`. */
function filesBehind(json: Json, own: readonly string[]): { of: string[][]; built: boolean; filesOf: (path: string) => string[] } {
  const at = (path: string): string[] => ENDS.map((end) => path + end).filter((f) => own.includes(f));
  const sourcesOf = (path: string): string[] => {
    const parts = path.replace(/\.[cm]?js$/, "").split("/");
    return parts.slice(1).map((_, i) => parts.slice(i + 1).join("/")).map((bare) => [bare, `src/${bare}`, `source/${bare}`, `sources/${bare}`].flatMap(at)).find((f) => f.length > 0) ?? [];
  };
  const filesOf = (p: string): string[] => ((there) => (there.length > 0 ? there.slice(0, 1) : sourcesOf(posix.normalize(p))))(at(posix.normalize(p)));
  const entries = entriesOf(json, own);
  return { of: entries.map((of) => of.flatMap(filesOf)), built: entries.flat().some((p) => at(posix.normalize(p)).length === 0), filesOf };
}

/** Whether a file is, or may be, what a published package gives to users. A page that loads such a file only shows the package. */
export function isGiven(manifest: string, own: readonly string[]): Ships {
  const json = objectOf(() => JSON.parse(manifest));
  if (json.private === true) return () => false;
  const { of } = filesBehind(json, own);
  return (path) => of.some((files) => files.includes(path)) || (of.some((files) => files.length === 0) && SOURCE.test(path));
}

function npmPackage(read: (file: string) => string | undefined, own: readonly string[]): LeftOutBy | undefined {
  const [json, ignored] = [objectOf(() => JSON.parse(read("package.json")!)), read(".npmignore")];
  const listed = Array.isArray(json.files) ? json.files.filter((f): f is string => typeof f === "string") : undefined;
  if (json.private === true || (listed === undefined && ignored === undefined)) return undefined;
  // Whoever writes this means the whole folder, although npm may ship nothing for it. So nothing is left out.
  if (listed?.some((f) => /^(?:\.?\/)?\.?$/.test(f)) === true) return undefined;
  const { of: entries, built, filesOf } = filesBehind(json, own);
  // A bundle often has another name than the source of the package. When one of the others is made from a file that nobody can tell, or there is no folder for sources, only the build knows which files it takes.
  if (entries.length === 0 || entries.some((of, i) => of.length === 0 && (i > 0 || !own.some((p) => SOURCE.test(p))))) return undefined;
  const always = new Set([...entries.flat(), ...(typeof json.browser === "string" ? filesOf(json.browser) : [])]);
  const commands = inside(json, "directories", "bin");
  const chosen = [listed === undefined ? rules(linesOf(ignored!), true) : rules(listed, false), rules(typeof commands === "string" ? [posix.join("/", commands)] : [], false), built ? compiledFiles(read("tsconfig.build.json") ?? read("tsconfig.json")) : () => false];
  return (p) => (always.has(p) || SOURCE.test(p) || chosen.some((ships) => ships(p)) ? undefined : listed === undefined ? ".npmignore" : "package.json");
}

/** What the TypeScript compiler makes the shipped files from. Settings that only check types make none. */
function compiledFiles(text: string | undefined): Ships {
  const json = text === undefined ? undefined : (compiler().parseConfigFileTextToJson("tsconfig.json", text).config as Json | undefined);
  if (json === undefined || inside(json, "compilerOptions", "noEmit") === true) return () => false;
  const list = (value: unknown): string[] => textsIn(value).map((p) => posix.join("/", p));
  const [below, taken, left] = [list(inside(json, "compilerOptions", "rootDir")), [json.include, json.files].flatMap(list), list(json.exclude)];
  const [inRoot, ships, kept] = [rules(below, below.length === 0), rules(taken, taken.length === 0), rules(left, true)];
  return (path) => /\.[cm]?tsx?$/.test(path) && (below[0] === "/" || inRoot(path)) && ships(path) && kept(path);
}

const linesOf = (text: string): string[] => text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"));

// ---------------------------------------------------------------------------
// Python

function pythonPackage(read: (file: string) => string | undefined, own: readonly string[]): LeftOutBy | undefined {
  const project = objectOf(() => parseToml(read("pyproject.toml") ?? ""));
  const builder = String(inside(project, "build-system", "build-backend") ?? "");
  const byName = (name: unknown): Ships | undefined => (typeof name === "string" ? packageCalled(name, own) : undefined);
  const byProject = (ships: Ships | undefined): LeftOutBy | undefined => (ships === undefined ? undefined : (path) => (ships(path) ? undefined : "pyproject.toml"));
  if (/^hatch/.test(builder)) return byProject(hatch({ ...(inside(project, "tool", "hatch", "build") as Json), ...(inside(project, "tool", "hatch", "build", "targets", "wheel") as Json) }, byName(inside(project, "project", "name"))));
  if (/^poetry/.test(builder)) return byProject(poetry(inside(project, "tool", "poetry"), byName(inside(project, "project", "name") ?? inside(project, "tool", "poetry", "name"))));
  if (/^flit/.test(builder)) return byProject(byName(inside(project, "tool", "flit", "module", "name") ?? inside(project, "project", "name")));
  if (/^uv_build/.test(builder)) return byProject(byName(inside(project, "tool", "uv", "build-backend", "module-name") ?? inside(project, "project", "name")));
  if (builder !== "" && !/^setuptools/.test(builder)) return undefined;
  const said = [{ file: "pyproject.toml", ...setuptools(inside(project, "tool", "setuptools")) }, { file: "setup.cfg", ...setupCfg(read("setup.cfg") ?? "") }, { file: "setup.py", ...setupPy(read("setup.py") ?? "") }].find((s) => s.packages !== undefined || s.find !== undefined || s.modules !== undefined);
  if (said === undefined) return undefined;
  const [ships, kept] = [listedPackages(said, own), manifestIn(read("MANIFEST.in") ?? "")];
  return (path) => (!ships(path) ? said.file : kept(path) ? undefined : "MANIFEST.in");
}

/** The folder or the module with the name of the project, which most builders ship when nothing else is said. */
function packageCalled(name: string, own: readonly string[]): Ships | undefined {
  const plain = (s: string): string => s.replace(/[-_.]+/g, "_").toLowerCase();
  const ships: Ships = (path) => ((first) => plain(first) === plain(name))(path.replace(/^src\//, "").replace(/\.py$/, "").split("/")[0]!);
  return own.some(ships) ? ships : undefined;
}

function hatch(said: Json, named: Ships | undefined): Ships | undefined {
  const [only, include, exclude] = [[said.packages, said["only-include"]].flatMap(textsIn), textsIn(said.include), textsIn(said.exclude)];
  const added = rules(Object.keys((said["force-include"] as Json | undefined) ?? {}).map((p) => posix.join("/", p)), false);
  const ships = only.length > 0 ? rules(only.map((p) => `/${p}`), false) : include.length > 0 ? rules(include, false) : named;
  const kept = rules(exclude, true);
  return ships === undefined ? undefined : (path) => added(path) || (ships(path) && kept(path));
}

function poetry(said: unknown, named: Ships | undefined): Ships | undefined {
  const list = (key: string): string[] => ((v) => (Array.isArray(v) ? v : []))(inside(said, key)).flatMap((p: unknown) => (typeof p === "string" ? [p] : typeof inside(p, "include") === "string" ? [posix.join(String(inside(p, "from") ?? ""), String(inside(p, "include")))] : textsIn(inside(p, "path"))));
  const packages = list("packages");
  const [ships, more, kept] = [packages.length > 0 ? rules(packages.map((p) => `/${p}`), false) : named, rules(list("include"), false), rules(list("exclude"), true)];
  return ships === undefined ? undefined : (path) => more(path) || (ships(path) && kept(path));
}

/** What a project says to setuptools, wherever it says it. */
interface Setup {
  /** Packages by name, such as `shop.api`. */
  packages?: string[];
  /** Every package below these folders. */
  find?: { where: string[]; include: string[]; exclude: string[]; marked: boolean };
  modules?: string[];
  /** Files that are installed as commands. */
  scripts?: string[];
  /** The folders of packages by their name; "" is for all others. */
  dirs: Record<string, string>;
}

const found = (o: { where?: string[]; include?: string[]; exclude?: string[]; marked: boolean }): Setup["find"] => ({ where: o.where?.length ? o.where : ["."], include: o.include?.length ? o.include : ["*"], exclude: o.exclude ?? [], marked: o.marked });

function setuptools(said: unknown): Setup {
  const [packages, modules, find] = [inside(said, "packages"), inside(said, "py-modules"), inside(said, "packages", "find")];
  const list = (key: string): string[] => textsIn(inside(find, key));
  return {
    ...(Array.isArray(packages) ? { packages: textsIn(packages) } : {}), ...(Array.isArray(modules) ? { modules: textsIn(modules) } : {}),
    ...(find === undefined ? {} : { find: found({ where: list("where"), include: list("include"), exclude: list("exclude"), marked: inside(find, "namespaces") === false }) }),
    scripts: textsIn(inside(said, "script-files")),
    dirs: (inside(said, "package-dir") ?? {}) as Record<string, string>,
  };
}

function setupCfg(text: string): Setup {
  /** The values of one setting, on one line or on several below it. */
  const list = (section: string, key: string): string[] | undefined => {
    const own = text.split(/^\[/m).find((s) => s.startsWith(`${section}]`));
    return new RegExp(`^${key}[ \\t]*=(.*(?:\\r?\\n[ \\t]+.*)*)`, "m").exec(own ?? "")?.[1]!.split(/[,\n]/).map((v) => v.trim()).filter((v) => v !== "" && !v.startsWith("#"));
  };
  const [packages, modules] = [list("options", "packages"), list("options", "py_modules")];
  const of = "options.packages.find";
  const search = packages?.length === 1 ? /^find(_namespace)?:$/.exec(packages[0]!) : null;
  return {
    ...(search !== null ? { find: found({ where: list(of, "where") ?? [], include: list(of, "include") ?? [], exclude: list(of, "exclude") ?? [], marked: search[1] === undefined }) } : packages === undefined ? {} : { packages }),
    ...(modules === undefined ? {} : { modules }),
    scripts: list("options", "scripts") ?? [],
    dirs: Object.fromEntries((list("options", "package_dir") ?? []).map((l) => l.split("=").map((s) => s.trim())).filter((l) => l.length === 2) as [string, string][]),
  };
}

/** Reads what stands in setup.py as plain texts. A value that the script works out stays unknown. */
function setupPy(text: string): Setup {
  const code = text.replace(/#[^\n]*/g, "");
  const texts = (s: string | undefined): string[] | undefined => (s === undefined ? undefined : [...s.matchAll(/(["'])(.*?)\1/g)].map((m) => m[2]!));
  const list = (key: string, from = code): string[] | undefined => texts(new RegExp(`\\b${key}\\s*=\\s*[[(]((?:\\s*["'][^"']*["']\\s*,?)*)\\s*[\\])]`).exec(from)?.[1]);
  const search = /\bpackages\s*=\s*(?:\w+\.)?find_(namespace_)?packages\s*\(((?:[^()]|\([^()]*\))*)\)/.exec(code);
  const [packages, modules, scripts] = [list("packages"), list("py_modules"), list("scripts")];
  /** The script works out a part of a list: `packages = ["shop"] + more`, `packages.append("shop.api")`. */
  const grows = /\b(?:packages|py_modules|scripts)\s*(?:\+=|\.(?:append|extend|insert)\b|=\s*(?:\[[^\]]*\]|\([^()]*\)|[\w.]+\((?:[^()]|\([^()]*\))*\))\s*\+)/.test(code);
  // Beside a list that nobody can read, the others alone say too little.
  if (grows || (packages === undefined && search === null && /\bpackages\s*=/.test(code)) || (scripts === undefined && /\bscripts\s*=/.test(code))) return { dirs: {} };
  const where = /^\s*(?:where\s*=\s*)?["']([^"']+)["']/.exec(search?.[2] ?? "")?.[1] ?? /\bwhere\s*=\s*["']([^"']+)["']/.exec(search?.[2] ?? "")?.[1];
  return {
    ...(search !== null ? { find: found({ where: where === undefined ? [] : [where], include: list("include", search[2]) ?? [], exclude: list("exclude", search[2]) ?? [], marked: search[1] === undefined }) } : packages === undefined ? {} : { packages }),
    ...(modules === undefined ? {} : { modules }),
    scripts: scripts ?? [],
    dirs: Object.fromEntries([...(/\bpackage_dir\s*=\s*\{([^{}]*)\}/.exec(code)?.[1] ?? "").matchAll(/["']([^"']*)["']\s*:\s*["']([^"']*)["']/g)].map((m) => [m[1]!, m[2]!])),
  };
}

function listedPackages({ packages = [], find, modules = [], scripts = [], dirs }: Setup, own: readonly string[]): Ships {
  /** The path of a package or a module: `shop.api` in `src` is `src/shop/api`. */
  const placeOf = (name: string): string => {
    const [near = ""] = Object.keys(dirs).filter((d) => d !== "" && (name === d || name.startsWith(`${d}.`))).sort((a, b) => b.length - a.length);
    return posix.join(dirs[near] ?? "", name.slice(near === "" ? 0 : near.length + 1).replaceAll(".", "/"));
  };
  const [folders, files] = [new Set(packages.map(placeOf)), new Set([...modules.map((m) => `${placeOf(m)}.py`), ...scripts.map((s) => posix.normalize(s))])];
  const among = (names: readonly string[], name: string): boolean => names.some((n) => new RegExp(`^${n.replace(/[.+^${}()|\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`).test(name));
  const isPackage = (where: string, name: string): boolean => name.split(".").every((_, i, all) => own.includes(posix.join(where, ...all.slice(0, i + 1), "__init__.py")));
  const isFound = (dir: string): boolean =>
    find !== undefined && find.where.some((where) => {
      const name = posix.relative(where, dir).replaceAll("/", ".");
      return name !== "" && !name.startsWith("..") && among(find.include, name) && !among(find.exclude, name) && (!find.marked || isPackage(where, name));
    });
  return (path) => files.has(path) || folders.has(posix.dirname(path)) || isFound(posix.dirname(path));
}

/** The files that MANIFEST.in does not take out again. The last line that names a file decides. */
function manifestIn(text: string): Ships {
  const lines = linesOf(text.replace(/\\\r?\n/g, " ")).map((l) => l.split(/\s+/));
  const all = lines.flatMap(([command = "", ...of]): string[] => {
    const back = /^(?:include|graft|recursive-include|global-include)$/.test(command) ? "!" : "";
    if (/^(?:exclude|include|prune|graft)$/.test(command)) return of.map((p) => `${back}/${p}`);
    if (/^global-/.test(command)) return of.map((p) => `${back}${p}`);
    return /^recursive-/.test(command) ? of.slice(1).map((p) => `${back}/${of[0]!}/**/${p}`) : [];
  });
  return rules(all, true);
}
