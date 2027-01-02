// The home screen as lines, for every size of a terminal: a line that is too
// wide or a frame that is too high would scroll and leave old text behind.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { offerOf, starterOffer } from "../src/tui/offer.js";
import { STARTERS, TAGLINES } from "../src/tui/starters.js";
import { type Terminal, terminalOf } from "../src/tui/terminal.js";
import { widthOf, withoutColour } from "../src/tui/text.js";
import { HOME_COMMANDS } from "../src/tui/table.js";
import { type HomeState, breakpointOf, helpLines, homeFrame, planOf, topOf } from "../src/tui/view.js";
import { FakeTerminal } from "./tui-fake-terminal.js";

const terminal = (columns: number, rows: number, env: NodeJS.ProcessEnv = { WT_SESSION: "1" }, language = "en"): Terminal =>
  terminalOf({ isTTY: true, columns, rows }, env, "win32", "10.0.26100", () => language);
const ascii = (columns: number, rows: number): Terminal => terminal(columns, rows, { NO_COLOR: "1" }, "ja");
const bare = (columns: number, rows: number): Terminal => terminal(columns, rows, { WT_SESSION: "1", NO_COLOR: "1" });

const known = [["typescript", "TypeScript"], ["go", "Go"], ["rust", "Rust"], ["csharp", "C#"]].map(([id, name]) => ({ id: id!, name: name! }));
const STATE: HomeState = {
  version: "0.3.0-beta.6",
  folder: "~/work/projects/customers/online-shop",
  facts: {
    holds: "TypeScript package, 1,240 files, and 312 in Python",
    languages: [{ id: "typescript", name: "TypeScript" }, { id: "python", name: "Python" }, { id: "go", name: "Go" }],
    ports: [{ folder: "go-port", language: "Go" }],
    configs: ["rewa.app.json"],
    known,
    ready: ["typescript", "go", "rust"],
  },
  first: true,
  opened: false,
  field: { text: "", at: 0 },
  rows: HOME_COMMANDS.map((c) => ({ name: `/${c.name}`, help: c.help })),
  hints: ["a long hint that says what can be typed here", "a hint", "h"],
};
const STATES: [string, Partial<HomeState>][] = [
  ["first", {}],
  ["nothing known yet", { facts: {} }],
  ["nothing will be known", { facts: { over: true } }],
  ["no compiler", { facts: { holds: "x", known, ready: [] } }],
  ["list open", { opened: true, chosen: 5, field: { text: "/", at: 1 } }],
  ["question", { opened: true, question: "Which language should it become?", chosen: 0, rows: [{ name: "Rust", help: "ready here" }] }],
  ["long text", { opened: true, field: { text: "日本語 and more ".repeat(20), at: 40 }, rows: [], empty: "There is no such command. ".repeat(6) }],
  ["note", { note: { style: "warn", text: "A note that says what is wrong and what to do about it. ".repeat(3) } }],
  ["later", { first: false }],
  ["later with a list", { first: false, opened: true, chosen: 11, field: { text: "/", at: 1 }, instead: "/gate" }],
];
const SIZES = [1, 2, 3, 5, 8, 12, 13, 19, 20, 29, 30, 31, 39, 40, 41, 59, 60, 61, 69, 70, 79, 80, 81, 100, 101, 132, 250];
const HEIGHTS = [1, 2, 3, 4, 5, 6, 7, 8, 10, 13, 14, 20, 23, 24, 25, 28, 29, 30, 50, 80];

describe("every size", () => {
  it.each(STATES)("fits without scrolling (%s)", (_, change) => {
    for (const make of [terminal, ascii]) {
      for (const columns of SIZES) {
        for (const rows of HEIGHTS) {
          const { lines, cursor } = homeFrame({ ...STATE, ...change }, make(columns, rows));
          const at = `${columns}x${rows}`;
          // The last column and the last row stay free: a sign there can scroll the screen.
          expect(Math.max(...lines.map(widthOf)), at).toBeLessThanOrEqual(Math.max(0, columns - 1));
          expect(lines.length, at).toBeLessThanOrEqual(Math.max(1, rows - 1));
          expect(cursor!.row, at).toBeLessThan(lines.length);
          expect(cursor!.column, at).toBeLessThan(Math.max(1, columns));
        }
      }
    }
  });

  it("keeps its height while a person types", () => {
    for (const columns of SIZES) {
      for (const rows of HEIGHTS) {
        const heights = STATES.filter(([, s]) => s.first === undefined).map(([, s]) => homeFrame({ ...STATE, ...s }, terminal(columns, rows)).lines.length);
        expect(new Set(heights).size, `${columns}x${rows}`).toBe(1);
      }
    }
  });
});

describe("the space", () => {
  it("goes to the picture only when the list has room", () => {
    const first = { first: true, opened: false };
    expect(planOf(bare(100, 30), first)).toMatchObject({ breakpoint: "wide", logo: "large", facts: true, list: 7, gap: true, framed: true, footer: true });
    expect(planOf(bare(80, 24), first)).toMatchObject({ breakpoint: "medium", logo: "small", facts: true, list: 5, gap: false, footer: true });
    expect(planOf(bare(110, 14), first)).toMatchObject({ logo: "line", facts: true, list: 3, gap: false });
    expect(planOf(bare(40, 24), first)).toMatchObject({ breakpoint: "narrow", logo: "line", facts: true });
    expect(planOf(ascii(80, 24), first)).toMatchObject({ logo: "line" });
    expect(planOf(bare(100, 30), { first: false, opened: false })).toMatchObject({ list: 0, margin: 0, framed: true });
    // A tall screen shows every command, also the commands of the screen itself, and no empty row below them.
    expect(planOf(bare(100, 40), first).list).toBe(HOME_COMMANDS.length + 5);
  });

  it("goes to the list and not to a frame on a low screen", () => {
    for (const first of [true, false]) {
      for (let rows = 4; rows <= 12; rows++) {
        const { lines } = homeFrame({ ...STATE, first, opened: true, chosen: 0, field: { text: "/", at: 1 } }, bare(100, rows));
        expect(lines.filter((l) => /[❯ ] \/[a-z]/.test(l)).length, `${rows} rows`).toBeGreaterThanOrEqual(Math.min(3, rows - 3));
        expect(planOf(bare(100, rows), { first, opened: true }).framed, `${rows} rows`).toBe(rows >= (first ? 8 : 9));
      }
    }
  });

  it("lines up the list and the keys with the text in the frame", () => {
    const { lines } = homeFrame({ ...STATE, opened: true, chosen: 0, field: { text: "/r", at: 2 } }, bare(100, 30));
    const input = lines.find((l) => l.includes("│ ❯ /r"))!;
    const chosen = lines.find((l) => l.includes("❯ /rewrite"))!;
    expect(chosen.indexOf("❯")).toBe(input.indexOf("❯"));
    // The key line sits above the status footer.
    const keys = lines.at(-2)!;
    expect(keys.search(/\S/)).toBe(input.indexOf("❯"));
    // The count ends below the end of the text in the frame.
    expect(widthOf(keys)).toBe(widthOf(input) - 2);
    expect(lines.at(-1)!).toContain("~");
  });

  it("is two columns when there is room, else one", () => {
    const wide = topOf(STATE, bare(100, 30)).join("\n");
    expect(wide).toMatch(/This folder ─+ {3}What REWA sees ─+/);
    const narrow = topOf(STATE, bare(60, 30)).join("\n");
    expect(narrow).not.toContain("This folder");
    expect(narrow).toContain("Port: go-port (Go)");
    expect(narrow).toContain("Languages: TypeScript, Python, Go");
  });
});

describe("the look", () => {
  const BRAND = "38;2;149;116;255";
  const ACCENT = "38;2;224;91;184";
  const BOLD = /(^|;)1(;|$)/;
  const DIM = /(^|;)2(;|$)/;
  const REVERSE = /(^|;)7(;|$)/;
  const shown = (state: HomeState, t: Terminal): FakeTerminal => {
    const f = new FakeTerminal(t.columns, t.rows);
    f.output.write(homeFrame(state, t).lines.join("\r\n"));
    return f;
  };

  it("sets the sections apart with brand headings, a bold path and a framed input line", () => {
    const f = shown(STATE, terminal(100, 30));
    expect(f.codesOf("This folder")).toMatch(BOLD);
    expect(f.codesOf("This folder")).toContain(BRAND);
    expect(f.codesOf("What REWA sees")).toContain(BRAND);
    expect(f.codesOf("~/work")).toMatch(BOLD);
    expect(f.codesOf("Rewrite software in another")).toContain(BRAND);
    // The input line has a brand frame and a bold accent pointer; its hint is quiet.
    expect(f.codesOf("╭")).toContain(BRAND);
    expect(f.codesOf("❯")).toMatch(BOLD);
    expect(f.codesOf("❯")).toContain(ACCENT);
    expect(f.codesOf("a long hint")).toMatch(DIM);
    // The keys stand out from what they do.
    expect(f.codesOf("commands")).toMatch(DIM);
    const keyRow = f.picture()[f.rowOf("commands")]!;
    expect(keyRow.find((c) => c.sign === "/")!.codes).toContain(BRAND);
  });

  it("marks a question with the accent border and a bold title", () => {
    const ask: HomeState = { ...STATE, opened: true, question: "Which language should it become?", asker: "/rewrite", chosen: 0, rows: [{ name: "Rust", help: "ready here" }] };
    const f = shown(ask, terminal(100, 30));
    expect(f.codesOf("╭")).toContain(ACCENT);
    expect(f.codesOf("Which language")).toMatch(BOLD);
    expect(f.codesOf("Which language")).toContain(ACCENT);
    // The chosen answer is a reversed pill.
    expect(f.codesOf("Rust  ready here")).toMatch(REVERSE);
    expect(f.codesOf("Rust  ready here")).toContain(ACCENT);
    expect(f.codesOf("/rewrite")).toMatch(DIM);
  });

  it("colours the help headings and names too", () => {
    const f = new FakeTerminal(100, 60);
    f.output.write(helpLines(HOME_COMMANDS, terminal(100, 30)).join("\r\n"));
    expect(f.codesOf("Commands")).toMatch(BOLD);
    expect(f.codesOf("Commands")).toContain(BRAND);
    expect(f.codesOf("/rewrite")).toContain(BRAND);
  });

  it("writes no colour with NO_COLOR, and only named colours in 16 colours", () => {
    const plain = homeFrame({ ...STATE, light: 0.5 }, bare(100, 30)).lines.join("\n");
    expect(plain).not.toContain("\u001b");
    expect(plain).toContain("This folder");
    expect(plain).toContain("❯");
    const low = homeFrame(STATE, terminal(100, 30, { WT_SESSION: "1", FORCE_COLOR: "1" })).lines.join("\n");
    expect(low).not.toContain("38;");
    expect(low).toContain("\u001b[95m");
    expect(low).toContain("\u001b[90m");
    // ASCII terminals still get plain ASCII signs.
    const asciiText = homeFrame({ ...STATE, light: 0.5 }, ascii(80, 24)).lines.join("\n");
    expect(asciiText).toMatch(/^[\n -~]*$/);
  });

  it("keeps every line inside a narrow or wide terminal while the beam runs", () => {
    for (const [columns, rows] of [[8, 4], [20, 10], [40, 24], [60, 20], [80, 24], [132, 40]] as const) {
      const t = terminal(columns, rows);
      const still = withoutColour(homeFrame(STATE, t).lines.join("\n"));
      for (const light of [0.2, 0.5, 0.8]) {
        const { lines } = homeFrame({ ...STATE, light }, t);
        expect(Math.max(...lines.map(widthOf))).toBeLessThanOrEqual(Math.max(0, columns - 1));
        expect(lines.length).toBeLessThanOrEqual(Math.max(1, rows - 1));
        expect(withoutColour(lines.join("\n"))).toBe(still);
      }
    }
  });
});

describe("what it says", () => {
  const text = (change: Partial<HomeState>, t = bare(100, 30)): string => homeFrame({ ...STATE, ...change }, t).lines.join("\n");

  it("tells of the files, the languages, the ports, the configs and an open rewrite", () => {
    const all = text({ facts: { ...STATE.facts, open: "Rust" } });
    expect(all).toContain("TypeScript package, 1,240 files");
    expect(all).toContain("Languages: TypeScript, Python, Go");
    expect(all).toContain("Port: go-port (Go)");
    expect(all).toContain("Config: rewa.app.json");
    expect(all).toContain("A rewrite in Rust is open: /status");
  });

  it("calls a port likely when the folder only looks like one", () => {
    const ports = [{ folder: "engine", language: "Rust", maybe: true as const }];
    expect(text({ facts: { ...STATE.facts, ports } })).toContain("Likely port: engine (Rust)");
    const both = text({ facts: { ...STATE.facts, ports: [...STATE.facts.ports!, ...ports] } });
    expect(both).toContain("Port: go-port (Go) · likely: engine (Rust)");
  });

  it("says in the footer when no compiler is ready", () => {
    expect(text({ facts: { holds: "x", known, ready: [] } })).toContain("ready: none");
  });

  it("leaves out what never became known once the picture stays for good", () => {
    expect(topOf({ ...STATE, facts: {} }, bare(100, 30)).join("\n")).toContain("Looking at the folder");
    expect(topOf({ ...STATE, facts: {} }, bare(100, 30), true).join("\n")).not.toContain("Looking");
  });

  it.each([[100], [60]])("leaves no heading over nothing and no second empty line for good (%i columns)", (columns) => {
    const kept = (facts: HomeState["facts"]): string[] => topOf({ ...STATE, facts }, bare(columns, 30), true).slice(-3);
    for (const facts of [{ holds: "x" }, { holds: "x", known, ready: ["go"] }]) {
      const lines = kept(facts);
      expect(lines.at(-1)).toBe("");
      expect(lines.at(-2)!.trim()).not.toBe("");
    }
    const unknown = topOf({ ...STATE, facts: { holds: "x" } }, bare(columns, 30), true);
    expect(unknown.join("\n")).not.toContain("Ready");
    expect(unknown.at(-2)!.trim()).toMatch(/x$/);
    // While the screen is open its height stays, whatever becomes known.
    expect(topOf({ ...STATE, facts: { over: true } }, bare(columns, 30))).toHaveLength(topOf(STATE, bare(columns, 30)).length);
    expect(topOf({ ...STATE, facts: { over: true } }, bare(columns, 30)).join("\n")).not.toContain("Ready");
  });

  it("names only keys that do something now", () => {
    const keys = (change: Partial<HomeState>): string => homeFrame({ ...STATE, ...change }, bare(100, 30)).lines.at(-2)!.trim();
    expect(keys({})).toMatch(/^\/ commands {3}ctrl\+p palette {3}ctrl\+d leave +5 more ↓$/);
    expect(keys({ first: false })).toBe("/ commands   ctrl+p palette   ↑ last command   ctrl+d leave");
    expect(keys({ chosen: 0 })).toMatch(/^↑↓ choose {3}enter run {3}tab complete {3}esc close +1 of 12$/);
    expect(keys({ question: "Q", chosen: 0 })).toContain("enter take it   esc go back");
    expect(keys({ field: { text: "/gaet", at: 5 }, rows: [], instead: `/gate --port-dir ${"long/".repeat(20)}` })).toBe("enter take /gate   esc clear");
    expect(homeFrame({ ...STATE, chosen: 0 }, ascii(80, 24)).lines.at(-2)!.trim()).toMatch(/^up\/down choose/);
  });

  it("names the command that asks and what it has so far", () => {
    const ask = { opened: true, question: "Run the code of both sides here?", asker: "/gate --port-dir go-port", chosen: 0 };
    expect(text(ask)).toMatch(/╭─ Run the code of both sides here\? ─+ \/gate --port-dir go-port ─╮/);
    // The question is more important.
    expect(text(ask, bare(60, 30))).toMatch(/╭─ Run the code of both sides here\? ─+╮/);
  });

  it("says in every width what REWA does, never half of it", () => {
    for (let columns = 26; columns < 120; columns++) {
      const t = bare(columns, 30);
      const lines = topOf(STATE, t);
      if (planOf(t, { first: true, opened: false }).logo === "line") {
        expect(lines[0]).toContain("REWA");
        continue;
      }
      const says = lines.find((l) => l.includes("Rewrite"))!.replace(STATE.version, "").trim();
      expect([...TAGLINES]).toContain(says);
    }
  });

  it("shows the hint that fits", () => {
    const input = (columns: number): string => homeFrame(STATE, bare(columns, 24)).lines.find((l) => l.includes("❯"))!;
    expect(input(100)).toContain("what can be typed here");
    expect(input(30)).toContain("a hint");
    expect(input(8)).toBe("❯ h");
  });

  it("uses only ASCII signs where the terminal has no others", () => {
    const t = ascii(100, 30);
    for (const [, change] of STATES.filter(([name]) => name !== "long text")) {
      expect([...homeFrame({ ...STATE, ...change }, t).lines, ...helpLines(HOME_COMMANDS, t)].join("\n")).toMatch(/^[\n -~]*$/);
    }
  });
});

describe("the layouts", () => {
  const rows = offerOf("/", HOME_COMMANDS, STATE.facts).items;
  const state: HomeState = { ...STATE, rows, chosen: 0, opened: true, field: { text: "/", at: 1 } };
  const frame = (columns: number, height: number): string => homeFrame(state, bare(columns, height)).lines.join("\n");

  it("fits the four snapshot sizes without overflow", () => {
    for (const [columns, height] of [[80, 24], [100, 30], [60, 20], [40, 20]] as const) {
      const lines = homeFrame(state, bare(columns, height)).lines;
      expect(Math.max(...lines.map(widthOf))).toBeLessThanOrEqual(columns - 1);
      expect(lines.length).toBeLessThanOrEqual(height - 1);
    }
  });

  it("keeps the snapshot at 80x24", () => {
    expect(frame(80, 24)).toMatchInlineSnapshot(`
      "
        █▀▀▀▄ █▀▀▀▀ █     █ ▄▀▀▀▄      ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱
        █▄▄▄▀ █▄▄▄  █  ▄  █ █▄▄▄█     ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱
        █ ▀▄  █     █▄▀ ▀▄█ █   █    ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱
        ▀   ▀ ▀▀▀▀▀ ▀     ▀ ▀   ▀   ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱

        Rewrite in another language and compare.                         0.3.0-beta.6

        This folder ───────────────────────   What REWA sees ────────────────────────
        …ork/projects/customers/online-shop   Port: go-port (Go)
        TypeScript package, 1,240 files, a…   Config: rewa.app.json
        Languages: TypeScript, Python, Go

        ╭───────────────────────────────────────────────────────────────────────────╮
        │ ❯ /                                                                       │
        ╰───────────────────────────────────────────────────────────────────────────╯
          Rewrite ───────────────────────────────────────────────────────────────────
          ❯ /rewrite  (/rw)  --to <language>  rewrite this project in another langua…
            /plan     (/pl)  --pair <pair>  list what the port needs, before you wri…
            /status   (/st)  how far the rewrite is
          Verify ────────────────────────────────────────────────────────────────────
          ↑↓ choose   enter run   tab complete   esc close                  1 of 18
        ~/work/projects/customers/online-shop · REWA 0.3.0-beta.6 · no rewrite · rea…"
    `);
  });

  it("keeps the snapshot at 100x30", () => {
    expect(frame(100, 30)).toMatchInlineSnapshot(`
      "
        ████████    ██████████  ██          ██    ██████           ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██      ██  ██          ██          ██  ██      ██        ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██      ██  ██          ██          ██  ██      ██       ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ████████    ████████    ██    ██    ██  ██████████      ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██  ██      ██          ██  ██  ██  ██  ██      ██     ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██    ██    ██          ████      ████  ██      ██    ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██      ██  ██████████  ██          ██  ██      ██   ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱

        Rewrite software in another language and check that it behaves the same.             0.3.0-beta.6

        This folder ─────────────────────────────────   What REWA sees ──────────────────────────────────
        ~/work/projects/customers/online-shop           Port: go-port (Go)
        TypeScript package, 1,240 files, and 312 in …   Config: rewa.app.json
        Languages: TypeScript, Python, Go

        ╭───────────────────────────────────────────────────────────────────────────────────────────────╮
        │ ❯ /                                                                                           │
        ╰───────────────────────────────────────────────────────────────────────────────────────────────╯
          Rewrite ───────────────────────────────────────────────────────────────────────────────────────
          ❯ /rewrite  (/rw)  --to <language>  rewrite this project in another language, package by packa…
            /plan     (/pl)  --pair <pair>  list what the port needs, before you write it
            /status   (/st)  how far the rewrite is
          Verify ────────────────────────────────────────────────────────────────────────────────────────
            /gate     (/g)  --port-dir <folder>  compare every public function of a port with the origin…
            /measure  (/m)  --config <file>  time, memory and size of the port next to the original

          ↑↓ choose   enter run   tab complete   esc close                                      1 of 18
        ~/work/projects/customers/online-shop · REWA 0.3.0-beta.6 · no rewrite · ready: TypeScript, Go, …"
    `);
  });

  it("keeps the snapshot at 60x20", () => {
    expect(frame(60, 20)).toMatchInlineSnapshot(`
      " REWA ╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱ 0.3.0-beta.6

       …tomers/online-shop · TypeScript package, 1,240 files, an…
       Languages: TypeScript, Python, Go
       Port: go-port (Go)
       Config: rewa.app.json


       ╭────────────────────────────────────────────────────────╮
       │ ❯ /                                                    │
       ╰────────────────────────────────────────────────────────╯
         Rewrite ────────────────────────────────────────────────
         ❯ /rewrite  (/rw)  --to <language>  rewrite this projec…
           /plan     (/pl)  --pair <pair>  list what the port ne…
           /status   (/st)  how far the rewrite is
         Verify ─────────────────────────────────────────────────

         ↑↓ choose   enter run   tab complete   esc close
       ~/work/projects/customers/online-shop · REWA 0.3.0-beta.6"
    `);
  });

  it("keeps the snapshot at 40x20", () => {
    expect(frame(40, 20)).toMatchInlineSnapshot(`
      " REWA ╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱╱ 0.3.0-beta.6

       …online-shop · TypeScript package, 1,…
       Languages: TypeScript, Python, Go · P…

       ╭────────────────────────────────────╮
       │ ❯ /                                │
       ╰────────────────────────────────────╯
         Rewrite
         ❯ /rewrite
           /plan   
           /status 
         Verify
           /gate   
           /measure
           /doctor 

         ↑↓ choose   enter run      1 of 18
       ~/work/projects/customers/online-shop"
    `);
  });

  it("uses explicit breakpoints", () => {
    expect(breakpointOf(bare(100, 30))).toBe("wide");
    expect(breakpointOf(bare(80, 24))).toBe("medium");
    expect(breakpointOf(bare(60, 20))).toBe("compact");
    expect(breakpointOf(bare(40, 20))).toBe("narrow");
  });

  it("hides the logo art below 80x24 and collapses the facts to one line each", () => {
    expect(topOf(state, bare(100, 30)).join("\n")).toContain("█");
    expect(topOf(state, bare(80, 24)).join("\n")).toContain("█▀▀▀▄");
    const compact = topOf(state, bare(60, 20));
    expect(compact.join("\n")).not.toContain("█");
    expect(compact[0]).toContain("REWA");
    const facts = compact.filter((l) => l.includes("TypeScript package") || l.includes("Port: go-port") || l.includes("Languages:"));
    expect(facts).toHaveLength(3);
    expect(facts[0]).toContain("online-shop");
    expect(facts[0]).toContain("TypeScript package");
    expect(facts[1]).toContain("Languages: TypeScript, Python, Go");
    expect(facts[2]).toContain("Port: go-port (Go)");
    const narrow = topOf(state, bare(40, 20));
    expect(narrow.join("\n")).not.toContain("█");
    expect(narrow[0]).toContain("REWA");
    expect(narrow.join("\n")).toContain("Languages: TypeScript");
  });

  it("shows the command list in one column below 60 columns", () => {
    expect(frame(60, 20)).toContain("rewrite this projec");
    const narrow = frame(40, 20);
    expect(narrow).not.toContain("rewrite this project");
    expect(narrow).toContain("/rewrite");
    expect(narrow).toContain("/gate");
  });

  it("shows the status footer and drops items from the right under 80 columns", () => {
    const items = ["cwd", "version", "rewrite", "ready"];
    const wide = homeFrame({ ...state, footerItems: items }, bare(100, 30)).lines.at(-1)!;
    expect(wide).toContain("~/work/projects/customers/online-shop");
    expect(wide).toContain("REWA 0.3.0-beta.6");
    expect(wide).toContain("no rewrite");
    expect(wide).toContain("ready: TypeScript, Go");
    const narrow = homeFrame({ ...state, footerItems: items }, bare(60, 20)).lines.at(-1)!;
    expect(narrow).toContain("~/work/projects/customers/online-shop");
    expect(narrow).toContain("REWA 0.3.0-beta.6");
    expect(narrow).not.toContain("ready:");
    expect(widthOf(narrow)).toBeLessThan(60);
    const tiny = homeFrame({ ...state, footerItems: items }, bare(40, 20)).lines.at(-1)!;
    expect(tiny).toContain("~/work/projects/customers/online-shop");
    expect(tiny).not.toContain("REWA");
  });

  it("shows chosen footer items, elapsed, and hides with an empty list or footer false", () => {
    const s: HomeState = { ...state, facts: { ...STATE.facts, open: "Go" }, footerItems: ["cwd", "rewrite", "ready", "elapsed"], elapsedMs: 1_200 };
    const line = homeFrame(s, bare(100, 30)).lines.at(-1)!;
    expect(line).toContain("rewrite: Go");
    expect(line).toContain("ready: TypeScript, Go, Rust");
    expect(line).toContain("elapsed 1.2 s");
    expect(planOf(bare(100, 30), { ...state, footerItems: [] }).footer).toBe(false);
    expect(planOf(bare(100, 30), { ...state, footer: false }).footer).toBe(false);
    const hidden = homeFrame({ ...state, footerItems: [] }, bare(100, 30)).lines;
    expect(hidden.at(-1)!.trim()).not.toContain("REWA 0.3.0-beta.6");
    expect(hidden.join("\n")).not.toContain("ready: TypeScript");
  });
});

describe("the help", () => {
  it.each([12, 20, 40, 80, 200])("shows every command with its whole text in %i columns", (columns) => {
    const lines = helpLines(HOME_COMMANDS, bare(columns, 24));
    const bald = (s: string): string => s.replace(/\s/g, "");
    for (const c of HOME_COMMANDS) expect(bald(lines.join(""))).toContain(bald(`/${c.name} ${c.help}`));
    expect(bald(lines.join(""))).toContain(bald("rewrite this in Rust: plain words work too").replace(":", ""));
    expect(Math.max(...lines.map(widthOf))).toBeLessThan(columns);
  });
});

describe("the start screen", () => {
  const START: HomeState = {
    ...STATE,
    facts: { ...STATE.facts, open: "Rust" },
    rows: starterOffer().items,
    starter: true,
    hints: ["Type /status for the rewrite in Rust, or / for a command", "or / for a command"],
  };
  const frame = (columns: number, rows: number): string => homeFrame(START, bare(columns, rows)).lines.join("\n");

  it.each([[80, 24], [120, 40]] as const)("shows the wordmark, one sentence, the facts, the starters, the input box and the footer at %ix%i", (columns, rows) => {
    const text = frame(columns, rows);
    expect(text).toContain(columns >= 100 ? "████████" : "█▀▀▀▄");
    expect(text).toContain(columns >= 100 ? TAGLINES[0] : TAGLINES[1]);
    expect(text).toContain("TypeScript package");
    expect(text).toContain("Languages: TypeScript");
    expect(text).toContain("Port: go-port (Go)");
    expect(text).toContain("Config: rewa.app.json");
    expect(text).toContain("A rewrite in Rust is open: /status");
    for (const starter of STARTERS) {
      expect(text, starter.name).toContain(starter.name);
      expect(text, starter.command).toContain(starter.command);
    }
    expect(STARTERS.length).toBeGreaterThanOrEqual(4);
    expect(STARTERS.length).toBeLessThanOrEqual(6);
    expect(text).toContain("╭");
    expect(text).toContain("❯");
    expect(text).toContain("REWA 0.3.0-beta.6");
    // The order: picture, sentence, facts, starters, input box, footer.
    const at = [
      columns >= 100 ? "████████" : "█▀▀▀▄",
      columns >= 100 ? TAGLINES[0] : TAGLINES[1],
      "This folder",
      STARTERS[0]!.name,
      "╭",
      "REWA 0.3.0-beta.6",
    ].map((part) => text.indexOf(part));
    expect(at.every((n, i) => n >= 0 && (i === 0 || n > at[i - 1]!))).toBe(true);
    // REWA is local: no model, context, credit or account rows.
    expect(text).not.toMatch(/\b(?:model|context|credits?|account|tokens?|usage)\b/i);
  });

  it("keeps the start screen at 80x24", () => {
    expect(frame(80, 24)).toMatchInlineSnapshot(`
      "
        █▀▀▀▄ █▀▀▀▀ █     █ ▄▀▀▀▄      ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱
        █▄▄▄▀ █▄▄▄  █  ▄  █ █▄▄▄█     ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱
        █ ▀▄  █     █▄▀ ▀▄█ █   █    ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱
        ▀   ▀ ▀▀▀▀▀ ▀     ▀ ▀   ▀   ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱    ╱╱╱╱

        Rewrite in another language and compare.                         0.3.0-beta.6

        This folder ───────────────────────   What REWA sees ────────────────────────
        …ork/projects/customers/online-shop   Port: go-port (Go)
        TypeScript package, 1,240 files, a…   Config: rewa.app.json
        Languages: TypeScript, Python, Go     A rewrite in Rust is open: /status

            rewrite this in another language   /rewrite
            check a port against the original  /gate
            see what tools are ready here      /doctor
            see what REWA sees in this folder  /inspect
            see how far the rewrite is         /status
        ╭───────────────────────────────────────────────────────────────────────────╮
        │ ❯ Type /status for the rewrite in Rust, or / for a command                │
        ╰───────────────────────────────────────────────────────────────────────────╯
          ↑↓ choose a starter   / commands   ctrl+p palette   ctrl+d leave
        ~/work/projects/customers/online-shop · REWA 0.3.0-beta.6 · rewrite: Rust · …"
    `);
  });

  it("keeps the start screen at 120x40", () => {
    expect(frame(120, 40)).toMatchInlineSnapshot(`
      "
        ████████    ██████████  ██          ██    ██████           ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██      ██  ██          ██          ██  ██      ██        ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██      ██  ██          ██          ██  ██      ██       ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ████████    ████████    ██    ██    ██  ██████████      ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██  ██      ██          ██  ██  ██  ██  ██      ██     ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██    ██    ██          ████      ████  ██      ██    ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱
        ██      ██  ██████████  ██          ██  ██      ██   ╱╱╱╱╱╱╱╱╱╱╱╱╱ ╱╱╱╱╱╱╱  ╱╱╱╱╱   ╱╱╱╱

        Rewrite software in another language and check that it behaves the same.              0.3.0-beta.6

        This folder ──────────────────────────────────   What REWA sees ──────────────────────────────────
        ~/work/projects/customers/online-shop            Port: go-port (Go)
        TypeScript package, 1,240 files, and 312 in P…   Config: rewa.app.json
        Languages: TypeScript, Python, Go                A rewrite in Rust is open: /status

            rewrite this in another language   /rewrite
            check a port against the original  /gate
            see what tools are ready here      /doctor
            see what REWA sees in this folder  /inspect
            see how far the rewrite is         /status
        ╭────────────────────────────────────────────────────────────────────────────────────────────────╮
        │ ❯ Type /status for the rewrite in Rust, or / for a command                                     │
        ╰────────────────────────────────────────────────────────────────────────────────────────────────╯
          ↑↓ choose a starter   / commands   ctrl+p palette   ctrl+d leave
        ~/work/projects/customers/online-shop · REWA 0.3.0-beta.6 · rewrite: Rust · ready: TypeScript, Go…"
    `);
  });

  it("shows no other product's art, glyph or phrase", async () => {
    const { startScreen } = await import("../src/toolkit-cli/help.js");
    const plain = startScreen((_, t) => t, { folder: START.folder, facts: START.facts });
    const rendered = [frame(80, 24), frame(120, 40), plain].join("\n");
    const forbidden: readonly [string, RegExp][] = [
      ["Codex prompt glyph", />_/],
      ["Codex wordmark", /OpenAI Codex/i],
      ["Codex start sentence", /To get started/i],
      ["Codex start sentence", /describe a task/i],
      ["Codex start sentence", /try one of these commands/i],
      ["Claude Code welcome art", /Welcome to Claude Code/i],
      ["Claude Code welcome art", /[✻✳❋✢]/u],
      ["Copilot trust prompt", /Do you trust/i],
      ["Copilot trust prompt", /trust the files/i],
      ["Copilot numbered choices", /^\s*[1-3][.)]\s/m],
    ];
    for (const [what, pattern] of forbidden) expect(rendered, what).not.toMatch(pattern);
    expect(rendered).not.toMatch(/Claude/i);
    for (const file of ["tui/view.ts", "tui/home.ts", "tui/offer.ts", "tui/table.ts", "tui/starters.ts", "tui/fact-words.ts", "toolkit-cli/help.ts"]) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
      for (const [what, pattern] of forbidden) expect(source, `${file}: ${what}`).not.toMatch(pattern);
    }
  });
});
