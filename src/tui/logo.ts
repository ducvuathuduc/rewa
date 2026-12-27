// The word REWA in the pixel letters of the website, with diagonal strokes that
// thin out beside it. A light can run over both; the lines never change their
// width, so nothing around the logo moves.

import { type Depth, paint } from "../ui.js";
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

type Colour = readonly [red: number, green: number, blue: number];
const PINK: Colour = [0xff, 0x62, 0xd0];
const PURPLE: Colour = [0xa2, 0x7d, 0xff];
/** Where the strokes end: a grey that is quiet on black and on white. */
const GREY: Colour = [0x7b, 0x77, 0x90];
const WHITE: Colour = [0xff, 0xff, 0xff];

const mix = (a: Colour, b: Colour, share: number): Colour => {
  const s = Math.min(1, Math.max(0, share));
  return [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * s)) as unknown as Colour;
};

/** The nearest of the 216 colours of the cube, and its number. */
function nearest([r, g, b]: Colour): number {
  const step = (v: number): number => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  return 16 + 36 * step(r) + 6 * step(g) + step(b);
}

const code = (c: Colour, depth: Depth): string => (depth === 24 ? `38;2;${c.join(";")}` : `38;5;${nearest(c)}`);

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
    const next = s.sign === " " ? last : code(s.colour, depth);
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
  return Math.max(0, 1 - Math.abs(x + y - middle) / reach) ** 1.5;
}

/** The logo, `width` columns wide with its strokes. `light`: how far the light has come, from 0 to 1. */
export function logo(t: Look, size: LogoSize, width: number, light?: number): string[] {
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
      const share = (x / columns) * 0.93 + (y / rows) * 0.07;
      return { sign: sign(x, y), colour: mix(mix(PINK, PURPLE, share), WHITE, glow(x, y, width, light) * 0.85) };
    });
    const start = columns + 2 + rows - y;
    const strokes = Array.from({ length: Math.max(0, width - columns) }, (_, i): Spot => {
      const n = columns + i - start;
      const share = n / Math.max(1, width - start);
      return { sign: n >= 0 && isStroke(n, width - columns - 2 - rows) ? t.signs.stroke : " ", colour: mix(mix(PURPLE, GREY, share), WHITE, glow(columns + i, y, width, light) * 0.6) };
    });
    const line = coloured(word, t.depth, (text) => paint("brand", text, t.depth));
    const beside = coloured(strokes, t.depth, (text) => paint("frame", text, t.depth));
    return beside === "" ? line : line + " ".repeat(columns - spotsLength(word)) + beside;
  });
}

/** Columns that a row of the word fills before its strokes. */
const spotsLength = (spots: readonly Spot[]): number => spots.map((s) => s.sign).join("").trimEnd().length;
