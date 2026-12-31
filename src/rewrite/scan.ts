// What a project holds before somebody rewrites it: its source files with
// their language, their size and the project files each one uses; its tests;
// the files that stay as they are; and what it ships (a library, commands,
// an HTTP service, pages). Files are only read. Nothing here runs or needs a
// compiler, so a project of any size and state can be scanned.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { KITS } from "../adapters/lang/kits.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { SHIPPING, isGiven, notShipped } from "./shipped.js";

export interface SourceFile {
  /** Relative to the project, "/" separators. */
  path: string;
  language: string;
  /** Lines that hold more than white space. */
  lines: number;
  /** Project files this one uses. */
  uses: string[];
  /** Packages from outside the project, by the name in its manifest. */
  packages: string[];
  /** The ones among them that it goes on without: it only tries to load them. */
  optional?: string[];
  /** A command, a service or the program begins here, and no other file uses it. */
  starts?: true;
  /** Folder of its module, the nearest one with a manifest, when that is not the project itself. */
  home?: string;
  /** A page of HTML loads it, or it lies beside such a page and nothing uses it. */
  page?: true;
}

export type PartKind = "library" | "command" | "service" | "web" | "desktop" | "mobile";

/** Something the project ships, and with it a way to compare the finished rewrite. */
export interface Part {
  kind: PartKind;
  name: string;
  /** Folder of its manifest, "" for the project itself. */
  dir: string;
  /** What in the project says so, for example a dependency or a file. */
  why: string;
  /** A command: the source file in which it begins, and the function there that the manifest names. */
  file?: string;
  calls?: string;
}

export interface Project {
  /** What the manifest of the project calls it. */
  name?: string;
  files: SourceFile[];
  /** Test files, and the project files each one uses. */
  tests: { path: string; uses: string[] }[];
  /** Folders of pages, pictures, styles and data, with their number of files. */
  assets: { dir: string; files: number }[];
  parts: Part[];
  /** Code that is no part of what the project ships: generated, helpers of its developers, unreadable. */
  leftOut: { path: string; files: number; why: string }[];
  /** Files that may hold code in a language REWA does not know. */
  unknown?: string[];
  /** The text of every source file of the program. */
  texts?: ReadonlyMap<string, string>;
  /** The same for scripts, job files, database files and Compose files, which only say how parts of the project work together. */
  scripts?: ReadonlyMap<string, string>;
}

/** More source files than this are most often a wrong folder. Whoever names a part of the project means it. */
export const MAX_FILES = 40_000;
const MAX_FILE = 2 * 2 ** 20;
const SKIP_DIRS = new Set(["node_modules", "bower_components", "vendor", "third_party", "obj", "__pycache__", "site-packages", "Pods", "DerivedData"]);
/** What tools write beside a project. Inside its source folder these are names like any other. */
const OUTPUT_DIRS = new Set(["dist", "build", "out", "target", "coverage", "_build", "deps"]);
/** A folder that holds no source of the project. `bin` is where .NET builds, and where a Node project keeps its commands. */
function skipped(root: string, path: string, beside: readonly string[]): boolean {
  const name = posix.basename(path);
  if (name.startsWith(".") || SKIP_DIRS.has(name)) return true;
  if (name === "bin") return beside.some((n) => n === "obj" || /\.(?:cs|vb|fs)proj$/.test(n));
  if (name === "env" || name === "venv") return existsSync(join(root, path, "pyvenv.cfg"));
  return OUTPUT_DIRS.has(name) && !/(^|\/)src\//.test(path);
}
/** The files that Git keeps or would keep; undefined outside a repository, or when Git ignores the whole folder. */
function keptByGit(root: string): ((path: string) => boolean) | undefined {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const kept = new Set(out.split("\0"));
    // A submodule is one entry of the list: its files are part of the project.
    const modules = existsSync(join(root, ".gitmodules")) ? [...readFileSync(join(root, ".gitmodules"), "utf8").matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)].map((m) => `${m[1]!}/`) : [];
    return kept.size < 2 ? undefined : (path) => kept.has(path) || modules.some((m) => path.startsWith(m));
  } catch {
    return undefined;
  }
}

const COMPILED = /^((?:.*\/)?)(?:lib|es|esm|cjs|umd|commonjs|module)\/(.+)\.[cm]?js$/;
/** The source that a compiled script was made from: `src/cli/run.ts` for `lib/cli/run.js`. */
export const sourceOf = (path: string, has: (path: string) => boolean): string | undefined => {
  const m = COMPILED.exec(path);
  return m === null ? undefined : ["ts", "tsx", "mts", "js", "jsx", "mjs", "coffee"].map((end) => `${m[1]}src/${m[2]}.${end}`).find(has);
};

/** Scripts in `lib` that a build made from `src`: most files there have the same name in both. */
function compiled(paths: readonly string[], has: (path: string) => boolean): Set<string> {
  const folders = groupBy(paths.filter((p) => COMPILED.test(p)), (p) => p.slice(0, p.length - COMPILED.exec(p)![2]!.length - posix.extname(p).length));
  return new Set([...folders.values()].flatMap((all) => (all.filter((p) => sourceOf(p, has) !== undefined).length * 10 >= all.length * 6 ? all : [])));
}

/** Scripts and settings of the build, not part of the program. */
const TOOLING = /(^|\/)(?:[\w.-]+\.config\.[cm]?[jt]s|[Gg]runtfile\.\w+|[Gg]ulpfile\.\w+|[Jj]akefile\.\w+|setup\.py|conftest\.py|build\.rs|noxfile\.py|Rakefile|Makefile\.\w+|package-info\.java|module-info\.java)$|\.d\.[cm]?ts$|\.min\.js$/;
const TOOL_DIR = /(^|\/)(?:scripts|tools|bench|benchmarks?|benchsuite|perf|sandbox|playground|fuzz(?:ing)?|examples?|samples?|docs?|demos?|_*fixtures?_*|_*mocks?_*)\//;
/** Folders of a Java package say nothing about their use: `org/springframework/samples/petclinic`. */
const tooling = (path: string): boolean => TOOLING.test(path) || TOOL_DIR.test(path.replace(/((?:^|\/)src\/main\/)(?:java|kotlin|scala)\/.*\//, "$1"));
const GENERATED = /^.{0,400}(?:@generated|DO NOT EDIT|Code generated by|auto-?generated)/is;
const ASSET = /\.(?:html?|css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|mp3|mp4|webm|ogg|wav|pdf|ejs|hbs|handlebars|mustache|pug|jade|eta|njk|liquid|erb|haml|slim|twig|blade\.php|cshtml|razor|jinja2?|j2|tmpl|gotmpl|gohtml|po|mo|ftl|strings|resx|csv|tsv|sql|graphql|gql|proto|xsd|wsdl)$/i;
/** Notes, settings and data, which say nothing about what a program does. */
const PLAIN_FILE = /^[^.]*$|\.(?:mdx?|rst|adoc|txt|jsonc?|jsonl|json5|ya?ml|toml|ini|cfg|conf|config|properties|xml|lock|sum|work|log|map|snap|pem|crt|key|patch|diff|orig|bak|example|sample|iml|editorconfig|sln|slnx|props|targets|cmake|gradle|zip|gz|tgz|tar|jar|dll|so|exe|bin|dat|db|sqlite|parquet|xlsx?|docx?|pptx?|ipynb|icns|bmp|psd|ai|fig)$/i;
const SCRIPT = /\.(?:sql|sh|bash|bat|cmd|jcl|ps1)$|(?:^|\/)(?:docker-)?compose[\w.-]*\.ya?ml$|(?:^|\/)(?:Dockerfile|Makefile|Procfile)[\w.-]*$/i;
const DATA_DIR = /(?:^|\/)(?:public|static|assets|templates|views|locales?|i18n|resources|data|content|images|fonts|styles)\//;
/** The folders in front of the one that holds data. */
const before = (path: string): string => ((at) => (at < 0 ? path : path.slice(0, at + 1)))(path.search(DATA_DIR));
/** Scripts a page loads by address: they belong to the page. */
const PAGE_SCRIPT = /(?:^|\/)(?:public|static|assets|wwwroot|htdocs)\/.+\.[cm]?js$/;

interface Language {
  id: string;
  file: RegExp;
  test: RegExp;
}
const SCRIPT_TEST = /(^|\/)(?:tests?|__tests__|specs?|e2e|cypress|playwright)\/|[._-](?:test|spec|e2e|cy)\.[cm]?[jt]sx?$|(^|\/)tests?\.[cm]?[jt]sx?$/i;
const ANY_TEST = /(^|\/)(?:tests?|specs?)\/|(?:Tests?|Specs?|_test|_spec)\.\w+$/;

/** Every language a project may be written in. REWA compares functions for the registered ones and finished programs for all. */
const LANGUAGES: readonly Language[] = [
  { id: "typescript", file: /\.[cm]?tsx?$|\.(?:vue|svelte|astro)$/, test: SCRIPT_TEST },
  { id: "javascript", file: /\.[cm]?jsx?$/, test: SCRIPT_TEST },
  ...KITS.filter((k) => k.id !== "cpp").map(({ id, file, test }) => ({ id, file, test })),
  { id: "cpp", file: /\.(?:cc|cpp|cxx|c\+\+|hh|hpp|hxx|h\+\+|ipp|tpp)$/i, test: ANY_TEST },
  { id: "c", file: /\.[ch]$/, test: ANY_TEST },
  { id: "swift", file: /\.swift$/, test: ANY_TEST },
  { id: "scala", file: /\.scala$/, test: ANY_TEST },
  { id: "elixir", file: /\.exs?$/, test: ANY_TEST },
  { id: "lua", file: /\.lua$/, test: ANY_TEST },
  { id: "perl", file: /\.p[lm]$/, test: /\.t$|(^|\/)t\// },
  { id: "powershell", file: /\.psm?1$/, test: /\.Tests\.ps1$/i },
  { id: "objective-c", file: /\.mm?$/, test: ANY_TEST },
  { id: "zig", file: /\.zig$/, test: ANY_TEST },
  { id: "haskell", file: /\.hs$/, test: ANY_TEST },
  { id: "visual-basic", file: /\.(?:vb|bas|frm)$/i, test: ANY_TEST },
  { id: "fortran", file: /\.f(?:90|95|03|08|or)?$/i, test: ANY_TEST },
  { id: "cobol", file: /\.(?:cob|cbl|cpy)$/i, test: ANY_TEST },
  { id: "pascal", file: /\.(?:pas|dpr)$/i, test: ANY_TEST },
];

const languageOf = (path: string): Language | undefined => LANGUAGES.find((l) => l.file.test(path));
const inTests = (l: Language, path: string): boolean => l.test.test(path) || /(^|\/)(?:tests?|__tests__|specs?)\//.test(path);

/** Files that are opened at the same time. Most of the time a computer checks each file that is opened, and it can check several. */
const AT_ONCE = 32;

/** How the reason of code begins that no user of the package gets. */
export const UNSHIPPED = "users of the package do not get this code";
/** Files that say how the program is started on a server. */
const DEPLOYS = /(?:^|\/)(?:(?:docker-)?compose[\w.-]*\.ya?ml|(?:Dockerfile|Procfile)[\w.-]*)$/i;

/**
 * Reads the project in `root`; `except` are files and folders, relative to it, that hold the rewrite or belong to its checks. `most`: how many source files it may have.
 * `wanted`: leave out what users of a package do not get, except these files and folders. "" is everything.
 */
export async function scanProject(root: string, except: readonly string[] = [], most = MAX_FILES, wanted?: readonly string[]): Promise<Project> {
  const texts = new Map<string, string>();
  const manifests = new Map<string, string>();
  const aside = new Map<string, string[]>();
  const leave = (path: string, why: string): void => void aside.set(why, [...(aside.get(why) ?? []), path]);
  const assets = new Map<string, number>();
  const asset = (dir: string, path: string): void => {
    // Pages and pictures of the tests, the examples and the manual are no part of the program.
    if (!/(?:^|\/)(?:tests?|__tests__|specs?|e2e|testdata)\//.test(before(path)) && !TOOL_DIR.test(before(path))) assets.set(dir, (assets.get(dir) ?? 0) + 1);
  };
  const kept = keptByGit(root);
  const [code, settings, unknown, scripts, shipping, pages]: string[][] = [[], [], [], [], [], []];
  const visit = (dir: string, depth: number): void => {
    const entries = readdirSync(join(root, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    const names = entries.map((e) => e.name);
    for (const e of entries) {
      const path = posix.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 24 && !skipped(root, path, names) && !except.includes(path)) visit(path, depth + 1);
        continue;
      }
      if (e.isFile() && SHIPPING.test(e.name)) {
        shipping!.push(path);
        continue;
      }
      if (!e.isFile() || e.name.startsWith(".") || except.includes(path)) continue;
      if (/\.html?$/i.test(e.name) && !tooling(path)) pages!.push(path);
      const language = languageOf(path);
      if (kept?.(path) === false) {
        if (language !== undefined) leave(path, "Git ignores these files: they are built from others or belong to this computer");
        continue;
      }
      if (SCRIPT.test(path)) scripts!.push(path);
      const manifest = MANIFEST.test(e.name);
      if (manifest) settings!.push(path);
      else if (language === undefined && (ASSET.test(e.name) || DATA_DIR.test(path))) asset(dir, path);
      else if (language === undefined && !PLAIN_FILE.test(e.name)) unknown!.push(path);
      if (language === undefined || /\.csproj$|(^|\/)Cargo\.toml$/.test(path)) continue;
      if (PAGE_SCRIPT.test(path)) asset(dir, path);
      else code!.push(path);
      if (code!.length > most) throw new CliStop(2, `the project has more than ${most.toLocaleString("en-US")} source files. Begin with one of its folders: --only <folder>`);
    }
  };
  visit("", 0);
  const texted = async (paths: readonly string[]): Promise<[string, string | undefined][]> => ((read) => paths.map((path, i) => [path, read[i]]))(await readAll(root, paths));
  for (const [path, text] of await texted(settings!)) manifests.set(path, text ?? "");
  for (const [path, text] of await texted(code!)) {
    if (text === undefined) leave(path, "larger than 2 MB or not text");
    else if (GENERATED.test(text)) leave(path, "generated by a tool: generate it again for the new code");
    else texts.set(path, text);
  }
  for (const path of compiled([...texts.keys()], (p) => texts.has(p))) {
    leave(path, "these are compiled from the files in src");
    texts.delete(path);
  }

  const forTools = settingsOfTools(texts, manifests);
  const helps = (p: string): boolean => tooling(p) || forTools.has(p);
  const candidates = [...texts.keys()].filter((p) => !helps(p) && !inTests(languageOf(p)!, p));
  for (const p of texts.keys()) if (helps(p) && !inTests(languageOf(p)!, p) && !/\.d\.[cm]?ts$|-info\.java$/.test(p)) leave(p, "these help the developers of the project, users do not get them");
  const tests = [...texts.keys()].filter((p) => inTests(languageOf(p)!, p) && !/(^|\/)_*(?:fixtures?|mocks?)_*\//.test(p));
  // Every folder of a C++ project has a CMakeLists.txt, and settings of a tool make no module.
  const homeOf = nearest([...manifests.keys()].filter((m) => !/config[\w.]*\.json$|CMakeLists\.txt$/.test(m)));
  const uses = createResolver(texts, manifests, new Set(candidates), homeOf);
  const found = new Map(candidates.map((path) => [path, uses(path)]));
  const said = new Map((await texted(scripts!)).flatMap(([path, text]) => (text === undefined ? [] : [[path, text] as const])));
  if (wanted !== undefined) {
    const rules = (await texted(shipping!)).map(([path, text]) => [path, text ?? ""] as const);
    const left = notShipped({ uses: new Map([...found].map(([path, { files }]) => [path, files])), manifests: new Map([...manifests, ...rules]), deploys: [...said].filter(([path]) => DEPLOYS.test(path)).map(([, text]) => text), wanted: (path) => wanted.some((d) => d === "" || path === d || path.startsWith(`${d}/`)) });
    for (const [path, manifest] of left) {
      found.delete(path);
      if (linesOf(texts.get(path)!) > 0) leave(path, `${UNSHIPPED}: ${manifest} leaves it out, and nothing that is shipped loads it`);
    }
  }
  const program = [...found.keys()];
  // Pictures and styles beside code that nobody gets belong to it.
  const folders = new Set(program.map((p) => posix.dirname(p)));
  for (const p of candidates) if (!found.has(p) && !folders.has(posix.dirname(p))) assets.delete(posix.dirname(p));
  const loading = (await texted(pages!)).map(([path, text]) => ({ dir: posix.dirname(path), scripts: scriptsOf(path, text ?? "", (p) => found.has(p)) })).filter((p) => p.scripts.length > 0);
  const used = new Set([...found].flatMap(([path, { files }]) => files.filter((f) => f !== path)));
  const parts = partsOf(program, texts, manifests);
  /** A page may only show the package that it lies in, as the demo page of a library does. */
  const givenBy = new Map<string, (path: string) => boolean>();
  const shown = (path: string): boolean => {
    const home = homeOf(path);
    const manifest = manifests.get(posix.join(home, "package.json"));
    if (manifest !== undefined && !givenBy.has(home)) givenBy.set(home, isGiven(manifest, program.filter((p) => homeOf(p) === home).map((p) => posix.relative(home, p))));
    return givenBy.get(home)?.(posix.relative(home, path)) === true;
  };
  const byPages = new Set(loading.flatMap((p) => p.scripts).filter((path) => !shown(path)));
  /** Folders that hold a page and what belongs to it, but no part of its own. */
  const beside = loading.map((p) => p.dir).filter((dir) => dir !== "." && !parts.some((p) => p.dir === dir));
  const listed = new Set(parts.flatMap((p) => (p.file === undefined || p.calls !== undefined ? [] : [p.file])));
  /** A module with a function that starts a command: the command gets a file of its own, and this one stays a module. */
  const modules = new Set(parts.flatMap((p) => (p.calls === undefined ? [] : [p.file!])));
  const files = program.map((path): SourceFile => {
    const language = languageOf(path)!.id;
    const text = texts.get(path)!;
    const home = homeOf(path);
    const starts = !used.has(path) && !modules.has(path) && (/^#!/.test(text) || listed.has(path) || beginsHere(language, path, text) || LISTENS[language]?.test(text) === true);
    return {
      path,
      language,
      lines: linesOf(text),
      uses: found.get(path)!.files.filter((f) => f !== path),
      packages: found.get(path)!.packages,
      ...(found.get(path)!.optional.length === 0 ? {} : { optional: found.get(path)!.optional }),
      ...(starts ? { starts: true as const } : {}),
      ...(home === "" ? {} : { home }),
      ...(byPages.has(path) || (!starts && !used.has(path) && beside.some((dir) => path.startsWith(`${dir}/`))) ? { page: true as const } : {}),
    };
  });
  const own = new Set(program);
  const name = nameIn(manifests);
  return {
    ...(name === undefined ? {} : { name }),
    files,
    tests: tests.map((path) => ({ path, uses: uses(path).files.filter((f) => own.has(f)) })),
    assets: folded(assets),
    parts,
    leftOut: [...aside].flatMap(([why, paths]) => [...groupBy(paths, (p) => p.split("/").slice(0, -1).slice(0, 2).join("/") || p)].map(([path, all]) => ({ path: all.length === 1 ? all[0]! : path, files: all.length, why }))),
    unknown: unknown!,
    scripts: said,
    texts: new Map(program.map((path) => [path, texts.get(path)!])),
  };
}

/** The project files that a page of HTML loads. An address that begins with a slash is one below the folder of the page. */
const scriptsOf = (page: string, text: string, has: (path: string) => boolean): string[] => [...text.matchAll(/<script\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)].map((m) => posix.join(posix.dirname(page), m[1]!.replace(/[?#].*$/, ""))).filter(has);

/** Tools of developers that have their settings in package.json. */
const TOOL_KEY = /^(?:tap|jest|nyc|c8|ava|mocha|vitest|jasmine|karma|cypress|babel|eslintConfig|xo|standard|prettier|stylelint|lint-staged|husky|size-limit|release|commitlint|tsd)$/;

/** Source files that such settings name, for example a coverage map, and that no other code loads. */
function settingsOfTools(texts: ReadonlyMap<string, string>, manifests: ReadonlyMap<string, string>): Set<string> {
  const said = (value: unknown): string[] => (typeof value === "string" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(said) : []);
  const named = [...manifests].filter(([p]) => posix.basename(p) === "package.json").flatMap(([p, text]) => {
    const json = looseJson(text) ?? {};
    const own = new Set(["main", "module", "browser", "bin", "exports", "files"].flatMap((k) => said(json[k])).map((f) => posix.join(posix.dirname(p), f)));
    return Object.entries(json).filter(([key]) => TOOL_KEY.test(key)).flatMap(([, value]) => said(value)).map((f) => posix.join(posix.dirname(p), f.replace(/^<rootDir>\//, ""))).filter((f) => texts.has(f) && !own.has(f));
  });
  const loaded = (path: string): boolean => {
    const name = new RegExp(`["'\`](?:[^"'\`\\n]*/)?${posix.basename(path).replace(/\.\w+$/, "").replace(/[^\w-]/g, "\\$&")}(?:\\.\\w+)?["'\`]`);
    return [...texts].some(([p, text]) => p !== path && !tooling(p) && !inTests(languageOf(p)!, p) && name.test(text));
  };
  return new Set(named.filter((f) => !loaded(f)));
}

/** The name in a manifest of the project itself. */
function nameIn(manifests: ReadonlyMap<string, string>): string | undefined {
  const json = looseJson(manifests.get("package.json") ?? "");
  if (typeof json?.name === "string") return json.name;
  for (const file of ["pyproject.toml", "Cargo.toml", "pubspec.yaml"]) {
    const found = /^\s*name\s*[=:]\s*["']?([\w.-]+)/m.exec(manifests.get(file) ?? "")?.[1];
    if (found !== undefined) return found;
  }
  return /^module\s+(\S+)/m.exec(manifests.get("go.mod") ?? "")?.[1]?.split("/").at(-1);
}

/** The nearest folder at or above a file that holds one of these files, "" for the project. */
function nearest(files: readonly string[]): (path: string) => string {
  const dirs = new Set(files.map((f) => posix.dirname(f)));
  return (path) => {
    for (let dir = posix.dirname(path); dir !== "."; dir = posix.dirname(dir)) if (dirs.has(dir)) return dir;
    return "";
  };
}

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  return out;
}

/** The text of each file, undefined for one that is very large or no text. */
async function readAll(root: string, paths: readonly string[]): Promise<(string | undefined)[]> {
  const out: (string | undefined)[] = [];
  let at = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let i = at++; i < paths.length; i = at++) {
      const full = join(root, paths[i]!);
      if ((await lstat(full)).size > MAX_FILE) continue;
      const bytes = await readFile(full);
      if (!bytes.includes(0)) out[i] = bytes.toString("utf8").replace(/^\uFEFF/, "");
    }
  }));
  return out;
}

const linesOf = (text: string): number => text.split("\n").filter((l) => l.trim() !== "").length;

/** Asset folders with one level below the folder that holds data: `web/public/icons/16` counts for `web/public/icons`. */
function folded(assets: ReadonlyMap<string, number>): Project["assets"] {
  const out = new Map<string, number>();
  for (const [dir, n] of assets) {
    const above = before(`${dir}/x`).split("/").length - 1;
    const key = dir.split("/").slice(0, DATA_DIR.test(`${dir}/`) ? above + 2 : 2).join("/") || ".";
    out.set(key, (out.get(key) ?? 0) + n);
  }
  return [...out].map(([dir, files]) => ({ dir, files })).sort((a, b) => b.files - a.files);
}

// ---------------------------------------------------------------------------
// What a file uses

type Found = { files: string[]; packages: string[] };

/** Code without comments and texts, so a name in them is no use of it. */
function bare(text: string, hash: boolean, quotes = true): string {
  if (!quotes) return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[^']+|[^'\\])'/g, " ");
  return text.replace(hash ? /#[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g : /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, " ");
}
const words = (code: string): Set<string> => new Set(code.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? []);
const all = (text: string, re: RegExp): RegExpMatchArray[] => [...text.matchAll(re)];

/** Names a file declares at its outer level, for languages whose files see each other without naming a path. */
const DECLARES: Readonly<Record<string, RegExp>> = {
  java: /^[ \t]*(?:(?:public|protected|private|abstract|final|sealed|non-sealed|static|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+(\w+)/gm,
  kotlin: /^(?:[\w@.()"]+\s+)*(?:class|interface|object|typealias|fun|val|var)\s+(?:<[^>]+>\s*)?(?:[\w<>?,. ]+\.)?(\w+)/gm,
  scala: /^\s{0,2}(?:[\w[\]]+\s+)*(?:class|trait|object|type|def|val)\s+(\w+)/gm,
  csharp: /^[ \t]*(?:\[[^\]]*\]\s*)*(?:(?:public|internal|protected|private|abstract|sealed|static|partial|readonly|ref|unsafe)\s+)*(?:class|interface|struct|enum|record(?:\s+(?:class|struct))?|delegate\s+[\w<>[\],.?]+)\s+(\w+)/gm,
  "visual-basic": /^[ \t]*(?:(?:Public|Friend|Private|Partial|NotInheritable|MustInherit)\s+)*(?:Class|Module|Interface|Structure|Enum)\s+(\w+)/gim,
  go: /^(?:func\s+(?:\([^)]*\)\s*)?|type\s+|var\s+|const\s+)(\w+)|^\t(\w+)(?:\s*,\s*\w+)*\s*(?:[\w.*[\]]+\s*)?=/gm,
  php: /^[ \t]*(?:(?:abstract|final|readonly)\s+)*(?:class|interface|trait|enum|function)\s+(\w+)/gm,
  ruby: /^[ \t]*(?:class|module)\s+([A-Z]\w*(?:::\w+)*)/gm,
  swift: /^(?:(?:@\w+(?:\([^)]*\))?|public|open|internal|fileprivate|private|final|indirect)\s+)*(?:class|struct|enum|protocol|actor|typealias|func|let|var|extension)\s+(\w+)/gm,
  elixir: /^\s*defmodule\s+([\w.]+)/gm,
  "objective-c": /^@(?:interface|protocol)\s+(\w+)/gm,
  haskell: /^(?:data|newtype|type|class)\s+(\w+)|^(\w+)\s*::/gm,
};
const HASH_COMMENTS = new Set(["python", "ruby", "perl", "elixir", "powershell"]);

/** Which of the files that declare a name the file `path` means by it. */
type Meant = (path: string, files: readonly string[]) => readonly string[];

/** Two services may have a class of the same name: a name means the one in its own module, else the nearest one. */
function meantBy(homeOf: (path: string) => string): Meant {
  return (path, files) => {
    if (files.length < 2) return files;
    const own = files.filter((f) => homeOf(f) === homeOf(path));
    if (own.length > 0) return own;
    const dirs = path.split("/");
    const near = (f: string): number => ((n) => (n < 0 ? dirs.length : n))(f.split("/").findIndex((d, i) => d !== dirs[i]));
    const most = Math.max(...files.map(near));
    return files.filter((f) => near(f) === most);
  };
}

/** Code that only tries to load something: `try` with `except ImportError`, and `require` in `try` with `catch`. */
const TRIED = {
  python: /^([ \t]*)try:[^\n]*\n(?:(?:\1[ \t]+\S[^\n]*|[ \t\r]*)\n)+?\1except(?:[ \t]*:|[^\n]*\b(?:ImportError|ModuleNotFoundError|Exception)\b)/gm,
  script: /\btry\s*\{(?:[^{}]|\{[^{}]*\})*\}\s*catch\b/g,
};

function createResolver(texts: ReadonlyMap<string, string>, manifests: ReadonlyMap<string, string>, program: ReadonlySet<string>, homeOf: (path: string) => string): (path: string) => Found & { optional: string[] } {
  const known = (path: string): string | undefined => (texts.has(path) ? path : undefined);
  const scripts = scriptResolver(texts, manifests, known);
  const meant = meantBy(homeOf);
  const python = pythonResolver(texts, meant);
  const rust = rustResolver(texts, manifests);
  const c = includeResolver(texts);
  const scoped = scopedResolver(texts, manifests, program, meant);
  const cobol = cobolResolver(texts);
  return (path) => {
    const text = texts.get(path)!;
    const language = languageOf(path)!.id;
    const found =
      language === "typescript" || language === "javascript" ? scripts(path, text)
      : language === "python" ? python(path, text)
      : language === "rust" ? rust(path, text)
      : language === "c" || language === "cpp" || language === "objective-c" ? c(path, text)
      : language === "dart" ? dartUses(path, text, manifests, known)
      : language === "cobol" ? cobol(text)
      : scoped(path, text, language);
    const packages = [...new Set(found.packages)].sort();
    const needed = packages.length === 0 ? packages : language === "python" ? python(path, text.replace(TRIED.python, "")).packages : /script$/.test(language) ? scripts(path, text.replace(TRIED.script, "")).packages : packages;
    return { files: [...new Set(found.files)].sort(), packages, optional: packages.filter((p) => !needed.includes(p)) };
  };
}

const SCRIPT_ENDS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro"];
const NODE_PARTS = new Set("assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys timers tls trace_events tty url util v8 vm wasi worker_threads zlib test sqlite".split(" "));

function scriptResolver(texts: ReadonlyMap<string, string>, manifests: ReadonlyMap<string, string>, known: (p: string) => string | undefined) {
  /** `path` as a module: with an ending, or the index file of a folder. */
  const file = (path: string): string | undefined => {
    const bare = path.replace(/\.[cm]?js(x?)$/, "");
    for (const base of bare === path ? [path] : [path, bare]) {
      const hit = known(base) ?? SCRIPT_ENDS.map((end) => known(base + end)).find((x) => x) ?? SCRIPT_ENDS.map((end) => known(posix.join(base, `index${end}`))).find((x) => x);
      if (hit !== undefined && languageOf(hit) !== undefined) return hit;
    }
    return undefined;
  };
  // Packages of a workspace, and the names a tsconfig gives to folders.
  const workspace = new Map<string, string>();
  const aliases: { from: string; to: string[] }[] = [];
  for (const [path, text] of manifests) {
    const dir = posix.dirname(path) === "." ? "" : posix.dirname(path);
    const json = looseJson(text);
    if (/package\.json$/.test(path) && typeof json?.name === "string") workspace.set(json.name, dir);
    const options = json?.compilerOptions as { baseUrl?: string; paths?: Record<string, string[]> } | undefined;
    if (!/[jt]sconfig[\w.]*\.json$/.test(path) || options === undefined) continue;
    const base = posix.join(dir, options.baseUrl ?? ".");
    for (const [from, to] of Object.entries(options.paths ?? {})) if (Array.isArray(to)) aliases.push({ from, to: to.map((t) => posix.join(base, String(t))) });
    if (options.baseUrl !== undefined) aliases.push({ from: "*", to: [posix.join(base, "*")] });
  }
  const aliased = (name: string): string | undefined => {
    for (const { from, to } of aliases) {
      const [head = "", tail] = from.split("*");
      if (tail === undefined ? name !== from : !(name.startsWith(head) && name.endsWith(tail))) continue;
      const star = tail === undefined ? "" : name.slice(head.length, name.length - tail.length);
      const hit = to.map((t) => file(t.replace("*", star))).find((x) => x);
      if (hit !== undefined) return hit;
    }
    return undefined;
  };
  return (path: string, text: string): Found => {
    const found: Found = { files: [], packages: [] };
    const code = text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*/gm, " ");
    const names = all(code, /(?:^|[;\s}])(?:import|export)\s*(?:type\s+)?(?:[\w*{}\s,$]+?\s*from\s*)?["']([^"'\n]+)["']|\b(?:require|import)\s*\(\s*["'`]([^"'`\n$]+)["'`]\s*\)/g).map((m) => m[1] ?? m[2]!);
    for (const name of names) {
      if (/^\.{0,2}\//.test(name) || name === "." || name === "..") {
        const hit = file(posix.join(posix.dirname(path), name));
        if (hit !== undefined) found.files.push(hit);
        continue;
      }
      const hit = aliased(name);
      if (hit !== undefined) {
        found.files.push(hit);
        continue;
      }
      const [first = "", second = ""] = name.split("/");
      const pack = first.startsWith("@") ? `${first}/${second}` : first;
      const dir = workspace.get(pack);
      if (dir !== undefined) {
        const rest = name.slice(pack.length + 1);
        const inside = rest === "" ? ["src/index", "src/main", "index", "lib/index"] : [rest, posix.join("src", rest)];
        const own = inside.map((p) => file(posix.join(dir, p))).find((x) => x);
        if (own !== undefined) found.files.push(own);
      } else if (!name.startsWith("node:") && !NODE_PARTS.has(first) && /^[@\w]/.test(name)) found.packages.push(pack);
    }
    return found;
  };
}

/** JSON with comments and trailing commas, as tsconfig files have them. */
function looseJson(text: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(text.replace(/("(?:\\.|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (_, s: string | undefined) => s ?? "").replace(/,(\s*[}\]])/g, "$1")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function pythonResolver(texts: ReadonlyMap<string, string>, meant: Meant) {
  // A module is named from the project, from src/, or from the first folder that is no package.
  const modules = new Map<string, string[]>();
  for (const path of texts.keys()) {
    if (!path.endsWith(".py")) continue;
    const parts = path.replace(/\.py$/, "").split("/");
    if (parts.at(-1) === "__init__") parts.pop();
    let top = parts.length - 1;
    while (top > 0 && texts.has(`${parts.slice(0, top).join("/")}/__init__.py`)) top--;
    for (const from of new Set([0, ...(parts[0] === "src" ? [1] : []), top])) {
      const name = parts.slice(from).join(".");
      if (name !== "") modules.set(name, [...(modules.get(name) ?? []), path]);
    }
  }
  return (path: string, text: string): Found => {
    const found: Found = { files: [], packages: [] };
    const moduleOf = (name: string): string | undefined => meant(path, modules.get(name) ?? [])[0];
    /** The module of this name, or the package around it. */
    const around = (name: string): string | undefined => moduleOf(name) ?? (name.includes(".") ? around(name.slice(0, name.lastIndexOf("."))) : undefined);
    const add = (name: string, members: readonly string[]): void => {
      const inner = members.map((m) => moduleOf(`${name}.${m}`)).filter((x): x is string => x !== undefined);
      const hit = around(name);
      if (hit === undefined) return void found.packages.push(name.split(".")[0]!);
      // `from package import module` uses the module, not everything the package has.
      found.files.push(...(inner.length > 0 && inner.length === members.length ? inner : [hit, ...inner]));
    };
    for (const m of all(text, /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#;]+)/gm)) {
      const members = m[3]!.replace(/[()]|#[^\n]*/g, " ").split(",").map((s) => s.trim().split(/\s+/)[0]!).filter((s) => s !== "" && s !== "*");
      if (m[1] === "") add(m[2]!, members);
      else {
        const up = path.split("/").slice(0, -m[1]!.length);
        const base = posix.join(...(up.length === 0 ? ["."] : up), ...m[2]!.split(".").filter((s) => s !== ""));
        const inner = members.map((x) => [`${base}/${x}.py`, `${base}/${x}/__init__.py`].map((p) => posix.normalize(p)).find((p) => texts.has(p)));
        const whole = [`${base}.py`, `${base}/__init__.py`].map((p) => posix.normalize(p)).find((p) => texts.has(p));
        const real = inner.filter((x): x is string => x !== undefined);
        found.files.push(...real, ...(whole !== undefined && real.length < members.length ? [whole] : []));
      }
    }
    for (const m of all(text, /^[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)/gm)) {
      for (const name of m[1]!.split(",").map((s) => s.trim().split(/\s+/)[0]!)) add(name, []);
    }
    return { files: found.files, packages: found.packages.filter((p) => !PYTHON_PARTS.has(p)) };
  };
}
const PYTHON_PARTS = new Set("__future__ abc argparse array ast asyncio atexit base64 binascii bisect builtins bz2 calendar cgi cmath cmd code codecs collections colorsys concurrent configparser contextlib contextvars copy csv ctypes curses dataclasses datetime dbm decimal difflib dis email encodings enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib functools gc getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http imaplib importlib inspect io ipaddress itertools json keyword linecache locale logging lzma mailbox marshal math mimetypes mmap multiprocessing netrc numbers operator os pathlib pdb pickle pkgutil platform plistlib poplib posixpath pprint profile pstats pty pwd py_compile queue quopri random re readline reprlib resource sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat statistics string stringprep struct subprocess symtable sys sysconfig tarfile telnetlib tempfile termios textwrap threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle types typing unicodedata unittest urllib uuid venv warnings wave weakref webbrowser winreg winsound wsgiref xml xmlrpc zipapp zipfile zipimport zlib zoneinfo".split(" "));

function rustResolver(texts: ReadonlyMap<string, string>, manifests: ReadonlyMap<string, string>) {
  // crate folder -> module path -> file
  const crates = new Map<string, Map<string, string>>();
  // A crate starts at its lib.rs or main.rs, in src/ or where Cargo.toml says.
  const tops = [...new Set([...texts.keys()].filter((p) => /(^|\/)(?:lib|main)\.rs$/.test(p)).map((p) => p.slice(0, p.lastIndexOf("/") + 1)))].sort((a, b) => b.length - a.length);
  /** Crates of the workspace by the name code uses. */
  const named = new Map([...manifests].filter(([p]) => /(^|\/)Cargo\.toml$/.test(p)).flatMap(([p, t]) => {
    const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(t)?.[1];
    const lib = posix.join(posix.dirname(p), "src/lib.rs");
    return name === undefined || !texts.has(lib) ? [] : [[name.replaceAll("-", "_"), lib] as const];
  }));
  const place = (path: string): { crate: string; at: string[] } | undefined => {
    const top = tops.find((t) => path.startsWith(t));
    if (top === undefined || !path.endsWith(".rs")) return undefined;
    const i = top.length;
    const at = path.slice(i).replace(/\.rs$/, "").split("/");
    if (["mod", "lib", "main"].includes(at.at(-1)!) && (at.length > 1 ? at.at(-1) === "mod" : true)) at.pop();
    return { crate: path.slice(0, i), at };
  };
  for (const path of texts.keys()) {
    const p = place(path);
    if (p === undefined) continue;
    const mods = crates.get(p.crate) ?? new Map<string, string>();
    crates.set(p.crate, mods);
    const key = p.at.join("::");
    if (!mods.has(key) || path.endsWith("lib.rs")) mods.set(key, path);
  }
  return (path: string, text: string): Found => {
    const p = place(path);
    const found: Found = { files: [], packages: [] };
    if (p === undefined) return found;
    const mods = crates.get(p.crate)!;
    const code = bare(text, false, false);
    const use = (segments: string[]): void => {
      let at = [...p.at];
      const rest = [...segments];
      if (rest[0] === "crate") {
        at = [];
        rest.shift();
      } else if (rest[0] === "self") rest.shift();
      else if (rest[0] === "super") while (rest[0] === "super") (at = at.slice(0, -1)), rest.shift();
      else if (!mods.has([...at, rest[0]].join("::"))) {
        const other = named.get(rest[0]!);
        if (other !== undefined && other !== path) found.files.push(other);
        else if (other === undefined && !["std", "core", "alloc", "Self"].includes(rest[0]!) && /^[a-z_]\w*$/.test(rest[0]!) && !mods.has(rest[0]!)) found.packages.push(rest[0]!.replaceAll("_", "-"));
        return;
      }
      for (let full = [...at, ...rest]; full.length > at.length - 1; full = full.slice(0, -1)) {
        const hit = mods.get(full.join("::"));
        if (hit !== undefined) return void (full.length > 0 || rest.length > 0 ? found.files.push(hit) : undefined);
        if (full.length === 0) return;
      }
    };
    for (const m of all(code, /\buse\s+(?:::)?([^;]+);/g)) for (const path of useTree(m[1]!)) use(path);
    for (const m of all(code, /\b((?:crate|super|self)(?:::\w+)+)/g)) use(m[1]!.split("::"));
    // `money::cents(5)` needs no `use` line when money is another crate of the workspace.
    for (const m of all(code, /(?<![\w:])([a-z_]\w*)::/g)) {
      const other = named.get(m[1]!);
      if (other !== undefined && other !== path && !mods.has([...p.at, m[1]].join("::"))) found.files.push(other);
    }
    // Tests of a crate live beside the code in the same file, so they name nothing new.
    return found;
  };
}

/** Every path of `a::{b::c, d::{e, self}}` as its names. */
function useTree(text: string): string[][] {
  const brace = text.indexOf("{");
  const names = (s: string): string[] => s.replace(/\s+as\s+\w+/, "").split("::").map((x) => x.trim()).filter((x) => /^\w+$/.test(x));
  if (brace < 0) return [names(text)].filter((p) => p.length > 0);
  const head = names(text.slice(0, brace));
  const inner = text.slice(brace + 1, text.lastIndexOf("}"));
  const parts: string[] = [];
  let deep = 0;
  let from = 0;
  for (let i = 0; i <= inner.length; i++) {
    if (inner[i] === "{") deep++;
    else if (inner[i] === "}") deep--;
    else if (i === inner.length || (inner[i] === "," && deep === 0)) {
      parts.push(inner.slice(from, i));
      from = i + 1;
    }
  }
  return parts.filter((p) => p.trim() !== "").flatMap((p) => useTree(p).map((rest) => [...head, ...rest.filter((n) => n !== "self")]));
}

function includeResolver(texts: ReadonlyMap<string, string>) {
  const byEnd = new Map<string, string[]>();
  for (const path of texts.keys()) {
    const parts = path.split("/");
    for (let i = 0; i < parts.length; i++) {
      const end = parts.slice(i).join("/");
      byEnd.set(end, [...(byEnd.get(end) ?? []), path]);
    }
  }
  return (path: string, text: string): Found => {
    const found: Found = { files: [], packages: [] };
    for (const m of all(text, /^[ \t]*#[ \t]*(?:include|import)[ \t]*(["<])([^">\n]+)[">]/gm)) {
      const beside = posix.join(posix.dirname(path), m[2]!);
      const hits = byEnd.get(posix.normalize(m[2]!)) ?? [];
      const hit = texts.has(beside) ? beside : hits.length === 1 ? hits[0] : hits.find((h) => /(^|\/)include\//.test(h));
      if (hit !== undefined) found.files.push(hit);
      else if (m[1] === "<" && /[/]/.test(m[2]!)) found.packages.push(m[2]!.split("/")[0]!);
    }
    // A header and the file that holds its code belong together.
    const stem = posix.basename(path).replace(/\.\w+$/, "");
    for (const end of ["h", "hh", "hpp", "hxx", "c", "cc", "cpp", "cxx", "m", "mm"]) {
      const twins = (byEnd.get(`${stem}.${end}`) ?? []).filter((t) => t !== path);
      if (twins.length === 1) found.files.push(twins[0]!);
    }
    return found;
  };
}

/** `CALL 'ROUNDUP'` names a program, not its file, and `COPY ORDREC` a file without its ending. */
function cobolResolver(texts: ReadonlyMap<string, string>): (text: string) => Found {
  const [programs, copies] = [new Map<string, string>(), new Map<string, string>()];
  for (const [path, text] of texts) {
    if (languageOf(path)?.id !== "cobol") continue;
    const name = /\bPROGRAM-ID\.\s+["']?([\w-]+)/i.exec(text)?.[1];
    if (name !== undefined) programs.set(name.toUpperCase(), path);
    copies.set(posix.basename(path).replace(/\.\w+$/, "").toUpperCase(), path);
  }
  return (text) => {
    // A star in the seventh column makes a comment of the line.
    const code = text.replace(/^.{6}\*.*$/gm, "");
    const hits = [...all(code, /\bCALL\s+["']([\w-]+)["']/gi).map((m) => programs.get(m[1]!.toUpperCase())), ...all(code, /\bCOPY\s+["']?([\w-]+)/gi).map((m) => copies.get(m[1]!.toUpperCase()))];
    return { files: hits.filter((f): f is string => f !== undefined && texts.get(f) !== text), packages: [] };
  };
}

function dartUses(path: string, text: string, manifests: ReadonlyMap<string, string>, known: (p: string) => string | undefined): Found {
  const found: Found = { files: [], packages: [] };
  const own = new Map([...manifests].filter(([p]) => p.endsWith("pubspec.yaml")).map(([p, t]) => [/^name:\s*["']?([\w-]+)/m.exec(t)?.[1] ?? "", posix.dirname(p) === "." ? "" : posix.dirname(p)]));
  for (const m of all(text, /^\s*(?:import|export|part(?:\s+of)?)\s+["']([^"']+)["']/gm)) {
    const name = m[1]!;
    const pack = /^package:([\w-]+)\/(.+)$/.exec(name);
    if (pack !== null && !own.has(pack[1]!)) found.packages.push(pack[1]!);
    else if (!name.startsWith("dart:")) {
      const hit = known(pack === null ? posix.join(posix.dirname(path), name) : posix.join(own.get(pack[1]!)!, "lib", pack[2]!));
      if (hit !== undefined) found.files.push(hit);
    }
  }
  return found;
}

/** Languages whose files name packages or namespaces, not paths: a file uses the ones that declare a name it mentions. */
function scopedResolver(texts: ReadonlyMap<string, string>, manifests: ReadonlyMap<string, string>, program: ReadonlySet<string>, meant: Meant) {
  const goModule = [...manifests].filter(([p]) => /(^|\/)go\.mod$/.test(p)).map(([p, t]) => ({ dir: posix.dirname(p) === "." ? "" : posix.dirname(p), name: /^module\s+(\S+)/m.exec(t)?.[1] ?? "" }));
  const codes = new Map<string, { code: string; words: Set<string> }>();
  const codeOf = (path: string, language: string): { code: string; words: Set<string> } => {
    let c = codes.get(path);
    if (c === undefined) codes.set(path, (c = ((code) => ({ code, words: words(code) }))(bare(texts.get(path)!, HASH_COMMENTS.has(language)))));
    return c;
  };
  const scopeOf = (path: string, language: string): string => {
    const text = texts.get(path)!;
    if (language === "go") return posix.dirname(path);
    if (language === "java" || language === "kotlin" || language === "scala") return /^\s*package\s+([\w.]+)/m.exec(text)?.[1] ?? "";
    if (language === "csharp" || language === "visual-basic") return /^\s*namespace\s+([\w.]+)/im.exec(text)?.[1] ?? "";
    if (language === "php") return /^\s*namespace\s+([\w\\]+)/m.exec(text)?.[1] ?? "";
    return "";
  };
  /** language -> scope -> name -> files */
  const index = new Map<string, Map<string, Map<string, string[]>>>();
  for (const path of program) {
    const language = languageOf(path)!.id;
    const declares = DECLARES[language];
    if (declares === undefined) continue;
    const scopes = index.get(language) ?? new Map<string, Map<string, string[]>>();
    index.set(language, scopes);
    const scope = scopeOf(path, language);
    const names = scopes.get(scope) ?? new Map<string, string[]>();
    scopes.set(scope, names);
    for (const m of all(language === "go" ? texts.get(path)! : codeOf(path, language).code, declares)) {
      const name = (m[1] ?? m[2])?.split(/::|\./).at(-1);
      // Every file of a Go program says `package main`, and nothing calls its function main.
      if (name !== undefined && !(language === "go" && /^(?:init|main)$/.test(name))) names.set(name, [...new Set([...(names.get(name) ?? []), path])]);
    }
  }
  // Ruby files open their outer module again: a name that several files declare links none of them.
  for (const names of index.get("ruby")?.values() ?? []) for (const [name, files] of names) if (files.length > 2) names.delete(name);
  return (path: string, text: string, language: string): Found => {
    const scopes = index.get(language);
    const found: Found = { files: [], packages: [] };
    if (scopes === undefined) return found;
    const { code, words: used } = codeOf(path, language);
    const own = scopeOf(path, language);
    const take = (scope: string, only?: (name: string) => boolean): boolean => {
      const names = scopes.get(scope);
      if (names === undefined) return false;
      for (const [name, files] of names) if (used.has(name) && (only === undefined || only(name))) found.files.push(...meant(path, files));
      return true;
    };
    take(own);
    if (language === "go") {
      for (const m of all(text, /^\s*(?:import\s+)?(?:([\w.]+)\s+)?"([^"\s]+)"\s*$/gm)) {
        const mod = goModule.find((g) => g.name !== "" && (m[2] === g.name || m[2]!.startsWith(`${g.name}/`)));
        if (mod === undefined) {
          if (m[2]!.split("/")[0]!.includes(".")) found.packages.push(m[2]!.split("/").slice(0, 3).join("/"));
          continue;
        }
        const dir = posix.join(mod.dir, m[2]!.slice(mod.name.length + 1)) || ".";
        const alias = m[1] ?? /^package\s+(\w+)/m.exec(texts.get([...program].find((p) => posix.dirname(p) === dir && p.endsWith(".go")) ?? "") ?? "")?.[1] ?? posix.basename(m[2]!);
        const named = new Set(all(code, new RegExp(`\\b${alias.replace(".", "")}\\.(\\w+)`, "g")).map((x) => x[1]!));
        take(dir, (n) => alias === "." || named.has(n));
      }
    } else if (language === "java" || language === "kotlin" || language === "scala") {
      for (const m of all(text, /^\s*import\s+(?:static\s+)?([\w.]+?)(?:\.([\w*_]+|\{[^}]*\}))(?:\s+as\s+\w+)?\s*;?\s*$/gm)) {
        const names = m[2]!.replace(/[{}\s]/g, "").split(",");
        const inside = take(m[1]!, (n) => names.includes(n) || names.includes("*") || names.includes("_"));
        // `import static com.acme.Money.round` names a member of a class.
        const outer = m[1]!.split(".");
        const member = outer.pop()!;
        if (!inside && !(scopes.get(outer.join("."))?.has(member) === true && take(outer.join("."), (n) => n === member)) && !/^(?:java|javax|kotlin|kotlinx|scala|jdk)(?:\.|$)/.test(m[1]!)) found.packages.push(m[1]!.split(".").slice(0, 3).join("."));
      }
    } else if (language === "csharp" || language === "visual-basic") {
      const parts = own.split(".");
      for (let i = parts.length - 1; i > 0; i--) take(parts.slice(0, i).join("."));
      if (own !== "") take("");
      for (const m of all(text, /^\s*(?:global\s+)?(?:using|Imports)\s+(?:static\s+)?(?:\w+\s*=\s*)?([\w.]+)\s*;?\s*$/gim)) {
        if (take(m[1]!)) continue;
        const outer = m[1]!.split(".");
        const name = outer.pop()!;
        if (!take(outer.join("."), (n) => n === name) && !/^(?:System|Microsoft\.(?:CSharp|VisualBasic))(?:\.|$)/.test(m[1]!)) found.packages.push(m[1]!.split(".").slice(0, 2).join("."));
      }
      // global usings of the project count for every file.
      if (own === "") for (const scope of scopes.keys()) if (scope !== "") take(scope, (n) => /^[A-Z]/.test(n) && new RegExp(`using\\s+${scope.replaceAll(".", "\\.")}\\s*;`).test(text));
    } else if (language === "php") {
      for (const m of all(text, /\b(?:require|include)(?:_once)?\s*\(?\s*(?:__DIR__\s*\.\s*)?["']\/?([^"']+\.php)["']/g)) {
        const hit = [posix.join(posix.dirname(path), m[1]!), posix.normalize(m[1]!)].find((p) => texts.has(p));
        if (hit !== undefined) found.files.push(hit);
      }
      for (const m of all(text, /^\s*use\s+(?:function\s+|const\s+)?\\?([\w\\]+?)\\(\w+|\{[^}]*\})(?:\s+as\s+\w+)?\s*;/gm)) {
        const names = m[2]!.replace(/[{}\s]/g, "").split(",");
        const files = names.flatMap((n) => meant(path, scopes.get(m[1]!)?.get(n) ?? []));
        if (files.length > 0) found.files.push(...files);
        else if (scopes.get(m[1]!) === undefined) found.packages.push(m[1]!.split("\\").slice(0, 2).join("\\"));
      }
    } else if (language === "ruby") {
      for (const m of all(text, /^\s*require(_relative)?\s*\(?\s*["']([^"']+)["']/gm)) {
        const name = m[2]!.replace(/\.rb$/, "") + ".rb";
        const hit = (m[1] === undefined ? [name, posix.join("lib", name), posix.join("app", name)] : [posix.join(posix.dirname(path), name)]).find((p) => texts.has(p));
        if (hit !== undefined) found.files.push(hit);
        else if (m[1] === undefined) found.packages.push(m[2]!.split("/")[0]!);
      }
    } else for (const scope of scopes.keys()) if (scope !== own) take(scope);
    return found;
  };
}

// ---------------------------------------------------------------------------
// What the project ships

const MANIFEST = /^(?:package\.json|[jt]sconfig[\w.]*\.json|pyproject\.toml|setup\.(?:py|cfg)|requirements[\w-]*\.txt|Pipfile|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(?:\.kts)?|composer\.json|Gemfile|[\w-]+\.gemspec|pubspec\.yaml|Package\.swift|CMakeLists\.txt|mix\.exs|build\.sbt|[\w.-]+\.(?:cs|vb)proj)$/;

const WEB_PACKAGES = ["next", "nuxt", "react-dom", "vue", "svelte", "@angular/core", "solid-js", "preact", "astro", "@remix-run/react", "gatsby", "lit", "ember-source", "jquery"];
const SERVICE_PACKAGES = ["express", "fastify", "koa", "@hapi/hapi", "@nestjs/core", "hono", "restify", "polka", "@feathersjs/feathers", "apollo-server", "@apollo/server", "micro", "h3", "elysia", "socket.io", "ws", "json-server"];

/** Code that opens an HTTP server, by language family. */
const SERVES: readonly [RegExp, string][] = [
  [/\bcreateServer\s*\(|\b(?:Deno|Bun)\.serve\s*\(/, "it opens an HTTP server"],
  [/\bFlask\s*\(\s*__name__|\bFastAPI\s*\(|\bStarlette\s*\(|\bweb\.Application\s*\(|\bBottle\s*\(|\bSanic\s*\(|\bget_wsgi_application\s*\(|\bHTTPServer\s*\(/, "it opens an HTTP server"],
  [/\bhttp\.ListenAndServe(?:TLS)?\s*\(|\bgin\.(?:Default|New)\s*\(|\becho\.New\s*\(|\bfiber\.New\s*\(|&http\.Server\s*\{/, "it opens an HTTP server"],
  [/\baxum::|\bactix_web::|\brocket::|\bwarp::|\bpoem::|\bhyper::server/, "it opens an HTTP server"],
  [/@SpringBootApplication|@RestController|\bHttpServer\.create\s*\(|\bJavalin\.create\s*\(|\bembeddedServer\s*\(|@Path\s*\(|\bMicronaut\.run\s*\(/, "it opens an HTTP server"],
  [/\bWebApplication\.Create(?:Slim)?Builder\s*\(|\bUseStartup\s*<|\bMapControllers\s*\(|\bHttpListener\s*\(/, "it opens an HTTP server"],
  [/\bAppFactory::create\s*\(|\bIlluminate\\Foundation\\Application\b|\bSymfony\\Component\\HttpKernel\b/, "it opens an HTTP server"],
  [/\bSinatra::(?:Base|Application)\b|\bRails\.application\b|\bRack::(?:Builder|Handler)\b|\bRoda\b.*\bplugin\b/, "it opens an HTTP server"],
];
const COMMAND: Readonly<Record<string, RegExp>> = {
  go: /^package main\b[\s\S]*^func main\(\)/m,
  java: /\bstatic\s+void\s+main\s*\(\s*(?:final\s+)?String/,
  kotlin: /^(?:suspend\s+)?fun main\s*\(/m,
  csharp: /\bstatic\s+(?:async\s+)?(?:void|int|Task(?:<int>)?)\s+Main\s*\(/,
  python: /^if\s+__name__\s*==\s*["']__main__["']\s*:/m,
  c: /^\s*(?:int|void)\s+main\s*\(/m,
  cpp: /^\s*(?:int|void|auto)\s+main\s*\(/m,
  dart: /^(?:Future<void>\s+|void\s+)?main\s*\(/m,
  swift: /^@main\b/m,
};

/** Code outside of functions that serves requests: such a file is started like a command. */
const LISTENS: Readonly<Record<string, RegExp>> = {
  typescript: /\.listen\s*\(|\b(?:Deno|Bun)\.serve\s*\(/,
  javascript: /\.listen\s*\(|\b(?:Deno|Bun)\.serve\s*\(/,
  python: /\bFlask\s*\(\s*__name__|\bFastAPI\s*\(|\bStarlette\s*\(|\bget_wsgi_application\s*\(|^\w+\s*=\s*create_app\s*\(/m,
};

/** A main function, or a file that a tool takes for one. */
const beginsHere = (language: string, path: string, text: string): boolean => COMMAND[language]?.test(text) === true || /(?:^|\/)main\.rs$|(?:^|\/)src\/bin\/[^/]+\.rs$|(?:^|\/)__main__\.py$/.test(path);

const slugOf = (name: string): string => name.replace(/[-_.]+/g, "-").toLowerCase();

/** The commands of a package.json, each with its file. */
const commandsOf = (json: Record<string, unknown> | undefined, name = ""): Record<string, string> => (typeof json?.bin === "string" ? { [name.split("/").at(-1)!]: json.bin } : ((json?.bin as Record<string, string> | undefined) ?? {}));

function partsOf(program: readonly string[], texts: ReadonlyMap<string, string>, manifests: ReadonlyMap<string, string>): Part[] {
  const parts: Part[] = [];
  const add = (p: Part): void => {
    if (!parts.some((x) => x.kind === p.kind && x.dir === p.dir && (p.kind !== "command" || x.name === p.name))) parts.push(p);
  };
  const known = nearest([...manifests.keys()].filter((m) => !/config[\w.]*\.json$/.test(m)));
  const others = [...manifests.keys()].some((m) => m.includes("/") && !/config[\w.]*\.json$/.test(m));
  /** Beside other parts, a folder at the top without a manifest is one too. */
  const home = (path: string): string => known(path) || (others && path.includes("/") && !/^(?:src|lib|app|cmd|bin|internal|pkg|source|scripts)\//i.test(path) ? path.split("/")[0]! : "");
  const named = (dir: string): string => (dir === "" ? "the project" : dir);
  const listed = new Set<string>();
  /** A command of a Python project. One with the name of its package that has a `__main__.py` is the same program as `python -m` starts. */
  const addScript = (dir: string, manifest: string, name: string, module?: string, calls?: string): void => {
    const path = module?.replaceAll(".", "/");
    const own = ["", "src", "lib"].flatMap((d) => [`${path}.py`, `${path}/__init__.py`].map((f) => posix.join(dir, d, f))).find((f) => program.includes(f));
    const main = own === undefined ? undefined : posix.join(posix.dirname(own), "__main__.py");
    const same = main !== undefined && main !== own && program.includes(main) && slugOf(posix.basename(posix.dirname(main))) === slugOf(name);
    add({ kind: "command", name, dir, why: `${manifest} lists it as a script`, ...(own === undefined ? {} : same ? { file: main } : { file: own, ...(calls === undefined ? {} : { calls }) }) });
  };

  for (const [path, text] of [...manifests].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const dir = posix.dirname(path) === "." ? "" : posix.dirname(path);
    const file = posix.basename(path);
    if (file === "package.json") {
      const json = looseJson(text);
      if (json === undefined) continue;
      const needs = Object.keys({ ...(json.dependencies as object | undefined), ...(json.devDependencies as object | undefined) });
      const runs = Object.keys((json.dependencies as object | undefined) ?? {});
      const name = typeof json.name === "string" ? json.name : named(dir);
      const has = (list: readonly string[], from: readonly string[]): string | undefined => list.find((d) => from.includes(d));
      const web = has(WEB_PACKAGES, needs);
      const service = has(SERVICE_PACKAGES, runs);
      if (needs.includes("electron") || needs.includes("@tauri-apps/api")) add({ kind: "desktop", name, dir, why: needs.includes("electron") ? "it needs electron" : "it needs Tauri" });
      else if (needs.includes("react-native") || needs.includes("expo")) add({ kind: "mobile", name, dir, why: "it needs React Native" });
      else if (web !== undefined && json.private !== false && (json.exports === undefined && json.module === undefined)) add({ kind: "web", name, dir, why: `it needs ${web}` });
      if (service !== undefined) add({ kind: "service", name, dir, why: `it needs ${service}` });
      for (const [command, to] of Object.entries(commandsOf(json, name))) {
        const file = posix.join(dir, String(to));
        const own = texts.has(file) ? file : sourceOf(file.replace(/(^|\/)(?:dist|build|out)\//, "$1lib/"), (s) => texts.has(s));
        add({ kind: "command", name: command, dir, why: `package.json lists it under "bin"`, ...(own === undefined ? {} : { file: own }) });
      }
      if ((json.main ?? json.exports ?? json.module ?? json.types) !== undefined && web === undefined && !(json.private === true && service !== undefined)) add({ kind: "library", name, dir, why: "package.json names an entry" });
      listed.add(dir);
    } else if (file === "pyproject.toml") {
      const scripts = /^\[(?:project|tool\.poetry)\.scripts\]\s*$([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(text)?.[1] ?? "";
      for (const m of all(scripts, /^\s*["']?([\w.-]+)["']?\s*=\s*(?:["']([\w.]+)(?::(\w+))?)?/gm)) addScript(dir, file, m[1]!, m[2], m[3]);
      const name = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(text)?.[1];
      if (name !== undefined && /^\[build-system\]/m.test(text)) add({ kind: "library", name, dir, why: "pyproject.toml builds a package" });
    } else if (file === "setup.py" || file === "setup.cfg") {
      const listed = /\bconsole_scripts["']?\s*[:=]\s*(\[[^\]]*\]|[^\n]*(?:\n[ \t]+[^\n]*)*)/.exec(text)?.[1] ?? "";
      for (const m of all(listed, /([\w.-]+)\s*=\s*([\w.]+):(\w+)/g)) addScript(dir, file, m[1]!, m[2]!, m[3]);
    } else if (file === "Cargo.toml") {
      const name = /^\s*name\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? named(dir);
      if (texts.has(posix.join(dir, "src/lib.rs"))) add({ kind: "library", name, dir, why: "it has src/lib.rs" });
    } else if (/\.gemspec$/.test(file)) add({ kind: "library", name: file.replace(/\.gemspec$/, ""), dir, why: `it has ${file}` });
    else if (file === "pubspec.yaml" && /^\s+flutter:\s*$/m.test(text)) add({ kind: "mobile", name: /^name:\s*(\S+)/m.exec(text)?.[1] ?? named(dir), dir, why: "it needs Flutter" });
  }
  for (const path of program) {
    const text = texts.get(path)!;
    const language = languageOf(path)!.id;
    const dir = home(path);
    const serves = SERVES.find(([re]) => re.test(text));
    if (serves !== undefined && !parts.some((p) => p.kind === "service" && p.dir === dir)) add({ kind: "service", name: named(dir), dir, why: `${path}: ${serves[1]}` });
    // `python -m shop` starts its __main__.py. What __init__.py does when it is started is the same program.
    if (/(?:^|\/)__init__\.py$/.test(path) && program.includes(path.replace(/__init__\.py$/, "__main__.py"))) continue;
    if (beginsHere(language, path, text) && !parts.some((p) => p.file === path || ((p.kind === "service" || p.kind === "mobile") && p.dir === dir)))
      add({ kind: "command", file: path, name: language === "go" || /(^|\/)(?:main|index|__main__|__init__|program|app)\.\w+$/i.test(path) ? posix.basename(posix.dirname(path) === "." ? dir || "main" : posix.dirname(path)) : posix.basename(path).replace(/\.\w+$/, ""), dir, why: `${path} has a main function` });
  }
  if (parts.length === 0 && program.length > 0) add({ kind: "library", name: named(""), dir: "", why: "nothing in it starts by itself" });
  return parts;
}
