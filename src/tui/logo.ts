// The word REWA in the pixel letters of the website, with diagonal strokes that
// thin out beside it. A light can run over both; the lines never change their
// width, so nothing around the logo moves.

import { type Depth, paint } from "../ui.js";
import { type Colour, type Palette, colourCode, mix } from "./palette.js";
import type { Look } from "./parts.js";
import { hasBlocks } from "./terminal.js";

/** One line per row of pixels, "#" is a filled one. */
const WORD = [
  "####. ##### #.....# .###.",
  "#...# #.... #.....# #...#",
  "#...# #.... #.....# #...#",
  "####. ####. #..#..# #####",
  "#.#.. #.... #.#.#.# #...#",
  "#..#. #.... ##...## #...#",
  "#...# ##### #.....# #...#",
];

export type LogoSize = "large" | "small";
export const LOGO: Record<LogoSize, { columns: number; rows: number }> = { large: { columns: 50, rows: 7 }, small: { columns: 25, rows: 4 } };

interface Spot {
  sign: string;
  colour: Colour;
}

/** One line of coloured signs; neighbours of one colour share its code. */
function coloured(spots: readonly Spot[], depth: Depth, simple: (text: string) => string): string {
  const text = spots.map((s) => s.sign).join("").trimEnd();
  if (depth < 8) return depth === 0 ? text : simple(text);
  let out = "";
  let last = "";
  for (const s of spots.slice(0, text.length)) {
    const next = s.sign === " " ? last : colourCode(s.colour, depth);
    if (next !== last) out += `\u001b[${next}m`;
    last = next;
    out += s.sign;
  }
  return last === "" ? out : `${out}\u001b[39m`;
}

/**
 * Whether stroke number `n` from the word is there: close together first, then in
 * shorter runs with wider gaps. A run that does not fit in `room` is left out in
 * every row, so the end is as slanted as the strokes.
 */
function isStroke(n: number, room: number): boolean {
  let at = 0;
  for (let gap = 1; at <= n; gap++) {
    const run = Math.max(1, Math.round(13 / gap ** 0.8));
    if (n < at + run) return at + run <= room;
    at += run + gap;
  }
  return false;
}

/** How bright the light is at a place: 1 in its middle, 0 outside. `light` runs from 0 to 1. */
function glow(x: number, y: number, width: number, light: number | undefined): number {
  if (light === undefined) return 0;
  const reach = 9;
  const middle = light * (width + 4 * reach) - 2 * reach;
  const at = x + y;
  const core = Math.max(0, 1 - Math.abs(at - middle) / reach) ** 2;
  // A soft tail behind the light makes it read as movement.
  const tail = at < middle ? Math.max(0, 1 - (middle - at) / (reach * 2.4)) ** 2 : 0;
  return Math.min(1, core + tail * 0.22);
}

/** The logo, `width` columns wide with its strokes. `light`: how far the light has come, from 0 to 1. */
export function logo(t: Look, size: LogoSize, width: number, light?: number): string[] {
  const p: Palette = t.palette;
  const { columns, rows } = LOGO[size];
  const full = size === "large";
  const [block, upper, lower] = hasBlocks(t.signs) ? ["█", "▀", "▄"] : ["#", "\"", "_"];
  const at = (x: number, y: number): boolean => WORD[y]?.[x] === "#";
  const sign = (x: number, y: number): string => {
    if (full) return at(x >> 1, y) ? block! : " ";
    const [top, bottom] = [at(x, y * 2), at(x, y * 2 + 1)];
    return top && bottom ? block! : top ? upper! : bottom ? lower! : " ";
  };
  return Array.from({ length: rows }, (_, y) => {
    const word = Array.from({ length: Math.min(columns, width) }, (_, x): Spot => {
      const share = (x / columns) * 0.72 + (y / rows) * 0.28;
      let colour = mix(p.pink, p.purple, share);
      // The light from above: the top edge of a letter is lighter, the bottom
      // edge falls into a deeper violet. The small logo covers two rows at once.
      const [px, top, bottom] = full ? [x >> 1, y - 1, y + 1] : [x, y * 2 - 1, y * 2 + 2];
      if (sign(x, y) !== " ") {
        if (!at(px, top)) colour = mix(colour, p.white, 0.34);
        else if (!at(px, bottom)) colour = mix(colour, p.deep, 0.38);
      }
      return { sign: sign(x, y), colour: mix(colour, p.white, glow(x, y, width, light) * 0.9) };
    });
    const start = columns + 2 + rows - y;
    const strokes = Array.from({ length: Math.max(0, width - columns) }, (_, i): Spot => {
      const n = columns + i - start;
      const share = n / Math.max(1, width - start);
      const colour = mix(mix(p.pink, p.accent, 0.25), p.grey, share);
      return { sign: n >= 0 && isStroke(n, width - columns - 2 - rows) ? t.signs.stroke : " ", colour: mix(colour, p.white, glow(columns + i, y, width, light) * 0.7) };
    });
    const line = coloured(word, t.depth, (text) => paint("brand", text, t.depth));
    const beside = coloured(strokes, t.depth, (text) => paint("frame", text, t.depth));
    return beside === "" ? line : line + " ".repeat(columns - spotsLength(word)) + beside;
  });
}

/** Columns that a row of the word fills before its strokes. */
const spotsLength = (spots: readonly Spot[]): number => spots.map((s) => s.sign).join("").trimEnd().length;
