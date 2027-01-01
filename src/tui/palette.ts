// The colours of REWA and the codes a terminal needs for them. The brand
// gradient runs from pink through purple to the quiet grey of the strokes, as
// on the website. Only terminals with 256 colours or all colours get a colour
// of their own; the others keep the named styles of ../ui.ts.

import type { Depth } from "../ui.js";

export type Colour = readonly [red: number, green: number, blue: number];

export const PINK: Colour = [0xff, 0x62, 0xd0];
export const PURPLE: Colour = [0xa2, 0x7d, 0xff];
/** The purple of the brand style in ../ui.ts. */
export const BRAND: Colour = [0x95, 0x74, 0xff];
/** The pink of the accent style in ../ui.ts. */
export const ACCENT: Colour = [0xe0, 0x5b, 0xb8];
/** Where the strokes end: a grey that is quiet on black and on white. */
export const GREY: Colour = [0x7b, 0x77, 0x90];
export const WHITE: Colour = [0xff, 0xff, 0xff];
/** The shadow under a pixel of the logo. */
export const DEEP: Colour = [0x6d, 0x4c, 0xd6];

export const mix = (a: Colour, b: Colour, share: number): Colour => {
  const s = Math.min(1, Math.max(0, share));
  return [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * s)) as unknown as Colour;
};

/** The nearest of the 216 colours of the cube, and its number. */
function nearest([r, g, b]: Colour): number {
  const step = (v: number): number => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  return 16 + 36 * step(r) + 6 * step(g) + step(b);
}

/** The foreground code of a colour, for a terminal with 256 colours or all of them. */
export const colourCode = (c: Colour, depth: Depth): string => (depth === 24 ? `38;2;${c.join(";")}` : `38;5;${nearest(c)}`);
