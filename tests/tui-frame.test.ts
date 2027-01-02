// Frames on a terminal: only what changed is written, in one write, and the
// screen always looks as if the frame had been drawn from the start.
import { describe, expect, it } from "vitest";
import { type Frame, Screen, type Size, change } from "../src/tui/frame.js";
import { LOGO, logo } from "../src/tui/logo.js";
import { bar, beside, box, duration, firstRow, list, mark, table } from "../src/tui/parts.js";
import { type Terminal, terminalOf } from "../src/tui/terminal.js";
import { isSure, signWidth, signs, widthOf, withoutColour } from "../src/tui/text.js";
import { FakeTerminal, numbers } from "./tui-fake-terminal.js";

const terminal = (columns = 80, env: NodeJS.ProcessEnv = { WT_SESSION: "1" }): Terminal => terminalOf({ isTTY: true, columns, rows: 24 }, env, "win32", "10.0.26100", () => "en");
const BARE = terminal(80, { WT_SESSION: "1", NO_COLOR: "1" });
const COLOUR = terminal();
/** The old signs of a Windows console with an English and with a Japanese font. */
const PLAIN = terminal(80, { NO_COLOR: "1" });
const ASCII = terminalOf({ isTTY: true, columns: 80, rows: 24 }, { NO_COLOR: "1" }, "win32", "10.0.26100", () => "ja-JP");

const screenOn = (f: FakeTerminal, reflows = true): { draw(frame: Frame): void; leave(lines: readonly string[]): void } => {
  const s = new Screen((text) => f.output.write(text));
  const size = (): Size => ({ columns: f.columns, rows: f.rows, reflows });
  return { draw: (frame) => s.draw(frame, size()), leave: (lines) => s.leave(lines, size()) };
};

/** The signs of a line with the foreground colour in force for each. */
const rgbOf = (line: string): { sign: string; rgb?: [number, number, number] }[] => {
  const out: { sign: string; rgb?: [number, number, number] }[] = [];
  let rgb: [number, number, number] | undefined;
  for (const part of line.split(/(\u001b\[[\d;]*m)/)) {
    if (part.startsWith("\u001b[")) {
      const m = /^38;2;(\d+);(\d+);(\d+)$/.exec(part.slice(2, -1));
      rgb = m === null ? undefined : [Number(m[1]), Number(m[2]), Number(m[3])];
    } else for (const sign of signs(part)) out.push({ sign, rgb });
  }
  return out;
};

describe("a change of the screen", () => {
  it("is one write that hides the cursor only inside", () => {
    const f = new FakeTerminal(40, 10);
    const s = screenOn(f);
    s.draw({ lines: ["one", "two"], cursor: { row: 0, column: 2 } });
    s.draw({ lines: ["one", "too", "three"], cursor: { row: 1, column: 1 } });
    expect(f.writes).toHaveLength(2);
    for (const w of f.writes) expect(w).toMatch(/^\u001b\[\?25l.*\u001b\[\?25h$/s);
    expect(f.screen().slice(0, 3)).toEqual(["one", "too", "three"]);
    expect(f.cursor).toEqual({ x: 1, y: 1, shown: true });
  });

  it("holds only what is different", () => {
    const f = new FakeTerminal(80, 10);
    const s = screenOn(f);
    const line = (n: number): Frame => ({ lines: ["the same line", `counted ${n} of 9 things`, "the end"] });
    s.draw(line(1));
    s.draw(line(2));
    expect(f.writes[1]).toBe("\u001b[?25l\u001b[1A\u001b[9G2\u001b[1B\r\u001b[?25h");
    s.draw(line(2));
    expect(f.writes).toHaveLength(2);
    // Only the cursor moves: nothing to hide.
    s.draw({ ...line(2), cursor: { row: 0, column: 3 } });
    expect(f.writes[2]).toBe("\u001b[2A\u001b[4G");
  });

  it("clears lines that are gone and makes room for new ones at the bottom", () => {
    const f = new FakeTerminal(20, 4);
    f.output.write("before\r\n");
    const s = screenOn(f);
    s.draw({ lines: ["a", "b", "c"] });
    s.draw({ lines: ["a"] });
    expect(f.text()).toEqual(["before", "a"]);
    s.draw({ lines: ["1", "2", "3", "4"], cursor: { row: 0, column: 0 } });
    expect(f.text()).toEqual(["before", "1", "2", "3", "4"]);
    s.leave(["kept"]);
    f.output.write("after");
    expect(f.text()).toEqual(["before", "kept", "after"]);
  });

  it.each([[3], [4], [6], [12]])("leaves lines that are longer than a row whole, on a screen of %i rows", (rows) => {
    const f = new FakeTerminal(20, rows);
    f.output.write("before\r\n");
    const s = screenOn(f);
    s.draw({ lines: ["one", "two"] });
    s.leave(["x".repeat(50), `${"y".repeat(17)}👍🏽${"z".repeat(9)}`, "w".repeat(20), "short"]);
    f.output.write("after");
    expect(f.text()).toEqual(["before", "x".repeat(20), "x".repeat(20), "x".repeat(10), `${"y".repeat(17)}👍🏽z`, "z".repeat(8), "w".repeat(20), "short", "after"]);
  });

  it("says nothing when there is nothing to leave", () => {
    const f = new FakeTerminal(20, 4);
    screenOn(f).leave([]);
    expect(f.writes).toEqual([]);
  });

  it("ends every write without a colour", () => {
    const { text } = change(undefined, { lines: ["\u001b[31mred", "x"] }, { columns: 20, rows: 5 });
    expect(text).toContain("\u001b[0;31mred\u001b[0m");
  });
});

describe("random frames", () => {
  const SIGNS = ["a", "b", " ", " ", "─", "█", "ệ", "e\u0323\u0302", "\u0301", "日", "👍", "👨‍👩‍👧", "🇻🇳", "\u001b[1m", "\u001b[2m", "\u001b[22m", "\u001b[31m", "\u001b[38;2;1;2;3m", "\u001b[39m", "\u001b[7m", "\u001b[27m"];

  const frame = (next: (below: number) => number, columns: number, rows: number, last?: Frame): Frame => {
    const line = (): string => {
      let text = "";
      let width = 0;
      for (let i = next(24); i > 0; i--) {
        const s = SIGNS[next(SIGNS.length)]!;
        width += widthOf(s);
        if (width >= columns) break;
        text += s;
      }
      return text;
    };
    const lines = Array.from({ length: 1 + next(rows - 1) }, (_, i) => (last?.lines[i] !== undefined && next(3) > 0 ? last.lines[i]! : line()));
    const row = next(lines.length);
    // Not in the middle of a wide sign: the input line never puts it there.
    let column = 0;
    const stop = next(columns);
    for (const s of new Intl.Segmenter().segment(lines[row]!.replace(/\u001b\[[\d;]*m/g, ""))) if (column + widthOf(s.segment) <= stop) column += widthOf(s.segment); else break;
    return { lines, cursor: { row, column } };
  };
  const cells = (f: FakeTerminal): string => JSON.stringify(f.picture().map((r) => r.map((c) => (c.sign === " " ? " " : `${c.sign}|${c.codes.split(";").sort().join(";")}`))));

  it("look like drawn from the start, after 1,500 changes", () => {
    const next = numbers(7);
    for (let round = 0; round < 60; round++) {
      const [columns, rows] = [8 + next(40), 3 + next(12)];
      const f = new FakeTerminal(columns, rows);
      const s = screenOn(f);
      let last: Frame | undefined;
      for (let i = 0; i < 25; i++) {
        last = frame(next, columns, rows, last);
        s.draw(last);
      }
      // The old frame may have moved up when a longer one came: compare from its first line on.
      const fresh = new FakeTerminal(columns, rows);
      screenOn(fresh).draw(last!);
      const top = f.cursor.y - last!.cursor!.row;
      const shown = f.picture().slice(top);
      expect(cells({ picture: () => shown } as unknown as FakeTerminal)).toBe(cells({ picture: () => fresh.picture().slice(0, rows - top) } as unknown as FakeTerminal));
      expect(f.cursor.x).toBe(fresh.cursor.x);
      expect(f.unknown).toEqual([]);
    }
  });

  it.each([["as this code", false], ["by their parts, as many do", true]])("have every sign in its place where the terminal measures emoji %s", (_, oldEmoji) => {
    const next = numbers(13);
    for (let round = 0; round < 60; round++) {
      const [columns, rows] = [8 + next(40), 3 + next(12)];
      const f = new FakeTerminal(columns, rows, { oldEmoji });
      const s = screenOn(f);
      let last: Frame | undefined;
      for (let i = 0; i < 25; i++) {
        last = frame(next, columns, rows, last);
        s.draw(last);
        const top = f.cursor.y - last.cursor!.row;
        const lost = last.lines.flatMap((line, y) => {
          let x = 0;
          return signs(withoutColour(line)).filter((sign) => {
            const there = f.picture()[top + y]?.[x]?.sign;
            x += signWidth(sign);
            return isSure(sign) && there !== sign;
          });
        });
        expect(lost).toEqual([]);
        expect(f.cursor.x).toBe(last.cursor!.column);
        expect(f.wraps).toBe(true);
      }
      expect(f.unknown).toEqual([]);
    }
  });

  it("stay whole when the size changes between them", () => {
    const next = numbers(11);
    for (const reflows of [true, false]) {
      for (let round = 0; round < 40; round++) {
        const f = new FakeTerminal(40, 14, { reflows });
        f.output.write("before\r\n");
        const s = screenOn(f, reflows);
        let last = frame(next, 40, 6);
        s.draw(last);
        for (let i = 0; i < 12; i++) {
          f.resize(20 + next(40), 12 + next(6));
          last = frame(next, 20, 3, last);
          s.draw({ ...last, lines: last.lines.map((l) => (widthOf(l) < f.columns ? l : "")).slice(0, 5), cursor: { row: 0, column: 0 } });
        }
        s.leave(["done"]);
        // Nothing of any frame is left, and nothing of the text before it is lost.
        expect(f.text()).toEqual(["before", "done"]);
      }
    }
  });
});

describe("parts", () => {
  const colourless = (lines: string[]): string[] => lines.map((l) => l.replace(/\u001b\[[\d;]*m/g, ""));
  const colourCodes = (line: string): string[] => [...line.matchAll(/\u001b\[([\d;]*)m/g)].map((m) => m[1]!);

  it("draws a box with a title and the first note that has room", () => {
    expect(box(BARE, ["x"], 24, { title: "Title", notes: ["a longer note", "note"] })[0]).toBe("╭─ Title ─────── note ─╮");
    expect(box(BARE, ["x"], 24, { title: "Title", notes: ["a longer note"] })[0]).toBe("╭─ Title ──────────────╮");
    expect(box(BARE, ["one", "日本"], 24, { title: "Title", notes: ["note"] })).toEqual(["╭─ Title ─────── note ─╮", "│ one                  │", "│ 日本                 │", "╰──────────────────────╯"]);
    expect(box(PLAIN, ["x"], 9)).toEqual(["┌───────┐", "│ x     │", "└───────┘"]);
    expect(box(ASCII, ["x"], 9)).toEqual(["+-------+", "| x     |", "+-------+"]);
    // Too narrow for a frame: the text alone.
    expect(box(BARE, ["long text"], 6)).toEqual(["long …"]);
  });

  it.each([8, 9, 12, 20, 40])("keeps every line of a box %i columns wide", (width) => {
    for (const o of [{}, { title: "A title that is long" }, { title: "日本", notes: ["a note"] }, { notes: ["only a note", "a note"] }]) {
      expect(box(COLOUR, ["short", "a line that is far too long for this box, 日本語"], width, o).map(widthOf)).toEqual(Array.from({ length: 4 }, () => width));
    }
  });

  it("sets blocks and columns next to each other", () => {
    expect(beside(["ab", "c"], ["1", "", "3"], 4)).toEqual(["ab  1", "c", "    3"]);
    expect(table([["a", "one"], ["bbb", "two"], ["日本", "a long text"]], 12)).toEqual(["a     one", "bbb   two", "日本  a lon…"]);
  });

  it("moves the end of a bar in parts of a column", () => {
    const shown = Array.from({ length: 9 }, (_, i) => bar(BARE, i, 32, 4));
    expect(shown).toEqual(["····", "▏···", "▎···", "▍···", "▌···", "▋···", "▊···", "▉···", "█···"]);
    expect(bar(BARE, 32, 32, 4)).toBe("████");
    expect(bar(BARE, 40, 32, 4)).toBe("████");
    expect(bar(BARE, 0, 0, 4)).toBe("····");
    expect(bar(PLAIN, 1, 8, 4)).toBe("▌···");
    expect(bar(ASCII, 3, 8, 8)).toBe("###.....");
  });

  it("moves a beam along the top edge of a box only while the light runs", () => {
    const edge = `╭${"─".repeat(28)}╮`;
    expect(box(BARE, ["x"], 30, { style: "brand", light: 0.5 })[0]).toBe(box(BARE, ["x"], 30, { style: "brand" })[0]);
    const still = box(COLOUR, ["x"], 30, { style: "brand" })[0]!;
    const lit = box(COLOUR, ["x"], 30, { style: "brand", light: 0.5 })[0]!;
    expect(colourless([lit])).toEqual([edge]);
    expect(colourless([still])).toEqual([edge]);
    expect(widthOf(lit)).toBe(30);
    expect(new Set(colourCodes(still).filter((c) => c.startsWith("38;2")))).toEqual(new Set(["38;2;149;116;255"]));
    expect(new Set(colourCodes(lit).filter((c) => c.startsWith("38;2"))).size).toBeGreaterThan(3);
    // The light travels with the number.
    expect(box(COLOUR, ["x"], 30, { style: "brand", light: 0.2 })[0]).not.toBe(box(COLOUR, ["x"], 30, { style: "brand", light: 0.8 })[0]);
    // A question has the accent border.
    expect(colourless([box(COLOUR, ["x"], 30, { style: "accent", light: 0.5 })[0]!])).toEqual([edge]);
    // 16 colours keep the named colour and have no beam.
    const low = box(terminal(80, { WT_SESSION: "1", FORCE_COLOR: "1" }), ["x"], 30, { style: "brand", light: 0.5 })[0]!;
    expect(low).not.toContain("38;");
    expect(colourless([low])).toEqual([edge]);
    // Narrow boxes still fit and keep their text.
    for (const width of [8, 9, 12, 20]) {
      for (const style of ["brand", "accent"] as const) {
        const a = box(COLOUR, ["short", "a line that is far too long for this box, 日本語"], width, { style, light: 0.5 });
        expect(a.map(widthOf)).toEqual(Array.from({ length: 4 }, () => width));
        expect(colourless(a)).toEqual(colourless(box(BARE, ["short", "a line that is far too long for this box, 日本語"], width, { style })));
      }
    }
  });

  it("colours a bar from pink to purple without recolouring the cells it has", () => {
    const cells = (text: string): { sign: string; code: string }[] => {
      let code = "";
      const out: { sign: string; code: string }[] = [];
      for (const part of text.split(/(\u001b\[[\d;]*m)/)) {
        if (part.startsWith("\u001b[")) {
          const c = part.slice(2, -1);
          code = c === "39" || c === "0" ? "" : c;
        } else for (const sign of signs(part)) out.push({ sign, code });
      }
      return out;
    };
    const shown = cells(bar(COLOUR, 24, 60, 10));
    expect(shown.map((c) => c.sign).join("")).toBe(bar(BARE, 24, 60, 10));
    const filled = shown.filter((c) => c.sign !== "·");
    expect(filled.length).toBe(4);
    expect(new Set(filled.map((c) => c.code)).size).toBeGreaterThan(2);
    // A cell keeps its colour when the bar grows: the colours follow the column.
    const early = cells(bar(COLOUR, 20, 60, 10));
    expect(early.slice(0, 4).map((c) => c.code)).toEqual(filled.map((c) => c.code));
    // 16 colours use the brand style.
    const low = bar(terminal(80, { WT_SESSION: "1", FORCE_COLOR: "1" }), 24, 60, 10);
    expect(low).toContain("\u001b[95m");
    expect(low).not.toContain("38;");
    // Narrow bars and no colour.
    for (const width of [1, 2, 4, 8]) {
      expect(widthOf(bar(COLOUR, 3, 8, width))).toBe(width);
      expect(withoutColour(bar(COLOUR, 3, 8, width))).toBe(bar(BARE, 3, 8, width));
    }
  });

  it("shows the chosen row as a pill in reverse video and keeps the hit marks", () => {
    const rows = [{ name: "/gate", help: "compare every public function", hits: [1, 2] }, { name: "/plan", help: "list what the port needs" }];
    const plain = list(BARE, rows, { chosen: 0, height: 2, width: 50 });
    expect(plain[0]).toBe("❯ /gate  compare every public function");
    const shown = list(COLOUR, rows, { chosen: 0, height: 2, width: 50 });
    expect(shown.map(withoutColour)).toEqual(plain);
    expect(shown[0]!.startsWith("\u001b[1m\u001b[38;2;224;91;184m❯")).toBe(true);
    expect(shown[0]).toMatch(/\u001b\[7m/);
    expect(shown[1]).not.toMatch(/\u001b\[7m/);
    // The hits stay bold inside the pill, the other letters do not.
    const f = new FakeTerminal(60, 4);
    f.output.write(shown.join("\r\n"));
    expect(f.codesOf("gate")).toMatch(/(^|;)1(;|$)/);
    expect(f.codesOf("gate")).toMatch(/(^|;)7(;|$)/);
    expect(f.codesOf("te")).not.toMatch(/(^|;)1(;|$)/);
    expect(f.codesOf("te")).toMatch(/(^|;)7(;|$)/);
    // 16 colours reverse the label too.
    const low = list(terminal(80, { WT_SESSION: "1", FORCE_COLOR: "1" }), rows, { chosen: 0, height: 2, width: 50 });
    expect(low[0]).toContain("\u001b[7m");
    expect(low[0]).not.toContain("38;");
    // Narrow rows keep the chosen row and the width.
    for (const width of [12, 20]) {
      const narrow = list(COLOUR, rows, { chosen: 0, height: 2, width });
      expect(narrow.every((l) => widthOf(l) <= width)).toBe(true);
      expect(narrow.map(withoutColour)).toEqual(list(BARE, rows, { chosen: 0, height: 2, width }));
      expect(withoutColour(narrow[0]!)).toMatch(/^❯ /);
    }
  });

  it("lights the blocks of the working mark in turn and tells the time", () => {
    expect(Array.from({ length: 4 }, (_, i) => mark(BARE, i * 80))).toEqual([..."▘▝▗▖"]);
    expect(mark(BARE, 320)).toBe("▘");
    expect(new Set(Array.from({ length: 4 }, (_, i) => withoutColour(mark(COLOUR, i * 80)))).size).toBe(4);
    // Each block takes its own colour of the gradient.
    expect(new Set(Array.from({ length: 4 }, (_, i) => mark(COLOUR, i * 80))).size).toBe(4);
    // ASCII signs get a lit and an unlit ASCII block.
    expect(withoutColour(mark(ASCII, 0))).toBe("#");
    expect(withoutColour(mark(ASCII, 80))).toBe(".");
    expect([400, 6_449, 59_900, 60_000, 187_000].map((ms) => duration(ms))).toEqual(["0.4 s", "6.4 s", "59.9 s", "1 min 00 s", "3 min 07 s"]);
    expect(duration(6_949, false)).toBe("6 s");
  });

  it("keeps the chosen row of a long list in sight", () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ name: `row ${i}`, help: "help" }));
    for (let chosen = 0; chosen < 30; chosen++) {
      const shown = colourless(list(COLOUR, rows, { chosen, height: 7, width: 40 }));
      expect(shown).toHaveLength(7);
      expect(shown.filter((l) => l.startsWith("❯"))).toEqual([expect.stringContaining(`row ${chosen}`)]);
      expect(firstRow(chosen, 7, 30)).toBe(Math.min(23, Math.max(0, chosen - 3)));
    }
    expect(list(BARE, [{ name: "日本語テキスト", help: "x" }], { height: 3, width: 12 })).toEqual(["  日本語テ… "]);
  });
});

describe("the logo", () => {
  it.each(["large", "small"] as const)("keeps its width while the light runs over it (%s)", (size) => {
    const still = logo(BARE, size, 90);
    expect(still).toHaveLength(LOGO[size].rows);
    for (let light = 0; light <= 1; light += 0.05) {
      expect(logo(COLOUR, size, 90, light).map((l) => l.replace(/\u001b\[[\d;]*m/g, ""))).toEqual(still);
      expect(Math.max(...still.map(widthOf))).toBeLessThanOrEqual(90);
    }
  });

  it("needs only signs that the terminal has", () => {
    expect(logo(ASCII, "large", 80).join("")).toMatch(/^[ #/]+$/);
    expect(logo(PLAIN, "large", 80).join("")).toMatch(/^[ █/]+$/);
  });

  it("uses only the colours that the terminal has", () => {
    const codes = (env: NodeJS.ProcessEnv): string => [...new Set(logo(terminal(80, { WT_SESSION: "1", ...env }), "large", 80, 0.5).join("").match(/\u001b\[\d+(;\d)?/g))].join(" ");
    expect(codes({ FORCE_COLOR: "3" })).toBe("\u001b[38;2 \u001b[39");
    expect(codes({ FORCE_COLOR: "2" })).toBe("\u001b[38;5 \u001b[39");
    expect(codes({ FORCE_COLOR: "1" })).toBe("\u001b[95 \u001b[39 \u001b[90");
    expect(codes({ FORCE_COLOR: "0" })).toBe("");
  });

  it("has a glossy gradient and a bright sweep that only runs with the light", () => {
    const dark = logo(COLOUR, "large", 80);
    const plain = logo(BARE, "large", 80);
    expect(dark.map(withoutColour)).toEqual(plain);
    const cells = dark.flatMap(rgbOf).filter((c) => c.sign === "█");
    expect(new Set(cells.map((c) => c.rgb!.join(","))).size).toBeGreaterThan(20);
    // The top edge catches the light from above and is lighter than the pixel under it.
    const top = rgbOf(dark[0]!)[0]!.rgb!;
    const under = rgbOf(dark[1]!)[0]!.rgb!;
    expect(top[1]! + top[2]!).toBeGreaterThan(under[1]! + under[2]!);
    // A bright core appears only while the light runs.
    const brightest = (lines: readonly string[]): number => Math.max(...lines.flatMap(rgbOf).filter((c) => c.rgb !== undefined).map((c) => c.rgb![1]));
    expect(brightest(dark)).toBeLessThan(200);
    const lit = logo(COLOUR, "large", 80, 0.5);
    expect(brightest(lit)).toBeGreaterThan(220);
    expect(lit.map(withoutColour)).toEqual(plain);
    // Narrow sizes keep their width and their gradient.
    for (const [size, width] of [["small", 25], ["large", 50], ["large", 80]] as const) {
      const lines = logo(COLOUR, size, width);
      expect(Math.max(...lines.map(widthOf))).toBeLessThanOrEqual(width);
      expect(new Set(lines.flatMap(rgbOf).filter((c) => c.sign !== " ").map((c) => c.rgb!.join(","))).size).toBeGreaterThan(4);
    }
    // No colour: plain signs only.
    expect(logo(BARE, "large", 80).join("")).not.toContain("\u001b");
  });
});
