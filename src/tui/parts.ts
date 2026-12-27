// Parts of a screen: each one takes what it shows and gives back lines. None of
// them writes anywhere, so other code can put them where it wants.

import { type Style, paint } from "../ui.js";
import type { Terminal } from "./terminal.js";
import { clip, fit, signs, widthOf } from "./text.js";

/** What a part needs to know of a terminal. */
export type Look = Pick<Terminal, "depth" | "signs">;

/** A frame around lines, with a title in its upper edge and at the end of it the first of `notes` that has room. */
export function box(t: Look, lines: readonly string[], width: number, o: { title?: string; notes?: readonly string[]; style?: Style } = {}): string[] {
  if (width < 8) return lines.map((l) => clip(l, width, t.signs.more));
  const { corners, across, down, more } = t.signs;
  const edge = (text: string): string => paint(o.style ?? "frame", text, t.depth);
  const inner = width - 4;
  const title = o.title === undefined ? "" : clip(o.title, inner - 2, more);
  const note = o.notes?.find((n) => widthOf(title) + widthOf(n) + 4 <= inner) ?? "";
  const left = title === "" ? "" : `${edge(across)} ${title} `;
  const right = note === "" ? "" : ` ${note} ${edge(across)}`;
  const top = edge(corners[0]) + left + edge(across.repeat(width - 2 - widthOf(left) - widthOf(right))) + right + edge(corners[1]);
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

/** `done` of `total` in `width` columns. The end of the bar moves in parts of a column. */
export function bar(t: Look, done: number, total: number, width: number): string {
  const { bar: parts, rest } = t.signs;
  const share = total > 0 ? Math.min(1, Math.max(0, done / total)) : 0;
  const steps = Math.floor(share * width * parts.length);
  const full = Math.floor(steps / parts.length);
  const filled = parts.at(-1)!.repeat(full) + (parts[(steps % parts.length) - 1] ?? "");
  return paint("brand", filled, t.depth) + paint("frame", rest.repeat(width - widthOf(filled)), t.depth);
}

/** Milliseconds for which one picture of the spinner stands. */
export const SPIN_MS = 80;

export const spinner = (t: Look, ms: number): string => paint("accent", t.signs.spinner[Math.floor(ms / SPIN_MS) % t.signs.spinner.length]!, t.depth);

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
}

export interface ListOptions {
  /** Row with the pointer; none when undefined. */
  chosen?: number;
  /** Most lines to show. */
  height: number;
  width: number;
  /** Columns of the names; the widest name when not given. */
  names?: number;
}

/** The first row to show, so that the chosen one is in sight and near the middle of a long list. */
export const firstRow = (chosen: number, height: number, length: number): number => Math.max(0, Math.min(chosen - Math.floor(height / 2), length - height));

/** A list to choose from, one line per row. */
export function list(t: Look, rows: readonly Row[], o: ListOptions): string[] {
  const from = o.chosen === undefined ? 0 : firstRow(o.chosen, o.height, rows.length);
  const names = Math.min(o.names ?? Math.max(0, ...rows.map((r) => widthOf(r.name))), o.width - 2);
  return rows.slice(from, from + o.height).map((r, i) => {
    const on = from + i === o.chosen;
    const hits = new Set(r.hits);
    const name = signs(r.name).map((s, at) => (hits.has(at) ? paint("bold", s, t.depth) : s)).join("");
    const label = paint(on ? "accent" : "brand", fit(name, names, t.signs.more), t.depth);
    const help = r.help === undefined || o.width < names + 12 ? "" : `  ${on ? r.help : paint("dim", r.help, t.depth)}`;
    return clip(`${on ? paint("accent", t.signs.pointer, t.depth) : " "} ${label}${help}`, o.width, t.signs.more);
  });
}
