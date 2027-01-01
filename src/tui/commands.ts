// What a person can type on the home screen: the commands, what each of them
// still needs, and plain text that names a language. No command runs here.

import { closest } from "../toolkit-cli/suggest.js";
import type { Style } from "../ui.js";

export interface Language {
  /** As in a language pair: "csharp". */
  id: string;
  /** As people write it: "C#". */
  name: string;
}

/** What is known about this folder and this computer. A part that is missing is not known yet. */
export interface Facts {
  /** "TypeScript package, 42 files". */
  holds?: string;
  /** Languages of the files here, the most used first. */
  languages?: readonly Language[];
  /** Folders in another language. `maybe`: nothing in the name says that it is a port. */
  ports?: readonly { folder: string; language: string; maybe?: true }[];
  /** Files such as rewa.app.json. */
  configs?: readonly string[];
  /** Registered language pairs: "typescript->go". */
  pairs?: readonly string[];
  /** Every language of these pairs. */
  known?: readonly Language[];
  /** Ids of the languages whose tools work here. */
  ready?: readonly string[];
  /** Name of the language of a rewrite that is open here. */
  open?: string;
  /** The report of the last gate run, when one is here: ".rewa/last/report.json". */
  report?: string;
  /** Nothing more will become known. */
  over?: boolean;
}

export interface Choice {
  value: string;
  label: string;
  help?: string;
}

/** A value that a command needs. */
export interface Ask {
  /** Flag for the answer, without dashes. Without one the answer is the word after the name, as in `app record`. */
  flag?: string;
  /** Short: it stands in the edge of the input line. */
  question: string;
  choices: (facts: Facts) => readonly Choice[];
  /** What may be typed besides the choices: "a folder". */
  other?: string;
  /** What to say when this folder has nothing to choose from. */
  none?: string;
  /** "yes" passes the flag alone, any other answer ends the command. */
  confirm?: true;
  /** Ask only when this word follows the name: `rewrite start` needs a language, `rewrite next` does not. */
  after?: readonly string[];
}

/** What a person reads below the output of a command, by its exit code. */
export type Ends = Readonly<Record<number, readonly [Style, string]>>;

/** The groups of the slash menu, in the order in which they are shown. */
export const COMMAND_GROUPS = ["Rewrite", "Verify", "Programs and servers", "Setup", "Settings"] as const;
export type CommandGroup = (typeof COMMAND_GROUPS)[number];

/** A flag of a command, as the menu after the name shows it. */
export interface FlagHint {
  /** With dashes: "--port-dir". */
  name: string;
  /** The value after the flag: "folder". Missing for a flag that takes no value. */
  value?: string;
  help?: string;
}

/** A word that comes after a command name: `/rewrite next`. */
export interface SubHint {
  name: string;
  help: string;
  flags?: readonly FlagHint[];
}

export interface HomeCommand {
  /** Without the slash. */
  name: string;
  help: string;
  asks?: readonly Ask[];
  /** Words that run when no word follows the name; the name when missing. `/status` runs `rewrite status`. */
  argv?: readonly string[];
  /** Exit codes that say something else than those of a check. */
  ends?: Ends;
  /** The group of the slash menu. */
  group?: CommandGroup;
  /** Other names that mean this command. */
  aliases?: readonly string[];
  /** Words that come after the name. */
  subcommands?: readonly SubHint[];
  /** Flags that come after the name. */
  flags?: readonly FlagHint[];
}

/** Words of a line as a shell reads them. A backslash is part of a path, as on Windows. */
export function wordsOf(line: string): string[] {
  return [...line.matchAll(/(?:[^\s"']+|"[^"]*"?|'[^']*'?)+/g)].map(([word]) => word.replace(/"([^"]*)"?|'([^']*)'?/g, (_, a?: string, b?: string) => a ?? b ?? ""));
}

/** Words as one line that a shell reads back. */
export const lineOf = (words: readonly string[]): string => words.map((w) => (/^[\w./:=@%+,~-]+$/.test(w) ? w : w.includes('"') ? `'${w}'` : `"${w}"`)).join(" ");

const given = (words: readonly string[], flag: string): boolean => words.some((w) => w === `--${flag}` || w.startsWith(`--${flag}=`));

/** The words that `rewa` gets for a command and the words typed behind it. */
export function argvOf(command: HomeCommand, words: readonly string[]): string[] {
  const usual = command.argv ?? [command.name];
  const other = usual[0] === command.name && words[0] !== undefined && !words[0].startsWith("-");
  return [...(other ? [command.name] : usual), ...words];
}

/** The first value that is still missing. */
export function nextAsk(command: HomeCommand, words: readonly string[]): Ask | undefined {
  if (words.includes("--help") || words.includes("-h")) return undefined;
  const [, second = ""] = argvOf(command, words);
  const next = second.startsWith("-") ? "" : second;
  return command.asks?.find((a) => (a.flag === undefined ? next === "" : !given(words, a.flag)) && (a.after === undefined || a.after.includes(next)));
}

/** The words with the answer to a question. */
export function answered(words: readonly string[], ask: Ask, value: string): string[] {
  if (ask.flag === undefined) return [value, ...words];
  return [...words, `--${ask.flag}`, ...(ask.confirm ? [] : [value])];
}

export interface Match {
  /** Places of the typed letters in the name. */
  hits: number[];
  /** Smaller is better: the name itself, its start, a part of it, its letters in this order. */
  rank: number;
}

/** How `typed` fits `name`; undefined when a letter is missing. */
export function matchOf(typed: string, name: string): Match | undefined {
  const [a, b] = [typed.toLowerCase(), name.toLowerCase()];
  const at = b.indexOf(a);
  if (at >= 0) return { hits: Array.from({ length: a.length }, (_, i) => at + i), rank: a === b ? 0 : at === 0 ? 1 : 2 };
  const hits: number[] = [];
  for (const letter of a) {
    const next = b.indexOf(letter, (hits.at(-1) ?? -1) + 1);
    if (next < 0) return undefined;
    hits.push(next);
  }
  return hits[0] === 0 ? { hits, rank: 3 + (hits.at(-1)! - hits.length) / 100 } : undefined;
}

/** The items whose name fits, the best first; items of one rank keep their order. */
export function matching<T>(typed: string, items: readonly T[], name: (item: T) => string): { item: T; hits: number[] }[] {
  return items
    .map((item) => ({ item, match: matchOf(typed, name(item)) }))
    .filter((x): x is { item: T; match: Match } => x.match !== undefined)
    .sort((x, y) => x.match.rank - y.match.rank)
    .map(({ item, match }) => ({ item, hits: match.hits }));
}

/** The command that a wrong name most likely means. */
export const meant = <T extends { name: string }>(typed: string, commands: readonly T[]): T | undefined => {
  const name = closest(typed, commands.map((c) => c.name));
  return commands.find((c) => c.name === name);
};

/** Names for a language besides its own. */
const SHORT: Readonly<Record<string, string>> = { ts: "typescript", js: "javascript", py: "python", rs: "rust", golang: "go", cs: "csharp", "c#": "csharp", "c++": "cpp", kt: "kotlin", rb: "ruby" };
/** The id of a language that a person names: "golang", "C++" and "cs" too. */
export const languageId = (name: string): string => SHORT[name.toLowerCase()] ?? name.toLowerCase();
/** Also everyday words or single letters: these count only as "Go" and "C", or with a word for rewriting. */
const COMMON = new Set(["go", "c", "d", "r"]);
const TOWARDS = new Set(["in", "into", "to", "with", "using", "sang", "bằng", "thành", "qua", "->"]);
const REWRITE = /\b(?:re-?writ\w*|ports?|porting|convert\w*|translat\w*|migrat\w*|transpil\w*|turn)\b|viết lại|chuyển|dịch|đổi/iu;
/** The text starts with the wish to rewrite, so it needs no language to be one. */
const WISH = /^\s*(?:please\s+)?(?:re-?write|convert|translate|migrate|transpile)\b|viết lại/iu;
const CHECK = /\b(?:check\w*|compar\w*|tests?|verif\w*|gate)\b|kiểm tra|so sánh/iu;

export type Wish = { command: "rewrite"; to?: Language } | { command: "gate" };

/** What plain text asks for: a rewrite, in the language it names, or a check of a port. `own`: id of the language of this folder. */
export function wishOf(text: string, known: readonly Language[], own?: string): Wish | undefined {
  const spoken = text.normalize("NFC");
  const words = spoken.split(/[\s,;:!?()"'`]+|\.(?=\s|$)/u).filter((w) => w !== "");
  const rewrites = REWRITE.test(spoken);
  const found = words.flatMap((word, i) => {
    const low = word.toLowerCase();
    const language = known.find((l) => l.id === languageId(low) || l.name.toLowerCase() === low);
    if (language === undefined || (COMMON.has(low) && !rewrites && word !== language.name)) return [];
    const before = words[i - 1]?.toLowerCase() ?? "";
    const towards = TOWARDS.has(before);
    return before === "from" || before === "từ" || (language.id === own && !towards) ? [] : [{ language, towards }];
  });
  const to = found.filter((f) => f.towards).at(-1);
  if (to === undefined && CHECK.test(spoken) && !WISH.test(spoken)) return { command: "gate" };
  const language = (to ?? found.at(-1))?.language;
  return language !== undefined ? { command: "rewrite", to: language } : WISH.test(spoken) ? { command: "rewrite" } : undefined;
}
