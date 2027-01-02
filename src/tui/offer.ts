// What the text in the input line means: the rows below it, what Enter does with
// each of them and what Tab writes. A person sees what will run before it runs.

import { SETTING_KEYS, THEMES } from "../settings.js";
import { closest } from "../toolkit-cli/suggest.js";
import { CLI_NAMES } from "./cli-names.js";
import {
  type Ask,
  COMMAND_GROUPS,
  type CommandGroup,
  type Facts,
  type FlagHint,
  type HomeCommand,
  type SubHint,
  languageId,
  lineOf,
  matching,
  meant,
  wishOf,
  wordsOf,
} from "./commands.js";
import type { Row } from "./parts.js";
import { STARTERS } from "./starters.js";

/** Commands of the home screen itself. */
export const OWN = [
  { name: "help", help: "all commands and keys", group: "Settings", aliases: ["?"] },
  { name: "config", help: "the settings in force", group: "Settings", aliases: ["cfg"], subcommands: [
    { name: "list", help: "list the settings in force" },
    { name: "get", help: "show one setting and where it comes from" },
    { name: "set", help: "change one setting: /config set <key> <value>" },
    { name: "unset", help: "remove one setting from a file" },
    { name: "path", help: "the three settings files" },
  ], flags: [
    { name: "--scope", value: "layer", help: "user, project or local" },
    { name: "--help", help: "everything this command can do" },
  ] },
  { name: "theme", help: "list the themes or change one", group: "Settings", aliases: ["th"], flags: [{ name: "--help", help: "everything this command can do" }] },
  { name: "version", help: "the version and how to update", group: "Settings", aliases: ["ver"] },
  { name: "clear", help: "clean the screen", group: "Settings", aliases: ["cls"] },
  { name: "exit", help: "leave", group: "Settings", aliases: ["q", "quit"] },
] as const;
export type OwnName = (typeof OWN)[number]["name"];

export type Take =
  | { does: "command"; command: HomeCommand; words: readonly string[] }
  /** Words for `rewa` that are no command of this screen. */
  | { does: "words"; words: readonly string[] }
  | { does: "own"; name: OwnName; words: readonly string[] }
  | { does: "answer"; value: string }
  /** Enter writes this into the input line instead of running anything. */
  | { does: "fill"; text: string };

export interface Item extends Row {
  take: Take;
  /** The input line after Tab. */
  fills: string;
}

export interface Offer {
  items: readonly Item[];
  /** Enter takes the first row without a press of the arrow keys. */
  ready: boolean;
  /** Stands in the place of the rows when there are none. */
  empty?: string;
  /** The text that was most likely meant. */
  instead?: string;
  /** What Enter runs when no row has the pointer and the typed text is a command already. */
  run?: Item;
}

type Named = HomeCommand | (typeof OWN)[number];
const isOwn = (c: Named): c is (typeof OWN)[number] => (OWN as readonly Named[]).includes(c);
/** Names that other programs give to these commands. */
const ALSO = new Map<string, OwnName>([["?", "help"], ["q", "exit"], ["quit", "exit"], ["cls", "clear"]]);

const aliasesOf = (c: Named): readonly string[] => (c.aliases as readonly string[] | undefined) ?? [];
const groupOf = (c: Named): CommandGroup => c.group ?? (isOwn(c) ? "Settings" : "Rewrite");
const asksOf = (c: Named): readonly Ask[] => ("asks" in c ? c.asks ?? [] : []);
const subsOf = (c: Named): readonly SubHint[] => ("subcommands" in c ? c.subcommands ?? [] : []);
const flagsOf = (c: Named): readonly FlagHint[] => ("flags" in c ? c.flags ?? [] : []);

function byName(typed: string, all: readonly Named[]): Named | undefined {
  const name = typed.toLowerCase();
  return all.find((c) => c.name === name)
    ?? all.find((c) => aliasesOf(c).some((alias) => alias.toLowerCase() === name))
    ?? all.find((c) => c.name === ALSO.get(name));
}

/** A prefix that only one command begins resolves to it: "/ga" is "/gate". */
function prefixName(typed: string, all: readonly Named[]): Named | undefined {
  const name = typed.toLowerCase();
  if (name === "") return undefined;
  const begun = all.filter((c) => c.name.startsWith(name));
  return begun.length === 1 ? begun[0] : undefined;
}

/** A command that exists only on the command line, not on this screen. */
const isCliOnly = (name: string, all: readonly Named[]): boolean =>
  (CLI_NAMES as readonly string[]).includes(name) && !all.some((c) => c.name === name);

/** The command that a wrong name most likely means: one of this screen first, else one of `rewa`. */
function nearestOf(typed: string, all: readonly Named[]): { name: string; cliOnly: boolean } | undefined {
  const here = meant(typed, all);
  if (here !== undefined) return { name: here.name, cliOnly: false };
  const there = closest(typed, CLI_NAMES.filter((n) => !all.some((c) => c.name === n)));
  return there === undefined ? undefined : { name: there, cliOnly: true };
}

/** A language for examples: not the one of this project. */
const exampleOf = (facts: Facts): string => (facts.languages?.[0]?.id === "rust" ? "Go" : "Rust");

/** What to type into the empty line, as texts of which the first one that fits is shown: what comes next in this folder, then how to see the commands. */
export function hintsOf(facts: Facts): string[] {
  const port = facts.ports?.find((p) => !p.maybe);
  const [next, or] =
    facts.open !== undefined ? [`Type /status for the rewrite in ${facts.open}`, "or / for a command"]
    : port !== undefined ? [`Type /gate to check ${port.folder}`, "or / for a command"]
    : [`Try "rewrite this in ${exampleOf(facts)}"`, "or type / for a command"];
  return [`${next}, ${or}`, next, "Type / for a command", "Type /"];
}

/** The value that a flag takes, as the hint shows it. */
const FLAG_VALUE: Readonly<Record<string, string>> = { to: "language", pair: "pair", "port-dir": "folder", config: "file", for: "hooks" };

/** The argument hint of a command, taken from its first ask: "--port-dir <folder>". */
export function argHintOf(c: Named): string | undefined {
  const ask = asksOf(c)[0];
  if (ask === undefined) return undefined;
  if (ask.flag !== undefined) {
    if (ask.confirm) return `--${ask.flag}`;
    return `--${ask.flag} <${FLAG_VALUE[ask.flag] ?? ask.other ?? "value"}>`;
  }
  let labels: string[] = [];
  try {
    labels = [...new Set(ask.choices({}).map((choice) => choice.label))];
  } catch {
    labels = [];
  }
  if (labels.length > 0) return `<${labels.slice(0, 3).join("|")}>`;
  return ask.other === undefined ? undefined : `<${ask.other}>`;
}

const aliasText = (c: Named): string | undefined => {
  const aliases = aliasesOf(c);
  return aliases.length === 0 ? undefined : `(${aliases.map((alias) => `/${alias}`).join(", ")})`;
};

/** The row of a command with the words that were typed behind it. */
function commandItem(c: Named, words: readonly string[], hits: readonly number[] = []): Item {
  const name = `/${c.name}`;
  const group = groupOf(c);
  const alias = aliasText(c);
  const hint = argHintOf(c);
  const extra = {
    group,
    ...(alias === undefined ? {} : { alias }),
    ...(hint === undefined ? {} : { hint }),
  };
  if (isOwn(c)) {
    // `/help gate` stays one row named /help; `/config set theme light` names what it runs.
    const second = c.name === "help" || words[0] === undefined || words[0].startsWith("-") ? "" : ` ${words[0]}`;
    return {
      name: name + second, help: c.help, hits: hits.map((h) => h + 1),
      fills: `${name}${words.length === 0 ? "" : ` ${lineOf(words)}`}`,
      take: { does: "own", name: c.name, words },
      ...extra,
    };
  }
  const second = words[0] === undefined || words[0].startsWith("-") ? "" : ` ${words[0]}`;
  return {
    name: name + second, help: c.help, hits: hits.map((h) => h + 1),
    fills: `${name} ${words.length === 0 ? "" : lineOf(words)}`,
    take: { does: "command", command: c, words },
    ...extra,
  };
}

/** A row of a subcommand after the command name. */
function subItem(named: Named, words: readonly string[], sub: SubHint): Item {
  const next = [...words, sub.name];
  const name = `/${named.name} ${next.join(" ")}`;
  const hasFlags = (sub.flags ?? flagsOf(named)).length > 0;
  const take: Take = isOwn(named)
    ? { does: "own", name: named.name, words: next }
    : { does: "command", command: named, words: next };
  return { name, help: sub.help, group: groupOf(named), fills: `${name}${hasFlags ? " " : ""}`, take };
}

/** A row of a flag after the command name. */
function flagItem(named: Named, words: readonly string[], flag: FlagHint): Item {
  const next = [...words, flag.name];
  const name = `/${named.name} ${next.join(" ")}`;
  const fills = flag.value === undefined ? name : `${name} `;
  const take: Take = flag.value !== undefined
    ? { does: "fill", text: fills }
    : isOwn(named)
      ? { does: "own", name: named.name, words: next }
      : { does: "command", command: named, words: next };
  return {
    name,
    ...(flag.help === undefined ? {} : { help: flag.help }),
    ...(flag.value === undefined ? {} : { hint: `<${flag.value}>` }),
    group: groupOf(named),
    fills,
    take,
  };
}

/** What follows a command name and a space: its subcommands, then its flags. */
function afterNameOffer(named: Named, words: readonly string[], rest: string): Offer | undefined {
  if (!/\s$/.test(rest)) return undefined;
  if (words.length === 0) {
    const items: Item[] = [
      ...subsOf(named).map((sub) => subItem(named, [], sub)),
      ...flagsOf(named).map((flag) => flagItem(named, [], flag)),
    ];
    if (items.length === 0) return undefined;
    return { items, ready: false, run: commandItem(named, []) };
  }
  // A flag that waits for its value has nothing more to offer yet.
  const last = words.at(-1)!;
  if (last.startsWith("-") && !last.includes("=")) return undefined;
  const sub = subsOf(named).find((s) => s.name === words[0]);
  const flags = (sub?.flags ?? flagsOf(named)).filter((f) => !words.some((w) => w === f.name || w.startsWith(`${f.name}=`)));
  if (flags.length === 0) return undefined;
  return { items: flags.map((flag) => flagItem(named, words, flag)), ready: false };
}

const GROUP_INDEX = new Map<string, number>(COMMAND_GROUPS.map((group, i) => [group, i]));
/** Commands in the order of the groups; within a group the order stays. */
const byGroup = (items: readonly Item[]): Item[] =>
  items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => ((GROUP_INDEX.get(a.item.group ?? "") ?? 99) - (GROUP_INDEX.get(b.item.group ?? "") ?? 99)) || a.i - b.i)
    .map(({ item }) => item);

/** `/ga`, `/gate`, `/gate --port-dir go`, `/help gate`, `/help review`, `/review`. */
function slashOffer(text: string, all: readonly Named[]): Offer {
  const line = text.slice(1).trimStart();
  const [typed = ""] = /^\S*/.exec(line) ?? [];
  const rest = line.slice(typed.length);
  const named = byName(typed, all) ?? prefixName(typed, all);
  if (named?.name === "help") {
    const words = wordsOf(rest);
    const word = words[0];
    if (word === undefined) return { items: [{ ...commandItem(named, []), name: "/help", fills: text }], ready: true };
    const about = byName(word, all);
    if (about !== undefined) return { items: [{ ...commandItem(about, ["--help"]), name: `/${about.name} --help`, help: "everything this command can do", fills: text }], ready: true };
    const lower = word.toLowerCase();
    if (isCliOnly(lower, all)) {
      const argv = [lower, "--help"];
      return { items: [{ name: lineOf(["rewa", ...argv]), help: "everything this command can do", fills: text, take: { does: "words", words: argv } }], ready: true };
    }
    // Not a command: Enter leaves the reason and the nearest command on the screen.
    return { items: [{ ...commandItem(named, [word]), name: "/help", fills: text }], ready: true };
  }
  if (named !== undefined && rest !== "") {
    const words = wordsOf(rest);
    const after = afterNameOffer(named, words, rest);
    if (after !== undefined) return after;
    return { items: [{ ...commandItem(named, words), fills: text }], ready: true };
  }
  if (named !== undefined) {
    const lower = typed.toLowerCase();
    const hits = lower !== "" && named.name.startsWith(lower) ? [...lower].map((_, i) => i) : [];
    return { items: [commandItem(named, [], hits)], ready: true };
  }
  const found = rest === "" ? matching(typed, all, (c) => c.name) : [];
  if (found.length > 0) return { items: byGroup(found.map(({ item, hits }) => commandItem(item, [], hits))), ready: true };
  const lower = typed.toLowerCase();
  if (isCliOnly(lower, all)) {
    const argv = [lower, ...wordsOf(rest)];
    return { items: [{ name: lineOf(["rewa", ...argv]), help: "run it as typed", fills: text, take: { does: "words", words: argv } }], ready: true };
  }
  const near = nearestOf(typed, all);
  const said = near === undefined ? "" : near.cliOnly ? ` Did you mean rewa ${near.name}?` : ` Did you mean /${near.name}?`;
  const empty = `There is no /${typed}.${said} rewa --help lists every command.`;
  const instead = near === undefined ? undefined : near.cliOnly ? `rewa ${near.name}${rest}` : `/${near.name}${rest}`;
  return { items: [], ready: false, empty, ...(instead === undefined ? {} : { instead }) };
}

/** Text without a slash: a command as in a shell, or a wish in plain words. */
function textOffer(text: string, all: readonly Named[], facts: Facts): Offer {
  const words = wordsOf(text);
  const shell = words[0] === "npx" ? words.slice(1) : words;
  const forRewa = shell[0] === "rewa";
  const [first = "", ...rest] = forRewa ? shell.slice(1) : words;
  const named = byName(first, all);
  const asCommand: Offer | undefined = named === undefined ? undefined : { items: [commandItem(named, rest)], ready: true };
  if (forRewa && first === "") return { items: byGroup(all.map((c) => commandItem(c, []))), ready: false };
  if (asCommand !== undefined && (forRewa || rest.length === 0 || rest.some((w) => w.startsWith("--")))) return asCommand;
  if (forRewa) return { items: [{ name: lineOf(["rewa", first, ...rest]), help: "run it as typed", fills: text, take: { does: "words", words: [first, ...rest] } }], ready: true };
  const wish = wishOf(text, facts.known ?? [], facts.languages?.[0]?.id);
  const command = all.find((c): c is HomeCommand => !isOwn(c) && c.name === wish?.command);
  if (command === undefined || wish === undefined) {
    // The start of a name works as it does behind a slash. One letter may begin anything.
    const begun = rest.length > 0 || first.length < 2 ? [] : all.filter((c) => c.name.startsWith(first.toLowerCase()));
    if (begun.length > 0) return { items: begun.map((c) => commandItem(c, [], [...first].map((_, i) => i))), ready: true };
    // A word that is nearly a command name: say which one was meant.
    const near = first === "" || named !== undefined ? undefined : nearestOf(first, all);
    if (near !== undefined) {
      const tail = rest.length === 0 ? "" : ` ${lineOf(rest)}`;
      const instead = near.cliOnly ? `rewa ${near.name}${tail}` : `/${near.name}${tail}`;
      const said = near.cliOnly ? `rewa ${near.name}` : `/${near.name}`;
      return { items: [], ready: false, empty: `There is no ${first}. Did you mean ${said}? rewa --help lists every command.`, instead };
    }
    return asCommand ?? { items: [], ready: false, empty: `Say "rewrite this in ${exampleOf(facts)}", or type / to see the commands.` };
  }
  const to = wish.command === "rewrite" ? wish.to : undefined;
  const item = commandItem(command, to === undefined ? [] : ["--to", to.id]);
  return { items: [{ ...item, name: item.fills.trim(), hits: [], ...(to === undefined ? {} : { help: `rewrite this project in ${to.name}` }) }], ready: true };
}

/** The start screen: the starter commands in REWA's own words. Choosing one fills the line; it does not run it. */
export function starterOffer(): Offer {
  return {
    items: STARTERS.map((starter) => ({
      name: starter.name,
      help: starter.command,
      fills: starter.command,
      take: { does: "fill", text: starter.command },
    })),
    ready: false,
  };
}

/** What the input line offers while no question is open. */
export function offerOf(text: string, commands: readonly HomeCommand[], facts: Facts): Offer {
  const all: Named[] = [...commands, ...OWN.filter((o) => !commands.some((c) => c.name === o.name))];
  const typed = text.trimStart();
  if (typed.trimEnd() === "") return { items: byGroup(all.map((c) => commandItem(c, []))), ready: false };
  return typed.startsWith("/") ? slashOffer(typed, all) : textOffer(typed, all, facts);
}

/**
 * The choices for a value that a command needs. `order`: values in the order in
 * which they were first shown, so that no row moves away under the pointer when
 * more becomes known.
 */
export function answersOf(ask: Ask, text: string, facts: Facts, order: readonly string[]): Offer {
  const place = (value: string): number => (order.includes(value) ? order.indexOf(value) : order.length);
  const all = [...ask.choices(facts)].sort((a, b) => place(a.value) - place(b.value));
  const typed = text.trim();
  const found = matching(typed, all, (c) => c.label);
  // "cpp", "golang" or "typescript->go" name a choice as well as what stands in the list.
  const id = languageId(typed);
  if (found.length === 0) found.push(...all.filter((c) => c.value === id || c.value.endsWith(`->${id}`)).map((item) => ({ item, hits: [] })));
  const items: Item[] = found.map(({ item: c, hits }) => ({
    name: c.label, ...(c.help === undefined ? {} : { help: c.help }), hits: typed === "" ? [] : hits, fills: c.label, take: { does: "answer", value: c.value },
  }));
  // Without choices any text will do: the command says what is wrong with it.
  const other = ask.other ?? (all.length === 0 && facts.over ? "the value" : undefined);
  if (typed !== "" && other !== undefined && !all.some((c) => c.value === typed)) items.push({ name: typed, help: `${other} that you typed`, fills: text, take: { does: "answer", value: typed } });
  if (items.length > 0) return { items, ready: true };
  const none = ask.none === undefined ? "" : `${ask.none} `;
  const looking = all.length === 0 && facts.holds === undefined && !facts.over;
  return { items, ready: false, empty: looking ? "Looking at this folder" : typed !== "" ? "Nothing in this list has this name." : `${none}${other === undefined ? "" : `Type ${other}.`}`.trim() };
}

/** What each setting key does, for the command palette. */
const SETTING_HELP: Readonly<Record<string, string>> = {
  theme: "auto, dark, light, ansi or plain",
  color: "auto, always or never",
  motion: "auto or reduced",
  ascii: "true or false: plain signs",
  footer: "true or false: the key line and status footer",
  "footer.items": "what the status footer shows: cwd, version, rewrite, ready, elapsed",
  editor: "the command Ctrl+G runs; default $VISUAL, then $EDITOR",
};

/** What each theme does, for the command palette. */
const THEME_HELP: Readonly<Record<string, string>> = {
  auto: "follow the terminal",
  dark: "colours for a dark background",
  light: "colours for a light background",
  ansi: "named colours only",
  plain: "no colour",
};

export interface PaletteItem extends Row {
  kind: "command" | "setting" | "theme";
  /** Enter runs this. */
  take?: Take;
  /** Enter writes this into the input line. */
  fill?: string;
}

/** Every command, every setting key and every theme, each with what it does. */
export function paletteItems(commands: readonly HomeCommand[]): PaletteItem[] {
  const all: Named[] = [...commands, ...OWN.filter((o) => !commands.some((c) => c.name === o.name))];
  const items: PaletteItem[] = [];
  for (const item of byGroup(all.map((c) => commandItem(c, [])))) {
    items.push({ name: item.name, ...(item.help === undefined ? {} : { help: item.help }), group: "Commands", kind: "command", take: item.take });
  }
  for (const cli of CLI_NAMES) {
    if (all.some((c) => c.name === cli)) continue;
    items.push({ name: `rewa ${cli}`, help: `run rewa ${cli} from the command line`, group: "Commands", kind: "command", take: { does: "words", words: [cli] } });
  }
  for (const key of SETTING_KEYS) {
    items.push({ name: key, help: SETTING_HELP[key] ?? "a setting", group: "Settings", kind: "setting", fill: `/config set ${key} ` });
  }
  for (const theme of THEMES) {
    items.push({ name: `theme: ${theme}`, help: THEME_HELP[theme] ?? "a theme", group: "Themes", kind: "theme", fill: `/theme ${theme}` });
  }
  return items;
}

/** The palette rows whose name or help fits the typed text, the best name match first. */
export function filterPalette(query: string, items: readonly PaletteItem[]): PaletteItem[] {
  const q = query.trim();
  if (q === "") return [...items];
  const byName = matching(q, items, (item) => item.name);
  const found = new Set(byName.map(({ item }) => item));
  const lower = q.toLowerCase();
  const inHelp = items.filter((item) => !found.has(item) && (item.help ?? "").toLowerCase().includes(lower));
  return [...byName.map(({ item, hits }) => ({ ...item, hits })), ...inHelp];
}
