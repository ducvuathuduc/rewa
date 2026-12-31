// Sandboxes and file post-state for app runs.
//
// Each run gets a new temporary root with `cwd/` (the copy of the fresh
// folders, where the program runs), `tmp/` (TMP, TEMP and TMPDIR) and `home/`
// (HOME and USERPROFILE). After the run the three folders are walked again
// and compared with the copy: files written (new paths), modified (same path,
// other bytes) and removed. Paths in `home/` keep their names; paths in `tmp/`
// are keyed by content, because programs give temporary files random names.
// Adapted from Go Anything internal/app (takeSnapshot, runCaseIn and the
// `.removed` list; MIT).

import { createHash } from "node:crypto";
import { closeSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTemp } from "../../temp.js";
import type { AppConfig, Limits } from "./config.js";

/** Most entries a sandbox tree may hold, before and after a run. */
export const TREE_ENTRY_LIMIT = 10_000;
/** Most bytes the fresh folders may hold together. */
export const FRESH_BYTES_LIMIT = 64 * 1_048_576;

/** A run REWA cannot capture (links, limits, a missing program). The result is incomplete. */
export class AppRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AppRefusal";
  }
}

export interface FileState {
  sha256: string;
  size: number;
  /** The bytes, when the file is at most `limits.fileBytes`. Larger files are compared by digest. */
  bytes?: Buffer;
}

/** An empty folder. It stands in the tree under its path and a closing slash, because no file shows it. */
const EMPTY_FOLDER: FileState = { sha256: createHash("sha256").digest("hex"), size: 0 };

/** Posix relative path -> file state. */
export type Tree = Map<string, FileState>;

export interface Sandbox {
  root: string;
  cwd: string;
  tmp: string;
  home: string;
  /** Variables that the configuration gives to both programs. */
  env: Record<string, string>;
  dispose(): void;
}

function copyFresh(from: string, to: string, rel: string, count: { entries: number; bytes: number }): void {
  const st = lstatSync(from);
  if (st.isSymbolicLink() || (!st.isDirectory() && !st.isFile()))
    throw new AppRefusal(`fresh folder entry ${rel} is a link or a special file; REWA copies only real folders and regular files`);
  if (++count.entries > TREE_ENTRY_LIMIT) throw new AppRefusal(`the fresh folders hold more than ${TREE_ENTRY_LIMIT} entries`);
  if (st.isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const e of readdirSync(from).sort()) copyFresh(join(from, e), join(to, e), rel + "/" + e, count);
    return;
  }
  if (st.nlink !== 1) throw new AppRefusal(`fresh folder file ${rel} has other hard links`);
  count.bytes += st.size;
  if (count.bytes > FRESH_BYTES_LIMIT) throw new AppRefusal("the fresh folders hold more than 64 MiB");
  copyFileSync(from, to);
}

/** A new sandbox with the fresh folders copied in. The caller disposes it. */
export function makeSandbox(config: Pick<AppConfig, "dir" | "fresh"> & Partial<Pick<AppConfig, "env">>): Sandbox {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "rewa-app-")));
  const box: Sandbox = {
    root,
    cwd: join(root, "cwd"),
    tmp: join(root, "tmp"),
    home: join(root, "home"),
    env: config.env ?? {},
    dispose: () => removeTemp(root),
  };
  try {
    for (const d of [box.cwd, box.tmp, box.home]) mkdirSync(d);
    // The settings and data folders of Windows belong to the empty sandbox, not to the run.
    if (process.platform === "win32") for (const name of ["Roaming", "Local"]) mkdirSync(join(box.home, "AppData", name), { recursive: true });
    const count = { entries: 0, bytes: 0 };
    for (const f of config.fresh) copyFresh(join(config.dir, ...f.split("/")), join(box.cwd, ...f.split("/")), f, count);
  } catch (e) {
    box.dispose();
    throw e;
  }
  return box;
}

function hashFile(path: string, size: number, keep: boolean): FileState {
  if (keep) {
    const bytes = readFileSync(path);
    return { sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length, bytes };
  }
  const h = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(65_536);
    for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0; ) h.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return { sha256: h.digest("hex"), size };
}

/** Every regular file and every empty folder under `dir`. A link or special file refuses the run. `times` gets the last change of each file. */
export function walkTree(dir: string, fileBytes: number, times?: Map<string, number>): Tree {
  const tree: Tree = new Map();
  let entries = 0;
  const walk = (abs: string, rel: string): void => {
    for (const name of readdirSync(abs).sort()) {
      const path = join(abs, name);
      const r = rel === "" ? name : rel + "/" + name;
      if (++entries > TREE_ENTRY_LIMIT) throw new AppRefusal(`file effects exceed limits: more than ${TREE_ENTRY_LIMIT} entries in the sandbox`);
      const st = lstatSync(path);
      if (st.isSymbolicLink()) throw new AppRefusal(`file effects include a link at ${r}; REWA compares regular files only`);
      if (st.isDirectory() && readdirSync(path).length === 0) tree.set(r + "/", EMPTY_FOLDER);
      else if (st.isDirectory()) walk(path, r);
      else if (st.isFile()) {
        times?.set(r, st.ctimeMs);
        tree.set(r, hashFile(path, st.size, st.size <= fileBytes));
      }
      else throw new AppRefusal(`file effects include a special file at ${r}`);
    }
  };
  walk(dir, "");
  return tree;
}

/** What stands in the working, home and temporary folders of a sandbox, and when each file changed last. */
export interface Contents {
  tree: Tree;
  times: Map<string, number>;
}

/** Keys files of `tmp` by their content digest, with a counter for files of equal content, sorted by their old name first. */
export function tmpKeys<T extends { sha256: string }>(files: readonly [string, T][]): [string, T][] {
  const seen = new Map<string, number>();
  return [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, state]) => {
    const short = state.sha256.slice(0, 12);
    const n = (seen.get(short) ?? 0) + 1;
    seen.set(short, n);
    return [`tmp/${short}${n === 1 ? "" : `-${n}`}`, state] as const;
  });
}

export const contentsOf = (box: Sandbox, fileBytes = -1): Contents => {
  const times = new Map<string, number>();
  const tree: Tree = walkTree(box.cwd, fileBytes, times);
  const homeTimes = new Map<string, number>();
  for (const [p, s] of walkTree(box.home, fileBytes, homeTimes)) {
    tree.set("home/" + p, s);
    const t = homeTimes.get(p);
    if (t !== undefined) times.set("home/" + p, t);
  }
  // An empty folder in tmp holds no content, and random folder names differ too.
  const tmpFiles: [string, FileState][] = [...walkTree(box.tmp, fileBytes)].filter(([p]) => !p.endsWith("/"));
  for (const [key, s] of tmpKeys(tmpFiles)) tree.set(key, s);
  return { tree, times };
};

const sameContents = (a: Contents, b: Contents): boolean =>
  a.tree.size === b.tree.size && [...a.tree].every(([path, s]) => b.tree.get(path)?.sha256 === s.sha256 && b.times.get(path) === a.times.get(path));

/** Makes everything but the working folder new. False when something stays: a program still uses it, or put a file beside the three folders. */
function emptied(box: Sandbox): boolean {
  try {
    for (const d of [box.tmp, box.home]) {
      rmSync(d, { recursive: true });
      mkdirSync(d);
    }
    if (process.platform === "win32") for (const name of ["Roaming", "Local"]) mkdirSync(join(box.home, "AppData", name), { recursive: true });
    return readdirSync(box.root).length === 3;
  } catch {
    return false;
  }
}

/** A sandbox that is ready for a run. */
export interface FreshCopy {
  box: Sandbox;
  before: Contents;
}

/**
 * Copies of the fresh folders for many runs. To copy and to read them again
 * takes longer than most programs run, so a copy that a run left as it was
 * serves the next one.
 */
export class FreshCopies {
  private readonly free: FreshCopy[] = [];
  constructor(private readonly config: Pick<AppConfig, "dir" | "fresh">) {}

  /** A copy that no run uses now, and not the one at `root`: a program that prints where it runs has to be noticed. */
  take(root?: string): FreshCopy {
    const at = this.free.findIndex((c) => c.box.root !== root);
    if (at !== -1) return this.free.splice(at, 1)[0]!;
    const box = makeSandbox(this.config);
    try {
      return { box, before: contentsOf(box) };
    } catch (e) {
      box.dispose();
      throw e;
    }
  }

  /** Keeps the copy for another run when `after` shows no change in it. */
  giveBack(copy: FreshCopy, after: Contents | undefined): void {
    if (after !== undefined && sameContents(copy.before, after) && emptied(copy.box)) this.free.push(copy);
    else copy.box.dispose();
  }

  dispose(): void {
    for (const c of this.free.splice(0)) c.box.dispose();
  }
}

/** Gives `f` copies that serve several runs, and removes them at the end. */
export async function withCopies<T>(config: Pick<AppConfig, "dir" | "fresh">, f: (copies: FreshCopies) => Promise<T>): Promise<T> {
  const copies = new FreshCopies(config);
  try {
    return await f(copies);
  } finally {
    copies.dispose();
  }
}

export interface FileEffects {
  /** New paths. */
  written: Map<string, FileState>;
  /** Paths whose bytes changed. */
  modified: Map<string, FileState>;
  /** Paths that are gone, sorted. */
  removed: string[];
}

/** The run's file effects. More changed files than `limits.files` refuses the run. */
export function diffTrees(before: Tree, after: Tree, limits: Pick<Limits, "files">): FileEffects {
  const written = new Map<string, FileState>();
  const modified = new Map<string, FileState>();
  for (const [path, state] of after) {
    const old = before.get(path);
    if (old === undefined) written.set(path, state);
    else if (old.sha256 !== state.sha256) modified.set(path, state);
  }
  // An empty folder that holds something now is still there.
  const filled = (p: string): boolean => p.endsWith("/") && [...after.keys()].some((q) => q.startsWith(p));
  const removed = [...before.keys()].filter((p) => !after.has(p) && !filled(p)).sort();
  const changed = written.size + modified.size + removed.length;
  if (changed > limits.files) throw new AppRefusal(`file effects exceed limits: ${changed} files changed, the limit is ${limits.files}`);
  return { written, modified, removed };
}
