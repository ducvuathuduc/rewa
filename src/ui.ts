// Terminal styling for the CLI: colour on a terminal, plain text in a pipe, in
// CI, with NO_COLOR or on a dumb terminal. Good, bad and warn use the colours of
// the user's own theme, so they are readable on any background. The accents are
// REWA's: middle tones, readable on black and on white.

import { release } from "node:os";

/** Bits of colour: none, 16 colours, 256 colours, all colours. */
export type Depth = 0 | 4 | 8 | 24;

/** The codes that start a style with 16 colours, 256 colours and all colours, and the one that ends it. */
const STYLES = {
  good: ["32", "32", "32", "39"],
  bad: ["31", "31", "31", "39"],
  warn: ["33", "33", "33", "39"],
  dim: ["2", "2", "2", "22"],
  bold: ["1", "1", "1", "22"],
  brand: ["95", "38;5;99", "38;2;149;116;255", "39"],
  accent: ["95", "38;5;169", "38;2;224;91;184", "39"],
  frame: ["90", "38;5;244", "38;2;123;119;144", "39"],
  mark: ["7", "7", "7", "27"],
} as const;
export type Style = keyof typeof STYLES;

export const inCi = (env: NodeJS.ProcessEnv): boolean => !/^(|0|false)$/i.test(env.CI ?? "");

/** The colours of the terminal that `env` describes. */
function terminalDepth(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, version: string): Depth {
  if (platform === "win32") {
    const [major = 0, , build = 0] = version.split(".").map(Number);
    return major < 10 || build < 10_586 ? 4 : build < 14_931 ? 8 : 24;
  }
  const term = (env.TERM ?? "").toLowerCase();
  // GNU screen cannot read 24-bit codes, whatever the terminal around it says.
  if (env.STY && !env.TMUX) return term.includes("256") ? 8 : 4;
  if (/^(truecolor|24bit)$/i.test(env.COLORTERM ?? "") || /truecolor|-direct$|kitty|ghostty|alacritty|wezterm|^foot/.test(term)) return 24;
  if (env.TERM_PROGRAM === "iTerm.app") return Number.parseInt(env.TERM_PROGRAM_VERSION ?? "", 10) >= 3 ? 24 : 8;
  if (env.TERM_PROGRAM === "Apple_Terminal" || term.includes("256")) return 8;
  return env.COLORTERM || /ansi|color|linux|cygwin|^(con\d|rxvt|screen|tmux|xterm|vt\d|konsole|eterm|st\b)/.test(term) ? 4 : 0;
}

/** How many colours `stream` shows. FORCE_COLOR decides also for a pipe: 0 none, 1, 2 and 3 for 16, 256 and all. */
export function colourDepth(
  env: NodeJS.ProcessEnv = process.env,
  stream: { isTTY?: boolean } = process.stdout,
  platform: NodeJS.Platform = process.platform,
  version: string = release(),
): Depth {
  if (env.NO_COLOR) return 0;
  const forced = env.FORCE_COLOR;
  if (forced !== undefined) return forced === "0" || forced === "false" ? 0 : forced === "3" ? 24 : forced === "2" ? 8 : 4;
  if (stream.isTTY !== true || env.TERM === "dumb" || inCi(env)) return 0;
  return terminalDepth(env, platform, version);
}

export function colourOn(env: NodeJS.ProcessEnv = process.env, stream: { isTTY?: boolean } = process.stdout): boolean {
  return colourDepth(env, stream) > 0;
}

export function paint(style: Style, text: string, on: Depth | boolean = colourDepth()): string {
  if (on === false || on === 0 || text === "") return text;
  const codes = STYLES[style];
  return `\u001b[${codes[on === 24 ? 2 : on === 8 ? 1 : 0]}m${text}\u001b[${codes[3]}m`;
}
