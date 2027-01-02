// The files of the port: which package each one belongs to, the lists of
// modules that REWA keeps, the last good version of every package, and the
// copy a check builds in. Several agents write into the port at once, so no
// check builds there: it gets the files of its own package as they are now and
// every other package in the version that passed, or not at all.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { withoutMissingPrograms } from "../adapters/lang/cargo.js";
import { removeTemp } from "../temp.js";
import { type PackageState, type PlannedPackage, type Rewrite, type State, lock, readJson, replaceFile, steady, unlock, writeJson } from "./state.js";

/** Folders that tools fill, at the top of a project. No planned file is in one. */
const FILLED = /^(?:node_modules|dist|build|out|target|vendor|coverage|obj|venv|zig-out|zig-cache)$/;

const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() === true;
/** Files below a folder with "/" between their parts. */
const inside = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name).slice(dir.length + 1).replaceAll("\\", "/")) : []);

/** Every file of the port, relative to it. Hidden files stay out: they are settings of tools, or secrets. */
export function portFiles(r: Pick<Rewrite, "port" | "plan">): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(join(r.port, dir), { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules" || e.name === "__pycache__") continue;
      const path = posix.join(dir, e.name);
      if (e.isFile()) out.push(path);
      else if (e.isDirectory() && !(dir === "" && (FILLED.test(e.name) || (e.name === "bin" && /^(?:csharp|go)$/.test(r.plan.to))))) walk(path);
    }
  };
  if (existsSync(r.port)) walk("");
  return out.sort();
}

/** Planned files of a package, relative to the port. */
export const planned = (r: Rewrite, p: PlannedPackage): string[] => [...new Set([...p.files, ...(p.starts ?? [])].map((f) => posix.relative(r.plan.out, f.to)))];

/** A module list that nobody planned: REWA made it, or whoever wrote something into it did so for all. */
const isList = (path: string): boolean => /(?:^|\/)(?:mod\.rs|lib\.rs|__init__\.py)$/.test(path);
const withoutEnd = (path: string): string => path.replace(/\.\w+$/, "");

/**
 * Who a file belongs to that the plan does not name: `cart_items.rs`, `cart/items.rs` and `CartItems.java` to the
 * package that writes `cart`. Undefined for a file of everybody, such as the manifest.
 */
export function ownership(r: Rewrite): (path: string) => PlannedPackage | undefined {
  const byFile = new Map<string, PlannedPackage>();
  const byStem = new Map<string, PlannedPackage>();
  for (const p of r.plan.packages) {
    // The files of an outline belong to the packages that fill them.
    if (p.part === "outline") continue;
    for (const f of planned(r, p)) {
      byFile.set(f, p);
      if (!isList(f)) byStem.set(withoutEnd(f).toLowerCase(), p);
    }
  }
  return (path) => {
    const known = byFile.get(path);
    if (known !== undefined || isList(path)) return known;
    const stem = withoutEnd(path);
    // The longest name that ends where a new word begins.
    for (let at = stem.length; at > 0; at--) {
      if (at < stem.length && !/[^a-z]/.test(stem[at]!)) continue;
      const p = byStem.get(stem.slice(0, at).toLowerCase());
      if (p !== undefined) return p;
    }
    return undefined;
  };
}

// ---------------------------------------------------------------------------
// Module lists

/** Folders of a language whose files are only found when a list names them: each list with what it has to name. */
export function moduleLists(to: string, files: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (to === "python") {
    for (const f of files) {
      for (let dir = posix.dirname(f); f.endsWith(".py") && dir !== "."; dir = posix.dirname(dir)) out.set(posix.join(dir, "__init__.py"), []);
    }
  }
  if (to !== "rust") return out;
  const children = new Map<string, Set<string>>([["src", new Set()]]);
  for (const f of files) {
    if (!/^src\/.*\.rs$/.test(f) || f.startsWith("src/bin/") || f === "src/lib.rs" || f === "src/main.rs") continue;
    let [dir, name] = [posix.dirname(f), posix.basename(f, ".rs")];
    if (name === "mod") [dir, name] = [posix.dirname(dir), posix.basename(dir)];
    for (; dir !== "."; [dir, name] = [posix.dirname(dir), posix.basename(dir)]) if (/^[a-z_]\w*$/i.test(name)) children.set(dir, (children.get(dir) ?? new Set()).add(name));
  }
  // `cart.rs` beside the folder `cart` is its list, where there is one.
  for (const [dir, names] of children) out.set(dir === "src" ? "src/lib.rs" : files.has(`${dir}.rs`) ? `${dir}.rs` : `${dir}/mod.rs`, [...names].sort());
  return out;
}

/** The module that a line of Rust names with `mod x;`. */
const moduleOf = (line: string): string | undefined => /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?mod[ \t]+(?:r#)?(\w+)[ \t]*;/.exec(line)?.[1];

/** A Rust file with one `pub mod` line for each of these modules. `exact`: and without a line for any other. */
export function withModules(text: string, modules: readonly string[], exact: boolean): string {
  const all = text.split("\n");
  // A line with an attribute above it says where its file is, or when it counts: that is somebody's own.
  const lines = exact ? all.filter((l, i) => moduleOf(l) === undefined || modules.includes(moduleOf(l)!) || /\]\s*$/.test(all[i - 1] ?? "")) : all;
  const known = lines.map(moduleOf);
  const missing = modules.filter((m) => !known.includes(m)).map((m) => `pub mod ${m};`);
  if (missing.length === 0) return lines.join("\n");
  const last = Math.max(...known.map((m, i) => (m === undefined ? -1 : i)));
  // The first lines may hold what belongs to the whole file: `//!` and `#![...]`.
  const head = lines.findIndex((l) => l.trim() !== "" && !/^\s*(?:\/\/!|#!\[)/.test(l));
  const at = last >= 0 ? last + 1 : head < 0 ? lines.length : head;
  return [...lines.slice(0, at), ...missing, ...lines.slice(at)].join("\n").replace(/^\n+/, "").replace(/\n*$/, "\n");
}

/**
 * Adds to the port what its lists lack. Call it under the lock: only REWA writes these lines. `busy`: files that
 * another agent has open right now; the check of its own package adds their lines.
 */
export function writeModuleLists(r: Rewrite, busy: ReadonlySet<string>): void {
  const plannedFiles = new Set(r.plan.packages.flatMap((p) => planned(r, p)));
  for (const [list, modules] of moduleLists(r.plan.to, new Set(portFiles(r)))) {
    const path = join(r.port, list);
    const there = existsSync(path);
    // Its writer has still to write it; a check copes without it.
    if (busy.has(list) || (!there && (plannedFiles.has(list) || plannedFiles.has(list.replace(/\/mod\.rs$/, ".rs"))))) continue;
    const text = there ? readFileSync(path, "utf8") : "";
    const next = r.plan.to === "rust" ? withModules(text, modules, false) : text;
    if (!there || next !== text) replaceFile(path, next);
  }
}

// ---------------------------------------------------------------------------
// The last good version

const goodDir = (r: Rewrite, id: string): string => join(r.dir, "good", id);
/** The files of the last version of a package that compiled, each with where it is kept. */
export const goodFiles = (r: Rewrite, id: string): [string, string][] => inside(goodDir(r, id)).map((f) => [f, join(goodDir(r, id), f)]);
/** Packages that others can build with: every one that passed once, and one that did not but has a version that compiles. */
export function usable(r: Rewrite, state: State): Set<string> {
  const good = join(r.dir, "good");
  return new Set([...(existsSync(good) ? readdirSync(good) : []), ...Object.keys(state).filter((id) => /^(?:passed|built)$/.test(state[id]!.status))]);
}

export const stampOf = (path: string): string => ((s) => (s === undefined ? "" : `${s.size}:${s.mtimeMs}`))(statSync(path, { throwIfNoEntry: false }));
/** The lines that REWA adds are no change of the package. */
const ownText = (path: string, bytes: Buffer): Buffer | string => (path.endsWith(".rs") ? bytes.toString("utf8").split("\n").filter((l) => !/^pub mod \w+;\s*$/.test(l)).join(" ").replace(/\s+/g, " ").trim() : bytes);

export function digest(root: string, files: readonly string[]): string {
  const hash = createHash("sha256");
  for (const f of [...files].sort()) hash.update(`${f}\0`).update(existsSync(join(root, f)) ? ownText(f, steady(() => readFileSync(join(root, f)))) : "").update("\0");
  return hash.digest("hex");
}

/** Keeps the files of a check for the checks of others; `from` is the copy it built. Call it under the lock. */
export function keepGood(r: Rewrite, p: PlannedPackage, from: string, files: readonly string[]): Required<Pick<PackageState, "hash" | "stamp">> {
  const dir = goodDir(r, p.id);
  const now = new Set(files);
  const hash = digest(from, files);
  for (const f of files) {
    const text = readFileSync(join(from, f));
    if (existsSync(join(dir, f)) && text.equals(readFileSync(join(dir, f)))) continue;
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    replaceFile(join(dir, f), text);
  }
  for (const f of inside(dir)) if (!now.has(f)) rmSync(join(dir, f), { force: true });
  // Somebody may have changed the port while it was compared: then its times say nothing, and the digest tells later.
  const same = digest(r.port, files) === hash;
  return { hash, stamp: Object.fromEntries(files.map((f) => [f, same ? stampOf(join(r.port, f)) : ""])) };
}

/** Whether a package that is done has other files now than at its last good check. */
export function changed(r: Rewrite, p: PlannedPackage, s: PackageState): boolean {
  if (s.hash === undefined || s.stamp === undefined || p.part === "outline" || (s.status !== "passed" && s.status !== "built")) return false;
  const files = Object.keys(s.stamp);
  return files.some((f) => stampOf(join(r.port, f)) !== s.stamp![f]) && digest(r.port, files) !== s.hash;
}

// ---------------------------------------------------------------------------
// The copy a check builds in

export interface Stage {
  /** The copy of the port. */
  port: string;
  /** The folder of this copy, with its lock and the record of what is in it. */
  dir: string;
}

/** A copy that no other check uses. Copies stay for the next check, which then finds most files and compiled code in place. */
export function takeStage(r: Rewrite): Stage {
  for (let n = 1; ; n++) {
    const dir = join(r.dir, "stage", String(n));
    mkdirSync(dir, { recursive: true });
    if (lock(join(dir, "lock"))) return { dir, port: join(dir, "port") };
  }
}

export const leaveStage = (stage: Stage): void => unlock(join(stage.dir, "lock"));

/** Folders of installed libraries. They are large and only read, so the copy gets a link to each. */
function libraries(r: Rewrite): string[] {
  // Composer's own files find the classes of the project from where they are, so these are copied.
  const folders = (dir: string): string[] => (existsSync(join(r.port, dir)) ? readdirSync(join(r.port, dir), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => `${dir}/${e.name}`) : []);
  return r.plan.to === "php" ? [...folders("vendor").filter((d) => d !== "vendor/composer"), ...folders("vendor/composer")] : ["node_modules", "vendor", "target/dependency"];
}

/** Files that a build needs although they are hidden or in a folder that a tool fills. */
export function settings(r: Rewrite): string[] {
  const composer = r.plan.to === "php" && existsSync(join(r.port, "vendor/composer")) ? readdirSync(join(r.port, "vendor/composer")).map((f) => `vendor/composer/${f}`) : [];
  return [".cargo/config.toml", ".dart_tool/package_config.json", "vendor/autoload.php", ...composer].filter((f) => isFile(join(r.port, f)));
}

/**
 * Makes the copy hold exactly these files, each from its path, and the lists for them. False when one of them was
 * replaced meanwhile: the copy may then hold two versions of a package.
 */
export function fillStage(r: Rewrite, stage: Stage, files: ReadonlyMap<string, string>): boolean {
  const record = join(stage.dir, "files.json");
  const known = existsSync(record) ? readJson<Record<string, string>>(record) : undefined;
  rmSync(record, { force: true });
  // A copy without a record is from a check that was stopped halfway.
  if (known === undefined) removeTemp(stage.port);
  mkdirSync(stage.port, { recursive: true });
  const lists = moduleLists(r.plan.to, new Set(files.keys()));
  for (const f of Object.keys(known ?? {})) if (!files.has(f) && !lists.has(f)) rmSync(join(stage.port, f), { force: true });
  const now: Record<string, string> = {};
  const put = (f: string, key: string, write: (path: string) => void): void => {
    now[f] = key;
    const path = join(stage.port, f);
    if (known?.[f] === key && existsSync(path)) return;
    mkdirSync(dirname(path), { recursive: true });
    write(path);
    // Compilers compare times, and a copy has the time of its original.
    utimesSync(path, new Date(), new Date());
  };
  const made = r.plan.to === "rust" ? [...lists] : [...lists].filter(([list]) => !files.has(list));
  for (const [list, modules] of made) {
    const from = files.get(list);
    const text = r.plan.to === "rust" ? withModules(from === undefined ? "" : steady(() => readFileSync(from, "utf8")), modules, true) : "";
    put(list, createHash("sha256").update(text).digest("hex"), (path) => writeFileSync(path, text));
  }
  const manifest = r.plan.to === "rust" ? files.get("Cargo.toml") : undefined;
  if (manifest !== undefined) {
    // The program may belong to a package that comes later.
    const text = withoutMissingPrograms(steady(() => readFileSync(manifest, "utf8")), (path) => files.has(path));
    put("Cargo.toml", createHash("sha256").update(text).digest("hex"), (path) => writeFileSync(path, text));
  }
  const copies = [...files].filter(([f]) => now[f] === undefined).map(([f, from]) => ({ f, from, stamp: stampOf(from) }));
  for (const { f, from, stamp } of copies) put(f, `${stamp} ${from}`, (path) => steady(() => copyFileSync(from, path)));
  for (const f of libraries(r)) {
    const [from, to] = [join(r.port, f), join(stage.port, f)];
    if (!existsSync(from) || existsSync(to)) continue;
    mkdirSync(dirname(to), { recursive: true });
    symlinkSync(from, to, "junction");
  }
  writeJson(record, now);
  return copies.every(({ from, stamp }) => stampOf(from) === stamp);
}

/** Takes out the lists that nobody planned whose folder has no other file here: they would name files that are not there. */
export function dropEmptyLists(files: Map<string, string>, owner: (path: string) => PlannedPackage | undefined): void {
  const list = (f: string): boolean => isList(f) && owner(f) === undefined;
  const real = [...files.keys()].filter((f) => !list(f));
  for (const f of files.keys()) if (list(f) && !real.some((x) => x.startsWith(`${posix.dirname(f)}/`))) files.delete(f);
}

/** The packages that this one uses, or that use it, directly or over others. */
export function linked(r: Rewrite, id: string, way: "uses" | "usedBy"): Set<string> {
  const byId = new Map(r.plan.packages.map((p) => [p.id, p]));
  const out = new Set<string>();
  const walk = [id];
  for (let at = walk.pop(); at !== undefined; at = walk.pop()) for (const u of byId.get(at)![way]) if (!out.has(u)) (out.add(u), walk.push(u));
  return out;
}

export interface Staged {
  /** Each file of the copy with the path it comes from. */
  files: Map<string, string>;
  /** The files of the package, and the ones its writer added. */
  own: string[];
}

/**
 * What a check of this package builds: its own files as they are, the good version of the others except the ones that
 * use it, and what belongs to nobody. `without`: packages and files that do not compile and that it does not use.
 */
export function stageFiles(r: Rewrite, p: PlannedPackage, without: ReadonlySet<string> = new Set()): Staged {
  const owner = ownership(r);
  const files = new Map<string, string>();
  const names = new Set(planned(r, p));
  const own: string[] = [];
  for (const f of portFiles(r)) {
    const of = names.has(f) ? p : owner(f);
    if (of === p) own.push(f);
    else if (of === undefined && !without.has(f)) files.set(f, join(r.port, f));
  }
  const above = linked(r, p.id, "usedBy");
  // Outlines come first in the plan, so a version with bodies replaces theirs.
  for (const q of r.plan.packages) {
    if (q === p || without.has(q.id) || above.has(q.id)) continue;
    for (const [f, path] of goodFiles(r, q.id)) files.set(f, path);
  }
  for (const f of [...settings(r), ...own]) files.set(f, join(r.port, f));
  dropEmptyLists(files, owner);
  return { files, own };
}
