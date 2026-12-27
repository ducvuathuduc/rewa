// What the text in the input line means: the rows below it, what Enter does with
// each of them and what Tab writes. A person sees what will run before it runs.

import { type Ask, type Facts, type HomeCommand, languageId, lineOf, matching, meant, wishOf, wordsOf } from "./commands.js";
import type { Row } from "./parts.js";

/** Commands of the home screen itself. */
export const OWN = [
  { name: "help", help: "all commands and keys" },
  { name: "clear", help: "clean the screen" },
  { name: "exit", help: "leave" },
] as const;
export type OwnName = (typeof OWN)[number]["name"];

export type Take =
  | { does: "command"; command: HomeCommand; words: readonly string[] }
  /** Words for `rewa` that are no command of this screen. */
  | { does: "words"; words: readonly string[] }
  | { does: "own"; name: OwnName }
  | { does: "answer"; value: string };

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
}

type Named = HomeCommand | (typeof OWN)[number];
const isOwn = (c: Named): c is (typeof OWN)[number] => (OWN as readonly Named[]).includes(c);
/** Names that other programs give to these commands. */
const ALSO = new Map<string, OwnName>([["?", "help"], ["q", "exit"], ["quit", "exit"], ["cls", "clear"]]);

function byName(typed: string, all: readonly Named[]): Named | undefined {
  const name = typed.toLowerCase();
  return all.find((c) => c.name === name) ?? all.find((c) => c.name === ALSO.get(name));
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

/** The row of a command with the words that were typed behind it. */
function commandItem(c: Named, words: readonly string[], hits: readonly number[] = []): Item {
  const name = `/${c.name}`;
  if (isOwn(c)) return { name, help: c.help, hits: hits.map((h) => h + 1), fills: name, take: { does: "own", name: c.name } };
  const second = words[0] === undefined || words[0].startsWith("-") ? "" : ` ${words[0]}`;
  return { name: name + second, help: c.help, hits: hits.map((h) => h + 1), fills: `${name} ${words.length === 0 ? "" : lineOf(words)}`, take: { does: "command", command: c, words } };
}

/** `/ga`, `/gate`, `/gate --port-dir go`, `/help gate`. */
function slashOffer(text: string, all: readonly Named[]): Offer {
  const line = text.slice(1).trimStart();
  const [typed = ""] = /^\S*/.exec(line) ?? [];
  const rest = line.slice(typed.length);
  const named = byName(typed, all);
  const about = named?.name === "help" ? byName(wordsOf(rest)[0] ?? "", all) : undefined;
  if (about !== undefined && !isOwn(about)) return { items: [{ ...commandItem(about, ["--help"]), name: `/${about.name} --help`, help: "everything this command can do", fills: text }], ready: true };
  if (rest !== "" && named !== undefined) return { items: [{ ...commandItem(named, wordsOf(rest)), fills: text }], ready: true };
  const found = rest === "" ? matching(typed, all, (c) => c.name) : [];
  if (found.length > 0 || named !== undefined) return { items: found.length > 0 ? found.map(({ item, hits }) => commandItem(item, [], hits)) : [commandItem(named!, [])], ready: true };
  const near = meant(typed, all);
  return {
    items: [],
    ready: false,
    empty: `There is no /${typed}. ${near === undefined ? "Type / alone to see the commands." : `Did you mean /${near.name}?`}`,
    ...(near === undefined ? {} : { instead: `/${near.name}${rest}` }),
  };
}

/** Text without a slash: a command as in a shell, or a wish in plain words. */
function textOffer(text: string, all: readonly Named[], facts: Facts): Offer {
  const words = wordsOf(text);
  const shell = words[0] === "npx" ? words.slice(1) : words;
  const forRewa = shell[0] === "rewa";
  const [first = "", ...rest] = forRewa ? shell.slice(1) : words;
  const named = byName(first, all);
  const asCommand: Offer | undefined = named === undefined ? undefined : { items: [commandItem(named, rest)], ready: true };
  if (forRewa && first === "") return { items: all.map((c) => commandItem(c, [])), ready: false };
  if (asCommand !== undefined && (forRewa || rest.length === 0 || rest.some((w) => w.startsWith("--")))) return asCommand;
  if (forRewa) return { items: [{ name: lineOf(["rewa", first, ...rest]), help: "run it as typed", fills: text, take: { does: "words", words: [first, ...rest] } }], ready: true };
  const wish = wishOf(text, facts.known ?? [], facts.languages?.[0]?.id);
  const command = all.find((c): c is HomeCommand => !isOwn(c) && c.name === wish?.command);
  if (command === undefined || wish === undefined) {
    // The start of a name works as it does behind a slash. One letter may begin anything.
    const begun = rest.length > 0 || first.length < 2 ? [] : all.filter((c) => c.name.startsWith(first.toLowerCase()));
    if (begun.length > 0) return { items: begun.map((c) => commandItem(c, [], [...first].map((_, i) => i))), ready: true };
    return asCommand ?? { items: [], ready: false, empty: `Say "rewrite this in ${exampleOf(facts)}", or type / to see the commands.` };
  }
  const to = wish.command === "rewrite" ? wish.to : undefined;
  const item = commandItem(command, to === undefined ? [] : ["--to", to.id]);
  return { items: [{ ...item, name: item.fills.trim(), hits: [], ...(to === undefined ? {} : { help: `rewrite this project in ${to.name}` }) }], ready: true };
}

/** What the input line offers while no question is open. */
export function offerOf(text: string, commands: readonly HomeCommand[], facts: Facts): Offer {
  const all: Named[] = [...commands, ...OWN.filter((o) => !commands.some((c) => c.name === o.name))];
  const typed = text.trimStart();
  if (typed.trimEnd() === "") return { items: all.map((c) => commandItem(c, [])), ready: false };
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
