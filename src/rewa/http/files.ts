// What the requests left on the disk. A write that never happened shows here
// even when no later request asks for it.
//
// JSON files are compared by structure and SQLite files by their rows: two
// languages write the same data in another layout. Values that change from run
// to run are treated as in an answer.

import { isUtf8 } from "node:buffer";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { removeTemp } from "../../temp.js";
import type { FileState, Tree } from "../app/snapshot.js";
import { type Links, type Moment, compareLines, maskText } from "./changing.js";
import { Comparison, MISSING, type Result, compareJson, tally } from "./compare.js";
import type { HttpIgnore } from "./config.js";
import { type Json, JsonNumber, JsonObject, parseJson } from "./json.js";

const SQLITE = "SQLite format 3\0";
/** Files next to a database with writes that are not in its main file yet. */
const LOGS = ["-wal", "-journal"] as const;

export interface FilesInput {
  /** The folder of one session after each run of the original. */
  samples: readonly Tree[];
  moments: readonly Moment[];
  port: Tree;
  portMoment: Moment;
  links: Links;
  ignore: HttpIgnore;
  session: string;
}

type Rows = { json: Json } | { refused: string };

/** The part of node:sqlite that is used here. Node 22 has the module; its older releases only with a flag. */
interface Sqlite {
  DatabaseSync: new (path: string) => { prepare(sql: string): { all(): Record<string, unknown>[]; setReadBigInts(on: boolean): void }; close(): void };
}

/** `*` stands for a part of one name, `**` for any number of folders. A folder means all that is in it. */
function pathGlob(glob: string): RegExp {
  const words: Record<string, string> = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };
  const parts = glob.split(/(\*\*\/?|\*|\?)/).map((p) => words[p] ?? p.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"));
  return new RegExp(`^${parts.join("")}(?:/.*)?$`);
}

/** Loads the module. Node calls it experimental the first time, which is nothing for the user. */
function loadSqlite(): Sqlite {
  const warn = process.emitWarning;
  process.emitWarning = () => undefined;
  try {
    return createRequire(import.meta.url)("node:sqlite") as Sqlite;
  } finally {
    process.emitWarning = warn;
  }
}

/** One file after one run. */
interface OneFile {
  tree: Tree;
  path: string;
}

const stateOf = (f: OneFile): FileState => f.tree.get(f.path)!;
const isSqlite = (s: FileState | undefined): boolean => s?.bytes?.subarray(0, 16).toString("latin1") === SQLITE;

/** Whether a database reads this file together with its main file. */
function isSideFile(path: string, t: Tree): boolean {
  const main = t.get(path.replace(/-(?:wal|shm|journal)$/, ""));
  return main !== undefined && main !== t.get(path) && (main.bytes === undefined || isSqlite(main));
}

/** The bytes of a file, and of the log next to it: a server that is ended leaves its last writes there. */
const digest = ({ tree, path }: OneFile): string => ["", ...LOGS].map((end) => tree.get(path + end)?.sha256 ?? "").join(" ");

/** The rows of every table as JSON; numbers and texts keep their type. */
function readSqlite(f: OneFile): Rows {
  const logs = LOGS.flatMap((end) => {
    const log = f.tree.get(f.path + end);
    return log === undefined || log.size === 0 ? [] : [[end, log] as const];
  });
  const large = logs.find(([, log]) => log.bytes === undefined);
  if (large !== undefined) return { refused: `${f.path}${large[0]} is larger than limits.fileBytes. Raise that limit to compare the rows` };
  const dir = mkdtempSync(join(tmpdir(), "rewa-sqlite-"));
  try {
    const { DatabaseSync } = loadSqlite();
    const file = join(dir, "data.db");
    writeFileSync(file, stateOf(f).bytes!);
    for (const [end, log] of logs) writeFileSync(file + end, log.bytes!);
    const db = new DatabaseSync(file);
    try {
      const out = new JsonObject();
      for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]) {
        const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`);
        rows.setReadBigInts(true);
        out.map.set(name, rows.all().map((r) => {
          const row = new JsonObject();
          for (const [k, v] of Object.entries(r)) row.map.set(k, cell(v));
          return row;
        }));
      }
      return { json: out };
    } finally {
      db.close();
    }
  } catch (e) {
    return { refused: `REWA cannot read it: ${(e as Error).message}` };
  } finally {
    removeTemp(dir);
  }
}

function cell(v: unknown): Json {
  if (v === null || typeof v === "string") return v;
  if (typeof v === "bigint") return new JsonNumber(String(v));
  if (typeof v === "number") return Number.isFinite(v) ? new JsonNumber(Number.isInteger(v) ? `${v}.0` : String(v)) : String(v);
  return `bytes ${Buffer.from(v as Uint8Array).toString("hex")}`;
}

const text = (s: FileState): string | undefined => (s.bytes !== undefined && isUtf8(s.bytes) && !s.bytes.includes(0) ? s.bytes.toString("utf8") : undefined);

function json(s: string): Json | undefined {
  if (!/^\s*[[{]/.test(s)) return undefined;
  try {
    return parseJson(s);
  } catch {
    // One JSON value per line, the usual form of a log or a small store.
    try {
      return s.split(/\r?\n/).filter((l) => l.trim() !== "").map(parseJson);
    } catch {
      return undefined;
    }
  }
}

const what = (s: FileState): string => `${s.size} bytes`;
const count = (n: number): string => `${n} ${n === 1 ? "file" : "files"}`;

/** Compares the files of one session after the last request. */
export function compareFiles(i: FilesInput): Result {
  const c = new Comparison({ portMoment: i.portMoment, links: i.links, name: "the files", ignore: i.ignore });
  const ignore = i.ignore.files.map(pathGlob);
  // An empty folder tells nobody anything.
  const watched = (t: Tree): string[] => [...t.keys()].filter((p) => !p.endsWith("/") && !isSideFile(p, t) && !ignore.some((g) => g.test(p))).sort();
  const theirs = i.samples.map(watched);
  const always = new Set(theirs[0]!.filter((p) => i.samples.every((t) => t.has(p))));
  const part = (path: string): string => `file ${path}${i.session === "" ? "" : ` (session ${i.session})`}`;
  for (const path of always) {
    if (c.full) return c;
    c.part = part(path);
    if (!i.port.has(path)) c.differ("", what(i.samples[0]!.get(path)!), MISSING, { cause: "missing" });
    else compareFile(path, i.samples.map((tree, k) => ({ tree, path, m: i.moments[k]! })), { tree: i.port, path }, i, c);
  }
  // A file whose name changes in every run, such as an upload, is known by its folder and its ending.
  const byForm = (paths: readonly string[], m: Moment): Map<string, string[]> => {
    const out = new Map<string, string[]>();
    for (const p of paths.filter((x) => !always.has(x))) {
      const form = posix.join(maskText(posix.dirname(p), m), `*${posix.extname(p)}`);
      out.set(form, [...(out.get(form) ?? []), p]);
    }
    return out;
  };
  const forms = theirs.map((t, k) => byForm(t, i.moments[k]!));
  const mine = byForm(watched(i.port), i.portMoment);
  for (const form of new Set([...forms.flatMap((f) => [...f.keys()]), ...mine.keys()])) {
    if (c.full) return c;
    const found = forms.map((f) => f.get(form) ?? []);
    const own = mine.get(form) ?? [];
    const n = found[0]!.length;
    c.part = part(form);
    if (found.every((f) => f.length === 0)) {
      for (const p of own) {
        c.part = part(p);
        c.differ("", MISSING, what(i.port.get(p)!), { cause: "extra" });
      }
    } else if (found.some((f) => f.length !== n)) c.changes("", "files that are not there after every run");
    else {
      c.changes("", n === 1 ? "a file whose name changes" : "files whose names change");
      if (own.length !== n) c.differ("", count(n), own.length === 0 ? MISSING : count(own.length), { cause: "files" });
      else if (n === 1) compareFile(form, i.samples.map((tree, k) => ({ tree, path: found[k]![0]!, m: i.moments[k]! })), { tree: i.port, path: own[0]! }, i, c);
      else compareMany(i.samples.map((t, k) => found[k]!.map((p) => t.get(p)!)), own.map((p) => i.port.get(p)!), c);
    }
  }
  return c;
}

/** Several files with changing names: without names only their contents tell them apart. */
function compareMany(samples: readonly (readonly FileState[])[], port: readonly FileState[], c: Comparison): void {
  const contents = (l: readonly FileState[]): string[] => l.map((s) => s.sha256).sort();
  const theirs = contents(samples[0]!);
  if (samples.some((s) => contents(s).some((x, k) => x !== theirs[k]))) return c.changes("", "files whose contents change too");
  const [a, b] = [tally(theirs), tally(contents(port))];
  const lost = samples[0]!.find((s) => a.get(s.sha256)! > (b.get(s.sha256) ?? 0));
  const more = port.find((s) => b.get(s.sha256)! > (a.get(s.sha256) ?? 0));
  if (lost !== undefined && more !== undefined) c.differ("", `a file of ${what(lost)}`, `another one of ${what(more)}`, { cause: "content" });
}

/** `name`: what the report calls it, since its own name may be another one in every run. */
function compareFile(name: string, samples: readonly (OneFile & { m: Moment })[], port: OneFile, i: FilesInput, c: Comparison): void {
  if (samples.every((s) => digest(s) === digest(port))) return;
  const [theirs, own] = [samples.map(stateOf), stateOf(port)];
  if ([...theirs, own].some((s) => s.bytes === undefined)) {
    // The same data may stand there in another layout, and only its content tells.
    c.notCompared.push(`${name} is larger than limits.fileBytes, and its bytes are not the same. Raise that limit to compare what it holds`);
    return;
  }
  if ([...theirs, own].every(isSqlite)) {
    const rows = [...samples, port].map(readSqlite);
    const refused = rows.find((r) => "refused" in r);
    if (refused !== undefined) c.notCompared.push(`the database ${name}: ${(refused as { refused: string }).refused}`);
    else compareJson(samples.map((s, k) => ({ v: (rows[k] as { json: Json }).json, m: s.m })), (rows.at(-1) as { json: Json }).json, "", c);
    return;
  }
  const texts = theirs.map(text);
  const mine = text(own);
  if (mine !== undefined && texts.every((t) => t !== undefined)) {
    const values = texts.map(json);
    const value = json(mine);
    if (values.every((v) => v !== undefined) && value !== undefined) return compareJson(values.map((v, k) => ({ v, m: samples[k]!.m })), value, "", c);
    const r = compareLines({ samples: texts, moments: samples.map((s) => s.m), port: mine, portMoment: i.portMoment, links: i.links, place: `the file ${name}` });
    for (const k of r.changing) c.changes("", k);
    if (r.mismatch !== undefined) c.differ(r.line === undefined ? "" : `line ${r.line}`, r.original ?? MISSING, r.portLine ?? MISSING, { ...(r.mismatch === "" ? {} : { why: r.mismatch }), cause: "text", ...(r.asks === undefined ? {} : { asks: r.asks }) });
    return;
  }
  if (theirs.some((s) => s.sha256 !== theirs[0]!.sha256)) c.changes("", "bytes that change");
  else c.differ("", what(theirs[0]!), `${own.size} other bytes`, { cause: "bytes" });
}
