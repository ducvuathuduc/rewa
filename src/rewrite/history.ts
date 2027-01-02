// Snapshots of a package's files, and the ways back: undo one attempt, restore
// the last good version, or clear the port while keeping the plan and records.
// Every change of the port happens under the state lock, and a file is written
// through a temporary name so that a reader sees the old one or the new one.

import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import type { CommandContext } from "../toolkit-cli/command.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { type Answer, checkCommand, command, count, here, paragraphs } from "./answer.js";
import { digest, ownership, planned, portFiles, stampOf } from "./port.js";
import { HOME, type PackageState, type PlannedPackage, type Rewrite, type State, locked, newState, packageOf, readJson, readState, replaceFile, steady, writeJson } from "./state.js";
import { TARGETS } from "./targets.js";

/** How many snapshots a package keeps; older ones are deleted when a new one is taken. */
export const MOST_SNAPSHOTS = 10;

export interface SnapshotMeta {
  at: string;
  by?: string;
  state: PackageState;
}

export interface Snapshot {
  n: number;
  meta: SnapshotMeta;
  files: Map<string, Buffer>;
}

const FOLD_CASE = process.platform === "win32";

function within(dir: string, target: string): boolean {
  const a = FOLD_CASE ? dir.toLowerCase() : dir;
  const b = FOLD_CASE ? target.toLowerCase() : target;
  const prefix = a.endsWith(sep) ? a : a + sep;
  return b === a || b.startsWith(prefix);
}

/** The real location of `p`: the real path of its nearest existing ancestor plus the rest. Null for a dangling link. */
function realLocation(p: string): string | null {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(cur);
      return rest.length === 0 ? real : join(real, ...rest.reverse());
    } catch {
      try {
        if (lstatSync(cur).isSymbolicLink()) return null;
      } catch {
        // does not exist: try the parent
      }
    }
    const parent = dirname(cur);
    if (parent === cur) return resolve(p);
    rest.push(basename(cur));
    cur = parent;
  }
}

/** Splits a relative path of the port, refusing what could name another file or a file outside it. */
function segments(rel: string): string[] {
  const bad = (why: string): CliStop => new CliStop(3, `refusing to touch ${JSON.stringify(rel)}: ${why}`);
  if (rel === "" || rel.includes("\0") || isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) throw bad("it is not a path inside the port.");
  const parts = rel.split(/[\\/]/);
  for (const seg of parts) {
    if (seg === "" || seg === "." || seg === "..") throw bad("it is not a path inside the port.");
    if (/[. ]$/.test(seg) || seg.includes(":")) throw bad("Windows would open it under another name.");
  }
  return parts;
}

/** The path of a file of the port, after checking that it resolves inside the port folder. */
export function portTarget(r: Pick<Rewrite, "port">, rel: string): string {
  const parts = segments(rel);
  const root = resolve(r.port);
  const target = resolve(root, ...parts);
  const outside = (): CliStop => new CliStop(3, `refusing to touch ${JSON.stringify(rel)}: it is not inside the port ${r.port}.`);
  if (!within(root, target) || target === root) throw outside();
  const realRoot = realLocation(root);
  const realTarget = realLocation(target);
  if (realRoot === null || realTarget === null || !within(realRoot, realTarget) || realTarget === realRoot) throw outside();
  return target;
}

/** Refuses a folder that is not inside `parent`, also after links are resolved. */
function underDir(parent: string, child: string, label: string): void {
  const realParent = realLocation(parent);
  const realChild = realLocation(child);
  if (realParent === null || realChild === null || !within(realParent, realChild) || realChild === realParent) {
    throw new CliStop(3, `refusing to use ${label}: it is not inside ${parent}.`);
  }
}

/** The files of the port that belong to a package: its planned files and the ones ownership gives to it. */
export function partFiles(r: Rewrite, p: PlannedPackage): string[] {
  const names = new Set(planned(r, p));
  const owner = ownership(r);
  return portFiles(r).filter((f) => names.has(f) || owner(f) === p);
}

const snapshotRoot = (r: Rewrite, id: string): string => join(r.dir, "history", id);

function snapshotNumbers(dir: string): number[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d+$/.test(e.name) && Number(e.name) >= 1)
    .map((e) => Number(e.name))
    .sort((a, b) => a - b);
}

function pruneSnapshots(root: string): void {
  const numbers = snapshotNumbers(root);
  for (const n of numbers.slice(0, Math.max(0, numbers.length - MOST_SNAPSHOTS))) {
    steady(() => rmSync(join(root, String(n)), { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  }
}

/** Copies the files of a package into `history/<package>/<n>/`, with a `meta.json`. Call it under the lock. */
export function snapshotPart(r: Rewrite, p: PlannedPackage, meta: SnapshotMeta): number {
  const root = snapshotRoot(r, p.id);
  mkdirSync(root, { recursive: true });
  underDir(r.dir, root, `${HOME}/history/${p.id}`);
  const n = (snapshotNumbers(root).at(-1) ?? 0) + 1;
  const temp = join(root, `.tmp-${n}-${randomBytes(4).toString("hex")}`);
  mkdirSync(temp, { recursive: true });
  try {
    for (const f of partFiles(r, p)) {
      const source = portTarget(r, f);
      if (!existsSync(source)) continue;
      const dest = join(temp, ...segments(f));
      mkdirSync(dirname(dest), { recursive: true });
      replaceFile(dest, steady(() => readFileSync(source)));
    }
    writeJson(join(temp, "meta.json"), meta);
    steady(() => renameSync(temp, join(root, String(n))));
  } catch (error) {
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
    throw error;
  }
  pruneSnapshots(root);
  return n;
}

/** Every file below a folder, with "/" between the parts. Links are refused. */
function readTree(dir: string, skipRootMeta: boolean): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (rel: string): void => {
    const at = rel === "" ? dir : join(dir, ...rel.split("/"));
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const child = rel === "" ? e.name : `${rel}/${e.name}`;
      if (skipRootMeta && child === "meta.json") continue;
      if (e.isSymbolicLink()) throw new CliStop(3, `refusing to read ${JSON.stringify(child)}: it is a link, not a file.`);
      if (e.isDirectory()) {
        segments(child);
        walk(child);
        continue;
      }
      if (!e.isFile()) continue;
      segments(child);
      out.set(child, steady(() => readFileSync(join(dir, ...child.split("/")))));
    }
  };
  walk("");
  return out;
}

/** Reads snapshot `n` of a package. A missing or damaged snapshot exits with 2. */
export function readSnapshot(r: Rewrite, p: PlannedPackage, n: number): Snapshot {
  const dir = join(snapshotRoot(r, p.id), String(n));
  const missing = (why: string): CliStop => new CliStop(2, `${p.id} has no snapshot ${n}: ${why}. Snapshots are made by brief and undo, and are numbered from 1.`);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw missing(`there is no ${HOME}/history/${p.id}/${n}`);
  underDir(r.dir, dir, `${HOME}/history/${p.id}/${n}`);
  const metaPath = join(dir, "meta.json");
  if (!existsSync(metaPath)) throw missing("its meta.json is missing");
  let meta: SnapshotMeta;
  try {
    meta = readJson<SnapshotMeta>(metaPath);
  } catch {
    throw missing("its meta.json cannot be read");
  }
  if (meta === null || typeof meta !== "object" || meta.state === null || typeof meta.state !== "object" || typeof meta.state.status !== "string") throw missing("its meta.json has no state");
  return { n, meta, files: readTree(dir, true) };
}

/** Removes empty folders below the port; the port folder itself stays. */
function pruneEmpty(root: string): void {
  if (!existsSync(root)) return;
  const walk = (dir: string): boolean => {
    let empty = true;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && !e.isSymbolicLink()) {
        if (walk(join(dir, e.name))) steady(() => rmdirSync(join(dir, e.name)));
        else empty = false;
      } else empty = false;
    }
    return empty;
  };
  walk(root);
}

/** Makes the port hold exactly these files for a package, and removes its other files there. */
function applyFiles(r: Rewrite, p: PlannedPackage, files: ReadonlyMap<string, Buffer>): void {
  // Every path is checked before anything is written or removed.
  const writes = [...files].map(([rel, bytes]) => ({ target: portTarget(r, rel), bytes }));
  const removals = partFiles(r, p).filter((rel) => !files.has(rel)).map((rel) => portTarget(r, rel));
  for (const { target, bytes } of writes) {
    mkdirSync(dirname(target), { recursive: true });
    replaceFile(target, bytes);
  }
  for (const target of removals) steady(() => rmSync(target, { force: true }));
  pruneEmpty(r.port);
}

const cloneState = (s: PackageState): PackageState => JSON.parse(JSON.stringify(s)) as PackageState;

export async function undo(ctx: CommandContext, r: Rewrite, args: { package?: string; to?: string | number }): Promise<Answer> {
  const p = packageOf(r, args.package ?? "");
  const raw = args.to === undefined ? "" : String(args.to).trim();
  if (raw === "") throw new CliStop(2, `say which snapshot to return to: ${command(ctx, r.root, `undo ${p.id} --to <n>`)}`);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 1) throw new CliStop(2, `a snapshot is a number from 1: ${JSON.stringify(raw)}`);
  const n = Number(raw);
  const result = await locked(r.dir, () => {
    const snap = readSnapshot(r, p, n);
    const state = readState(r);
    const current = state[p.id] ?? newState();
    const saved = snapshotPart(r, p, { at: new Date().toISOString(), ...(current.by === undefined ? {} : { by: current.by }), state: cloneState(current) });
    applyFiles(r, p, snap.files);
    state[p.id] = cloneState(snap.meta.state);
    writeJson(join(r.dir, "state.json"), state);
    return { saved, status: state[p.id]!.status, files: [...snap.files.keys()].sort() };
  });
  return {
    exitCode: 0,
    text: paragraphs([
      `${p.id}: files and state are back at snapshot ${n} (${result.status}). The files from before are snapshot ${result.saved}, so this undo can be undone: ${command(ctx, r.root, `undo ${p.id} --to ${result.saved}`)}.`,
      `Files in snapshot ${n}: ${result.files.length === 0 ? "none" : count(result.files.length, "file")}.`,
    ]),
    json: { schema: "rewa.rewrite-undo/1", package: p.id, to: n, saved: result.saved, status: result.status, files: result.files },
  };
}

export async function restore(ctx: CommandContext, r: Rewrite, args: { package?: string }): Promise<Answer> {
  const p = packageOf(r, args.package ?? "");
  const result = await locked(r.dir, () => {
    const dir = join(r.dir, "good", p.id);
    const missing = new CliStop(3, `${p.id} has no good version to restore: ${HOME}/good/${p.id} is missing. Check it first: ${checkCommand(ctx, r, p)}`);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) throw missing;
    underDir(r.dir, dir, `${HOME}/good/${p.id}`);
    const files = readTree(dir, false);
    if (files.size === 0) throw new CliStop(3, `${p.id} has no good version to restore: ${HOME}/good/${p.id} holds no file. Check it first: ${checkCommand(ctx, r, p)}`);
    applyFiles(r, p, files);
    const names = [...files.keys()].sort();
    const hash = digest(r.port, names);
    const state = readState(r);
    const s = state[p.id] ?? newState();
    // Only a check that passed can mark the package as passed. A good copy that a failed check kept is not one.
    const proved: "passed" | "built" | undefined =
      s.good !== undefined
        ? s.good.hash === hash && (s.good.status === "passed" || s.good.status === "built") ? s.good.status : undefined
        : (s.status === "passed" || s.status === "built") && s.hash === hash ? s.status : undefined;
    const now = new Date().toISOString();
    if (proved !== undefined) {
      const { reason: _reason, found: _found, by: _by, since: _since, ...rest } = s;
      state[p.id] = { ...rest, status: proved, tries: 0, differs: [], at: now, hash, stamp: Object.fromEntries(names.map((f) => [f, stampOf(join(r.port, f))])), good: { hash, status: proved } };
    } else {
      const { hash: _hash, stamp: _stamp, good: _good, found: _found, by: _by, since: _since, ...rest } = s;
      state[p.id] = { ...rest, status: "open", tries: 0, differs: [], at: now, reason: "restored from good; check it" };
    }
    writeJson(join(r.dir, "state.json"), state);
    return { files: names.length, status: state[p.id]!.status, proved: proved !== undefined };
  });
  const next = result.proved ? command(ctx, r.root, "next") : checkCommand(ctx, r, p);
  return {
    exitCode: 0,
    text: paragraphs([
      result.proved
        ? `${p.id}: restored its good version (${count(result.files, "file")}). Its files are the ones that passed a check, so its status is ${result.status} again.`
        : `${p.id}: restored its good version (${count(result.files, "file")}). REWA cannot show that these are the files that passed a check, so ${p.id} is open again and needs a check.`,
      `Next: ${next}`,
    ]),
    json: { schema: "rewa.rewrite-restore/1", package: p.id, files: result.files, status: result.status, proved: result.proved, next },
  };
}

const isModuleList = (path: string): boolean => /(?:^|\/)(?:mod\.rs|lib\.rs|__init__\.py)$/.test(path);

/** Refuses a port that is not a folder inside the project, as the plan names it. */
function checkedPort(r: Rewrite): void {
  const out = r.plan.out;
  const parts = out.split(/[\\/]/);
  const wrong = (why: string): CliStop => new CliStop(3, `the port folder named by the plan, ${JSON.stringify(out)}, is not a folder of the project: ${why}. Run rewrite start again.`);
  if (out === "" || isAbsolute(out) || /^[A-Za-z]:/.test(out) || parts.some((s) => s === "" || s === "." || s === ".." || /[. ]$/.test(s) || s.includes(":"))) throw wrong("its name leaves the project");
  const root = resolve(r.root);
  const expected = resolve(root, out);
  if (expected === root || !within(root, expected)) throw wrong("its name leaves the project");
  if (resolve(r.port) !== expected) throw new CliStop(3, `the port folder ${r.port} is not the one named by the plan: ${expected}`);
  if (existsSync(expected) && !statSync(expected).isDirectory()) throw wrong("it is not a folder");
  const realRoot = realLocation(root);
  const realPort = realLocation(expected);
  if (realRoot === null || realPort === null || realPort === realRoot || !within(realRoot, realPort)) throw wrong("it does not resolve to a folder inside the project");
}

/** The files that `rewrite start` wrote into the port for the new project. */
function skeletonPaths(r: Rewrite): string[] {
  const kinds = new Set(r.plan.parts.map((p) => p.kind));
  return Object.keys(TARGETS[r.plan.to]!.files?.({ name: r.plan.name, root: r.root, version: "", program: kinds.has("command") || r.plan.programs.length > 0, programs: r.plan.programs, service: kinds.has("service") }) ?? {});
}

/** Files that REWA's rewrite wrote into the port: planned files, owned files, module lists and the skeleton. */
function resetTargets(r: Rewrite): string[] {
  if (!existsSync(r.port)) return [];
  const owner = ownership(r);
  const plannedFiles = new Set(r.plan.packages.flatMap((p) => planned(r, p)));
  const skeleton = new Set(skeletonPaths(r));
  return portFiles(r).filter((f) => plannedFiles.has(f) || owner(f) !== undefined || isModuleList(f) || skeleton.has(f));
}

function ask(question: string): Promise<string | undefined> {
  return new Promise((done) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      done(answer);
    });
    rl.on("close", () => {
      if (!answered) done(undefined);
    });
  });
}

export async function reset(ctx: CommandContext, r: Rewrite, args: { yes?: boolean }): Promise<Answer> {
  checkedPort(r);
  // Refuse before deleting anything when a file that belongs to the rewrite resolves outside the port.
  for (const f of new Set([...resetTargets(r), ...r.plan.packages.flatMap((p) => planned(r, p)), ...skeletonPaths(r)])) portTarget(r, f);
  if (args.yes !== true) {
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) throw new CliStop(2, `${command(ctx, r.root, "reset")} needs --yes when this is not a terminal.`, true);
    const answer = await ask(`Remove the files of ${here(ctx, r, r.plan.out)} that REWA wrote and set every part open again? [y/N] `);
    if (answer === undefined || !/^(y|yes)$/i.test(answer.trim())) {
      return { exitCode: 0, text: "cancelled. Nothing was removed.\n", json: { schema: "rewa.rewrite-reset/1", removed: [], cancelled: true } };
    }
  }
  const removed = await locked(r.dir, () => {
    const files = resetTargets(r);
    for (const f of files) {
      const target = portTarget(r, f);
      steady(() => rmSync(target, { force: true }));
    }
    pruneEmpty(r.port);
    const state: State = {};
    for (const p of r.plan.packages) state[p.id] = newState();
    writeJson(join(r.dir, "state.json"), state);
    return files;
  });
  const next = command(ctx, r.root, "next");
  return {
    exitCode: 0,
    text: paragraphs(
      [`${count(removed.length, "file")} removed from ${here(ctx, r, r.plan.out)}. Every part is open again; the plan, notes, records, history and good versions stay.`],
      [`Next: ${next}`],
    ),
    json: { schema: "rewa.rewrite-reset/1", removed, packages: r.plan.packages.length, next },
  };
}
