// Text as a terminal shows it: how many columns it needs, where it can be cut,
// and what must never be sent to a terminal. Colour codes need no column.

/** The sign for "there is more". */
export const MORE = "…";

const COLOUR = /\u001b\[[\d;]*m/;
const COLOURS = new RegExp(COLOUR, "g");
/** OSC sequences: a title, tab progress, a link or the clipboard. They take no columns. */
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
/**
 * Signs of one code and one column that never join their neighbours: Latin
 * letters with their accents, dashes, arrows, lines, blocks and dots. Most text
 * is only that, and the tables for all other signs take 10 ms to load.
 */
const PLAIN = /^[ -~\u00a0-\u00ac\u00ae-\u02ff\u1e00-\u1eff\u2010-\u2027\u2190-\u2193\u221a\u2500-\u259f\u2713\u2717\u276f\u2800-\u28ff]*$/;

/** Signs that take two columns, besides the emoji: from the East Asian Width table of Unicode 16. */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f], [0x2329, 0x232a], [0x2e80, 0x303e], [0x3041, 0x4dff], [0x4e00, 0xa4cf], [0xa960, 0xa97f],
  [0xac00, 0xd7a3], [0xf900, 0xfaff], [0xfe10, 0xfe19], [0xfe30, 0xfe6f], [0xff01, 0xff60], [0xffe0, 0xffe6],
  [0x16fe0, 0x1b2ff], [0x1d300, 0x1d376], [0x1f200, 0x1f265], [0x20000, 0x3fffd],
];
/** Marks that sit on the sign before them, and signs that only steer other signs. */
const NO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\u1160-\u11ff]/u;
const EMOJI = /^\p{Emoji_Presentation}|^\p{Emoji}\ufe0f/u;

let segmenter: Intl.Segmenter | undefined;

/** The signs a person sees: a letter with its marks, a flag or a family of emoji is one. */
export function signs(text: string): string[] {
  if (PLAIN.test(text)) return [...text];
  segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

/** Columns of one code. */
function codeWidth(sign: string): number {
  const code = sign.codePointAt(0) ?? 0;
  if (code < 0x20 || (code > 0x7e && code < 0xa0)) return 0;
  if (code < 0x300) return 1;
  if (NO_WIDTH.test(sign)) return 0;
  return WIDE.some(([from, to]) => code >= from && code <= to) ? 2 : 1;
}

/** Columns of one sign. The parts of a Thai or Hindi letter stand next to each other; no sign takes more than two. */
export function signWidth(sign: string): number {
  if (EMOJI.test(sign)) return 2;
  let width = 0;
  for (const part of sign) width += codeWidth(part);
  return Math.min(2, width);
}

/** Every terminal gives this sign the same columns. About emoji and signs of several codes they disagree. */
export const isSure = (sign: string): boolean => sign.length === 1 && signWidth(sign) > 0 && !EMOJI.test(sign);

export const withoutColour = (text: string): string => text.replace(COLOURS, "").replace(OSC, "");

/** Columns a text needs. */
export function widthOf(text: string): number {
  const bare = text.includes("\u001b") ? withoutColour(text) : text;
  return PLAIN.test(bare) ? bare.length : signs(bare).reduce((n, s) => n + signWidth(s), 0);
}

/** `text` in at most `width` columns, with `more` where it was cut. Colours that were open are closed as before. */
export function clip(text: string, width: number, more = MORE): string {
  if (widthOf(text) <= width) return text;
  const end = widthOf(more) <= width ? more : "";
  const room = width - widthOf(end);
  let used = 0;
  let cut = false;
  let out = "";
  for (const part of text.split(/(\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[\d;]*m)/)) {
    if (COLOUR.test(part) || part.startsWith("\u001b]")) {
      out += part;
      continue;
    }
    for (const s of cut ? [] : signs(part)) {
      if (used + signWidth(s) > room) {
        cut = true;
        out += end;
        break;
      }
      out += s;
      used += signWidth(s);
    }
  }
  return out;
}

/** The end of `text` without colours, for a path: its last folder says the most. */
export function clipStart(text: string, width: number, more = MORE): string {
  if (widthOf(text) <= width) return text;
  let room = width - widthOf(more);
  let from = text.length;
  for (const s of signs(text).reverse()) {
    room -= signWidth(s);
    if (room < 0) break;
    from -= s.length;
  }
  return clip(more, width, "") + text.slice(from);
}

/** `text` in exactly `width` columns. */
export function fit(text: string, width: number, more = MORE): string {
  const short = clip(text, width, more);
  return short + " ".repeat(Math.max(0, width - widthOf(short)));
}

/** Text without colours, broken at spaces; a word longer than a line is broken inside. */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter((w) => w !== "")) {
    if (line !== "" && widthOf(line) + 1 + widthOf(word) > width) {
      lines.push(line);
      line = "";
    }
    line += (line === "" ? "" : " ") + word;
    while (widthOf(line) > width) {
      const head = clip(line, width, "");
      if (head === "") break;
      lines.push(head);
      line = line.slice(head.length);
    }
  }
  return line === "" && lines.length > 0 ? lines : [...lines, line];
}

/** Codes of a terminal, control signs, signs that turn the reading direction and signs that nobody sees. */
const UNSAFE = /\u001b[\]PX^_][^\u0007\u001b]*(?:\u0007|\u001b\\|$)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[ -/]*[0-~]?|[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;

/** One line of text from outside (a file name, pasted text, an error) that cannot steer the terminal. */
export const clean = (text: string): string => text.replace(/\r\n?|[\n\t\u2028\u2029]/g, " ").replace(UNSAFE, "");
