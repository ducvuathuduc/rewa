// One line of text that a person edits. The cursor stands between two signs, so
// a letter with loose marks or a flag is one step and one press of Backspace.
// A large paste stays in the text whole but shows as a short chip.

import type { Key } from "./keys.js";
import { signWidth, signs, widthOf } from "./text.js";

/** A large paste that the input line shows as `[Pasted #1 +4 lines]`. */
export interface PasteChip {
  /** Counted from 1 in the order of pasting. */
  id: number;
  /** Place in `text` where the paste starts and ends. */
  start: number;
  end: number;
  /** Lines of the paste. */
  lines: number;
  /** What the input line shows in its place. */
  display: string;
}

export interface Field {
  readonly text: string;
  /** Place of the cursor in `text`. */
  readonly at: number;
  /** Large pastes, in order of their place in `text`. */
  readonly chips?: readonly PasteChip[];
}

/** More than a command line needs; a longer paste loses its end. */
const TEXT_MAX = 4_000;
/** A paste bigger than this shows as a chip. */
const PASTE_CHARS = 800;
const PASTE_LINES = 3;

export const fieldOf = (text = ""): Field => ({ text, at: text.length });

const snap = (f: Field): Field => {
  const chip = f.chips?.find((c) => f.at > c.start && f.at < c.end);
  return chip === undefined ? f : { ...f, at: chip.end };
};

const shiftAfterInsert = (chips: readonly PasteChip[] | undefined, at: number, length: number): PasteChip[] | undefined =>
  chips?.map((chip) => (chip.start >= at ? { ...chip, start: chip.start + length, end: chip.end + length } : chip));

const afterCut = (chips: readonly PasteChip[] | undefined, from: number, to: number): PasteChip[] | undefined => {
  if (chips === undefined) return undefined;
  const out: PasteChip[] = [];
  for (const chip of chips) {
    if (chip.end <= from) out.push(chip);
    else if (chip.start >= to) out.push({ ...chip, start: chip.start - (to - from), end: chip.end - (to - from) });
    // A chip that a cut touches goes back to plain text.
  }
  return out.length === 0 ? undefined : out;
};

const nextId = (chips: readonly PasteChip[] | undefined): number => (chips ?? []).reduce((n, c) => Math.max(n, c.id), 0) + 1;

function insertText(f: Field, text: string, lines?: number): Field {
  const base = snap(f);
  const more = text.slice(0, Math.max(0, TEXT_MAX - base.text.length)).replace(/[\ud800-\udbff]$/, "");
  if (more === "") return base;
  const start = base.at;
  const end = start + more.length;
  const chips = shiftAfterInsert(base.chips, start, more.length);
  const large = more.length > PASTE_CHARS || (lines ?? 1) > PASTE_LINES;
  if (!large) {
    return { text: base.text.slice(0, start) + more + base.text.slice(start), at: end, ...(chips === undefined ? {} : { chips }) };
  }
  const id = nextId(chips);
  const count = lines ?? 1;
  const chip: PasteChip = { id, start, end, lines: count, display: `[Pasted #${id} +${count} lines]` };
  const all = [...(chips ?? []), chip].sort((a, b) => a.start - b.start);
  return { text: base.text.slice(0, start) + more + base.text.slice(start), at: end, chips: all };
}

/** Takes away the text from `from` to `to`. */
const cut = (f: Field, from: number, to: number): Field => {
  if (to <= from) return { ...f, at: from };
  const chips = afterCut(f.chips, from, to);
  return {
    text: f.text.slice(0, from) + f.text.slice(to),
    at: from,
    ...(chips === undefined ? {} : { chips }),
  };
};

const before = (f: Field): number => f.at - (signs(f.text.slice(0, f.at)).at(-1)?.length ?? 0);
const behind = (f: Field): number => f.at + (signs(f.text.slice(f.at))[0]?.length ?? 0);
const wordBefore = (f: Field): number => f.at - /\S*\s*$/.exec(f.text.slice(0, f.at))![0].length;
const wordBehind = (f: Field): number => f.at + /^\s*\S*/.exec(f.text.slice(f.at))![0].length;

/** The field after `key`; undefined when the key does nothing to a text. */
export function edit(f: Field, key: Key): Field | undefined {
  const word = key.ctrl === true || key.alt === true;
  const chips = f.chips ?? [];
  switch (key.name) {
    case "text":
      return insertText(f, key.text ?? "");
    case "paste":
      return insertText(f, key.text ?? "", key.lines);
    case "backspace": {
      if (!word) {
        const chip = chips.find((c) => c.end === f.at);
        if (chip !== undefined) return cut(f, chip.start, chip.end);
      }
      return cut(f, key.alt ? wordBefore(f) : before(f), f.at);
    }
    case "delete": {
      if (!word) {
        const chip = chips.find((c) => c.start === f.at);
        if (chip !== undefined) return cut(f, chip.start, chip.end);
      }
      return cut(f, f.at, word ? wordBehind(f) : behind(f));
    }
    case "left": {
      if (word) return { ...f, at: wordBefore(f) };
      const chip = chips.find((c) => f.at > c.start && f.at <= c.end);
      return { ...f, at: chip === undefined ? before(f) : chip.start };
    }
    case "right": {
      if (word) return { ...f, at: wordBehind(f) };
      const chip = chips.find((c) => f.at >= c.start && f.at < c.end);
      return { ...f, at: chip === undefined ? behind(f) : chip.end };
    }
    case "home":
      return { ...f, at: 0 };
    case "end":
      return { ...f, at: f.text.length };
  }
  if (key.ctrl) {
    if (key.name === "a") return { ...f, at: 0 };
    if (key.name === "e") return { ...f, at: f.text.length };
    if (key.name === "b") return { ...f, at: before(f) };
    if (key.name === "f") return { ...f, at: behind(f) };
    if (key.name === "d") return cut(f, f.at, behind(f));
    if (key.name === "h") return cut(f, before(f), f.at);
    if (key.name === "w") return cut(f, wordBefore(f), f.at);
    if (key.name === "u") return cut(f, 0, f.at);
    if (key.name === "k") return cut(f, f.at, f.text.length);
  } else if (key.alt) {
    if (key.name === "b") return { ...f, at: wordBefore(f) };
    if (key.name === "f") return { ...f, at: wordBehind(f) };
    if (key.name === "d") return cut(f, f.at, wordBehind(f));
  }
  return undefined;
}

/** The text as the input line shows it, with each large paste as its chip, and where the cursor is in it. */
function displayOf(f: Field): { text: string; at: number } {
  const chips = f.chips;
  if (chips === undefined || chips.length === 0) return { text: f.text, at: f.at };
  const sorted = [...chips].sort((a, b) => a.start - b.start);
  let out = "";
  let pos = 0;
  let mapped: number | undefined;
  for (const chip of sorted) {
    out += f.text.slice(pos, chip.start);
    const startOut = out.length;
    if (mapped === undefined && f.at <= chip.start) mapped = startOut + (f.at - pos);
    out += chip.display;
    if (mapped === undefined && f.at < chip.end) mapped = startOut + chip.display.length;
    pos = chip.end;
  }
  const tailStart = out.length;
  out += f.text.slice(pos);
  if (mapped === undefined) mapped = tailStart + (f.at - pos);
  return { text: out, at: Math.max(0, Math.min(out.length, mapped)) };
}

/**
 * The part of the text that fits in `width` columns and the column of the
 * cursor in it. A long text moves by half a line at a time, not with every key.
 */
export function shownPart(f: Field, width: number): { text: string; column: number } {
  const shown = displayOf(f);
  const column = widthOf(shown.text.slice(0, shown.at));
  const half = Math.max(1, width >> 1);
  const from = column < width ? 0 : (Math.floor((column - width) / half) + 1) * half;
  let text = "";
  let at = 0;
  for (const s of signs(shown.text)) {
    const end = at + signWidth(s);
    // A wide sign on the edge is not cut in half: spaces take its place.
    if (end > from && at < from + width) text += at < from || end > from + width ? " ".repeat(Math.min(end, from + width) - Math.max(at, from)) : s;
    at = end;
  }
  return { text, column: column - from };
}
