// A process of its own that finds out what the home screen shows about a folder
// and this computer. The language tables take a moment to load and the tools a
// second to answer: the screen must not wait for either.
//
// It prints one line of JSON as soon as the folder is read, and one more when it
// knows which tools work.
//
//   node facts-main.js <folder> [--folder-only]

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, parse, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { LANGUAGES, NODE, SKIP } from "../adapters/detect.js";
import { createDefaultRegistry } from "../adapters/index.js";
import { doctorReport } from "../setup/doctor.js";
import { languageName } from "../toolkit-cli/languages.js";
import type { Facts, Language } from "./commands.js";

/** What people call a project in this language once it has this file. */
const KINDS: Readonly<Record<string, readonly [file: RegExp, kind: string]>> = {
  go: [/^go\.mod$/, "module"],
  rust: [/^Cargo\.toml$/, "crate"],
  typescript: [/^package\.json$/, "package"],
  javascript: [/^package\.json$/, "package"],
  python: [/^(pyproject\.toml|setup\.(py|cfg))$/, "package"],
  php: [/^composer\.json$/, "package"],
  dart: [/^pubspec\.yaml$/, "package"],
};

const MAX_DEPTH = 12;
const MAX_ENTRIES = 30_000;
/** A folder with one of these names holds a port, whatever else is in it. */
const PORT = /(^|[-_.])(port|rewrite)([-_.]|$)/i;
const CONFIG = /^rewa\.(app|http|web)(\..+)?\.json$/;

/** Source files per language. */
type Counts = Map<string, number>;
const byCount = (counts: Counts): string[] => [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => id);

interface Folder {
  name: string;
  files: Counts;
  /** Languages of the manifests at its top, and NODE for a package.json. With one it is a project of its own. */
  manifests: Set<string>;
}

/** The most used of the languages that the manifests name. A package.json stands for JavaScript and TypeScript. */
const settled = (manifests: ReadonlySet<string>, files: Counts): string | undefined =>
  byCount(files).find((id) => manifests.has(id) || (manifests.has(NODE) && !manifests.has("typescript") && /^(type|java)script$/.test(id)));
const languageOf = (f: Folder): string | undefined => settled(f.manifests, f.files) ?? byCount(f.files)[0];

/** Reads the names of all files in `root`: once for `root` itself, named "", and once for each folder in it. */
function readFolders(root: string): { own: Folder; folders: Folder[]; configs: string[]; more: boolean } {
  const folder = (name: string): Folder => ({ name, files: new Map(), manifests: new Set() });
  const own = folder("");
  const folders: Folder[] = [];
  const configs: string[] = [];
  let left = MAX_ENTRIES;
  const walk = (dir: string, top: Folder, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // A folder that cannot be read says nothing.
    }
    for (const e of entries) {
      if (left-- <= 0) return;
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth >= MAX_DEPTH || e.name.startsWith(".") || SKIP.has(e.name)) continue;
        const next = depth === 0 ? folder(e.name) : top;
        if (depth === 0) folders.push(next);
        walk(path, next, depth + 1);
        continue;
      }
      if (CONFIG.test(e.name) && depth <= 2) configs.push(relative(root, path).replaceAll("\\", "/"));
      const atTop = depth === (top === own ? 0 : 1);
      if (atTop && e.name === NODE) top.manifests.add(NODE);
      for (const l of LANGUAGES) {
        if (l.manifest?.test(e.name)) {
          if (atTop) top.manifests.add(l.id);
        } else if (l.file.test(e.name)) top.files.set(l.id, (top.files.get(l.id) ?? 0) + 1);
      }
    }
  };
  walk(root, own, 0);
  return { own, folders, configs: configs.sort(), more: left <= 0 };
}

const sum = (folders: readonly Folder[]): Counts => {
  const all: Counts = new Map();
  for (const f of folders) for (const [id, n] of f.files) all.set(id, (all.get(id) ?? 0) + n);
  return all;
};

/** `TypeScript package, 42 files, and 12 in Python`. */
function described(root: string, files: Counts, own: string, more: boolean): string {
  const [file, name] = KINDS[own] ?? [];
  const kind = file !== undefined && readdirSync(root).some((n) => file.test(n)) ? name : "project";
  const number = (n: number): string => `${more ? "over " : ""}${n.toLocaleString("en-US")} ${n === 1 ? "file" : "files"}`;
  const mine = files.get(own) ?? 0;
  const second = byCount(files).find((id) => id !== own && files.get(id)! * 5 >= mine);
  return `${languageName(own)} ${kind}, ${number(mine)}${second === undefined ? "" : `, and ${files.get(second)!.toLocaleString("en-US")} in ${languageName(second)}`}`;
}

/** The rewrite that `rewa rewrite` keeps in this folder. */
function openRewrite(root: string): { to: string; out?: string } | undefined {
  try {
    const plan = JSON.parse(readFileSync(join(root, ".rewa", "rewrite", "plan.json"), "utf8")) as { to?: unknown; out?: unknown };
    return typeof plan.to !== "string" ? undefined : { to: plan.to, ...(typeof plan.out === "string" ? { out: plan.out } : {}) };
  } catch {
    return undefined;
  }
}

/** What `root` holds: its languages, the ports in it and the configurations of REWA. */
export function folderFacts(root: string, home = homedir()): Facts {
  const dir = resolve(root);
  if (dir === resolve(home) || dir === parse(dir).root) return { holds: "Not a project. Start REWA in the folder of one.", languages: [], ports: [], configs: [] };
  const { own, folders, configs, more } = readFolders(dir);
  const rewrite = openRewrite(dir);
  const isNamed = ({ name }: Folder): boolean => PORT.test(name) || name === rewrite?.out || LANGUAGES.some((l) => l.id === name.toLowerCase());
  const others = folders.filter((f) => !isNamed(f));
  // A manifest settles the language, else most of the files do. A folder with a
  // manifest of its own is another project: it counts only when there is nothing
  // else, and so does a port.
  const most = (some: readonly Folder[]): string | undefined => byCount(sum(some))[0];
  const language = settled(own.manifests, sum([own, ...others])) ?? most([own, ...others.filter((f) => f.manifests.size === 0)]) ?? most(others) ?? most(folders);
  if (language === undefined) return { holds: "No source code here. Start REWA in the folder of a project.", languages: [], ports: [], configs };
  const elsewhere = folders.filter((f) => ![undefined, language].includes(languageOf(f)));
  const ports = elsewhere.filter(isNamed).sort((a, b) => Number(b.name === rewrite?.out) - Number(a.name === rewrite?.out));
  const maybe = elsewhere.filter((f) => !isNamed(f) && f.manifests.size > 0);
  const rest = sum([own, ...folders].filter((f) => !ports.includes(f)));
  const report = ".rewa/last/report.json";
  return {
    holds: described(dir, rest, language, more),
    languages: [language, ...byCount(rest).filter((id) => id !== language)].map((id): Language => ({ id, name: languageName(id) })),
    ports: [...ports, ...maybe].map((f) => ({ folder: f.name, language: languageName(languageOf(f)!), ...(maybe.includes(f) ? { maybe: true as const } : {}) })),
    configs,
    ...(rewrite === undefined ? {} : { open: languageName(rewrite.to) }),
    ...(existsSync(join(dir, report)) ? { report } : {}),
  };
}

/** The language pairs of REWA and their languages. */
function registered(): Pick<Facts, "pairs" | "known"> {
  const pairs = createDefaultRegistry().names();
  return { pairs, known: [...new Set(pairs.flatMap((p) => p.split("->")))].map((id) => ({ id, name: languageName(id) })) };
}

async function main([folder = ".", only]: string[]): Promise<void> {
  const print = (facts: Facts): void => void process.stdout.write(`${JSON.stringify(facts)}\n`);
  const { pairs, known } = registered();
  print({ ...folderFacts(folder), pairs, known });
  if (only === "--folder-only") return;
  const { ready = [] } = await doctorReport({ home: homedir(), env: process.env, platform: process.platform });
  print({ ready: ready.map((name) => known!.find((l) => l.name === name)?.id ?? name) });
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2));
