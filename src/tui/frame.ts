// Shows frames on a terminal, below the text that is there already. Each change
// is one write that holds only what is different, so nothing flickers and a
// slow line keeps up. The cursor is hidden only inside that write, and every
// write ends without a colour: a program that is killed leaves a usable terminal.

import { isSure, signWidth, signs, widthOf } from "./text.js";

export interface Frame {
  /** Each one narrower than the terminal, all of them together lower than it. */
  lines: readonly string[];
  /** Where the typing cursor belongs. Default: the start of the last line. */
  cursor?: { row: number; column: number };
}

export interface Size {
  columns: number;
  rows: number;
  /** The terminal breaks lines anew when it gets narrower. */
  reflows?: boolean;
}

/** A frame that is on the screen, where its cursor is and the size it was drawn for. */
export interface Shown {
  lines: readonly string[];
  row: number;
  column: number;
  size: Size;
}

const HIDE = "\u001b[?25l";
const SHOW = "\u001b[?25h";
const WRAP_OFF = "\u001b[?7l";
const WRAP_ON = "\u001b[?7h";
const CLEAR_RIGHT = "\u001b[K";
const CLEAR_BELOW = "\u001b[J";

/** Codes in force: a weight, a colour and a mark. */
type Codes = readonly [weight: string, colour: string, mark: string];
const NONE: Codes = ["", "", ""];

function after([weight, colour, mark]: Codes, code: string): Codes {
  if (code === "" || code === "0") return NONE;
  if (code === "22") return ["", colour, mark];
  if (code === "39") return [weight, "", mark];
  if (code === "27") return [weight, colour, ""];
  if (code === "1" || code === "2") return [weight === "" || weight === code ? code : "1;2", colour, mark];
  return code === "7" ? [weight, colour, code] : [weight, code, mark];
}

interface Cell {
  codes: string;
  sign: string;
  width: number;
  /** Every terminal gives it this width. */
  sure: boolean;
}

/** The signs of a line, each with the codes in force. */
function cellsOf(line: string): Cell[] {
  const out: Cell[] = [];
  let codes = NONE;
  for (const part of line.split(/(\u001b\[[\d;]*m)/)) {
    if (part.startsWith("\u001b[")) codes = after(codes, part.slice(2, -1));
    else for (const sign of signs(part)) {
      const width = signWidth(sign);
      const last = out.at(-1);
      if (width > 0) out.push({ codes: codes.filter((c) => c !== "").join(";"), sign, width, sure: isSure(sign) });
      // A mark without a letter sits on the sign before it, and it goes away only with that sign.
      else if (last !== undefined) [last.sign, last.sure] = [last.sign + sign, false];
    }
  }
  return out;
}

const toColumn = (column: number): string => (column === 0 ? "\r" : `\u001b[${column + 1}G`);
const widthOfCells = (cells: readonly Cell[]): number => cells.reduce((n, c) => n + c.width, 0);

/**
 * Cells as text, for a cursor that stands at `column`. Terminals disagree about
 * the width of emoji and of letters with loose marks. So spaces fill the place
 * of such a sign first and the cursor is set behind it: what follows stands
 * where it belongs, and a sign that is wider there cannot break the row.
 */
function textOf(cells: readonly Cell[], columns: number, column = 0): string {
  // A line that is kept for good may be longer than a row: it goes on in the next one.
  const guessed = cells.some((c) => !c.sure) && column + widthOfCells(cells) < columns;
  let out = "";
  let codes = "";
  let at = column;
  for (const c of cells) {
    if (c.codes !== codes) out += `\u001b[0${c.codes === "" ? "" : `;${c.codes}`}m`;
    codes = c.codes;
    out += c.sure || !guessed ? c.sign : `${" ".repeat(c.width)}${toColumn(at)}${c.sign}${toColumn(at + c.width)}`;
    at += c.width;
  }
  if (codes !== "") out += "\u001b[0m";
  return guessed ? `${WRAP_OFF}${out}${CLEAR_RIGHT}${WRAP_ON}` : out;
}

const same = (a: Cell | undefined, b: Cell | undefined): boolean => a !== undefined && b !== undefined && a.codes === b.codes && a.sign === b.sign;

/** Turns the row of the cursor from one line into another. */
function lineChange(from: string, to: string, columns: number): string {
  const [old, next] = [cellsOf(from), cellsOf(to)];
  let start = 0;
  while (start < next.length && same(old[start], next[start])) start++;
  let end = next.length;
  // The end stays when it is the same and in the same place, and when no sign before it may reach into it.
  const moved = old.length - next.length;
  if (widthOfCells(old) === widthOfCells(next) && next.slice(start).every((c) => c.sure)) while (end > start && same(old[moved + end - 1], next[end - 1])) end--;
  const column = widthOfCells(next.slice(0, start));
  return `${toColumn(column)}${textOf(next.slice(start, end), columns, column)}${end === next.length ? CLEAR_RIGHT : ""}`;
}

/** Rows from the top of the frame to its cursor and rows of the whole frame, after the terminal broke its lines anew. */
function rowsOf(shown: Shown, size: Size): { above: number; all: number } {
  if (size.reflows === false || size.columns >= shown.size.columns) return { above: shown.row, all: shown.lines.length };
  const rows = shown.lines.map((l) => Math.max(1, Math.ceil(widthOf(l) / size.columns)));
  const sum = (some: readonly number[]): number => some.reduce((a, b) => a + b, 0);
  return { above: sum(rows.slice(0, shown.row)) + Math.floor(shown.column / size.columns), all: sum(rows) };
}

/** Takes the old frame off a terminal that got another size. */
function wiped(shown: Shown, size: Size): string {
  const { above, all } = rowsOf(shown, size);
  // The frame fills the whole screen now and its top may have scrolled away, with or without the cursor.
  return all >= size.rows ? `\u001b[H${CLEAR_BELOW}` : `${up(above)}\r${CLEAR_BELOW}`;
}

const up = (n: number): string => (n > 0 ? `\u001b[${n}A` : "");
const down = (n: number): string => (n > 0 ? `\u001b[${n}B` : "");

/** What to write so that `frame` takes the place of `shown`; an empty text when it is there already. `anew`: write all of it. */
export function change(shown: Shown | undefined, frame: Frame, size: Size, anew = false): { text: string; shown: Shown } {
  const lines = frame.lines.length === 0 ? [""] : frame.lines;
  const { row, column } = frame.cursor ?? { row: lines.length - 1, column: 0 };
  const next: Shown = { lines, row, column, size };
  let at = 0;
  let text = "";
  const go = (to: number): void => {
    text += to < at ? up(at - to) : down(to - at);
    at = to;
  };
  if (shown === undefined || anew || shown.size.columns !== size.columns || shown.size.rows !== size.rows) {
    if (shown !== undefined) text += wiped(shown, size);
    text += lines.map((l) => textOf(cellsOf(l), size.columns)).join("\r\n");
    at = lines.length - 1;
  } else {
    at = shown.row;
    for (const [i, line] of lines.entries()) {
      const old = shown.lines[i];
      if (old === line) continue;
      if (old !== undefined) {
        go(i);
        text += lineChange(old, line, size.columns);
      } else {
        // There may be no row below the old frame yet: a line feed makes one.
        go(i - 1);
        text += `\r\n${textOf(cellsOf(line), size.columns)}`;
        at = i;
      }
    }
    if (shown.lines.length > lines.length) {
      go(lines.length);
      text += `\r${CLEAR_BELOW}`;
    }
  }
  const drawn = text !== "";
  if (drawn || shown?.row !== row || shown.column !== column) {
    go(row);
    text += toColumn(column);
  }
  return { text: drawn ? HIDE + text + SHOW : text, shown: next };
}

/** One frame at a time on a terminal. */
export class Screen {
  private shown: Shown | undefined;

  /** `wrap` may put each whole write in codes of its own, as synchronized output does. */
  constructor(
    private readonly write: (text: string) => void,
    private readonly wrap: (text: string) => string = (text) => text,
  ) {}

  /** `size`: the one that `frame` was made for. */
  draw(frame: Frame, size: Size, anew = false): void {
    const { text, shown } = change(this.shown, frame, size, anew);
    this.shown = shown;
    if (text !== "") this.write(this.wrap(text));
  }

  /** Leaves `lines` for good in the place of the frame; the cursor goes to the line below them. */
  leave(lines: readonly string[], size: Size): void {
    if (this.shown === undefined && lines.length === 0) return;
    // A line longer than a row pushes the next ones down, so they cannot take the place of the old ones.
    this.draw({ lines: [...lines, ""] }, size, lines.some((l) => widthOf(l) >= size.columns));
    this.shown = undefined;
  }
}
