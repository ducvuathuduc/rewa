import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { isDeepStrictEqual } from "node:util";
import { entry, installEntry, mergeEntry, mergedMatches, uninstallEntry, unmergeEntry, type Format, type Settings } from "./config.js";

export interface SetupContext {
  cwd: string;
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}

type Definition =
  /**
   * `merge` names a marker found in every REWA handler: when the entry already
   * exists, REWA's groups are added to its event arrays instead of failing,
   * and uninstall removes only the groups that hold the marker.
   */
  | { kind: "config"; path: string[]; format: Format; value: Settings; merge?: string }
  | { kind: "text"; text: string; standalone?: boolean; label?: string };

/** `sharedBy`: the clients that read this file; it stays while one of them is set up. */
export type Target = Definition & { file: string; id: string; projectRoot?: string; sharedBy?: string[] };
type Undo = { offset: number; length: number };
type RecordFile = {
  version: 1;
  before?: string;
  after: string;
  target: Target;
  undo?: Undo;
  /** The exact file before a merge, so uninstall restores it byte for byte when nothing else changed. */
  beforeText?: string;
};

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const hash = (value: string | undefined) => value === undefined ? undefined : digest(value);
const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

function verifyProjectPath(target: Target) {
  if (!target.projectRoot) return;
  const project = realpathSync(target.projectRoot);
  let parent = dirname(target.file);
  while (true) {
    try {
      const actual = realpathSync(parent);
      const child = relative(project, actual);
      if (isAbsolute(child) || child === ".." || child.startsWith(".." + sep)) {
        throw new Error("project config directory resolves outside the project");
      }
      return;
    } catch (error) {
      if (code(error) !== "ENOENT" || parent === dirname(parent)) throw error;
      parent = dirname(parent);
    }
  }
}

function read(file: string): string | undefined {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("expected a regular config file");
    if (stat.size > 4 * 1024 * 1024) throw new Error("config exceeds 4 MiB");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(file));
  } catch (error) {
    if (code(error) === "ENOENT") return undefined;
    throw error;
  }
}

function atomicWrite(file: string, contents: string, prior: string | undefined) {
  mkdirSync(dirname(file), { recursive: true });
  const temporary = file + ".rewa-" + randomUUID();
  const mode = prior === undefined ? 0o600 : (lstatSync(file).mode & 0o777);
  try {
    writeFileSync(temporary, contents, { flag: "wx", mode });
    if (read(file) !== prior) throw new Error("config changed during setup");
    renameSync(temporary, file);
  } finally {
    try { unlinkSync(temporary); } catch (error) { if (code(error) !== "ENOENT") throw error; }
  }
}

function insertSpan(before: string, after: string): Undo | undefined {
  let offset = 0;
  while (offset < before.length && before[offset] === after[offset]) offset++;
  const length = after.length - before.length;
  if (length > 0 && after.slice(0, offset) + after.slice(offset + length) === before) {
    return { offset, length };
  }
}

function splitBom(raw: string): [bom: string, body: string] {
  return raw.startsWith("\ufeff") ? ["\ufeff", raw.slice(1)] : ["", raw];
}

function update(target: Target, existing: string | undefined) {
  const raw = existing ?? "";
  if (target.kind === "text") {
    if (target.standalone && existing !== undefined) throw new Error("generated file already exists");
    if (raw.includes(target.text)) throw new Error("existing REWA instructions are not managed by setup");
    return raw + (raw && !raw.endsWith("\n") ? "\n\n" : raw ? "\n" : "") + target.text;
  }
  const [bom, body] = splitBom(raw);
  if (entry(target.format, body, target.path) !== undefined) {
    if (!target.merge) throw new Error("the requested configuration entry already exists");
    return bom + mergeEntry(target.format, body, target.path, target.value, target.merge);
  }
  return bom + installEntry(target.format, body, target.path, target.value);
}

function matches(target: Target, raw: string) {
  if (target.kind === "text") return target.standalone ? raw === target.text : raw.includes(target.text);
  if (target.merge) return mergedMatches(target.format, splitBom(raw)[1], target.path, target.value);
  return isDeepStrictEqual(entry(target.format, splitBom(raw)[1], target.path), target.value);
}

function removeEntry(record: RecordFile, raw: string): string | undefined {
  const { target, undo } = record;
  if (digest(raw) === record.after) {
    if (record.before === undefined) return undefined;
    if (record.beforeText !== undefined && digest(record.beforeText) === record.before) return record.beforeText;
    if (undo) {
      const restored = raw.slice(0, undo.offset) + raw.slice(undo.offset + undo.length);
      if (digest(restored) === record.before) return restored;
    }
  }
  if (target.kind === "text") {
    if (raw.indexOf(target.text) !== raw.lastIndexOf(target.text)) throw new Error("duplicate REWA instructions");
    return raw.replace(target.text, "");
  }
  const [bom, body] = splitBom(raw);
  if (target.merge) {
    const result = unmergeEntry(target.format, body, target.path, target.value, target.merge);
    if (mergedMatches(target.format, result, target.path, target.value)) throw new Error("could not verify uninstall");
    return bom + result;
  }
  const result = uninstallEntry(target.format, body, target.path, target.value);
  if (entry(target.format, result, target.path) !== undefined) throw new Error("could not verify uninstall");
  return bom + result;
}

function describe(target: Target) {
  return target.kind === "config"
    ? target.path.join(" -> ") + " = " + JSON.stringify(target.value)
    : target.label ?? "REWA instructions";
}

function ownedName(state: string, target: Target): string {
  const file = resolve(target.file);
  return join(state, digest(process.platform === "win32" ? file.toLowerCase() : file) + ".json");
}

function parseRecord(contents: string): RecordFile {
  const record = JSON.parse(contents) as RecordFile;
  if (record.version !== 1 || typeof record.target?.file !== "string" || typeof record.after !== "string") {
    throw new Error("invalid setup state");
  }
  return record;
}

type Result = { lines: string[]; failed: boolean };
type Options = { context: SetupContext; dryRun: boolean; uninstall: boolean; agent: string; targets: Target[] };

// Only replace the same managed slot. Never adopt a foreign entry or loose
// instruction block merely because it lives in the same file.
function sameSlot(a: Target, b: Target) {
  if (a.file !== b.file || a.projectRoot !== b.projectRoot) return false;
  // An older version gave a shared file to the first client that asked for it.
  if (a.id !== b.id && !(b.sharedBy ?? []).includes(a.id)) return false;
  if (a.kind === "config" && b.kind === "config") {
    return a.format === b.format && isDeepStrictEqual(a.path, b.path);
  }
  return a.kind === "text" && b.kind === "text" && a.standalone && b.standalone;
}

function install(options: Options, state: string): Result {
  const result: Result = { lines: [], failed: false };
  for (const target of options.targets) {
    try {
      verifyProjectPath(target);
      const metadataFile = ownedName(state, target);
      const metadata = read(metadataFile);
      const existing = read(target.file);
      const prior = metadata === undefined ? undefined : parseRecord(metadata);
      let base = existing;
      const upgrading = prior && !isDeepStrictEqual(prior.target, target);
      if (prior && upgrading) {
        if (!sameSlot(prior.target, target) || existing === undefined || !matches(prior.target, existing)) {
          throw new Error("managed entry was edited");
        }
        base = removeEntry(prior, existing);
      } else if (prior) {
        if (existing !== undefined && matches(target, existing)) {
          result.lines.push("  " + target.id + " unchanged " + target.file);
          continue;
        }
        if (hash(existing) !== prior.before) throw new Error("managed configuration was edited");
      }
      const updated = update(target, base);
      result.lines.push("--- " + target.file, "+++ " + target.file, "+ " + describe(target));
      if (!options.dryRun) {
        if (!prior || upgrading) {
          const undo = insertSpan(base ?? "", updated);
          const next: RecordFile = { version: 1, target, before: hash(base), after: digest(updated), undo };
          if (target.kind === "config" && target.merge && base !== undefined && !undo) next.beforeText = base;
          atomicWrite(metadataFile, JSON.stringify(next) + "\n", metadata);
        }
        try {
          atomicWrite(target.file, updated, existing);
        } catch (err) {
          if (upgrading && metadata !== undefined) atomicWrite(metadataFile, metadata, read(metadataFile));
          throw err;
        }
      }
    } catch {
      // Some parsers include the source line and possible credentials in errors.
      result.lines.push("! " + target.id + " could not add " + target.file + "; check for an existing server, malformed config, or permissions.");
      result.failed = true;
    }
  }
  return result;
}

/** The clients that are set up, as the records tell. */
function clientsIn(state: string, records: readonly string[]): Set<string> {
  return new Set(records.flatMap((name) => {
    try {
      const { target } = parseRecord(read(join(state, name)) ?? "");
      return target.sharedBy === undefined ? [target.id] : [];
    } catch {
      return [];
    }
  }));
}

function remove(options: Options, state: string): Result {
  const result: Result = { lines: [], failed: false };
  let records: string[];
  try { records = readdirSync(state).filter(name => /^[a-f0-9]{64}\.json$/.test(name)); }
  catch (error) {
    if (code(error) === "ENOENT") return result;
    throw error;
  }
  const clients = clientsIn(state, records);
  const leaves = (target: Target): boolean => {
    if (options.agent === "all") return true;
    if (target.sharedBy === undefined) return options.agent === target.id;
    return target.sharedBy.includes(options.agent) && !target.sharedBy.some((id) => id !== options.agent && clients.has(id));
  };
  for (const name of records) {
    const metadataFile = join(state, name);
    let label = metadataFile;
    try {
      const record = parseRecord(read(metadataFile) ?? "");
      const target = record.target;
      if (!leaves(target)) continue;
      if (ownedName(state, target) !== metadataFile) throw new Error("setup state path mismatch");
      label = target.file;
      verifyProjectPath(target);
      const current = read(target.file);
      if (current !== undefined && hash(current) !== record.before) {
        if (!matches(target, current)) throw new Error("managed entry was edited");
        const restored = removeEntry(record, current);
        result.lines.push("--- " + target.file, "+++ " + target.file, "- " + describe(target));
        if (!options.dryRun) {
          if (restored === undefined) {
            if (read(target.file) !== current) throw new Error("config changed during uninstall");
            unlinkSync(target.file);
          } else atomicWrite(target.file, restored, current);
        }
      }
      if (!options.dryRun) unlinkSync(metadataFile);
    } catch {
      result.lines.push("! could not remove managed entry from " + label + "; check for edits or permissions.");
      result.failed = true;
    }
  }
  return result;
}

export function setup(options: Options): Result {
  const state = join(options.context.home, ".rewa", "setup-v1");
  const action = () => options.uninstall ? remove(options, state) : install(options, state);
  if (options.dryRun) return action();
  if (options.uninstall && !readdirIfPresent(state)) return { lines: [], failed: false };
  mkdirSync(state, { mode: 0o700, recursive: true });
  const lock = join(state, ".lock");
  try { mkdirSync(lock); }
  catch (error) {
    if (code(error) === "EEXIST") throw new Error("another REWA setup may be running; check " + lock);
    throw error;
  }
  try {
    if (!options.uninstall && options.targets.length > 1) {
      const preview = install({ ...options, dryRun: true }, state);
      if (preview.failed) return {failed:true, lines:preview.lines.filter(line => line.startsWith("!"))};
    }
    return action();
  }
  finally {
    rmdirSync(lock);
    // Only remove empty REWA setup state. Leave any other user files alone.
    try { rmdirSync(state); } catch (error) { if (code(error) !== "ENOTEMPTY" && code(error) !== "EEXIST") throw error; }
  }
}

function readdirIfPresent(path: string) {
  try { return readdirSync(path).length > 0; }
  catch (error) {
    if (code(error) === "ENOENT") return false;
    throw error;
  }
}

/** The state of a file that setup manages. */
export type ManagedState = "ok" | "edited" | "missing";

export interface ManagedFile {
  path: string;
  kind: "config" | "text";
  agent: string;
  state: ManagedState;
  /** What the entry is, such as "skill rewa-port" or "sub-agent rewa-scout". */
  label?: string;
  problem?: string;
}

export interface StateProblem {
  path: string;
  problem: string;
}

export interface SetupStateInfo {
  /** The folder that holds the records: ~/.rewa/setup-v1 */
  dir: string;
  files: ManagedFile[];
  problems: StateProblem[];
}

/** Reads the setup state without changing it. A broken record or a missing home folder is named, not skipped. */
export function readSetupState(home: string): SetupStateInfo {
  const dir = join(home, ".rewa", "setup-v1");
  const files: ManagedFile[] = [];
  const problems: StateProblem[] = [];
  if (!existsSync(home)) {
    problems.push({ path: home, problem: "home folder does not exist" });
    return { dir, files, problems };
  }
  let entries: string[];
  try { entries = readdirSync(dir).sort(); }
  catch (error) {
    if (code(error) === "ENOENT") return { dir, files, problems };
    problems.push({ path: dir, problem: "cannot read setup state" });
    return { dir, files, problems };
  }
  for (const name of entries) {
    if (name === ".lock") continue;
    const recordPath = join(dir, name);
    let record: RecordFile;
    try {
      record = parseRecord(readFileSync(recordPath, "utf8"));
      if (record.target.kind !== "config" && record.target.kind !== "text") throw new Error("invalid setup state");
    } catch {
      problems.push({ path: recordPath, problem: "cannot parse setup state" });
      continue;
    }
    const target = record.target;
    let state: ManagedState;
    let problem: string | undefined;
    try {
      const current = read(target.file);
      state = current === undefined ? "missing" : digest(current) === record.after ? "ok" : "edited";
    } catch {
      state = "edited";
      problem = "cannot read the managed file";
    }
    files.push({
      path: target.file,
      kind: target.kind,
      agent: target.id,
      state,
      ...(target.kind === "text" && target.label !== undefined ? { label: target.label } : {}),
      ...(problem === undefined ? {} : { problem }),
    });
  }
  return { dir, files, problems };
}
