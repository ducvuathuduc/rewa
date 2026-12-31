// An open rewrite: its plan, how far every package is and what was decided, in
// `<project>/.rewa/rewrite/`. Several agents run commands at the same moment.
// So the state changes only under a lock, always from what is stored at that
// moment, and a new version replaces the old one in one step: no command loses
// what another one stored, and nobody reads half a file.

import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { UnitRef } from "../engine/types.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { closest } from "../toolkit-cli/suggest.js";
import type { Kind } from "./patterns.js";
import type { RewritePlan, WorkPackage } from "./plan.js";

export const HOME = ".rewa/rewrite";

/** A function REWA can call, with its name in the port where that is another one. */
export interface PlannedUnit extends UnitRef {
  name?: string;
}

/** A public part of the original that no check of a package calls, with the reason. */
export interface Uncalled {
  name: string;
  reason: string;
}

export interface PlannedPackage extends WorkPackage {
  /** Functions REWA can call in its files; missing until the original could be read. */
  units?: PlannedUnit[];
  uncalled?: Uncalled[];
}

/** `plan.json`: written by `start`, never changed after it. */
export interface Plan extends RewritePlan {
  /** What the project is called: the name of the new crate, module or package. */
  name: string;
  /** The version of REWA that looked for the functions; plans of older ones do not say it. */
  rewa?: string;
  /** The one folder of the project that is rewritten. */
  only?: string;
  /** Files in which a program begins, relative to the port. */
  programs: string[];
  packages: PlannedPackage[];
  /** Why the functions of a language are not known: the first brief or check looks again. */
  unread: { language: string; why: string }[];
}

export type Status = "open" | "taken" | "passed" | "built" | "differs" | "blocked";

export interface PackageState {
  status: Status;
  /** Failed checks since the last good one. */
  tries: number;
  /** When a command last changed it. */
  at: string;
  /** Who works on it, and since when. */
  by?: string;
  since?: string;
  /** Functions compared by the last check, and the calls they got. */
  functions: number;
  cases: number;
  /** Functions that did not match in the last check. */
  differs: string[];
  /** What no check has called. */
  unchecked: Uncalled[];
  /** Why it is blocked, or what the last check found. */
  reason?: string;
  /** What the last check of a blocked package found. */
  found?: string;
  /** In which ways its answers were wrong in any check, also after the repair. */
  kinds?: Kind[];
  /** What its writer tells the writers of the packages that use it, one sentence each. */
  told?: string[];
  /** When the check began whose result this is. */
  checked?: string;
  /** Digest of its files at the last good check, and the size and time each one had then: files that still have these need no reading. */
  hash?: string;
  stamp?: Record<string, string>;
}

export type State = Record<string, PackageState>;

export interface Rewrite {
  /** Folder of the project. */
  root: string;
  /** Folder of the plan and the state. */
  dir: string;
  /** Folder of the port. */
  port: string;
  plan: Plan;
}

/** The rewrite of the project in `repo`, or in the nearest folder at or above `cwd` that has one. `cli`: what starts REWA here. */
export function openRewrite(cwd: string, repo?: string, cli = "rewa"): Rewrite {
  for (let root = resolve(cwd, repo ?? "."); ; root = dirname(root)) {
    if (existsSync(join(root, HOME, "plan.json"))) return loadRewrite(root, cli);
    if (repo !== undefined || dirname(root) === root) throw new CliStop(3, `no rewrite is open in ${repo ?? cwd}. Start one in the folder of the project: ${cli} rewrite start --to <language>`);
  }
}

function loadRewrite(root: string, cli: string): Rewrite {
  const dir = join(root, HOME);
  const plan = readJson<Plan>(join(dir, "plan.json"));
  if (plan.schema !== "rewa.rewrite/1") throw new CliStop(3, `another version of REWA made the plan in ${dir}. Make it again: ${cli} rewrite start --to ${plan.to} --again`);
  // Functions that a check found, because the original could not be read before.
  const later = join(dir, "units.json");
  if (existsSync(later)) {
    const found = readJson<Record<string, Pick<PlannedPackage, "units" | "uncalled">>>(later);
    for (const p of plan.packages) Object.assign(p, found[p.id]);
  }
  leaveOut(plan, readSkipped({ dir }));
  return { root, dir, port: join(root, plan.out), plan };
}

/** What a person took out of the final check, with the reason. */
export interface Skipped {
  name: string;
  why: string;
}
export const SKIPPED = "skipped.json";
export const readSkipped = (r: Pick<Rewrite, "dir">): Skipped[] => ((path) => (existsSync(path) ? readJson<Skipped[]>(path) : []))(join(r.dir, SKIPPED));

/** A difference between the port and the original that somebody keeps, and no case shows. It is only told: no check reads it to decide. */
export interface KnownDifference {
  what: string;
  why: string;
}
export const KNOWN = "known.json";
export const readKnown = (r: Pick<Rewrite, "dir">): KnownDifference[] => ((path) => (existsSync(path) ? readJson<KnownDifference[]>(path) : []))(join(r.dir, KNOWN));

/** How the reason of a function begins that a person took out. */
export const TAKEN = "taken out: ";
/** Whether somebody means this function: by its name, with its file in front, or by the file alone. */
export const meansUnit = (u: PlannedUnit, said: string): boolean => [u.name, u.symbol, `${u.file}#${u.symbol}`, `${u.file}#${u.name}`].includes(said) || u.file === said.replaceAll("\\", "/").replace(/^\.\//, "");

/** Functions that a person took out are not called any more. Every brief, check and report names them with the reason. */
function leaveOut(plan: Plan, taken: readonly Skipped[]): void {
  for (const p of plan.packages) {
    // Its own name says more than the one of its file.
    const meant = (u: PlannedUnit): Skipped | undefined => ((all) => all.find((t) => t.name.includes(u.symbol) || t.name === u.name) ?? all[0])(taken.filter((t) => meansUnit(u, t.name)));
    const out = (p.units ?? []).flatMap((u) => ((t) => (t === undefined ? [] : [{ u, why: t.why }]))(meant(u)));
    if (out.length === 0) continue;
    p.units = p.units!.filter((u) => !out.some((o) => o.u === u));
    p.uncalled = [...(p.uncalled ?? []), ...out.map(({ u, why }) => ({ name: u.name ?? u.symbol, reason: `${TAKEN}${why}` }))];
  }
}

/** The package called `id`, or exit 2 with the nearest name. */
export function packageOf(r: Rewrite, id: string): PlannedPackage {
  const found = r.plan.packages.find((p) => p.id === id);
  if (found !== undefined) return found;
  if (id === "") throw new CliStop(2, `name a package of this rewrite, for example ${r.plan.packages[0]!.id}. "rewrite status --json" lists all of them.`);
  const near = closest(id, r.plan.packages.map((p) => p.id));
  throw new CliStop(2, `this rewrite has no package ${JSON.stringify(id)}.${near === undefined ? ' "rewrite status --json" lists all of them.' : ` Did you mean ${near}?`}`);
}

// ---------------------------------------------------------------------------
// Files

const codeOf = (error: unknown): string => (error as NodeJS.ErrnoException).code ?? "";
const pause = new Int32Array(new SharedArrayBuffer(4));

/** Windows refuses a file for a moment while another process reads or replaces it. */
export function steady<T>(run: () => T): T {
  for (let left = 100; ; left--) {
    try {
      return run();
    } catch (error) {
      if (left === 0 || !/^(?:EPERM|EACCES|EBUSY|ENOTEMPTY)$/.test(codeOf(error))) throw error;
      Atomics.wait(pause, 0, 0, 20);
    }
  }
}

export const readJson = <T>(path: string): T => JSON.parse(steady(() => readFileSync(path, "utf8"))) as T;

/** Writes a file that others may be reading: they see the old one or the new one. */
export function replaceFile(path: string, text: string | Buffer): void {
  const next = `${path}.${randomBytes(4).toString("hex")}`;
  try {
    writeFileSync(next, text);
    steady(() => renameSync(next, path));
  } catch (error) {
    rmSync(next, { force: true });
    throw error;
  }
}

export const writeJson = (path: string, value: unknown): void => replaceFile(path, `${JSON.stringify(value, null, 1)}\n`);

// ---------------------------------------------------------------------------
// Locks

/** Under the lock a command only reads and writes small files; an older lock is from a process that is gone. */
const STALE_MS = 60_000;
const WAIT_MS = 90_000;
/** A process is known by its number, its computer and its system: Windows and WSL share a name, not their processes. */
const MACHINE = `${hostname()} ${process.platform}`;

/** Takes the lock `folder`, or tells that somebody holds it. A lock that a crash left behind is taken over. */
export function lock(folder: string, stale = Infinity): boolean {
  for (let again = false; ; again = true) {
    try {
      mkdirSync(folder);
      break;
    } catch (error) {
      if (!/^(?:EEXIST|EPERM|EACCES|EBUSY)$/.test(codeOf(error))) throw error;
    }
    if (again || !abandoned(folder, stale)) return false;
    // One process at a time clears a lock, and looks again first: the lock may be the one of the next holder by now.
    const clearing = `${folder}.clear`;
    try {
      mkdirSync(clearing);
    } catch {
      if (ageOf(clearing) > STALE_MS) unlock(clearing);
      return false;
    }
    if (abandoned(folder, stale)) unlock(folder);
    unlock(clearing);
  }
  try {
    writeFileSync(join(folder, "owner"), JSON.stringify({ pid: process.pid, on: MACHINE }));
  } catch {
    // Without it the lock is taken over by its age.
  }
  return true;
}

export function unlock(folder: string): void {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 15 });
  } catch {
    // Taken over as soon as this process has ended.
  }
}

function abandoned(folder: string, stale: number): boolean {
  try {
    const { pid, on } = JSON.parse(readFileSync(join(folder, "owner"), "utf8")) as { pid: number; on: string };
    if (on === MACHINE && !running(pid)) return true;
  } catch {
    // Its holder is just writing or removing it.
  }
  return ageOf(folder) > stale;
}

function running(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return codeOf(error) !== "ESRCH";
  }
}

function ageOf(path: string): number {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** Runs `change` while no other command changes anything in this rewrite. It must be short: nothing is built or compared in it. */
export async function locked<T>(dir: string, change: () => T): Promise<T> {
  const folder = join(dir, "lock");
  for (const end = Date.now() + WAIT_MS; !lock(folder, STALE_MS); await wait(5 + Math.random() * 45)) {
    if (Date.now() > end) throw new CliStop(3, `another rewa command holds ${folder} for more than a minute. Run this command again; when no other one is running, delete that folder first.`);
  }
  try {
    return change();
  } finally {
    unlock(folder);
  }
}

// ---------------------------------------------------------------------------
// State, notes and log

export const newState = (): PackageState => ({ status: "open", tries: 0, at: new Date().toISOString(), functions: 0, cases: 0, differs: [], unchecked: [] });

export const readState = (r: Rewrite): State => readJson<State>(join(r.dir, "state.json"));

/** Changes the state. `edit` gets what is stored now, not what the command read when it began. */
export function changeState<T>(r: Rewrite, edit: (state: State) => T): Promise<T> {
  return locked(r.dir, () => {
    const state = readState(r);
    const result = edit(state);
    writeJson(join(r.dir, "state.json"), state);
    return result;
  });
}

/** Decisions that every writer follows, one line each. */
export function readNotes(r: Rewrite): string[] {
  const path = join(r.dir, "notes.md");
  return existsSync(path) ? steady(() => readFileSync(path, "utf8")).split(/\r?\n/).map((l) => l.replace(/^\s*[-*]\s+/, "").trim()).filter((l) => l !== "") : [];
}

export function addNote(r: Rewrite, text: string): void {
  steady(() => appendFileSync(join(r.dir, "notes.md"), `- ${text.trim().replace(/\s*\r?\n\s*/g, " ")}\n`));
}

/** One line per command: when, what, how it ended. A log that cannot be written changes no result. */
export function logCommand(dir: string, entry: { command: string; exit: number; result: string; ms: number }): void {
  try {
    appendFileSync(join(dir, "log.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch {
    // The state is what counts.
  }
}
