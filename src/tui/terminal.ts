// What the terminal at the other end can do, read from its variables and never
// assumed: whether a person looks at it, its colours, its signs and its size.

import type { PartialSettings } from "../settings.js";
import { type Depth, colourDepth, inCi } from "../ui.js";
import { noAnimation } from "./motion.js";
import { type Palette, paletteOf } from "./palette.js";

/** The part of a terminal's output stream that is needed here. */
export interface Output {
  write(text: string): unknown;
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  on?(event: string, f: (...args: unknown[]) => void): unknown;
  off?(event: string, f: (...args: unknown[]) => void): unknown;
  /** Node's own function that asks the terminal for its size. */
  _refreshSize?(): void;
}

export interface Signs {
  /** Corners and lines of a frame. */
  corners: readonly [topLeft: string, topRight: string, bottomLeft: string, bottomRight: string];
  across: string;
  down: string;
  /** Diagonal stroke beside the logo. */
  stroke: string;
  /** Before the input line and the chosen row. */
  pointer: string;
  good: string;
  bad: string;
  warn: string;
  dot: string;
  more: string;
  /** Parts of one cell of a bar, the last one is the full cell. */
  bar: readonly string[];
  /** Cell of a bar that is still empty. */
  rest: string;
  /** The four blocks of the working mark; one lights after the other. */
  mark: readonly string[];
  keys: { up: string; down: string };
}

const MODERN: Signs = {
  corners: ["╭", "╮", "╰", "╯"], across: "─", down: "│", stroke: "╱", pointer: "❯", good: "✓", bad: "✗", warn: "!", dot: "·", more: "…",
  bar: ["▏", "▎", "▍", "▌", "▋", "▊", "▉", "█"], rest: "·", mark: [..."▘▝▗▖"], keys: { up: "↑", down: "↓" },
};
/** Signs that the fonts of the old Windows console and of a Linux console have. */
const PLAIN: Signs = {
  ...MODERN, corners: ["┌", "┐", "└", "┘"], stroke: "/", pointer: "›", good: "√", bad: "×", bar: ["▌", "█"],
};
const ASCII: Signs = {
  corners: ["+", "+", "+", "+"], across: "-", down: "|", stroke: "/", pointer: ">", good: "+", bad: "x", warn: "!", dot: "-", more: "..",
  bar: ["#"], rest: ".", mark: [..."#.#."], keys: { up: "up", down: "down" },
};

/** "vi-VN". Asking Intl for it costs 10 ms, this nothing. */
const systemLanguage = (): string => (globalThis as { navigator?: { language?: string } }).navigator?.language ?? "";

/** The logo and other pictures need half blocks. */
export const hasBlocks = (signs: Signs): boolean => signs !== ASCII;

function signsOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, language: () => string): Signs {
  const term = env.TERM ?? "";
  if (platform === "win32") {
    if (env.WT_SESSION || env.TERM_PROGRAM || env.TERMINAL_EMULATOR || /alacritty|kitty|ghostty/.test(term)) return MODERN;
    // The old console draws lines twice as wide with its Chinese, Japanese and Korean fonts.
    return /^(zh|ja|ko)\b/.test(language()) ? ASCII : PLAIN;
  }
  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || "";
  if (locale !== "" && !/utf-?8/i.test(locale)) return ASCII;
  return term === "linux" ? PLAIN : MODERN;
}

/** Effects that a terminal can show, each checked from what the terminal says about itself. */
export interface Capabilities {
  /** Synchronized output (DEC 2026): a whole frame arrives at once. */
  sync: boolean;
  /** Window title (OSC 0). */
  title: boolean;
  /** Progress in the tab or taskbar (OSC 9;4). */
  tabProgress: boolean;
  /** Clickable links (OSC 8). */
  links: boolean;
  /** The clipboard (OSC 52). */
  clipboard: boolean;
}

export interface Terminal {
  /** A person looks at it, so lines may change in place. Never in a pipe, a file, CI or a dumb terminal. */
  live: boolean;
  /** Something may move without a key press. */
  moves: boolean;
  depth: Depth;
  signs: Signs;
  /** The colours of the logo, the bars and the beams for the chosen theme. */
  palette: Palette;
  /** It breaks its lines anew when it gets narrower. */
  reflows: boolean;
  /** What this terminal can show besides text and colour. */
  caps: Capabilities;
  columns: number;
  rows: number;
}

/** A variable such as REWA_NO_ANIMATION: set, and not "0" or "false". */
const on = (value: string | undefined): boolean => value !== undefined && value !== "" && !/^(0|false)$/i.test(value);

const NONE_CAPS: Capabilities = { sync: false, title: false, tabProgress: false, links: false, clipboard: false };

/** What the variables say this terminal can show. Nothing is assumed of an unknown terminal. */
function capabilitiesOf(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, live: boolean, depth: Depth): Capabilities {
  if (!live) return NONE_CAPS;
  const term = (env.TERM ?? "").toLowerCase();
  const program = (env.TERM_PROGRAM ?? "").toLowerCase();
  const version = env.TERM_PROGRAM_VERSION ?? "";
  const vte = Number.parseInt(env.VTE_VERSION ?? "", 10) || 0;
  const wt = on(env.WT_SESSION);
  const iterm = program === "iterm.app";
  const wezterm = program === "wezterm" || term.includes("wezterm");
  const kitty = term.includes("kitty") || program === "kitty";
  const ghostty = term.includes("ghostty") || program === "ghostty";
  const foot = term.startsWith("foot") || term.includes("foot");
  const vscode = program === "vscode" || env.TERM_PROGRAM === "vscode";
  const alacritty = term.includes("alacritty") || program === "alacritty";
  const apple = program === "apple_terminal";
  const linux = term === "linux";
  const xterm = term.startsWith("xterm") || (env.XTERM_VERSION ?? "") !== "";
  const mux = (env.TMUX ?? "") !== "" || (env.STY ?? "") !== "";
  const modern = wt || iterm || wezterm || kitty || ghostty || foot || vscode;
  const sync = !on(env.REWA_NO_SYNC) && !mux && (modern || (vte >= 6800) || alacritty);
  // OSC sequences never go to a terminal without colour, a pipe or a file; REWA_NO_OSC turns all of them off.
  if (depth === 0 || on(env.REWA_NO_OSC)) return { ...NONE_CAPS, sync };
  const known = modern || apple || vte > 0 || xterm || mux;
  const title = known && !linux;
  const tabProgress = wt || wezterm || ghostty || kitty || (iterm && Number.parseFloat(version) >= 3.5) || vte >= 7600;
  const links = modern || vte >= 5000 || apple || xterm;
  const clipboard = modern || vte >= 4200 || xterm || mux;
  return { sync, title, tabProgress, links, clipboard };
}

/** Colours with the settings and the variables of the terminal: `never` like NO_COLOR, `always` in a pipe too, `ansi` at most 16 colours. */
function depthOf(env: NodeJS.ProcessEnv, output: { isTTY?: boolean }, platform: NodeJS.Platform, version: string | undefined, settings: PartialSettings): Depth {
  const theme = settings.theme ?? "auto";
  const mode = settings.color ?? "auto";
  // A plain theme and ASCII signs carry no colour, whatever the terminal can show.
  if (mode === "never" || theme === "plain" || settings.ascii === true) return 0;
  let depth = colourDepth(env, output, platform, version);
  if (mode === "always" && depth === 0) depth = colourDepth({ ...env, FORCE_COLOR: env.FORCE_COLOR ?? "3" }, output, platform, version);
  return theme === "ansi" && depth > 4 ? 4 : depth;
}

const side = (reported: number | undefined, variable: string | undefined, usual: number): number =>
  reported !== undefined && reported > 0 ? reported : Number(variable) > 0 ? Math.floor(Number(variable)) : usual;

/** The size may change at any moment, all other parts of a terminal stay. */
export function sizeOf(output: Pick<Output, "columns" | "rows" | "_refreshSize">, env: NodeJS.ProcessEnv): { columns: number; rows: number } {
  // On Windows Node hears of a new size only while it reads keys, so not while a command runs.
  output._refreshSize?.();
  return { columns: side(output.columns, env.COLUMNS, 80), rows: side(output.rows, env.LINES, 24) };
}

export function terminalOf(
  output: Pick<Output, "isTTY" | "columns" | "rows" | "_refreshSize">,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
  version?: string,
  language: () => string = systemLanguage,
  settings: PartialSettings = {},
): Terminal {
  const live = output.isTTY === true && env.TERM !== "dumb" && !inCi(env);
  const theme = settings.theme ?? "auto";
  const depth = depthOf(env, output, platform, version, settings);
  return {
    live,
    // A terminal that nobody looks at has no movement; nor has a person who asks for less of it.
    moves: live && !on(env.REWA_NO_ANIMATION) && !on(env.REWA_REDUCED_MOTION) && settings.motion !== "reduced" && !noAnimation(),
    depth,
    // ASCII signs and the plain theme draw no boxes and no colour.
    signs: settings.ascii === true || theme === "plain" ? ASCII : signsOf(env, platform, language),
    palette: paletteOf(theme === "light" ? "light" : "dark"),
    // xterm, GNU screen and the Linux console cut their lines instead.
    reflows: !(env.XTERM_VERSION || (env.STY && !env.TMUX) || env.TERM === "linux"),
    caps: capabilitiesOf(env, platform, live, depth),
    ...sizeOf(output, env),
  };
}
