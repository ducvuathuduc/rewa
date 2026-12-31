// Runs the original and the port on the extra cases, each run in a fresh
// folder of its own, and compares both.
//
// The exit code, standard output and files are what a program does. Two things
// belong to its runtime and its libraries instead: the words of an error, and
// the sign for a byte that is no text. A port is held to such words only when
// a recorded case shows that it has the same ones. The result says how often
// they were not compared.
//
// The original has the last word: it runs again before a difference is
// reported, and a case in which it says something else then does not count.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inParallel } from "../../engine/parallel.js";
import { type Comparable, type Difference, compareObservations } from "./compare.js";
import { type AppCase, type AppConfig, AppUsageError, forSide } from "./config.js";
import { type ExtraCase, type ExtraKind, makeExtras, usualNumber } from "./extra.js";
import type { StoredCase } from "./record.js";
import { type Observation, observe, runCase } from "./run.js";
import { AppRefusal, type FreshCopies, withCopies } from "./snapshot.js";

/** An extra case that differs, with all that is needed to run it by hand. */
export interface ExtraResult {
  name: string;
  kind: ExtraKind;
  words: string;
  from: string;
  args: string[];
  env?: Record<string, string>;
  stdin?: string;
  stdinBase64?: string;
  /** Files that are not as in the project; their bytes stand next to the report. */
  files?: Record<string, "folder" | "file">;
  differences: Difference[];
}

export interface ExtraOutcome {
  /** Extra cases that ran, that count, and that differ. */
  asked: number;
  compared: number;
  differing: number;
  /** Cases that do not count: the original did not end, printed too much, or had another answer the second time. */
  leftOut: string[];
  /** More that REWA can make from the recorded cases. */
  more: number;
  /** Cases in which the words of an error, or the signs for bytes that are no text, differ and do not count. */
  words: string[];
  bytes: string[];
  /** Compared cases of each kind. */
  kinds: Partial<Record<ExtraKind, number>>;
  cases: ExtraResult[];
  /** Both answers, when only one case ran. */
  answers?: Answers;
}

/** What a program answered, as text. */
export interface Answer { exit: string; stdout: string; stderr: string }
/** One case with both answers, for somebody who looks into it. */
export interface Answers extends AppCase {
  words?: string;
  files?: ExtraResult["files"];
  source?: Answer;
  candidate?: Answer;
}

const ANSWER_MAX = 4_000;
export const answerOf = (o: Pick<Comparable, "exit" | "stdout" | "stderr">): Answer => ({ exit: o.exit, stdout: o.stdout.toString("utf8").slice(0, ANSWER_MAX), stderr: o.stderr.toString("utf8").slice(0, ANSWER_MAX) });

/** A recorded case, with what the original did and whether the port does the same. */
export interface RecordedCase {
  case: AppCase;
  stored: StoredCase;
  expected: Comparable;
  passed: boolean;
}

export interface ExtrasInput {
  config: AppConfig;
  /** What starts each program. */
  source: readonly string[];
  candidate: readonly string[];
  recorded: readonly RecordedCase[];
  /** Milliseconds of each recorded case. */
  times: Readonly<Record<string, number>>;
  /** Number of extra cases; the usual one when it is missing. */
  extra?: number;
  /** The only one that runs. */
  only?: string;
  /** Folder for what both programs printed. */
  dir: string;
  log: (line: string) => void;
}

// ---------------------------------------------------------------------------
// What counts

/** What a system says when it cannot open a file. Each language has its own words for it. */
const SYSTEM_ERROR = /\bE(?:NOENT|ISDIR|ACCES|PERM|NOTDIR|EXIST|NAMETOOLONG|INVAL|BUSY|NOTEMPTY|IO|BADF)\b|\[(?:Errno|WinError) -?\d+\]|\(os error \d+\)|no such file or directory|cannot find the (?:file|path)|is a directory|permission denied|access is denied|file ?name too long|invalid argument|syntax is incorrect|incorrect function/i;
const lines = (b: Buffer): string[] => b.toString("utf8").split(/\r?\n/);

/** A word where no letter or digit stands beside it. */
const alone = (word: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu");

/** A sentence without the words that change from case to case: names, quoted texts and numbers. */
function sentence(line: string, c: Pick<AppCase, "args">): string {
  const words = c.args.flatMap((a) => [a, ...a.split(/=(.*)/s)]).flatMap((a) => [a, a.replace(/^-+/, "")]).filter((a) => a.trim() !== "");
  const open = [...new Set(words)].sort((a, b) => b.length - a.length).filter((w) => line.includes(w)).reduce((text, w) => text.replace(alone(w), "…"), line);
  return open.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "…").replace(/\d+/g, "0").replace(/…(?:\s*…)*/g, "…").trim();
}

/** Every sentence of an error that a recorded case holds the port to already. */
export function knownSentences(recorded: readonly RecordedCase[]): Set<string> {
  return new Set(recorded.filter((r) => r.passed).flatMap((r) => [...lines(r.expected.stderr), ...lines(r.expected.stdout).filter((l) => SYSTEM_ERROR.test(l))].map((l) => sentence(l, r.case))));
}

/** The original ended through an error that nobody caught, or the system ended it: the exit code is not its own then. */
const brokeDown = (o: Observation): boolean => o.exit !== "timeout" && ((o.traced === true && o.exit !== "0") || !/^\d{1,3}$/.test(o.exit));

type Spared = "words" | "bytes";
/** Kinds in which a byte is no text. */
const NO_TEXT: readonly ExtraKind[] = ["input that is not UTF-8", "input that ends inside of a character"];

/** Why two different texts say the same to a user; undefined when they do not. */
function spared(a: Buffer, b: Buffer, known: ReadonlySet<string>, c: ExtraCase): Spared | undefined {
  // One language passes such a byte on, another one shows a sign for it.
  const shown = (x: Buffer): string => x.toString("utf8").replace(/\ufffd+/g, "\ufffd");
  if (NO_TEXT.includes(c.kind) && shown(a) === shown(b)) return "bytes";
  const [x, y] = [lines(a), lines(b)];
  return x.length === y.length && x.every((l, i) => l === y[i] || (SYSTEM_ERROR.test(l) && !known.has(sentence(l, c)))) ? "words" : undefined;
}

/** The differences between both programs in an extra case, and what was left out of them. */
export function compareExtra(original: Observation, port: Observation, known: ReadonlySet<string>, c: ExtraCase): { differences: Difference[]; spared: Set<Spared> } {
  const left = new Set<Spared>();
  const why = (d: Difference): Spared | undefined => {
    if (d.field === "exit") return brokeDown(original) && port.exit !== "0" && port.exit !== "timeout" ? "words" : undefined;
    if (d.field === "stdout") return spared(original.stdout, port.stdout, known, c);
    if (d.field === "stderr") {
      const said = lines(original.stderr).filter((l) => l.trim() !== "");
      return said.length > 0 && said.every((l) => known.has(sentence(l, c))) ? undefined : "words";
    }
    if (d.field === "removed") return undefined;
    const [x, y] = [original, port].map((o) => o.effects[d.field as "written" | "modified"].get(d.path!)?.bytes);
    return x === undefined || y === undefined ? undefined : spared(x, y, known, c);
  };
  const differences = compareObservations(original, port, ["source", "candidate"]).filter((d) => {
    const reason = why(d);
    if (reason !== undefined) left.add(reason);
    return reason === undefined;
  });
  return { differences, spared: left };
}

// ---------------------------------------------------------------------------
// The runs

/** A program may take much memory for a huge number, so these cases run one after the other. */
const ALONE: readonly ExtraKind[] = ["a number at the edge", "a number at the edge in the input"];

/** Differences that are looked at once more. When so many are sure, the port needs repair anyway. */
const MOST_SURE = 25;

interface Pair { original?: Observation; port?: Observation; differences: Difference[]; spared: Set<Spared> }

async function attempt(f: () => Promise<Observation>): Promise<Observation | string> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof AppRefusal) return e.message;
    throw e;
  }
}

/** The extra cases of this run, and how many more there are. */
function choose(o: ExtrasInput): { extras: ExtraCase[]; more: number } {
  const all = makeExtras(o.config, o.recorded.map((r) => r.case), new Map(o.recorded.map((r) => [r.case.name, r.stored])));
  if (o.only !== undefined) {
    const extras = all.filter((e) => e.name === o.only);
    if (extras.length === 0) throw new AppUsageError(`there is no case ${o.only}. The last result of rewa app replay names the ones that differ`);
    return { extras, more: all.length - 1 };
  }
  const failed = new Set(o.recorded.filter((r) => !r.passed).map((r) => r.case.name));
  const useful = all.filter((e) => !failed.has(e.from));
  const n = Math.min(useful.length, o.extra ?? usualNumber(useful, o.times));
  return { extras: useful.slice(0, n), more: all.length - n };
}

/** Compares both programs on cases that REWA makes from the recorded ones. */
export async function checkExtras(o: ExtrasInput): Promise<ExtraOutcome> {
  const { config, log } = o;
  const { extras, more } = choose(o);
  const known = knownSentences(o.recorded);
  // A program that does not end now would not end later: a server has started, or it waits.
  const patience = Math.min(config.limits.timeoutMs, Math.max(3_000, 20 * Math.max(0, ...Object.values(o.times))));
  const run = (side: "source" | "candidate", c: ExtraCase, timeoutMs: number, copies?: FreshCopies): Promise<Observation | string> =>
    attempt(async () => observe(await runCase({ ...forSide(config, side), limits: { ...config.limits, timeoutMs } }, o[side], c, config.source.cwd, copies), config.normalize));
  /** Undefined when the case does not count. */
  const both = async (c: ExtraCase, copies?: FreshCopies, before?: Observation): Promise<Pair | undefined> => {
    const original = await run("source", c, patience, copies);
    if (typeof original === "string" || original.exit === "timeout") return undefined;
    if (before !== undefined && compareObservations(before, original, ["run 1", "run 2"]).length > 0) return undefined;
    const port = await run("candidate", c, before === undefined ? patience : config.limits.timeoutMs, copies);
    if (typeof port === "string") return { original, differences: [{ field: "exit", witness: `candidate run refused: ${port}` }], spared: new Set() };
    return { original, port, ...compareExtra(original, port, known, c) };
  };

  if (extras.length > 1) log(`running both programs on ${extras.length} extra cases ...`);
  const pairs = await withCopies(config, async (copies) => {
    const out = await inParallel(extras, async (c) => (ALONE.includes(c.kind) ? undefined : both(c, copies)));
    for (const [i, c] of extras.entries()) if (ALONE.includes(c.kind)) out[i] = await both(c, copies);
    return out;
  });
  let sure = 0;
  for (const [i, p] of pairs.entries()) {
    if (p === undefined || p.differences.length === 0 || sure === MOST_SURE) continue;
    // Beside others two programs may disturb each other, for example over a port of the computer.
    const again = await both(extras[i]!, undefined, p.original);
    pairs[i] = again;
    if (again !== undefined && again.differences.length > 0) sure++;
  }

  const kinds: ExtraOutcome["kinds"] = {};
  const cases: ExtraResult[] = [];
  let answers: Answers | undefined;
  for (const [i, p] of pairs.entries()) {
    if (p === undefined) continue;
    const c = extras[i]!;
    kinds[c.kind] = (kinds[c.kind] ?? 0) + 1;
    const { files, ...rest } = c;
    const what = { ...rest, ...(files === undefined ? {} : { files: Object.fromEntries(Object.entries(files).map(([path, b]) => [path, b === "folder" ? b : "file"] as const)) }) };
    if (o.only !== undefined) answers = { ...what, words: `${c.from} ${c.words}`, ...(p.original === undefined ? {} : { source: answerOf(p.original) }), ...(p.port === undefined ? {} : { candidate: answerOf(p.port) }) };
    if (p.differences.length > 0 || o.only !== undefined) keep(o.dir, c, p);
    if (p.differences.length === 0) continue;
    cases.push({ ...what, differences: p.differences });
    log(`${c.name}: failed (${c.words}: ${p.differences[0]!.witness})`);
  }
  const names = (test: (p: Pair | undefined) => boolean | undefined): string[] => extras.filter((_, i) => test(pairs[i])).map((c) => c.name);
  const leftOut = names((p) => p === undefined);
  return { asked: extras.length, compared: extras.length - leftOut.length, differing: cases.length, leftOut, more, words: names((p) => p?.differences.length === 0 && p.spared.has("words")), bytes: names((p) => p?.differences.length === 0 && p.spared.has("bytes")), kinds, cases, ...(answers === undefined ? {} : { answers }) };
}

/** Writes what both programs printed in a case, and the files that it changes, next to the report. */
function keep(dir: string, c: ExtraCase, p: Pair): void {
  for (const [side, o] of [["source", p.original], ["candidate", p.port]] as const) {
    if (o === undefined) continue;
    writeFileSync(join(dir, `${c.name}.${side}.stdout`), o.stdout);
    writeFileSync(join(dir, `${c.name}.${side}.stderr`), o.stderr);
  }
  for (const [path, bytes] of Object.entries(c.files ?? {})) {
    const to = join(dir, `${c.name}.files`, ...path.split("/"));
    mkdirSync(bytes === "folder" ? to : dirname(to), { recursive: true });
    if (bytes !== "folder") writeFileSync(to, bytes);
  }
}
