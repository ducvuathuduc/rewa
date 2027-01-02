// Parts of a screen: each one takes what it shows and gives back lines. None of
// them writes anywhere, so other code can put them where it wants.

import { type Depth, type Style, paint } from "../ui.js";
import { type Colour, type Palette, colourCode, mix } from "./palette.js";
import { type Terminal, hasBlocks } from "./terminal.js";
import { clip, fit, signs, widthOf } from "./text.js";

/** What a part needs to know of a terminal. */
export type Look = Pick<Terminal, "depth" | "signs" | "palette">;

/** The fixed colour of a style, for the ones that can carry a moving beam. */
const fixed = (style: Style | undefined, p: Palette): Colour | undefined =>
  style === undefined || style === "frame" ? p.grey : style === "brand" ? p.brand : style === "accent" ? p.accent : undefined;

/** `text` along a line, with a soft beam of light at `light` (0 to 1) across `width` columns. */
function beamed(text: string, start: number, width: number, light: number, depth: Depth, base: Colour, white: Colour): string {
  const reach = Math.max(5, Math.min(12, width * 0.12));
  const middle = light * width;
  let out = "";
  let last = "";
  let at = start;
  for (const sign of signs(text)) {
    const k = Math.max(0, 1 - Math.abs(at + 0.5 - middle) / reach) ** 2;
    const next = colourCode(mix(base, white, k * 0.9), depth);
    if (next !== last) out += `\u001b[${next}m`;
    last = next;
    out += sign;
    at += widthOf(sign);
  }
  return last === "" ? out : `${out}\u001b[39m`;
}

/** The colours of the result styles, for a border that flashes. */
const RESULT_COLOUR: Readonly<Record<string, Colour>> = {
  good: [0x3f, 0xc9, 0x6a],
  bad: [0xe5, 0x5a, 0x5a],
  warn: [0xe0, 0xb0, 0x40],
};

/** A frame around lines, with a title in its upper edge and at the end of it the first of `notes` that has room. `light` moves a beam across the upper edge; `breath` blends the border between its style and the other brand colour; `flash` lifts the border towards white once. */
export function box(t: Look, lines: readonly string[], width: number, o: { title?: string; notes?: readonly string[]; style?: Style; light?: number; breath?: number; flash?: number } = {}): string[] {
  if (width < 8) return lines.map((l) => clip(l, width, t.signs.more));
  const { corners, across, down, more } = t.signs;
  const base = fixed(o.style, t.palette);
  const other = o.style === "accent" ? t.palette.brand : t.palette.accent;
  const breathe = o.breath !== undefined && t.depth >= 8 && base !== undefined ? colourCode(mix(base, other, o.breath), t.depth) : undefined;
  const flashBase = base ?? (o.style === undefined ? undefined : RESULT_COLOUR[o.style]);
  const flash = o.flash !== undefined && o.flash > 0 && t.depth >= 8 && flashBase !== undefined
    ? colourCode(mix(flashBase, t.palette.white, Math.min(1, o.flash)), t.depth)
    : undefined;
  const edgeCode = flash ?? breathe;
  const edge = (text: string): string =>
    edgeCode !== undefined ? `\u001b[${edgeCode}m${text}\u001b[39m` : paint(o.style ?? "frame", text, t.depth);
  const inner = width - 4;
  const title = o.title === undefined ? "" : clip(o.title, inner - 2, more);
  const note = o.notes?.find((n) => widthOf(title) + widthOf(n) + 4 <= inner) ?? "";
  const left = title === "" ? "" : `${edge(across)} ${title} `;
  const right = note === "" ? "" : ` ${note} ${edge(across)}`;
  const fill = across.repeat(width - 2 - widthOf(left) - widthOf(right));
  const beam = o.light !== undefined && t.depth >= 8 && base !== undefined ? beamed(fill, 1 + widthOf(left), width, o.light, t.depth, base, t.palette.white) : edge(fill);
  const top = edge(corners[0]) + left + beam + right + edge(corners[1]);
  return [top, ...lines.map((l) => `${edge(down)} ${fit(l, inner, more)} ${edge(down)}`), edge(corners[2] + across.repeat(width - 2) + corners[3])];
}

/** Two blocks side by side; the right one starts at column `at`. */
export function beside(left: readonly string[], right: readonly string[], at: number): string[] {
  return Array.from({ length: Math.max(left.length, right.length) }, (_, i) => {
    const r = right[i] ?? "";
    return r === "" ? (left[i] ?? "") : fit(left[i] ?? "", at) + r;
  });
}

/** Rows with columns under each other. A row that is too wide loses the end of its last column. */
export function table(rows: readonly (readonly string[])[], width: number, more?: string): string[] {
  const wide: number[] = [];
  for (const row of rows) row.forEach((c, i) => (wide[i] = Math.max(wide[i] ?? 0, widthOf(c))));
  return rows.map((row) => clip(row.map((c, i) => (i === row.length - 1 ? c : fit(c, wide[i]!))).join("  "), width, more));
}

/** The filled part of a bar, coloured from pink to purple by its place, so a growing bar keeps the colours of the cells it has. */
function filledBar(filled: string, width: number, depth: Depth, p: Palette): string {
  if (filled === "") return "";
  if (depth < 8) return paint("brand", filled, depth);
  let out = "";
  let last = "";
  let at = 0;
  for (const sign of filled) {
    const next = colourCode(mix(p.accent, p.brand, width <= 1 ? 0 : at / (width - 1)), depth);
    if (next !== last) out += `\u001b[${next}m`;
    last = next;
    out += sign;
    at += widthOf(sign);
  }
  return last === "" ? out : `${out}\u001b[39m`;
}

/** `done` of `total` in `width` columns. The end of the bar moves in parts of a column. */
export function bar(t: Look, done: number, total: number, width: number): string {
  const { bar: parts, rest } = t.signs;
  const share = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const steps = Math.floor(share * width * parts.length);
  const full = Math.floor(steps / parts.length);
  const filled = parts.at(-1)!.repeat(full) + (parts[(steps % parts.length) - 1] ?? "");
  return filledBar(filled, width, t.depth, t.palette) + paint("frame", rest.repeat(width - widthOf(filled)), t.depth);
}

/** Milliseconds for which one block of the working mark stands. */
export const SPIN_MS = 80;

/**
 * The working mark for `ms` of waiting: a 2x2 pixel block in the style of the
 * wordmark, whose four blocks light in turn. Each block takes the next colour
 * of the pink-to-purple gradient, so the mark twinkles as it turns.
 */
export function mark(t: Look, ms: number): string {
  const blocks = t.signs.mark;
  const frame = Math.floor(ms / SPIN_MS) % blocks.length;
  const sign = blocks[frame]!;
  if (t.depth < 8 || !hasBlocks(t.signs)) return paint(frame % 2 === 0 ? "accent" : "brand", sign, t.depth);
  const p = t.palette;
  const colour = [p.pink, p.purple, p.accent, p.brand][frame % 4]!;
  return `\u001b[${colourCode(mix(colour, p.white, 0.3), t.depth)}m${sign}\u001b[39m`;
}

/** `6.4 s`, `48 s`, `3 min 07 s`. */
export function duration(ms: number, tenths = true): string {
  const s = ms / 1000;
  if (s < 60) return `${tenths ? s.toFixed(1) : Math.floor(s)} s`;
  return `${Math.floor(s / 60)} min ${String(Math.floor(s % 60)).padStart(2, "0")} s`;
}

export interface Row {
  name: string;
  help?: string;
  /** Places of the signs in `name` that the typed text found. */
  hits?: readonly number[];
  /** The group of the slash menu. */
  group?: string;
  /** Other names of the command: "aliases: /g". */
  alias?: string;
  /** The argument hint of the command: "--port-dir <folder>". */
  hint?: string;
  /** A heading of a group, not a row that can be chosen. */
  heading?: boolean;
}

export interface ListOptions {
  /** Row with the pointer; none when undefined. */
  chosen?: number;
  /** Most lines to show. */
  height: number;
  width: number;
  /** Columns of the names; the widest name when not given. */
  names?: number;
  /** One column only: the names without help, hint or aliases. */
  compact?: boolean;
}

/** The first row to show, so that the chosen one is in sight and near the middle of a long list. */
export const firstRow = (chosen: number, height: number, length: number): number => Math.max(0, Math.min(chosen - Math.floor(height / 2), length - height));

/** A list to choose from, one line per row. The chosen name is a pill in reverse video, so the row reads at a glance also without colour. */
export function list(t: Look, rows: readonly Row[], o: ListOptions): string[] {
  const from = o.chosen === undefined ? 0 : firstRow(o.chosen, o.height, rows.length);
  const names = Math.min(o.names ?? Math.max(0, ...rows.map((r) => widthOf(r.name))), o.width - 2);
  return rows.slice(from, from + o.height).map((r, i) => {
    if (r.heading === true) {
      const title = paint("bold", paint("brand", r.name, t.depth), t.depth);
      const rest = o.width - widthOf(r.name) - 1;
      return clip(rest > 0 && o.compact !== true ? `${title} ${paint("frame", t.signs.across.repeat(rest), t.depth)}` : title, o.width, t.signs.more);
    }
    const on = from + i === o.chosen;
    const hits = new Set(r.hits);
    const name = signs(r.name).map((s, at) => (hits.has(at) ? paint("bold", s, t.depth) : s)).join("");
    const label = paint(on ? "accent" : "brand", fit(name, names, t.signs.more), t.depth);
    const selected = on ? paint("mark", label, t.depth) : label;
    const pointer = on ? paint("bold", paint("accent", t.signs.pointer, t.depth), t.depth) : " ";
    const extras: string[] = [];
    if (o.compact !== true) {
      if (r.alias !== undefined && o.width >= names + 12) extras.push(paint("dim", r.alias, t.depth));
      if (r.hint !== undefined && o.width >= names + 12) extras.push(paint("accent", r.hint, t.depth));
      if (r.help !== undefined && o.width >= names + 12) extras.push(on ? r.help : paint("dim", r.help, t.depth));
    }
    const rest = extras.length === 0 ? "" : `  ${extras.join("  ")}`;
    return clip(`${pointer} ${selected}${rest}`, o.width, t.signs.more);
  });
}
