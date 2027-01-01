/**
 * A terminal for tests of src/tui: it reads the codes a program writes, keeps
 * the screen, the text that scrolled away, the cursor and the input mode, and
 * sends keys. A code that a real terminal would not know lands in `unknown`.
 *
 * `reflows: false` cuts lines when it gets narrower, as xterm does.
 * `oldEmoji: true` measures each code point alone, as many terminals do, so a
 * family of emoji is six columns wide there and two columns in src/tui/text.ts.
 */
import { EventEmitter } from "node:events";
import { signWidth, signs } from "../src/tui/text.js";

/** Numbers that look random and are the same in each run. */
export function numbers(seed: number): (below: number) => number {
  let x = seed;
  return (below) => {
    x = (Math.imul(x, 1_103_515_245) + 12_345) >>> 0;
    return (x >>> 8) % below;
  };
}

interface Cell {
  sign: string;
  /** Codes in force, "" for none. */
  codes: string;
}
interface Line {
  cells: Cell[];
  /** The text goes on in the next row. */
  wraps: boolean;
}

export interface FakeOptions {
  reflows?: boolean;
  oldEmoji?: boolean;
}

export class FakeInput extends EventEmitter {
  isTTY = true;
  isRaw = false;
  reading = false;
  setRawMode(raw: boolean): this {
    this.isRaw = raw;
    return this;
  }
  resume(): this {
    this.reading = true;
    return this;
  }
  pause(): this {
    this.reading = false;
    return this;
  }
}

export class FakeOutput extends EventEmitter {
  isTTY = true;
  constructor(
    public columns: number,
    public rows: number,
    readonly write: (text: string) => boolean,
  ) {
    super();
  }
}

export class FakeTerminal {
  readonly input = new FakeInput();
  readonly output: FakeOutput;
  /** Everything that was written, one entry per write. */
  readonly writes: string[] = [];
  readonly unknown: string[] = [];
  /** The OSC sequences that were written, in order: titles, progress, links and the clipboard. */
  readonly osc: string[] = [];
  /** Synchronized output (DEC 2026) is on between a begin and an end. */
  sync = false;
  cursor = { x: 0, y: 0, shown: true };
  /** Pasted text arrives between markers. */
  paste = false;
  /** A line that is too long goes on in the next row. */
  wraps = true;
  private codes: string[] = [];
  private away: Line[] = [];
  private lines: Line[] = [];
  /** The last column is filled: the next sign goes to the next row. */
  private full = false;

  constructor(
    columns = 100,
    rows = 30,
    private readonly options: FakeOptions = {},
  ) {
    this.output = new FakeOutput(columns, rows, (text) => {
      this.writes.push(text);
      this.read(text);
      return true;
    });
    this.lines = Array.from({ length: rows }, () => this.blank());
  }

  get columns(): number {
    return this.output.columns;
  }
  get rows(): number {
    return this.output.rows;
  }

  /** The rows that can be seen, without the space at their ends. */
  screen(): string[] {
    return this.lines.map(lineText);
  }
  /** The rows that scrolled away and the ones that can be seen, down to the last one with text. */
  text(): string[] {
    const all = [...this.away, ...this.lines].map(lineText);
    while (all.at(-1) === "") all.pop();
    return all;
  }
  /** Rows of signs with their codes, for a picture. */
  picture(): Cell[][] {
    return this.lines.map((l) => l.cells);
  }
  /** The same with the rows that scrolled away. */
  everything(): Cell[][] {
    return [...this.away, ...this.lines].map((l) => l.cells);
  }
  /** Rows that scrolled away. */
  get scrolled(): number {
    return this.away.length;
  }
  /** Row of the screen that holds `text`; throws when no row does. */
  rowOf(text: string): number {
    const row = this.screen().findIndex((l) => l.includes(text));
    if (row < 0) throw new Error(`${JSON.stringify(text)} is not on the screen:\n${this.screen().join("\n")}`);
    return row;
  }
  /** Codes in force at the first place of `text`. */
  codesOf(text: string): string {
    const y = this.rowOf(text);
    const row = this.lines[y]!.cells;
    for (let x = 0; x < row.length; x++) if (row.slice(x).map((c) => c.sign).join("").startsWith(text)) return row[x]!.codes;
    return "";
  }

  type(...parts: string[]): void {
    for (const p of parts) this.input.emit("data", Buffer.from(p, "utf8"));
  }

  resize(columns: number, rows: number): void {
    const cut = this.options.reflows === false;
    const at = { line: this.away.length + this.cursor.y, x: this.cursor.x };
    let all = [...this.away, ...this.lines];
    if (columns !== this.columns && !cut) {
      const joined: Line[] = [];
      let [line, offset] = [0, 0];
      all.forEach((l, i) => {
        const goesOn = i > 0 && all[i - 1]!.wraps;
        if (!goesOn) joined.push({ cells: [], wraps: false });
        const last = joined.at(-1)!;
        if (i === at.line) [line, offset] = [joined.length - 1, last.cells.length + at.x];
        last.cells.push(...(l.wraps ? l.cells : trimmed(l.cells)));
      });
      all = [];
      joined.forEach((l, i) => {
        const parts = Math.max(1, Math.ceil(l.cells.length / columns), i === line ? Math.floor(offset / columns) + 1 : 1);
        if (i === line) [at.line, at.x] = [all.length + Math.floor(offset / columns), offset % columns];
        for (let p = 0; p < parts; p++) all.push({ cells: padded(l.cells.slice(p * columns, (p + 1) * columns), columns), wraps: p < parts - 1 });
      });
    } else all = all.map((l) => ({ ...l, cells: padded(l.cells.slice(0, columns), columns) }));
    // Empty rows below the cursor go first, then the top scrolls away.
    while (all.length > rows && all.length - 1 > at.line && lineText(all.at(-1)!) === "") all.pop();
    const hidden = Math.max(0, all.length - rows);
    this.away = all.slice(0, hidden);
    this.lines = all.slice(hidden);
    this.output.columns = columns;
    this.output.rows = rows;
    while (this.lines.length < rows) this.lines.push(this.blank());
    this.cursor.x = Math.min(at.x, columns - 1);
    this.cursor.y = Math.max(0, at.line - hidden);
    this.full = false;
    this.output.emit("resize");
  }

  private blank(): Line {
    return { cells: padded([], this.output?.columns ?? 0), wraps: false };
  }

  private feed(): void {
    if (this.cursor.y < this.rows - 1) this.cursor.y++;
    else {
      this.away.push(this.lines.shift()!);
      this.lines.push(this.blank());
    }
  }

  private put(sign: string, width: number): void {
    if (width === 0) {
      const x = this.full ? this.cursor.x : this.cursor.x - 1;
      const cell = this.lines[this.cursor.y]!.cells[Math.max(0, x)]!;
      cell.sign += sign;
      return;
    }
    if (!this.wraps) this.cursor.x = Math.max(0, Math.min(this.cursor.x, this.columns - width));
    else if (this.full || this.cursor.x + width > this.columns) {
      this.lines[this.cursor.y]!.wraps = true;
      this.feed();
      this.cursor.x = 0;
      this.full = false;
    }
    const row = this.lines[this.cursor.y]!.cells;
    const codes = this.codes.join(";");
    row[this.cursor.x] = { sign, codes };
    for (let i = 1; i < width; i++) row[this.cursor.x + i] = { sign: "", codes };
    this.cursor.x += width;
    if (this.cursor.x >= this.columns) {
      this.cursor.x = this.columns - 1;
      this.full = this.wraps;
    }
  }

  private read(text: string): void {
    for (const part of text.split(/(\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u001b[^[]|[\u0000-\u001f])/)) {
      if (part === "") continue;
      if (part.startsWith("\u001b")) this.code(part);
      else if (part === "\r") [this.cursor.x, this.full] = [0, false];
      else if (part === "\n") {
        // A terminal driver makes "\r\n" of it, also in raw mode as Node sets it.
        this.lines[this.cursor.y]!.wraps = false;
        this.feed();
        [this.cursor.x, this.full] = [0, false];
      } else if (part < " ") this.unknown.push(part);
      else if (this.options.oldEmoji) for (const s of part) this.put(s, s === "\u200d" || s === "\ufe0f" ? 0 : signWidth(s));
      else for (const s of signs(part)) this.put(s, signWidth(s));
    }
  }

  private code(code: string): void {
    if (code.startsWith("\u001b]")) {
      this.osc.push(code);
      return;
    }
    const m = /^\u001b\[(\??)([\d;]*)([A-Za-z])$/.exec(code);
    if (m === null) return void this.unknown.push(code);
    const [, own, numbers, letter] = m as unknown as [string, string, string, string];
    const n = Number(numbers.split(";")[0] || 1);
    if (own === "?") {
      const on = letter === "h";
      if (numbers === "25") this.cursor.shown = on;
      else if (numbers === "2004") this.paste = on;
      else if (numbers === "7") [this.wraps, this.full] = [on, on && this.full];
      else if (numbers === "2026") this.sync = on;
      else this.unknown.push(code);
      return;
    }
    this.full = letter === "m" ? this.full : false;
    const row = this.lines[this.cursor.y]!;
    const wipe = (l: Line, from: number): void => {
      l.cells = [...l.cells.slice(0, from), ...padded([], this.columns - from)];
      l.wraps = false;
    };
    if (letter === "A") this.cursor.y = Math.max(0, this.cursor.y - n);
    else if (letter === "B") this.cursor.y = Math.min(this.rows - 1, this.cursor.y + n);
    else if (letter === "G") this.cursor.x = Math.min(this.columns - 1, n - 1);
    else if (letter === "K" && numbers === "") wipe(row, this.cursor.x);
    else if (letter === "J" && numbers === "") {
      wipe(row, this.cursor.x);
      for (const l of this.lines.slice(this.cursor.y + 1)) wipe(l, 0);
    } else if (letter === "J" && (numbers === "2" || numbers === "3")) {
      if (numbers === "3") this.away = [];
      else for (const l of this.lines) wipe(l, 0);
    } else if (letter === "H" && numbers === "") Object.assign(this.cursor, { x: 0, y: 0 });
    else if (letter === "m") this.colour(numbers);
    else this.unknown.push(code);
  }

  private colour(numbers: string): void {
    const codes = numbers.split(";");
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (c === "" || c === "0") this.codes = [];
      else if (c === "38") {
        const length = codes[i + 1] === "2" ? 5 : 3;
        this.codes = [...this.codes.filter((x) => !isColour(x)), codes.slice(i, i + length).join(";")];
        i += length - 1;
      } else if (isColour(c)) this.codes = [...this.codes.filter((x) => !isColour(x)), c];
      else if (c === "39") this.codes = this.codes.filter((x) => !isColour(x));
      else if (c === "22") this.codes = this.codes.filter((x) => x !== "1" && x !== "2");
      else if (c === "27") this.codes = this.codes.filter((x) => x !== "7");
      else if (["1", "2", "7"].includes(c)) this.codes = [...this.codes.filter((x) => x !== c), c];
      else this.unknown.push(`colour ${c}`);
    }
  }
}

const isColour = (code: string): boolean => /^(3[0-7]|38;.*|9[0-7])$/.test(code);
const padded = (cells: Cell[], width: number): Cell[] => [...cells, ...Array.from({ length: Math.max(0, width - cells.length) }, () => ({ sign: " ", codes: "" }))];
const lineText = (l: Line): string => l.cells.map((c) => c.sign).join("").trimEnd();
const trimmed = (cells: Cell[]): Cell[] => {
  let end = cells.length;
  while (end > 0 && cells[end - 1]!.sign === " ") end--;
  return cells.slice(0, end);
};
