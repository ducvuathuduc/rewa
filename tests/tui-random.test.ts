// Random keys, output, facts and sizes on the home screen. After every step the
// terminal must look as if everything that belongs on it had been written once,
// from the start: the text that stays, then the last frame. The seeds are fixed,
// so a failure comes back, and its message names the seed and the last keys.
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Facts } from "../src/tui/commands.js";
import { type Frame, Screen, type Size } from "../src/tui/frame.js";
import { openHome } from "../src/tui/home.js";
import { type FakeOptions, FakeTerminal, numbers } from "./tui-fake-terminal.js";

const ESC = "\u001b";
const known = [["typescript", "TypeScript"], ["javascript", "JavaScript"], ["go", "Go"], ["rust", "Rust"], ["python", "Python"], ["cpp", "C++"]].map(([id, name]) => ({ id: id!, name: name! }));
const FACTS: Facts = {
  holds: "JavaScript package, 42 files", languages: [{ id: "javascript", name: "JavaScript" }], ports: [{ folder: "go-port", language: "Go" }, { folder: "rust-port", language: "Rust" }],
  configs: ["rewa.app.json"], pairs: ["javascript->go", "javascript->rust", "javascript->python", "javascript->cpp"], known, ready: ["javascript", "rust"],
};

const PLAIN_KEYS = [
  "a", "b", " ", "/", "g", "/ga", "/gate", "/do", "/rewrite\r", "/gate\r", "rewrite this in rust", "x".repeat(60), "--port-dir x ", "cpp", "hello\r", "/gaet\r", "/help\r", "/help gate\r", "/clear\r", "\r", "\r", "\r\r", "\t",
  "\u007f", "\b", "\u0001", "\u0003", "\u0003", "\u0005", "\u000b", "\u000c", "\u000e", "\u0010", "\u0015", "\u0017", ESC, ESC, `${ESC}\u0003`,
  ...["[A", "[B", "[B", "[C", "[D", "OA", "[H", "[F", "[1~", "[4~", "[3~", "[5~", "[6~", "[1;5D", "[1;5C", "[Z", "b", "f", "d", "\u007f"].map((code) => ESC + code),
  // Keys without a use, answers of the terminal, a paste, the end of a paste that never began.
  ...["[15~", "OP", "[[A", "[?1;2c", "]11;rgb:0/0/0\u0007", "x", "[200~one\ntwo\r\nthree\u001b[201~", "[201~", "[A\u001b[A"].map((code) => ESC + code),
];
const WIDE_KEYS = ["tiếng Việt", "e\u0301", "\u0301", "é", "日本", "👍", "👨‍👩‍👧", "🇻🇳", "👍🏽", "กำ", "क्ष", "\u200b", "\u202e"];
const OUTPUTS = ["", "one line\n", "no line end", "two\nlines\n", `${"long ".repeat(50)}\n`, "x".repeat(40), `${ESC}[31mred`, `${ESC}[?25l${ESC}[?7lhidden\n`, "a\r\nb\r\n"];

const MODERN = { WT_SESSION: "1", TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", REWA_NO_ANIMATION: "1" };
const LOOKS: Record<string, NodeJS.ProcessEnv> = {
  "all colours": MODERN,
  "16 colours": { ...MODERN, FORCE_COLOR: "1" },
  "no colour": { ...MODERN, NO_COLOR: "1" },
  "ASCII only": { TERM: "xterm-256color", LANG: "C", NO_COLOR: "1", REWA_NO_ANIMATION: "1" },
};
const WIDTHS = [20, 40, 80, 200];
const HEIGHTS = [5, 12, 24, 60];

const { draw, leave } = Screen.prototype;
/** What belongs on the terminal: output as it was written, lines that a screen left there, and the frame. */
let kept: (string | readonly string[])[] = [];
let last: Frame | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("navigator", { language: "ja" });
  let leaving = false;
  vi.spyOn(Screen.prototype, "draw").mockImplementation(function (this: Screen, ...a: Parameters<Screen["draw"]>) {
    if (!leaving) last = a[0];
    draw.apply(this, a);
  });
  vi.spyOn(Screen.prototype, "leave").mockImplementation(function (this: Screen, ...a: Parameters<Screen["leave"]>) {
    leaving = true;
    leave.apply(this, a);
    leaving = false;
    kept.push(a[0]);
    last = undefined;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** One text per row, with the colours in it where they change. A space looks the same in every colour. */
const looks = (rows: ReturnType<FakeTerminal["everything"]>): string[] => {
  const out = rows.map((row) => {
    let last = "";
    const signs = row.map(({ sign, codes }) => {
      if (sign === " " || codes === last) return sign;
      last = codes;
      return `{${codes.split(";").sort().join(";")}}${sign}`;
    });
    return signs.join("").trimEnd();
  });
  while (out.at(-1) === "") out.pop();
  return out;
};

interface Walk extends FakeOptions {
  columns: number;
  rows: number;
  env: NodeJS.ProcessEnv;
  steps: number;
  keys: readonly string[];
  resizes?: boolean;
}

/** Walks at random through the home screen, leaves it, and gives back the terminal. */
async function walk(seed: number, o: Walk): Promise<FakeTerminal> {
  const next = numbers(seed);
  const f = new FakeTerminal(o.columns, o.rows, o);
  const host = Object.assign(new EventEmitter(), { exit: () => {} });
  f.output.write("the shell before\r\n");
  kept = ["the shell before\r\n"];
  last = undefined;
  /** Rows that had scrolled away when the screen was cleaned. */
  let gone = 0;
  const write = f.output.write;
  Object.assign(f.output, {
    write(text: string) {
      if (text.startsWith(`${ESC}[2J`)) [kept, gone] = [[], f.scrolled];
      return write(text);
    },
  });
  const settle = (): Promise<void> => new Promise((done) => setImmediate(() => setImmediate(() => setImmediate(done))));
  let tell: (part: Facts) => void = () => {};
  let open = true;
  const left = openHome({
    input: f.input, output: f.output, env: o.env, cwd: "/code/shop", version: "1.2.3", host,
    run: async () => {
      const text = OUTPUTS[next(OUTPUTS.length)]!;
      kept.push(text);
      f.output.write(text);
      await settle();
      if (text !== "" && !text.endsWith("\n")) kept.push(`${ESC}[0m\r\n`);
      if (next(5) === 0) throw new Error("boom");
      return next(5);
    },
    facts: (say) => {
      tell = say;
      if (next(2) === 1) say(FACTS);
      return () => {};
    },
  }).finally(() => (open = false));

  const trail: string[] = [];
  const check = (): void => {
    const where = `seed ${seed}, ${f.columns}x${f.rows}, after ${JSON.stringify(trail.slice(-8))}`;
    expect(f.unknown, where).toEqual([]);
    expect([f.cursor.shown, f.wraps], where).toEqual([true, true]);
    const g = new FakeTerminal(f.columns, f.rows, o);
    const size: Size = { columns: g.columns, rows: g.rows };
    const fresh = (frame: Frame): void => draw.call(new Screen((text) => g.output.write(text)), frame, size);
    // After a new size only the frame counts: the terminal broke the lines above it in its own way.
    if (!o.resizes) for (const k of kept) if (typeof k === "string") g.output.write(k); else fresh({ lines: [...k, ""] });
    if (last !== undefined) fresh(last);
    if (o.resizes && last !== undefined) {
      const top = f.cursor.y - last.cursor!.row;
      const lines = Math.min(last.lines.length, f.rows - Math.max(0, top));
      const frame = (t: FakeTerminal, from: number): string => looks(t.picture().slice(Math.max(0, from), Math.max(0, from) + lines)).join("\n");
      expect(frame(f, top), where).toBe(frame(g, -top));
      expect(looks(f.picture().slice(Math.max(0, top) + lines)), where).toEqual([]);
      expect(f.cursor.x, where).toBe(g.cursor.x);
    } else if (!o.resizes) {
      expect(looks(f.everything()).slice(gone).join("\n"), where).toBe(looks(g.everything()).join("\n"));
      expect([f.cursor.x, f.scrolled - gone + f.cursor.y], where).toEqual([g.cursor.x, g.scrolled + g.cursor.y]);
    }
  };
  const press = async (key: string): Promise<void> => {
    trail.push(key);
    const bytes = Buffer.from(key);
    const at = next(3) === 0 && bytes.length > 1 ? 1 + next(bytes.length - 1) : bytes.length;
    f.input.emit("data", bytes.subarray(0, at));
    if (at < bytes.length) f.input.emit("data", bytes.subarray(at));
    // Long enough for a lone Esc.
    if (next(2) === 1) vi.advanceTimersByTime(60);
    await settle();
    while (open && !f.input.isRaw) await settle();
  };
  await settle();
  check();
  for (let i = 0; i < o.steps && open; i++) {
    const what = next(20);
    if (what === 0 && o.resizes) {
      const size = [1 + next(120), 1 + next(50)] as const;
      trail.push(`size ${size.join("x")}`);
      f.resize(...size);
    } else if (what === 1) {
      trail.push("facts");
      tell(FACTS);
    } else await press(o.keys[next(o.keys.length)]!);
    check();
  }
  vi.advanceTimersByTime(2_000);
  // Whatever was open: the text, a question, a paste.
  for (const key of [ESC, "\u0003", "\u0003", "\u0004"]) if (open) await press(key);
  expect(await left, `seed ${seed}`).toBe(0);
  check();
  expect([f.input.isRaw, f.input.reading, f.paste, f.cursor.x], `seed ${seed}`).toEqual([false, false, false, 0]);
  return f;
}

describe("the home screen under random keys", () => {
  for (const [look, env] of Object.entries(LOOKS)) {
    it.each(WIDTHS)(`always shows its state in %i columns (${look})`, async (columns) => {
      for (const rows of HEIGHTS) {
        const seed = columns * 100 + rows;
        const f = await walk(seed, { columns, rows, env, steps: 50, keys: look === "ASCII only" ? PLAIN_KEYS : [...PLAIN_KEYS, ...WIDE_KEYS] });
        const written = f.writes.join("").replaceAll(`${ESC}[31mred`, "");
        if (env.NO_COLOR) expect(written.replaceAll(`${ESC}[0m`, "")).not.toMatch(/\u001b\[[\d;]*m/);
        if (env.FORCE_COLOR === "1") expect(written).not.toContain("38;");
        if (look === "ASCII only") expect(written).toMatch(/^[\u0000-\u007e]*$/);
      }
    });
  }

  it("stays whole where the terminal measures emoji by their parts", async () => {
    for (const columns of WIDTHS) for (const rows of HEIGHTS) await walk(columns + rows, { columns, rows, env: MODERN, steps: 40, keys: [...PLAIN_KEYS, ...WIDE_KEYS, ...WIDE_KEYS, ...WIDE_KEYS], oldEmoji: true });
  });

  it.each([[true], [false]])("stays whole while the size changes (the terminal breaks lines anew: %s)", async (reflows) => {
    const env = reflows ? MODERN : { ...MODERN, XTERM_VERSION: "XTerm(390)" };
    for (let seed = 1; seed <= 24; seed++) await walk(seed, { columns: WIDTHS[seed % 4]!, rows: HEIGHTS[seed % 3]!, env, steps: 50, keys: [...PLAIN_KEYS, ...WIDE_KEYS], resizes: true, reflows, oldEmoji: seed % 2 === 0 });
  });
});
