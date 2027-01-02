// The home screen as lines: the picture, this folder, the input line, a list
// and the keys. All of it follows from the state and the size of the terminal.

import { COMMAND_GROUPS } from "./commands.js";
import { DEFAULT_FOOTER_ITEMS, SETTING_KEYS, THEMES, type LoadedSettings, shownValue } from "../settings.js";
import { type Style, paint } from "../ui.js";
import type { Facts, HomeCommand } from "./commands.js";
import { configsText, languagesText, openText, portsText } from "./fact-words.js";
import { type Field, shownPart } from "./field.js";
import type { Frame } from "./frame.js";
import { LOGO, type LogoSize, logo } from "./logo.js";
import { OWN } from "./offer.js";
import { SPIN_MS, type Row, beside, box, duration, list, mark, table } from "./parts.js";
import { TAGLINES } from "./starters.js";
import { type Terminal, hasBlocks } from "./terminal.js";
import { clean, clip, clipStart, fit, widthOf, wrap } from "./text.js";

export interface HomeState {
  version: string;
  /** "~/code/shop" */
  folder: string;
  facts: Facts;
  /** Nothing ran yet: the picture and the folder are part of the frame. */
  first: boolean;
  /** The list was opened since the last command. Before that its rows belong to what the command printed. */
  opened: boolean;
  field: Field;
  /** What can be chosen below the input line. */
  rows: readonly Row[];
  chosen?: number;
  /** Shown when there are no rows. */
  empty?: string;
  /** What Enter writes instead of the text, which is no command. */
  instead?: string;
  /** A command waits for this value. */
  question?: string;
  /** That command with the values it has: "/gate --port-dir go-port". */
  asker?: string;
  /** Stands in the input line until something is typed: the first text that fits. */
  hints: readonly string[];
  /** Stands in the place of the keys until the next key press. */
  note?: { style: Style; text: string };
  /** How far the light over the logo has come, from 0 to 1. */
  light?: number;
  /** The key line below the input; false hides it. Default: true. */
  footer?: boolean;
  /** What the status footer shows. Default: the default items of the settings. */
  footerItems?: readonly string[];
  /** Milliseconds that the last command took, for the status footer. */
  elapsedMs?: number;
  /** How far the input frame border breathes between brand and accent, 0 to 1. */
  breath?: number;
  /** The command palette is open: the input line filters its rows. */
  palette?: boolean;
  /** The path that the `c` key copies to the clipboard. */
  copyPath?: string;
  /** Milliseconds since the screen opened, while it waits for the facts of the folder. */
  turn?: number;
  /** The rows are the starter commands: Enter fills the input line instead of running. */
  starter?: boolean;
}

/** Lines longer than this are hard to read, however wide the terminal is. */
const WIDEST = 100;
/** Most rows of the list: first every command, later not so many that they push the output of a command away. */
const LIST_FIRST = 18;
const LIST_LATER = 6;
/** Fewer rows are no list. */
const LIST_LEAST = 3;

/** How the screen is divided. */
export interface Plan {
  width: number;
  margin: number;
  /** The explicit breakpoint of the terminal size. */
  breakpoint: Breakpoint;
  /** The status footer has a row of its own. */
  footer: boolean;
  logo?: LogoSize | "line";
  facts: boolean;
  /** Rows of the list. It keeps its height while a person types, so nothing jumps. */
  list: number;
  /** An empty line sets the keys apart from the list. */
  gap: boolean;
  /** The input line has a frame. */
  framed: boolean;
}

/** The four sizes that the layout knows: wide, medium, compact and narrow. */
export type Breakpoint = "wide" | "medium" | "compact" | "narrow";

export function breakpointOf(t: Pick<Terminal, "columns" | "rows">): Breakpoint {
  if (t.columns >= 100 && t.rows >= 30) return "wide";
  if (t.columns >= 80 && t.rows >= 24) return "medium";
  if (t.columns >= 60 && t.rows >= 20) return "compact";
  return "narrow";
}

/** Rows of the facts block, its heading included: two columns on a wide or medium screen. */
const FACT_ROWS = 4;
/** One fact per row below the heading on a compact screen. */
const COMPACT_FACT_ROWS = 5;
/** Two lines only on a narrow screen: this folder, and a summary of what is here. */
const SHORT_FACT_ROWS = 2;
const factRowsOf = (breakpoint: Breakpoint): number =>
  breakpoint === "wide" || breakpoint === "medium" ? FACT_ROWS : breakpoint === "compact" ? COMPACT_FACT_ROWS : SHORT_FACT_ROWS;
const topRows = (logo: Plan["logo"], facts: boolean, breakpoint: Breakpoint): number =>
  (logo === undefined ? 0 : logo === "line" ? 2 : LOGO[logo].rows + 4) + (facts ? factRowsOf(breakpoint) + 1 : 0);

/** One empty line stays between what a command printed and the input line. */
const rowsAbove = (t: Terminal, first: boolean): number => (first || t.rows <= 6 ? 0 : 1);
const hasKeys = (t: Terminal): boolean => t.rows > 4;

const footerItemsOf = (s: Pick<HomeState, "footerItems">): readonly string[] => s.footerItems ?? DEFAULT_FOOTER_ITEMS;
const hasFooter = (t: Terminal, s: Pick<HomeState, "footer" | "footerItems">): boolean => t.rows >= 12 && s.footer !== false && footerItemsOf(s).length > 0;

/** Shares rows between the list, which comes first, and the empty line below it. */
const shared = (room: number, least: number, most: number): Pick<Plan, "list" | "gap"> => ({ list: Math.max(0, Math.min(room > least ? room - 1 : room, most)), gap: room > least });

/** The largest picture that leaves room for the list. The last column and the last row stay free. */
export function planOf(t: Terminal, s: Pick<HomeState, "first" | "opened"> & Partial<Pick<HomeState, "footer" | "footerItems" | "rows" | "starter">>): Plan {
  const { first, opened } = s;
  const breakpoint = breakpointOf(t);
  const footer = hasFooter(t, s);
  const width = Math.min(t.columns - 1, WIDEST);
  // Later the input line stands below the output of a command, which starts in the first column.
  const margin = !first || width < 30 ? 0 : width < 60 ? 1 : 2;
  const height = t.rows - 1;
  // Input frame, key line and the status footer.
  const chrome = 4 + (footer ? 1 : 0);
  // The starter commands of the start screen stand above the input line, so they take their rows from the top.
  const starter = s.starter === true;
  const starterRows = starter ? (s.rows?.length ?? 0) : 0;
  const tries: [Plan["logo"], boolean, number][] = !first ? []
    : breakpoint === "wide" ? [["large", true, 7], ["small", true, 5], ["line", true, 3], ["line", false, 3]]
    : breakpoint === "medium" ? [["small", true, 5], ["line", true, 3], ["line", false, 3]]
    : [["line", true, 3], ["line", false, 3]];
  for (const [picture, facts, least] of tries) {
    const room = height - topRows(picture, facts, breakpoint) - starterRows - chrome;
    const fits = picture === "line" || (picture !== undefined && LOGO[picture].columns + margin <= width && (picture === "large" || hasBlocks(t.signs)));
    if ((starter ? room >= 0 : room >= least) && fits) {
      return { width, margin, breakpoint, footer, logo: picture, facts, ...(starter ? { list: 0, gap: false } : shared(room, least, LIST_FIRST)), framed: true };
    }
  }
  const room = height - rowsAbove(t, first) - 1 - (hasKeys(t) ? 1 : 0) - (footer ? 1 : 0);
  // On a low screen two rows of the list are worth more than a frame.
  const framed = width >= 12 && room - 2 >= LIST_LEAST;
  const below = framed ? shared(room - 2, LIST_LEAST, LIST_LATER) : { list: Math.max(0, Math.min(room, LIST_LATER)), gap: false };
  return { width, margin, breakpoint, footer, facts: false, ...(starter ? { list: 0, gap: false } : first || opened ? below : { list: 0, gap: false }), framed };
}

const quiet = (t: Terminal, text: string): string => paint("dim", text, t.depth);

/** `This folder ─────────` */
const heading = (t: Terminal, text: string, width: number): string => {
  const title = clip(text, width, t.signs.more);
  const rest = width - widthOf(title) - 1;
  return paint("bold", paint("brand", title, t.depth), t.depth) + (rest > 0 ? ` ${paint("frame", t.signs.across.repeat(rest), t.depth)}` : "");
};

/** What this folder holds and what REWA sees here. `done`: what is not known yet is left out, it will never come. */
function factLines(s: HomeState, t: Terminal, width: number, done: boolean, breakpoint: Breakpoint): string[] {
  const { holds, ready, known, over } = s.facts;
  // While the folder is read, the mark starts after 80 ms; with motion reduced a steady dot stands at once.
  const wait = (text: string): string => {
    if (done || over) return "";
    const label = quiet(t, `${text} ${t.signs.more}`);
    if (s.turn === undefined) return label;
    if (!t.moves) return `${paint("accent", t.signs.dot, t.depth)} ${label}`;
    return s.turn < SPIN_MS ? label : `${mark(t, s.turn)} ${label}`;
  };
  const short = (text: string, columns: number): string => clip(text, columns, t.signs.more);
  const languages = languagesText(s.facts);
  const ports = portsText(s.facts, t.signs.dot);
  const configs = configsText(s.facts);
  const open = openText(s.facts);
  const names = ready?.map((id) => known?.find((l) => l.id === id)?.name ?? id);
  const nobody = "No compiler found. /doctor tells how to get one.";
  const sep = ` ${paint("frame", t.signs.dot, t.depth)} `;
  const folderHead = (columns: number): string[] => {
    const parts: string[] = [paint("bold", clipStart(s.folder, Math.max(1, Math.floor(columns / 3)), t.signs.more), t.depth)];
    if (holds === undefined) {
      const waiting = wait("Looking at the folder");
      if (waiting !== "") parts.push(waiting);
    } else parts.push(short(holds, columns));
    return [clip(parts.join(sep), columns, t.signs.more)];
  };
  if (breakpoint === "narrow") {
    const folderLine = folderHead(width)[0]!;
    const rest = [languages, ports, configs, open].filter((line) => line !== "").join(` ${t.signs.dot} `);
    const tools = rest !== "" ? short(rest, width) : names === undefined ? wait("Checking the compilers") : short(names.length === 0 ? nobody : `Ready: ${names.join(", ")}`, width);
    return [folderLine, tools];
  }
  if (breakpoint === "compact" || width < 70) {
    return [folderHead(width)[0]!, short(languages, width), short(ports, width), short(configs, width), short(open, width)];
  }
  const half = Math.floor(width / 2);
  const right = width - half;
  const left = half - 3;
  const folder = [paint("bold", clipStart(s.folder, left, t.signs.more), t.depth), holds === undefined ? wait("Looking at the folder") : short(holds, left), short(languages, left)];
  const seen = [short(ports, right), short(configs, right), short(open, right)];
  return beside([heading(t, "This folder", left), ...folder], [heading(t, "What REWA sees", right), ...seen], half);
}

/** Everything above the input line. `done`: it stays on the screen for good. */
export function topOf(s: HomeState, t: Terminal, done = false): string[] {
  const plan = planOf(t, s);
  if (plan.logo === undefined) return [];
  const width = plan.width - plan.margin;
  const lines: string[] = [];
  const version = clip(s.version, width, t.signs.more);
  if (plan.logo === "line") {
    const name = `${paint("bold", paint("accent", "REWA", t.depth), t.depth)} `;
    const strokes = Math.min(40, width - 5 - widthOf(version) - 1);
    lines.push(name + (strokes > 2 ? `${paint("frame", t.signs.stroke.repeat(strokes), t.depth)} ` : "") + quiet(t, clip(version, width - 5, t.signs.more)), "");
  } else {
    lines.push("", ...logo(t, plan.logo, width, done ? undefined : s.light), "");
    const room = width - widthOf(version) - 2;
    const says = TAGLINES.find((text) => widthOf(text) <= room);
    lines.push(says === undefined ? TAGLINES.at(-1)! : fit(paint("brand", says, t.depth), room + 2) + quiet(t, version), "");
  }
  if (plan.facts) {
    const facts = factLines(s, t, width, done, plan.breakpoint);
    // What stays for good keeps no place free for a line that may still come.
    while (done && facts.at(-1) === "") facts.pop();
    lines.push(...facts, "");
  }
  return placed(lines, plan);
}

/** Lines behind the margin. None is wider than the screen, so none can scroll it or push the next one down. */
const placed = (lines: readonly string[], plan: Plan): string[] => lines.map((l) => (l === "" ? "" : clip(" ".repeat(plan.margin) + l, plan.width, "")));

type Hint = readonly [key: string, does: string];

/** The keys that do something now, as many as fit. */
function keyLine(s: HomeState, t: Terminal, plan: Plan, width: number): string {
  if (s.note !== undefined) return paint(s.note.style, clip(s.note.text, width, t.signs.more), t.depth);
  const { up, down } = t.signs.keys;
  const choose: Hint = [`${up}${t.signs.keys.up.length > 1 ? "/" : ""}${down}`, s.starter === true ? "choose a starter" : "choose"];
  const keys: Hint[] =
    s.palette === true ? [choose, ["enter", "take it"], ["esc", "close"]]
    : s.question !== undefined ? [choose, ["enter", "take it"], ["esc", "go back"]]
    : s.chosen !== undefined ? [choose, ["enter", s.starter === true ? "fill the line" : "run"], ["tab", "complete"], ["esc", "close"]]
    : s.field.text === "" ? [
        ...(s.starter === true ? [choose] : []),
        ["/", "commands"],
        ["ctrl+p", "palette"],
        ...(s.copyPath === undefined ? [] : [["c", "copy path"] as const]),
        ...(s.first ? [] : [[up, "last command"] as const]),
        ["ctrl+d", "leave"],
      ]
    : [...(s.instead === undefined ? [["enter", "run"] as const] : [["enter", `take ${s.instead.split(" ")[0]}`] as const]), ["esc", "clear"]];
  let line = "";
  for (const [key, does] of keys) {
    const next = `${line === "" ? "" : "   "}${paint("brand", key, t.depth)} ${quiet(t, does)}`;
    if (widthOf(line) + widthOf(next) > width) break;
    line += next;
  }
  const hidden = plan.list === 0 && s.starter !== true ? 0 : s.rows.length - plan.list;
  const count = s.starter === true
    ? (s.chosen === undefined ? "" : `${s.chosen + 1} of ${s.rows.length}`)
    : hidden <= 0 ? "" : s.chosen !== undefined ? `${s.chosen + 1} of ${s.rows.length}` : `${hidden} more${down.length > 1 ? "" : ` ${down}`}`;
  return count === "" || widthOf(line) + count.length + 3 > width ? line : fit(line, width - count.length) + quiet(t, count);
}

/** The status line at the bottom: what the settings choose, dropping items from the right when there is no room. */
export function footerLine(s: Pick<HomeState, "folder" | "version" | "facts" | "footerItems" | "elapsedMs">, t: Terminal, width: number): string {
  const { ready, known, open, over } = s.facts;
  const names = ready?.map((id) => known?.find((l) => l.id === id)?.name ?? id);
  const textOf = (item: string): string | undefined => {
    switch (item) {
      case "cwd": return s.folder;
      case "version": return `REWA ${s.version}`;
      case "rewrite": return open === undefined ? "no rewrite" : `rewrite: ${open}`;
      case "ready": return names === undefined ? (over ? "ready: none" : `ready: ${t.signs.more}`) : names.length === 0 ? "ready: none" : `ready: ${names.join(", ")}`;
      case "elapsed": return `elapsed ${duration(s.elapsedMs ?? 0)}`;
      default: return undefined;
    }
  };
  const sep = ` ${paint("frame", t.signs.dot, t.depth)} `;
  const render = (some: readonly string[]): string => some.map((part) => paint("dim", clean(part), t.depth)).join(sep);
  let parts = footerItemsOf(s).map(textOf).filter((part): part is string => part !== undefined);
  // Under 80 columns items drop from the right.
  if (t.columns < 80) while (parts.length > 1 && widthOf(render(parts)) > width) parts = parts.slice(0, -1);
  return clip(render(parts), width, t.signs.more);
}

/** Rows as the list shows them: a heading before each group. `chosen` moves with the row it names. */
function displayRows(s: HomeState): { rows: Row[]; chosen?: number } {
  const rows: Row[] = [];
  let chosen: number | undefined;
  let last: string | undefined;
  s.rows.forEach((row, i) => {
    if (row.group !== undefined && row.group !== last) {
      rows.push({ name: row.group, heading: true, group: row.group });
      last = row.group;
    }
    if (i === s.chosen) chosen = rows.length;
    rows.push(row);
  });
  return { rows, ...(chosen === undefined ? {} : { chosen }) };
}

/** The home screen for one terminal. */
export function homeFrame(s: HomeState, t: Terminal): Frame {
  const plan = planOf(t, s);
  const width = plan.width - plan.margin;
  const top = s.first ? topOf(s, t) : Array.from({ length: rowsAbove(t, false) }, () => "");
  const pointer = paint("bold", paint("accent", t.signs.pointer, t.depth), t.depth);
  const inner = Math.max(1, plan.framed ? width - 4 : width);
  const part = shownPart(s.field, Math.max(1, inner - 3));
  const hint = s.hints.find((h) => widthOf(h) <= inner - 2) ?? "";
  const typed = `${pointer} ${s.field.text === "" ? quiet(t, hint) : part.text}`;
  const input = plan.framed
    ? box(t, [typed], width, {
        ...(s.question === undefined ? { style: "brand" as const } : { title: paint("bold", paint("accent", s.question, t.depth), t.depth), style: "accent" as const }),
        ...(s.asker === undefined ? {} : { notes: [quiet(t, s.asker)] }),
        ...(s.light === undefined ? {} : { light: s.light }),
        ...(s.breath === undefined ? {} : { breath: s.breath }),
      })
    : [clip(s.question !== undefined && s.field.text === "" ? `${pointer} ${s.question}` : typed, width, "")];
  // What stands below the frame starts where the text in it starts.
  const pad = plan.framed ? "  " : "";
  const room = width - pad.length;
  const shown = displayRows(s);
  const names = Math.max(0, ...shown.rows.filter((r) => r.heading !== true).map((r) => widthOf(r.name)));
  const rows = s.rows.length === 0 && s.empty !== undefined ? [`  ${quiet(t, clip(s.empty, room - 2, t.signs.more))}`]
    : list(t, shown.rows, { ...(shown.chosen === undefined ? {} : { chosen: shown.chosen }), height: plan.list, width: room, names, ...(t.columns < 60 ? { compact: true } : {}) });
  const below = Array.from({ length: plan.list + (plan.gap ? 1 : 0) }, (_, i) => rows[i] ?? "");
  // A note is a message, not a footer: it shows also when the footer is off.
  const keys = hasKeys(t) && (s.footer !== false || s.note !== undefined) ? [keyLine(s, t, plan, room - pad.length)] : [];
  const foot = plan.footer ? [footerLine(s, t, width)] : [];
  // The starter commands of the start screen stand above the input box, as many as fit.
  const starterRoom = s.starter === true ? Math.max(0, t.rows - 1 - top.length - input.length - below.length - keys.length - foot.length) : 0;
  const starters = s.starter === true
    ? list(t, shown.rows, { ...(shown.chosen === undefined ? {} : { chosen: shown.chosen }), height: Math.min(shown.rows.length, starterRoom), width: room, names, ...(t.columns < 60 ? { compact: true } : {}) })
    : [];
  const padded = (l: string): string => (l === "" ? l : pad + l);
  const row = top.length + starters.length + (plan.framed ? 1 : 0);
  return {
    lines: [...top, ...placed([...starters.map(padded), ...input, ...[...below, ...keys].map(padded), ...foot], plan)],
    cursor: { row, column: Math.min(plan.width, plan.margin + (plan.framed ? 4 : 2) + part.column) },
  };
}

/** Rows of a name and what it does. No text is cut: it goes on below itself, or below its name on a narrow screen. */
function explained(rows: readonly (readonly [name: string, does: string])[], width: number, t: Terminal): string[] {
  const names = Math.max(8, ...rows.map(([name]) => widthOf(name)));
  const room = width - names - 2;
  const label = (name: string): string => paint("brand", name, t.depth);
  if (room < 24) return rows.flatMap(([name, does]) => [...wrap(name, width).map(label), ...wrap(does, width - 2).map((l) => `  ${l}`)]);
  return rows.flatMap(([name, does]) => wrap(does, room).map((l, i) => `${fit(i === 0 ? label(name) : "", names)}  ${l}`));
}

/** What `/help` leaves on the screen. */
export function helpLines(commands: readonly HomeCommand[], t: Terminal): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  const { up, down } = t.signs.keys;
  const own = OWN.filter((o) => !commands.some((c) => c.name === o.name));
  const title = (text: string): string => paint("bold", paint("brand", text, t.depth), t.depth);
  return [
    title("Commands"),
    ...explained([...commands, ...own].map((c) => [`/${c.name}`, c.help] as const), width, t),
    "",
    title("Keys"),
    ...explained([
      ["Tab", "complete the command"],
      [`${up} ${down}`, "choose in the list, or go back to an earlier command"],
      ["Esc", "close the list, or go back one question"],
      ["Ctrl+P, Ctrl+K", "open the command palette"],
      ["Ctrl+C", "clear the line; while a command runs: stop the command"],
      ["Ctrl+L", "clean the screen"],
      ["Ctrl+D", "leave"],
    ], width, t),
    "",
    title("More"),
    ...explained([
      ["/help <name>", "the flags of one command, as in /help gate"],
      ["/help config", "the settings and the environment variables that change behaviour"],
      ["rewa <command>", "everything else is a rewa command; rewa --help lists them all"],
    ], width, t),
    "",
    title("Examples"),
    ...explained([
      ["rewrite this in Rust", "plain words work too"],
      ["/gate --port-dir go-port", "a command with one of its flags"],
      ["/gate --help", "everything a command can do"],
    ], width, t),
  ];
}

/** What `/config` leaves on the screen: every key with its value, source and default. */
export function configLines(loaded: LoadedSettings, t: Terminal): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  const title = (text: string): string => paint("bold", paint("brand", text, t.depth), t.depth);
  const rows = SETTING_KEYS.map((key) => {
    const e = loaded.entries[key];
    return [key, shownValue(e.value), e.source, shownValue(e.default)];
  });
  const body = table([["key", "value", "source", "default"], ...rows], width, t.signs.more).map((l, i) => (i === 0 ? paint("dim", l, t.depth) : l));
  const out = [title("Settings"), ...body];
  if (loaded.problems.length > 0) {
    out.push("", title("Problems"));
    for (const p of loaded.problems) out.push(...wrap(`${p.file}: ${p.reason}`, width).map((l) => paint("warn", l, t.depth)));
  }
  out.push("", paint("dim", clip("Change one: /config set <key> <value>   /help config", width, t.signs.more), t.depth));
  return out;
}

/** What `/help config` leaves on the screen: the settings and the environment variables that change behaviour. */
export function configHelpLines(t: Terminal): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  const title = (text: string): string => paint("bold", paint("brand", text, t.depth), t.depth);
  const para = (text: string): string[] => wrap(text, width).map((l) => paint("dim", l, t.depth));
  return [
    title("/config"),
    ...para("Settings for REWA live in three files. The nearest one wins:"),
    ...para("~/.rewa/settings.json, .rewa/settings.json, .rewa/settings.local.json"),
    "",
    ...explained([
      ["/config", "list the settings in force"],
      ["/config set", "change one: /config set <key> <value> [--scope user|project|local]"],
      ["/config unset", "remove one: /config unset <key> [--scope user|project|local]"],
    ], width, t),
    "",
    title("Keys"),
    ...explained([
      ["theme", "auto, dark, light, ansi or plain"],
      ["color", "auto, always or never"],
      ["motion", "auto or reduced"],
      ["ascii", "true or false: plain signs"],
      ["footer", "true or false: the key line and status footer"],
      ["footer.items", "the status footer: cwd, version, rewrite, ready, elapsed"],
      ["editor", "the command Ctrl+G runs; default $VISUAL, then $EDITOR"],
    ], width, t),
    "",
    title("Environment"),
    ...explained([
      ["NO_COLOR=1", "no colour"],
      ["FORCE_COLOR=1|2|3", "colour in a pipe: 16, 256 or all colours"],
      ["TERM=dumb", "plain text, no screen"],
      ["CI=true", "plain text, no screen"],
      ["REWA_NO_ANIMATION=1", "no movement"],
      ["REWA_REDUCED_MOTION=1", "no movement"],
      ["REWA_NO_OSC=1", "no title, tab progress, links or clipboard"],
      ["REWA_NO_SYNC=1", "no synchronized output"],
      ["VISUAL, EDITOR", "the default editor for Ctrl+G"],
      ["COLUMNS, LINES", "the size when the terminal does not say"],
    ], width, t),
  ];
}

/** What `/theme` with no name leaves on the screen: every theme, the current one marked. */
export function themeLines(current: string, t: Terminal): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  const title = paint("bold", paint("brand", `Themes (current: ${current})`, t.depth), t.depth);
  const help: Readonly<Record<string, string>> = {
    auto: "follow the terminal",
    dark: "colours for a dark background",
    light: "colours for a light background",
    ansi: "named colours only",
    plain: "no colour",
  };
  return [
    title,
    ...explained(THEMES.map((name) => [`${name === current ? "*" : " "} ${name}`, help[name]!] as const), width, t),
    "",
    paint("dim", clip("Use /theme <name> to change it in this project.", width, t.signs.more), t.depth),
  ];
}

/** What `/version` leaves on the screen. */
export function versionLines(version: string, t: Terminal): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  return [
    clip(`${paint("bold", paint("brand", "REWA", t.depth), t.depth)} ${version}`, width, t.signs.more),
    paint("dim", clip("Update: npm install -g rewa-agents@latest", width, t.signs.more), t.depth),
  ];
}

/** One or more lines of a message for the home screen, in the style and inside the width. */
export function messageLines(text: string, style: Style, t: Terminal): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  if (widthOf(text) <= width) return [paint(style, text, t.depth)];
  return wrap(text, width).map((l) => paint(style, clip(l, width, t.signs.more), t.depth));
}
