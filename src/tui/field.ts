// One line of text that a person edits. The cursor stands between two signs, so
// a letter with loose marks or a flag is one step and one press of Backspace.

import type { Key } from "./keys.js";
import { signWidth, signs, widthOf } from "./text.js";

export interface Field {
  readonly text: string;
  /** Place of the cursor in `text`. */
  readonly at: number;
}

/** More than a command line needs; a longer paste loses its end. */
const TEXT_MAX = 4_000;

export const fieldOf = (text = ""): Field => ({ text, at: text.length });

const insert = (f: Field, text: string): Field => {
  // The cut must not leave half of an emoji.
  const more = text.slice(0, Math.max(0, TEXT_MAX - f.text.length)).replace(/[\ud800-\udbff]$/, "");
  return { text: f.text.slice(0, f.at) + more + f.text.slice(f.at), at: f.at + more.length };
};
/** Takes away the text from `from` to `to`. */
const cut = (f: Field, from: number, to: number): Field => ({ text: f.text.slice(0, from) + f.text.slice(to), at: from });

const before = (f: Field): number => f.at - (signs(f.text.slice(0, f.at)).at(-1)?.length ?? 0);
const behind = (f: Field): number => f.at + (signs(f.text.slice(f.at))[0]?.length ?? 0);
const wordBefore = (f: Field): number => f.at - /\S*\s*$/.exec(f.text.slice(0, f.at))![0].length;
const wordBehind = (f: Field): number => f.at + /^\s*\S*/.exec(f.text.slice(f.at))![0].length;

/** The field after `key`; undefined when the key does nothing to a text. */
export function edit(f: Field, key: Key): Field | undefined {
  const word = key.ctrl === true || key.alt === true;
  switch (key.name) {
    case "text":
    case "paste":
      return insert(f, key.text ?? "");
    case "backspace":
      return cut(f, key.alt ? wordBefore(f) : before(f), f.at);
    case "delete":
      return cut(f, f.at, word ? wordBehind(f) : behind(f));
    case "left":
      return { ...f, at: word ? wordBefore(f) : before(f) };
    case "right":
      return { ...f, at: word ? wordBehind(f) : behind(f) };
    case "home":
      return { ...f, at: 0 };
    case "end":
      return fieldOf(f.text);
  }
  if (key.ctrl) {
    if (key.name === "a") return { ...f, at: 0 };
    if (key.name === "e") return fieldOf(f.text);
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

/**
 * The part of the text that fits in `width` columns and the column of the
 * cursor in it. A long text moves by half a line at a time, not with every key.
 */
export function shownPart(f: Field, width: number): { text: string; column: number } {
  const column = widthOf(f.text.slice(0, f.at));
  const half = Math.max(1, width >> 1);
  const from = column < width ? 0 : (Math.floor((column - width) / half) + 1) * half;
  let text = "";
  let at = 0;
  for (const s of signs(f.text)) {
    const end = at + signWidth(s);
    // A wide sign on the edge is not cut in half: spaces take its place.
    if (end > from && at < from + width) text += at < from || end > from + width ? " ".repeat(Math.min(end, from + width) - Math.max(at, from)) : s;
    at = end;
  }
  return { text, column: column - from };
}
