// Cases that nobody recorded, made from the recorded ones: an empty value, an
// option twice, input without a last line end, a missing file. A port that only
// does well in the recorded cases is not finished.
//
// The same files give the same cases. A program can do harm, so each case
// changes one thing only. No option goes away, because it may hold the program
// back as --dry-run does. A place that is written never gets an empty name,
// because "" + "/a" stands at the root of the disk. And a case that names
// something outside of its folder is left as it is.

import { isUtf8 } from "node:buffer";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, posix } from "node:path";
import { Prng } from "../../engine/prng.js";
import { type AppCase, type AppConfig, AppUsageError, inputOf } from "./config.js";
import type { StoredCase } from "./record.js";

/** Kinds in the order of their weight. The first ones try every option and argument. */
export const EXTRA_KINDS = [
  "an empty value",
  "a number in another form",
  "a number at the edge",
  "special letters in a value",
  "a blank value",
  "a long value",
  "two options together",
  "an option in another form",
  "an option without its value",
  "an option twice",
  "empty input",
  "input without a last line end",
  "input with other line ends",
  "input with a byte order mark",
  "input with a zero byte",
  "input that is not UTF-8",
  "input that ends inside of a character",
  "a long line in the input",
  "a number at the edge in the input",
  "special letters in the input",
  "a variable in the environment",
  "a missing file",
  "a folder in place of a file",
  "special letters in a file name",
  "an output file that exists",
  "an unknown option",
] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];
/** So many of the kinds get two cases before the others get one more. */
const FIRST_KINDS = EXTRA_KINDS.indexOf("an option in another form");

/** What stands in the fresh folders in place of the project's own files, by path: other bytes, or an empty folder. */
export type OtherFiles = Record<string, Buffer | "folder">;

export interface ExtraCase extends AppCase {
  kind: ExtraKind;
  /** What is different from the recorded case: `with --width as 1E3`. */
  words: string;
  /** The recorded case it comes from. */
  from: string;
  files?: OtherFiles;
}

interface Candidate extends ExtraCase {
  /** What it changes, such as an option: those take turns. */
  about: string;
  /** The lowest goes first in its kind: a change of a case that the original refuses anyway shows little. */
  rank: number;
}

/** Extra cases when nobody gives a number: as many as the original answers in `ms`, by the recorded times, and `least` of them when that takes no minute. */
export const USUAL_EXTRA = { least: 60, most: 300, ms: 16_000 } as const;
const LONGEST_MS = 60_000;
/** For a record that says no times. */
const UNKNOWN_MS = 100;

/** How many of these cases run when nobody gives a number; the same record always gives the same one. */
export function usualNumber(extras: readonly ExtraCase[], times: Readonly<Record<string, number>>): number {
  let spent = 0;
  for (const [i, e] of extras.entries()) {
    spent += times[e.from] ?? UNKNOWN_MS;
    if (i >= USUAL_EXTRA.most || spent > (i < USUAL_EXTRA.least ? LONGEST_MS : USUAL_EXTRA.ms)) return i;
  }
  return extras.length;
}

// ---------------------------------------------------------------------------
// What the words of a command line are

/** `--width` or `-w`, and `-1` too; a longer number such as `-10` is a value. */
const isOption = (word: string | undefined): boolean => word !== undefined && (/^--?[^\s=\d-]/.test(word) || /^-\d$/.test(word));

interface Option {
  name: string;
  /** Its words: `--width 80`, `--width=80` or `--all`. */
  own: string[];
  at: number;
  value?: string;
}

/** A word that can be another one. */
interface Word {
  /** `--width`, or `argument 2` when it belongs to no option. */
  label: string;
  value: string;
  /** The arguments with another word in this place. */
  as: (value: string) => string[];
}

/** Reads arguments as most programs do. `flags` are the options that take no value. */
function readArgs(args: readonly string[], flags: ReadonlySet<string>): { options: Option[]; words: Word[] } {
  const options: Option[] = [];
  const words: Word[] = [];
  const as = (at: number, front = "") => (value: string): string[] => args.map((a, i) => (i === at ? `${front}${value}` : a));
  let plain = 0;
  for (let at = 0; at < args.length; at++) {
    const word = args[at]!;
    const ended = args.slice(0, at).includes("--");
    if (word === "--" && !ended) continue;
    if (ended || !isOption(word)) {
      words.push({ label: `argument ${++plain}`, value: word, as: as(at) });
      continue;
    }
    const [, name, joined] = /^([^=]+)(?:=(.*))?$/s.exec(word)! as unknown as [string, string, string?];
    const next = args[at + 1];
    const takes = joined === undefined && next !== undefined && next !== "--" && !flags.has(name) && (!isOption(next) || /^-\d/.test(next));
    const value = joined ?? (takes ? next : undefined);
    options.push({ name, own: takes ? [word, next] : [word], at, ...(value === undefined ? {} : { value }) });
    if (value !== undefined) words.push({ label: name, value, as: takes ? as(at + 1) : as(at, `${name}=`) });
    if (takes) at++;
  }
  return { options, words };
}

/** Options that a recorded case has in front of another option or at its end, where the original had nothing against it. */
function flagsIn(cases: readonly AppCase[], worked: (c: AppCase) => boolean): Set<string> {
  return new Set(cases.filter(worked).flatMap((c) => c.args.filter((a, i) => isOption(a) && !a.includes("=") && (i + 1 === c.args.length || (isOption(c.args[i + 1]) && !/^-\d/.test(c.args[i + 1]!))))));
}

/** The first word of `git add file`: options stand behind it. */
const commandOf = (args: readonly string[]): string | undefined => (/^[a-z][\w:-]*$/i.test(args[0] ?? "") ? args[0] : undefined);
const behindCommand = (args: readonly string[], more: readonly string[]): string[] => ((n) => [...args.slice(0, n), ...more, ...args.slice(n)])(commandOf(args) === undefined ? 0 : 1);
/** `more` at the end, where it takes no other word as its value; in front of `--`, behind which nothing is an option. */
const atEnd = (args: readonly string[], more: readonly string[]): string[] => ((n) => [...args.slice(0, n), ...more, ...args.slice(n)])(args.includes("--") ? args.indexOf("--") : args.length);

// ---------------------------------------------------------------------------
// What REWA leaves alone

/** An absolute path, a parent folder, an address, another computer or a person. */
const OUTSIDE = /^(?:~|[A-Za-z]:[\\/]|[\\/](?:$|[\w.-]+(?:[\\/]|$)))|(?:^|[\\/])\.\.(?:[\\/]|$)|:\/\/|^(?:localhost|[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|local)|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/|$)|^[^\s@]+@[^\s@]+\.[a-z]+$/i;
const named = (words: string): RegExp => new RegExp(`^--?(?:[\\w-]*-)?(?:${words})(?:-[\\w-]*)?$`, "i");
/** Options for something outside of the folder, and options that keep a program from its work: both stay as they are. */
const KEPT = named("host|hostname|port|url|uri|server|proxy|endpoint|registry|remote|address|addr|listen|bind|socket|webhook|email|token|password|secret|dry|dry-?run|simulate|preview|pretend|what-?if|no-?op|confirm|offline|sandbox|local");
/** Options for a place. */
const PLACE = named("o|out|output|dir|directory|folder|root|prefix|home|base|path|dest|destination|target|cwd");
/** Commands that may take something away that no fresh folder brings back. */
const TAKES_AWAY = /^(?:--?)?(?:delete|remove|rm|purge|drop|destroy|wipe|reset|uninstall|kill|stop|push|publish|deploy|send|upload|revoke|truncate|prune|clean|cleanup|clear|flush)(?:-|$)/i;
const HELP = /^(?:--?help|-h|-\?|--version)$/;

/** Whether a case may be changed: what it does stays in its folder, as far as its words and its record say. */
function mayChange(c: AppCase, r: StoredCase): boolean {
  if (c.args.some((a) => OUTSIDE.test(a) || OUTSIDE.test(a.replace(/^-[^=]*=/, "")))) return false;
  return changed(r).length > 0 || !c.args.some((a, i) => (i === 0 || isOption(a)) && TAKES_AWAY.test(a));
}

/** Paths that the original wrote, changed or removed. */
const changed = (r: StoredCase): string[] => [...Object.keys(r.written), ...Object.keys(r.modified), ...r.removed];

// ---------------------------------------------------------------------------
// The changes

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
/** Longest file that is changed. */
const FILE_MAX = 1_048_576;
/** More than the 65,536 that a common reader of lines takes. */
const LONG_LINE = 70_000;

/** The middle of the first line that has letters, in front of a letter. */
function middle(bytes: Buffer): number {
  const from = Math.max(0, bytes.findIndex((b) => b > 32));
  const end = bytes.indexOf(10, from);
  let at = from + Math.ceil(((end === -1 ? bytes.length : end) - from) / 2);
  while (at < bytes.length && (bytes[at]! & 0xc0) === 0x80) at++;
  return at;
}

/** A text in the forms that programs forget: the kind, what is different, and the bytes. */
function forms(bytes: Buffer): [ExtraKind, string, Buffer][] {
  if (bytes.length === 0) return [];
  // One letter for each byte, so that bytes that are no text stay as they are.
  const text = bytes.toString("latin1");
  const [end] = /\r?\n$/.exec(text) ?? [];
  const windows = text.includes("\r\n");
  const at = middle(bytes);
  const wide = bytes.at(-1)! >= 0x80;
  const withByte = (byte: number): Buffer => Buffer.concat([bytes.subarray(0, at), Buffer.from([byte]), bytes.subarray(at)]);
  return [
    ["empty input", "empty", Buffer.alloc(0)],
    ["input without a last line end", end === undefined ? "with a last line end" : "without a last line end", end === undefined ? Buffer.concat([bytes, Buffer.from("\n")]) : bytes.subarray(0, bytes.length - end.length)],
    ...(text.includes("\n") ? [["input with other line ends", `with the line ends of ${windows ? "Linux" : "Windows"}`, Buffer.from(windows ? text.replaceAll("\r\n", "\n") : text.replaceAll("\n", "\r\n"), "latin1")] as [ExtraKind, string, Buffer]] : []),
    ...(bytes.subarray(0, 3).equals(BOM) ? [] : [["input with a byte order mark", "with a byte order mark", Buffer.concat([BOM, bytes])] as [ExtraKind, string, Buffer]]),
    ["input with a zero byte", "with a zero byte", withByte(0)],
    ["a long line in the input", `with one more line of ${LONG_LINE} letters`, Buffer.concat([bytes, Buffer.from(`${end === undefined ? "\n" : ""}${"a".repeat(LONG_LINE)}\n`)])],
    // The é of Latin-1. Every language takes it as one letter that cannot be read.
    ...(isUtf8(bytes) ? [["input that is not UTF-8", "with the byte E9, which is not UTF-8", withByte(0xe9)] as [ExtraKind, string, Buffer]] : []),
    // As a program sees it that was given a part of a file: the first byte of an é, and never the second one.
    ...(isUtf8(bytes) ? [["input that ends inside of a character", wide ? "cut inside of its last letter" : "with half a letter at its end", wide ? bytes.subarray(0, -1) : Buffer.concat([bytes, Buffer.from([0xc3])])] as [ExtraKind, string, Buffer]] : []),
  ];
}

/** Texts in which languages take other letters for a blank, an end of a line or the same letter in capitals. */
const LETTERS: readonly (readonly [words: string, value: string])[] = [
  ["İßǅ", "İßǅ"],
  ["😀 and an é of two signs", "😀e\u0301"],
  ["the signs U+0085, U+2028 and U+FEFF", "x\u0085y\u2028z\ufeffx"],
];

/** Numbers where one language stops to count, rounds, or writes and reads another form. Without 2147483648: as a width, a right port may write 2 GB for it. */
const EDGES: readonly (readonly [words: string, value: string])[] = [
  ...["0", "65536", "9007199254740993", "9223372036854775808", "99999999999999999999", "1e21", "1e-7", "1e999", "3.7"].map((x) => [x, x] as const),
  ["٣, the 3 of another script", "٣"],
];
/** More digits than a number with a fraction can have; and, for data, more than Python reads as a whole number. */
const digits = (n: number): readonly [words: string, value: string] => [`a number of ${n} digits`, "7".repeat(n)];
const NUMBER = /^[+-]?\d+(?:\.\d+)?$/;
/** The first number of a text that is no part of a word, a date or a version. */
const NUMBER_IN_TEXT = /(?<![\p{L}\p{N}_.:/+-])-?\d+(?:\.\d+)?(?![\p{L}\p{N}_:/-]|\.\d)/u;

/** Input with other numbers and letters where it has some already. */
function contentForms(bytes: Buffer): [ExtraKind, string, Buffer][] {
  if (!isUtf8(bytes)) return [];
  const text = bytes.toString("utf8");
  const number = NUMBER_IN_TEXT.exec(text);
  const at = middle(bytes);
  return [
    ...(number === null ? [] : [...EDGES, ["2147483648", "2147483648"] as const, digits(4_301)].filter(([, x]) => x !== number[0]).map(([words, x]): [ExtraKind, string, Buffer] => ["a number at the edge in the input", `with ${words} in place of ${number[0]}`, Buffer.from(`${text.slice(0, number.index)}${x}${text.slice(number.index + number[0].length)}`)])),
    ...(/\p{L}/u.test(text) ? LETTERS.map(([words, x]): [ExtraKind, string, Buffer] => ["special letters in the input", `with ${words} in it`, Buffer.concat([bytes.subarray(0, at), Buffer.from(x), bytes.subarray(at)])]) : []),
  ];
}

/** Values that extra cases give to a variable that the original reads. */
const ENV_VALUES = ["", "0", "1", "20", "1000"] as const;
/** Where source code reads a variable of the environment. */
const VAR_READS: readonly RegExp[] = [
  /process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\])/g,
  /(?:os\.)?(?:environ(?:\.get)?|getenv)\(\s*["']([A-Za-z_][A-Za-z0-9_]*)["']/g,
  /os\.environ\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g,
  /os\.Getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g,
  /env::var\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)/g,
  /ENV\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g,
];
const SOURCE_FILE = /\.(?:py|pyw|js|mjs|cjs|jsx|ts|tsx|go|rs|php|rb|java|kt|cs|dart|sh)$/i;
const SOURCE_MAX = 1_048_576;

/** Names of variables that the source reads: os.environ, process.env, and COLUMNS through a terminal library. */
function sourceVars(config: AppConfig): string[] {
  const out = new Set<string>();
  const skip = new Set([".git", "node_modules", ".rewa", ...config.fresh.map((f) => f.split("/")[0]!)]);
  const visit = (dir: string, depth: number): void => {
    if (depth > 4) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!skip.has(e.name)) visit(join(dir, e.name), depth + 1);
        continue;
      }
      if (!e.isFile() || !SOURCE_FILE.test(e.name)) continue;
      let text: string;
      try {
        const path = join(dir, e.name);
        if (statSync(path).size > SOURCE_MAX) continue;
        text = readFileSync(path, "utf8");
      } catch {
        continue;
      }
      for (const re of VAR_READS) for (const m of text.matchAll(re)) for (const g of m.slice(1)) if (g !== undefined) out.add(g);
      if (/\bargparse\b|get_terminal_size|terminal_size/.test(text)) {
        out.add("COLUMNS");
        out.add("LINES");
      }
    }
  };
  visit(config.dir, 0);
  return [...out].sort();
}

const asInput = (bytes: Buffer): Pick<AppCase, "stdin" | "stdinBase64"> => (isUtf8(bytes) ? { stdin: bytes.toString("utf8"), stdinBase64: undefined } : { stdin: undefined, stdinBase64: bytes.toString("base64") });

/** Numbers as only some languages read them; the last two are the recorded number itself. */
const numbers = (value: string): string[] => ["1E3", "+5", "0x10", "-1", ...(/^\d+$/.test(value) ? [`0${value}`, `${value}.0`] : [])].filter((x) => x !== value);

type Change = Partial<Pick<ExtraCase, "args" | "env" | "stdin" | "stdinBase64" | "files">>;
type Add = (kind: ExtraKind, words: string, about: string, change: Change, later?: boolean) => void;

/** What the recorded cases say about a program as a whole. */
interface Known {
  config: AppConfig;
  flags: ReadonlySet<string>;
  /** Options and arguments that named a folder, or a place where the original wrote or removed something. */
  places: ReadonlySet<string>;
  /** Values of each option. */
  values: ReadonlyMap<string, readonly string[]>;
  /** Each option with its value, once for each command. */
  groups: readonly { name: string; own: string[]; command?: string; worked: boolean }[];
  /** Pairs of options that one recorded case has. */
  together: ReadonlySet<string>;
  /** Names of variables of the environment that the source reads or the recorded cases set. */
  vars: readonly string[];
}

const pair = (a: string, b: string): string => JSON.stringify(a < b ? [a, b] : [b, a]);
const isPlace = (k: Known, label: string): boolean => k.places.has(label) || PLACE.test(label);

/** A word as a path from the folder that holds the fresh ones. */
const pathOf = (config: AppConfig, word: string): string => posix.normalize(posix.join(config.source.cwd, process.platform === "win32" ? word.replaceAll("\\", "/") : word)).replace(/\/$/, "");

/** The file or folder of the fresh folders that a word names. */
function freshPath(config: AppConfig, word: string): { path: string; folder: boolean } | undefined {
  const path = pathOf(config, word);
  if (word === "" || word.includes("\0")) return undefined;
  if (path === "." || config.fresh.some((f) => f.startsWith(`${path}/`))) return { path, folder: true };
  if (!config.fresh.some((f) => path === f || path.startsWith(`${f}/`))) return undefined;
  try {
    return { path, folder: statSync(join(config.dir, ...path.split("/"))).isDirectory() };
  } catch {
    return undefined;
  }
}

function valueExtras(k: Known, w: Word, add: Add): void {
  const set = (kind: ExtraKind, words: string, value: string): void => add(kind, `with ${w.label} ${words}`, w.label, { args: w.as(value) });
  if (!isPlace(k, w.label)) {
    if (w.value !== "") set("an empty value", "empty", "");
    set("a blank value", "blank", " ");
  }
  for (const x of numbers(w.value)) set("a number in another form", `as ${x}`, x);
  const isNumber = [w.value, ...(k.values.get(w.label) ?? [])].some((v) => NUMBER.test(v));
  if (isNumber) for (const [words, x] of [...EDGES, digits(400)]) if (x !== w.value) set("a number at the edge", `as ${words}`, x);
  for (const x of ["é😀", 'ñ "a" & <b>']) set("special letters in a value", `as ${x}`, x);
  if (!isNumber) for (const [words, x] of LETTERS) set("special letters in a value", `as ${words}`, x);
  set("a long value", "of 1001 letters", "a".repeat(1_001));
  // As many as fit into a limit of letters, and twice as many bytes.
  set("a long value", "of 100 letters é", "é".repeat(100));
}

function optionExtras(k: Known, args: readonly string[], o: Option, add: Add): void {
  const rest = [...args.slice(0, o.at), ...args.slice(o.at + o.own.length)];
  const instead = (own: string[]): string[] => [...args.slice(0, o.at), ...own, ...args.slice(o.at + o.own.length)];
  const long = o.name.startsWith("--");
  const other = k.values.get(o.name)?.find((v) => v !== o.value);
  if (o.value === undefined || other === undefined) add("an option twice", `with ${o.name} twice`, o.name, { args: instead([...o.own, ...o.own]) });
  else add("an option twice", `with ${o.name} twice, then as ${other}`, o.name, { args: instead([...o.own, ...(o.own.length === 2 ? [o.name, other] : [`${o.name}=${other}`])]) });
  if (o.value === undefined) return;
  if (!isPlace(k, o.name)) {
    add("an option without its value", `with ${o.name} at the end and no value`, o.name, { args: atEnd(rest, [o.name]) });
    if (long && o.value !== "") add("an empty value", `with ${o.own.length === 2 ? `${o.name}=` : `${o.name} and an empty text`}`, o.name, { args: instead(o.own.length === 2 ? [`${o.name}=`] : [o.name, ""]) });
  }
  const others = o.own.length === 1 ? [[o.name, o.value]] : long ? [[`${o.name}=${o.value}`]] : [[`${o.name}${o.value}`], [`${o.name}=${o.value}`]];
  for (const own of others) add("an option in another form", `with ${own.join(" ")}`, o.name, { args: instead(own) });
}

/** Changes of a file that a word names: what it holds, and what it is. */
function fileExtras(k: Known, w: Word, add: Add): void {
  const file = freshPath(k.config, w.value);
  if (file === undefined || file.folder) return;
  const from = join(k.config.dir, ...file.path.split("/"));
  if (statSync(from).size > FILE_MAX) return;
  const bytes = readFileSync(from);
  for (const [kind, words, to] of [...forms(bytes), ...contentForms(bytes)]) add(kind, `with ${file.path} ${words}`, w.label, { files: { [file.path]: to } });
  const beside = (name: string): [word: string, path: string] => [w.value.replace(/[^\\/]*$/, () => name), posix.join(posix.dirname(file.path), name)];
  const [missing] = beside(`no-such-file${extname(file.path)}`);
  add("a missing file", `with the missing file ${missing}`, w.label, { args: w.as(missing) });
  add("a folder in place of a file", `with a folder named ${file.path}`, w.label, { files: { [file.path]: "folder" } });
  const [word, path] = beside(`é ${posix.basename(file.path)}`);
  add("special letters in a file name", `with the same file as ${word}`, w.label, { args: w.as(word), files: { [path]: bytes } });
}

/** Everything that one recorded case can be changed into. */
function changes(k: Known, c: AppCase, r: StoredCase, add: Add): void {
  const { options, words } = readArgs(c.args, k.flags);
  const names = options.map((o) => o.name);
  const command = commandOf(c.args);
  for (const w of words) {
    if (KEPT.test(w.label)) continue;
    valueExtras(k, w, add);
    fileExtras(k, w, add);
  }
  for (const o of options) if (!KEPT.test(o.name)) optionExtras(k, c.args, o, add);
  for (const g of k.groups) {
    if (names.includes(g.name) || g.command !== command || KEPT.test(g.name)) continue;
    const fresh = names.length === 0 || names.some((x) => !k.together.has(pair(x, g.name)));
    add("two options together", `with ${g.own.join(" ")} too`, g.name, { args: behindCommand(c.args, g.own) }, !fresh || !g.worked || HELP.test(g.name));
  }
  for (const [kind, said, to] of [...forms(inputOf(c)), ...contentForms(inputOf(c))]) add(kind, `with the input ${said}`, `input of ${names.sort().join(" ")}`, asInput(to));
  for (const name of k.vars) for (const value of ENV_VALUES) if ((c.env ?? {})[name] !== value) add("a variable in the environment", `with ${name} ${value === "" ? "empty" : `as ${value}`}`, name, { env: { ...c.env, [name]: value } });
  // Files in the home or temp folder do not stand in the working folder, so a case there cannot place them.
  for (const [path, file] of Object.entries(r.written)) if (!path.endsWith("/") && !/^(?:home|tmp)\//.test(path)) add("an output file that exists", `with ${path} there already`, names.join(" "), { files: { [path]: Buffer.from("old text\n".repeat(Math.ceil(file.size / 9) + 10)) } });
  add("an unknown option", "with --rewa-unknown", command ?? "", { args: atEnd(c.args, ["--rewa-unknown"]) });
}

function shuffled<T>(list: readonly T[], random: Prng): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const k = random.intIn(0, i);
    [out[i], out[k]] = [out[k]!, out[i]!];
  }
  return out;
}

/** The same change of the same thing comes last, and what is changed takes turns: few cases have to try much. */
function spread(list: readonly Candidate[]): Candidate[] {
  const count = new Map<string, number>();
  const next = (key: string): number => count.set(key, (count.get(key) ?? 0) + 1).get(key)!;
  const places = shuffled(list, new Prng(1)).sort((a, b) => a.rank - b.rank).map((e) => {
    const same = next(`${e.about} ${e.words}`);
    return { e, same, turn: next(`${same} ${e.about}`) };
  });
  return places.sort((a, b) => a.e.rank - b.e.rank || a.same - b.same || a.turn - b.turn).map(({ e }) => e);
}

/** In one line, and cut when it is long. */
const inShort = (words: string): string => ((line) => (line.length > 90 ? `${line.slice(0, 89)}…` : line))(words.replace(/\p{Cc}/gu, (c) => JSON.stringify(c).slice(1, -1)));

/** Throws when the configuration leaves out a kind that REWA does not know. */
export function checkKinds(ignored: readonly string[]): void {
  const wrong = ignored.find((k) => !(EXTRA_KINDS as readonly string[]).includes(k));
  if (wrong !== undefined) throw new AppUsageError(`ignore.extra: ${JSON.stringify(wrong)} is no kind of extra case. The kinds: ${EXTRA_KINDS.join(", ")}`);
}

/** What the recorded cases say together. */
function learn(config: AppConfig, cases: readonly AppCase[], recorded: ReadonlyMap<string, StoredCase>, usable: readonly AppCase[]): Known {
  const worked = (c: AppCase): boolean => recorded.get(c.name)?.exit === "0";
  const flags = flagsIn(cases, worked);
  const places = new Set<string>();
  const values = new Map<string, string[]>();
  const together = new Set<string>();
  const vars = new Set(sourceVars(config));
  for (const c of cases) {
    for (const name of Object.keys(c.env ?? {})) vars.add(name);
    const { options, words } = readArgs(c.args, flags);
    const r = recorded.get(c.name);
    for (const w of words) {
      const path = pathOf(config, w.value);
      if (w.value !== "" && (freshPath(config, w.value)?.folder === true || (r !== undefined && changed(r).some((p) => p.startsWith(path))))) places.add(w.label);
      values.set(w.label, [...(values.get(w.label) ?? []), w.value]);
    }
    for (const a of options) for (const b of options) together.add(pair(a.name, b.name));
  }
  const groups = new Map<string, Known["groups"][number]>();
  for (const c of [...usable].sort((a, b) => Number(worked(b)) - Number(worked(a)) || a.args.length - b.args.length)) {
    const command = commandOf(c.args);
    for (const o of readArgs(c.args, flags).options) {
      const key = JSON.stringify([command, o.name]);
      if (!groups.has(key)) groups.set(key, { name: o.name, own: o.own, worked: worked(c), ...(command === undefined ? {} : { command }) });
    }
  }
  return { config, flags, places, values, together, vars: [...vars], groups: [...groups.values()] };
}

/** All extra cases that REWA can make, the ones that show most first, with the kinds in turn. The name of each stays the same when others are left out. */
export function makeExtras(config: AppConfig, cases: readonly AppCase[], recorded: ReadonlyMap<string, StoredCase>): ExtraCase[] {
  checkKinds(config.ignore.extra);
  const usable = cases.filter((c) => recorded.has(c.name) && mayChange(c, recorded.get(c.name)!));
  const known = learn(config, cases, recorded, usable);
  const byKind = new Map<ExtraKind, Candidate[]>(EXTRA_KINDS.filter((k) => !config.ignore.extra.includes(k)).map((k) => [k, []]));
  const seen = new Set(cases.map(key));
  for (const c of usable) {
    const r = recorded.get(c.name)!;
    const rank = r.exit !== "0" ? 4 : r.stdout.size === 0 && changed(r).length === 0 ? 2 : 0;
    let n = 0;
    changes(known, c, r, (kind, words, about, change, later) => {
      const made: Candidate = { ...c, ...change, name: `${c.name}+${++n}`, kind, words: inShort(words), from: c.name, about, rank: rank + Number(later ?? false) };
      if (!byKind.has(kind) || seen.has(key(made))) return;
      seen.add(key(made));
      byKind.get(kind)!.push(made);
    });
  }
  const queues = [...byKind].map(([kind, list]) => ({ turn: EXTRA_KINDS.indexOf(kind) < FIRST_KINDS ? 2 : 1, list: spread(list) }));
  const out: ExtraCase[] = [];
  while (queues.some((q) => q.list.length > 0)) for (const q of queues) out.push(...q.list.splice(0, q.turn).map(({ about: _about, rank: _rank, ...e }) => e));
  return out;
}

const key = (c: AppCase & { files?: OtherFiles }): string => JSON.stringify([c.args, c.env ?? {}, inputOf(c).toString("base64"), Object.entries(c.files ?? {}).map(([p, b]) => [p, b === "folder" ? b : b.toString("base64")])]);
