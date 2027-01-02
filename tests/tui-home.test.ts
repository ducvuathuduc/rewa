// The home screen in a fake terminal: what a person sees after each key, and
// that the terminal is as before on every way out.
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Facts } from "../src/tui/commands.js";
import { type HomeOptions, openHome, shortFolder } from "../src/tui/home.js";
import { STARTERS } from "../src/tui/starters.js";
import { FakeInput, FakeTerminal } from "./tui-fake-terminal.js";

/** Windows Terminal, and a terminal with all colours on Linux and macOS. */
const COLOURS = { WT_SESSION: "1", TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8" };
const MODERN = { ...COLOURS, REWA_NO_ANIMATION: "1" };
const PLAIN_ASCII = { TERM: "xterm-256color", LANG: "C", NO_COLOR: "1" };
const known = [["typescript", "TypeScript"], ["javascript", "JavaScript"], ["go", "Go"], ["rust", "Rust"], ["python", "Python"]].map(([id, name]) => ({ id: id!, name: name! }));
const FACTS: Facts = {
  holds: "JavaScript package, 42 files",
  languages: [{ id: "javascript", name: "JavaScript" }],
  ports: [{ folder: "go-port", language: "Go" }, { folder: "rust-port", language: "Rust" }],
  configs: ["rewa.app.json"],
  pairs: ["javascript->go", "javascript->rust", "javascript->python", "typescript->go"],
  known,
  ready: ["javascript", "rust"],
};
const ESC = "\u001b";
const UP = "\u001b[A";
const DOWN = "\u001b[B";
const CTRL_C = "\u0003";
const CTRL_D = "\u0004";
const CTRL_L = "\u000c";
const CTRL_U = "\u0015";
const BOLD = /(^|\D)1(\D|$)/;

class FakeHost extends EventEmitter {
  codes: number[] = [];
  exit(code: number): void {
    this.codes.push(code);
  }
}

interface Opened {
  f: FakeTerminal;
  host: FakeHost;
  runs: string[][];
  left: Promise<number>;
  tell: (part: Facts) => void;
}

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 5));
/** Nothing follows for so long that a lone ESC was the Esc key. */
const pause = (): Promise<void> => new Promise((done) => setTimeout(done, 70));

/** A home screen of 100x30 that knows everything about its folder. */
function home(o: Partial<HomeOptions> & { size?: [number, number]; f?: FakeTerminal; facts?: HomeOptions["facts"] } = {}): Opened {
  const f = o.f ?? new FakeTerminal(...(o.size ?? [100, 30]));
  const host = new FakeHost();
  const runs: string[][] = [];
  let tell: (part: Facts) => void = () => {};
  const left = openHome({
    input: f.input,
    output: f.output,
    env: MODERN,
    cwd: "/code/shop",
    version: "1.2.3",
    host,
    run: async (argv) => {
      runs.push(argv);
      f.output.write(`the output of ${argv[0]}\n`);
      return 0;
    },
    facts: (say) => {
      tell = say;
      say(FACTS);
      return () => {};
    },
    ...o,
  });
  return { f, host, runs, left, tell: (part) => tell(part) };
}

/** Lines of the screen with the input line of the last frame first. */
const inputLine = (f: FakeTerminal): string => f.screen()[f.cursor.y]!.replace(/[│|]/g, "").trim();
/** The status footer is the line at the bottom that holds the folder, version or readiness. */
const isFooter = (line: string): boolean => /\bREWA \d/.test(line) || line.includes(" · ") || line.includes("no rewrite") || line.includes("rewrite:") || line.includes("ready:") || line.includes("elapsed ");
/** A heading of the slash menu or of the command palette. */
const isHeading = (line: string): boolean => /^(Rewrite|Verify|Programs and servers|Setup|Settings|Commands|Themes)(\s+─+)?$/.test(line.trim());
/** Rows of the list from the column in which the text of the input line starts, without headings and the lines below the list. */
const rows = (f: FakeTerminal): string[] => {
  const lines = f.screen().slice(f.cursor.y + 2).filter((l) => l !== "");
  const footer = lines.length > 0 && isFooter(lines.at(-1)!) ? 1 : 0;
  const content = lines.slice(0, Math.max(0, lines.length - footer - 1));
  const at = f.screen()[f.cursor.y]!.indexOf("❯");
  return content.filter((l) => !isHeading(l)).map((l) => l.slice(at));
};
const keyLine = (f: FakeTerminal): string => {
  const lines = f.screen().filter((l) => l !== "");
  return lines.length > 1 && isFooter(lines.at(-1)!) ? lines.at(-2)! : lines.at(-1)!;
};

/** The terminal is as it was before: keys, colours, cursor, and nobody listens any more. */
function expectRestored({ f, host }: Opened): void {
  expect(f.input.isRaw).toBe(false);
  expect(f.input.reading).toBe(false);
  expect(f.paste).toBe(false);
  expect(f.cursor.shown).toBe(true);
  expect(f.cursor.x).toBe(0);
  expect(host.eventNames()).toEqual([]);
  expect(f.input.eventNames()).toEqual([]);
  expect(f.output.listenerCount("resize")).toBe(0);
  // Every write ends without a colour, so nothing the shell prints is coloured.
  for (const w of f.writes) if (/\u001b\[[\d;]*m/.test(w)) expect(w.match(/\u001b\[[\d;]*m/g)!.at(-1)).toMatch(/\[(0|39|22|27)?m$/);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("the first frame", () => {
  it("is there before anything else happens, within 80 ms", async () => {
    const started = performance.now();
    const h = home({ facts: undefined });
    expect(performance.now() - started).toBeLessThan(80);
    expect(h.f.text().join("\n")).toContain("1.2.3");
    expect(h.f.text().join("\n")).toContain("/code/shop");
    expect(inputLine(h.f)).toContain("rewrite this in Rust");
    expect(h.f.unknown).toEqual([]);
    expect(h.f.input.isRaw).toBe(true);
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("fills in what the folder holds without moving a line", async () => {
    const h = home();
    const before = [h.f.rowOf("This folder"), h.f.rowOf("/rewrite"), h.f.cursor.y];
    expect(h.f.text().join("\n")).toContain("Looking at the folder");
    await settle();
    expect([h.f.rowOf("This folder"), h.f.rowOf("/rewrite"), h.f.cursor.y]).toEqual(before);
    const text = h.f.text().join("\n");
    expect(text).toContain("JavaScript package, 42 files");
    expect(text).toContain("Ports: go-port (Go), rust-port (Rust)");
    expect(text).toContain("JavaScript, Rust");
    expect(text).not.toContain("Looking");
  });

  it("says that the facts will not come when they fail", async () => {
    const h = home({ facts: (tell) => (tell({ over: true }), () => {}) });
    await settle();
    expect(h.f.text().join("\n")).not.toContain("Looking");
  });
});

describe("commands", () => {
  it("completes, filters and marks what was found", async () => {
    const h = home();
    await settle();
    h.f.type("/");
    expect(rows(h.f)[0]).toMatch(/^❯ \/rewrite/);
    h.f.type("g", "a");
    expect(rows(h.f)).toHaveLength(1);
    expect(rows(h.f)[0]).toMatch(/^❯ \/gate/);
    expect(rows(h.f)[0]).toContain("(/g)");
    expect(rows(h.f)[0]).toContain("--port-dir <folder>");
    expect(rows(h.f)[0]).toContain("compare every public function of a port with the original");
    expect(h.f.codesOf("gate")).toMatch(BOLD);
    expect(h.f.codesOf("compare")).not.toMatch(BOLD);
    h.f.type("\t");
    expect(inputLine(h.f)).toBe("❯ /gate");
    expect(h.f.cursor.x).toBe("  │ ❯ /gate ".length);
    h.f.type("\u007f".repeat(6));
    expect(inputLine(h.f)).toContain("/ for a command");
  });

  it("finds letters that are not next to each other", async () => {
    const h = home();
    await settle();
    h.f.type("/rwt");
    expect(rows(h.f)[0]).toContain("/rewrite");
    expect(keyLine(h.f)).toContain("enter run");
  });

  it("asks for every missing value with what is in this folder, and goes back with Esc", async () => {
    const h = home();
    await settle();
    h.f.type("/gate\r");
    expect(h.f.text().join("\n")).toContain("Where is the port?");
    expect(rows(h.f)).toEqual(["❯ go-port    Go", "  rust-port  Rust"]);
    h.f.type(DOWN, "\r");
    expect(h.f.text().join("\n")).toContain("Run the code of both sides here?");
    h.f.type(ESC);
    await pause();
    expect(h.f.text().join("\n")).toContain("Where is the port?");
    h.f.type("../elsewhere\r\r");
    await settle();
    expect(h.runs).toEqual([["gate", "--port-dir", "../elsewhere", "--approve"]]);
    expect(h.f.text().join("\n")).toContain("❯ rewa gate --port-dir ../elsewhere --approve\nthe output of gate\n\n✓ Done");
    expect(h.f.input.isRaw).toBe(true);
  });

  it("runs nothing when the answer is no", async () => {
    const h = home();
    await settle();
    h.f.type("/gate\r", "\r", DOWN, "\r");
    await settle();
    expect(h.runs).toEqual([]);
    expect(keyLine(h.f)).toContain("Nothing ran.");
  });

  it("does not move the choices when more becomes known", async () => {
    const h = home({ facts: undefined });
    let tell: (part: Facts) => void = () => {};
    h.f.type(CTRL_D);
    const g = home({ facts: (say) => ((tell = say), say({ ...FACTS, ready: undefined }), () => {}) });
    await settle();
    g.f.type("/rewrite\r");
    const names = (): string[] => rows(g.f).map((r) => r.replace("❯", " ").trim().split(/\s/)[0]!);
    expect(names()).toEqual(["Go", "Rust", "Python"]);
    tell({ ready: ["python"] });
    expect(names()).toEqual(["Go", "Rust", "Python"]);
    expect(rows(g.f)[2]).toContain("ready here");
  });

  it("suggests the command that a wrong name means", async () => {
    const h = home();
    await settle();
    h.f.type("/gaet");
    expect(rows(h.f)).toEqual(["  There is no /gaet. Did you mean /gate? rewa --help lists every command."]);
    h.f.type("\r");
    expect(inputLine(h.f)).toBe("❯ /gate");
    expect(keyLine(h.f)).toContain("Did you mean /gate?");
    expect(h.runs).toEqual([]);
    h.f.type(CTRL_C, "/zzzzzz\r");
    expect(keyLine(h.f)).toContain("There is no command in this text.");
  });

  it("understands plain words, `rewa ...` and a command without its slash", async () => {
    const h = home();
    await settle();
    h.f.type("rewrite this in rust");
    expect(rows(h.f)).toHaveLength(1);
    expect(rows(h.f)[0]).toContain("❯ /rewrite --to rust");
    expect(rows(h.f)[0]).toContain("rewrite this project in Rust");
    h.f.type("\r");
    await settle();
    h.f.type("viết lại dự án này bằng Go\r");
    await settle();
    h.f.type("rewa guard --base main\r");
    await settle();
    h.f.type("doctor\r");
    await settle();
    expect(h.runs).toEqual([["rewrite", "start", "--to", "rust"], ["rewrite", "start", "--to", "go"], ["guard", "--base", "main"], ["doctor"]]);
    h.f.type("hello there\r");
    expect(keyLine(h.f)).toContain("There is no command in this text.");
    expect(h.runs).toHaveLength(4);
  });

  it("closes the list with Esc until the next letter or arrow key", async () => {
    const h = home();
    await settle();
    h.f.type("/do", ESC);
    await pause();
    expect(rows(h.f)).toEqual([]);
    expect(inputLine(h.f)).toBe("❯ /do");
    expect(keyLine(h.f)).toContain("esc clear");
    h.f.type(DOWN);
    expect(rows(h.f)[0]).toContain("❯ /doctor");
    h.f.type(ESC);
    await pause();
    // Enter runs nothing that is not on the screen.
    h.f.type("\r");
    await settle();
    expect(h.runs).toEqual([]);
    expect(inputLine(h.f)).toBe("❯ /doctor");
    expect(keyLine(h.f)).toContain("Press Enter to run /doctor.");
    h.f.type(ESC);
    await pause();
    h.f.type(ESC);
    await pause();
    expect(inputLine(h.f)).toContain("/ for a command");
    expect(h.f.text().join("\n")).toContain(STARTERS[0]!.name);
  });

  it("takes the pointer away with Esc or Ctrl+C, and the screen stays", async () => {
    const h = home();
    await settle();
    const before = h.f.screen();
    for (const key of [ESC, CTRL_C]) {
      h.f.type(DOWN, DOWN);
      expect(h.f.text().join("\n")).toContain(`❯ ${STARTERS[1]!.name}`);
      h.f.type(key);
      await pause();
      expect(h.f.screen()).toEqual(before);
    }
  });

  it("shows the starters above the input box and fills the line with the chosen one without running it", async () => {
    const h = home();
    await settle();
    const text = h.f.text().join("\n");
    for (const starter of STARTERS) expect(text).toContain(starter.name);
    // The starters stand above the input box and the footer.
    expect(text.indexOf(STARTERS[0]!.name)).toBeLessThan(text.indexOf("╭"));
    expect(keyLine(h.f)).toContain("choose a starter");
    h.f.type(DOWN);
    expect(keyLine(h.f)).toContain("enter fill the line");
    h.f.type("\r");
    expect(inputLine(h.f)).toBe("❯ /rewrite");
    expect(h.runs).toEqual([]);
    // Now the command row is ready to run.
    expect(keyLine(h.f)).toContain("enter run");
    h.f.type(CTRL_C);
    h.f.type(DOWN, DOWN, "\r");
    expect(inputLine(h.f)).toBe("❯ /gate");
    expect(h.runs).toEqual([]);
    h.f.type(CTRL_C, CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("offers commands in a question too, and goes back to it", async () => {
    const h = home();
    await settle();
    h.f.type("/rewrite\r", "/doc");
    expect(h.f.text().join("\n")).not.toContain("Which language");
    expect(rows(h.f)).toHaveLength(1);
    expect(rows(h.f)[0]).toContain("❯ /doctor");
    expect(rows(h.f)[0]).toContain("which compilers are ready here, and how to get the others");
    h.f.type(CTRL_U);
    expect(h.f.text().join("\n")).toMatch(/╭─ Which language should it become\? ─+ \/rewrite ─╮/);
    h.f.type("/doctor\r");
    await settle();
    expect(h.runs).toEqual([["doctor"]]);
    expect(h.f.screen().join("\n")).not.toMatch(/╭─ Which language/);
    // Where a path may be typed, a slash begins a path.
    h.f.type("/gate\r", "/code/port\r", "\r");
    await settle();
    expect(h.runs[1]).toEqual(["gate", "--port-dir", "/code/port", "--approve"]);
  });

  it("says how to see the list again after a name that is not in it", async () => {
    const h = home();
    await settle();
    h.f.type("/rewrite\r", "cobol\r");
    expect(rows(h.f)).toEqual(["  Nothing in this list has this name."]);
    expect(keyLine(h.f)).toContain("Esc shows the list again.");
    h.f.type(ESC);
    await pause();
    expect(rows(h.f)[0]).toBe("❯ Rust    ready here");
    h.f.type("golang\r");
    await settle();
    expect(h.runs).toEqual([["rewrite", "start", "--to", "go"]]);
  });

  it("cleans the screen with Ctrl+L and keeps what is typed and asked", async () => {
    const h = home();
    await settle();
    h.f.type("/gate\r", "../po", CTRL_L);
    expect(h.f.rowOf("╭─ Where is the port?")).toBe(1);
    expect(inputLine(h.f)).toBe("❯ ../po");
    expect(rows(h.f)).toEqual(["❯ ../po  a folder that you typed"]);
    h.f.type(CTRL_C, "/pla", CTRL_L);
    expect(inputLine(h.f)).toBe("❯ /pla");
    expect(h.f.cursor.x).toBe("│ ❯ /pla".length);
  });

  it("keeps a history, and what was typed before it", async () => {
    const h = home();
    await settle();
    h.f.type("/doctor\r");
    await settle();
    h.f.type("/pairs\r");
    await settle();
    h.f.type("dra", UP);
    expect(inputLine(h.f)).toBe("❯ /pairs");
    h.f.type(UP);
    expect(inputLine(h.f)).toBe("❯ /doctor");
    h.f.type(UP);
    expect(inputLine(h.f)).toBe("❯ /doctor");
    h.f.type(DOWN, DOWN);
    expect(inputLine(h.f)).toBe("❯ dra");
    h.f.type(UP, UP, "\r");
    await settle();
    expect(h.runs.map((r) => r[0])).toEqual(["doctor", "pairs", "doctor"]);
  });

  it("moves through the list with the arrow keys and back to the empty line", async () => {
    const h = home();
    await settle();
    h.f.type(DOWN, DOWN);
    expect(h.f.text().join("\n")).toContain(`❯ ${STARTERS[1]!.name}`);
    h.f.type(UP, UP);
    expect(h.f.text().join("\n")).not.toContain("❯ check a port");
    h.f.type("/", UP);
    expect(rows(h.f).join("\n")).toContain("❯ /exit");
  });

  it("prints help, cleans the screen and leaves", async () => {
    const h = home();
    await settle();
    h.f.type("/help\r");
    expect(h.f.text().join("\n")).toMatch(/Commands\n\/rewrite +rewrite this project/);
    expect(h.f.text().join("\n")).toContain("Ctrl+D");
    // One empty line and then the input line.
    expect(h.f.text().join("\n")).toMatch(/a command can do\n\n╭─/);
    h.f.type("/clear\r");
    expect(h.f.screen().join("\n")).not.toContain("Commands");
    expect(inputLine(h.f)).toContain("/ for a command");
    h.f.type("/quit\r");
    expect(await h.left).toBe(0);
    expectRestored(h);
  });

  it("runs once when Enter is pressed twice", async () => {
    const h = home();
    await settle();
    h.f.type("/doctor\r\r");
    await settle();
    expect(h.runs).toEqual([["doctor"]]);
    expect(inputLine(h.f)).toContain("/ for a command");
  });

  it("takes another table of commands", async () => {
    const h = home({ commands: [{ name: "dance", help: "one two three" }] });
    await settle();
    h.f.type("/d\r");
    await settle();
    expect(h.runs).toEqual([["dance"]]);
  });
});

describe("text", () => {
  it("takes Vietnamese in both spellings, wide signs and emoji, with the cursor behind them", async () => {
    const h = home();
    await settle();
    for (const [text, columns] of [["Tiếng Việt", 10], ["Tiếng Việt".normalize("NFD"), 10], ["日本語", 6], ["👍🏽 👨‍👩‍👧 🇻🇳", 8]] as const) {
      h.f.type(text);
      expect(inputLine(h.f).normalize("NFC")).toBe(`❯ ${text.normalize("NFC")}`);
      expect(h.f.cursor.x).toBe("  │ ❯ ".length + columns);
      h.f.type(CTRL_C);
    }
  });

  it("follows a Vietnamese keyboard program, which takes letters back and writes others", async () => {
    const h = home();
    await settle();
    h.f.type("v", "i", "e", "\u007fê", "t", "\u007f\u007fệt", " ", "l", "a", "\u007f\u007flại");
    expect(inputLine(h.f)).toBe("❯ việt lại");
    expect(h.f.cursor.x).toBe("  │ ❯ việt lại".length);
  });

  it("keeps the frame whole where the terminal measures an emoji differently", async () => {
    const h = home({ f: new FakeTerminal(100, 30, { oldEmoji: true }), size: [100, 30] });
    await settle();
    // The family alone takes six columns there and the skin colour two more.
    h.f.type("a👨‍👩‍👧b👍🏽", "\u007f\u007f", "👨‍👩‍👧".repeat(43), "c");
    expect(h.f.text().filter((l) => l.includes("❯"))).toHaveLength(1);
    const line = h.f.picture()[h.f.cursor.y]!;
    expect(h.f.cursor.x).toBe(line.findIndex((c) => c.sign === "c") + 1);
    expect(line.map((c) => c.sign).join("").trimEnd()).toMatch(/^ {2}│ ❯ .* │$/);
    expect(line.map((c) => c.sign).lastIndexOf("│")).toBe(98);
  });

  it("does not run pasted lines", async () => {
    const h = home();
    await settle();
    h.f.type("\u001b[200~rewa doctor\nrewa pairs\n\u001b[201~");
    await settle();
    expect(h.runs).toEqual([]);
    expect(inputLine(h.f)).toBe("❯ rewa doctor rewa pairs");
  });

  it("shows no codes from pasted text", async () => {
    const h = home();
    await settle();
    h.f.type("\u001b[200~a\u001b[31mred\u001b]0;title\u0007\u0007b\u001b[201~");
    expect(inputLine(h.f)).toBe("❯ aredb");
    expect(h.f.unknown).toEqual([]);
  });

  it("shows no codes from the names in a folder, and does not offer such a name", async () => {
    // A name in somebody else's repository: clears the screen, sets the title, rings, colours, turns the reading direction.
    const name = "\u001b[2J\u001b]0;title\u0007\u009b31mport\u202e\nx";
    const facts: Facts = { ...FACTS, holds: `JavaScript ${name}`, open: name, ports: [{ folder: name, language: "Go" }, { folder: "go-port", language: "Go" }], configs: [`rewa.app.${name}.json`, "rewa.app.json"] };
    const h = home({ facts: (tell) => (tell(facts), () => {}) });
    await settle();
    expect(h.f.text().join("\n")).toContain("A rewrite in 31mport x is open");
    h.f.type("/gate\r");
    expect(rows(h.f)).toEqual(["❯ go-port  Go"]);
    h.f.type(CTRL_C, "/app\r", "\r");
    expect(rows(h.f)).toEqual(["❯ rewa.app.json"]);
    expect(h.f.writes.join("")).not.toMatch(/\u001b\[2J|\u001b\]|[\u0007\u009b\u202e]/);
    expect(h.f.unknown).toEqual([]);
  });
});

describe("each key", () => {
  it("is answered at once, in one write", async () => {
    const h = home();
    await settle();
    for (const key of ["/", "g", "a", "\u007f", "\u007f", DOWN, "\t"]) {
      const before = h.f.writes.length;
      h.f.type(key);
      expect(h.f.writes.length - before).toBe(1);
    }
  });

  it("writes nothing when it changes nothing", async () => {
    const h = home();
    await settle();
    const before = h.f.writes.length;
    h.f.type("\u007f", "\u001b[15~", "\r");
    expect(h.f.writes.length).toBe(before);
  });
});

describe("the light over the logo", () => {
  const open = (env: NodeJS.ProcessEnv): FakeTerminal => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    return home({ env, facts: undefined }).f;
  };
  /** The screen without the working mark beside the lines that wait for the folder. */
  const signs = (f: FakeTerminal): string[] => f.screen().map((l) => l.replace(/[▘▝▗▖] /g, ""));

  it("runs once for 0.9 s and never moves a sign", () => {
    const f = open(COLOURS);
    const still = signs(f);
    const codes = f.codesOf("██████");
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(33);
      seen.add(f.codesOf("██████"));
      expect(signs(f)).toEqual(still);
    }
    expect(seen.size).toBeGreaterThan(3);
    expect(f.codesOf("██████")).toBe(codes);
    // After the light the border keeps breathing while the input line has the focus.
    const edge = border(f);
    vi.advanceTimersByTime(1_200);
    expect(border(f)).not.toBe(edge);
    expect(f.codesOf("██████")).toBe(codes);
  });

  it("stops the light at once on a key press, and the border keeps breathing", () => {
    const f = open(COLOURS);
    const codes = f.codesOf("██████");
    vi.advanceTimersByTime(200);
    expect(f.codesOf("██████")).not.toBe(codes);
    const writes = f.writes.length;
    f.type("/");
    expect(f.writes.length - writes).toBe(1);
    expect(f.codesOf("██████")).toBe(codes);
    const edge = border(f);
    vi.advanceTimersByTime(1_200);
    expect(border(f)).not.toBe(edge);
    expect(f.codesOf("██████")).toBe(codes);
  });

  it.each<[NodeJS.ProcessEnv]>([[MODERN], [{ ...COLOURS, NO_COLOR: "1" }], [{ ...COLOURS, FORCE_COLOR: "1" }], [{ ...COLOURS, REWA_REDUCED_MOTION: "1" }]])("does not run with %o", (env) => {
    const f = open(env);
    const writes = f.writes.length;
    vi.advanceTimersByTime(5_000);
    expect(f.writes.length).toBe(writes);
  });

  /** The top edge of the input frame with the codes of every cell. */
  const border = (f: FakeTerminal): string => f.picture()[f.rowOf("╭")]!.map((c) => `${c.sign}${c.codes}`).join("");

  it("breathes the input frame border between brand and accent, one write per picture", () => {
    const f = open(COLOURS);
    const still = signs(f);
    const edge = border(f);
    const pointer = f.codesOf("❯");
    const seen = new Set<string>();
    const writes = f.writes.length;
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(33);
      seen.add(border(f));
      expect(signs(f)).toEqual(still);
    }
    // One write per picture, and the border visited many colours.
    expect(f.writes.length - writes).toBeGreaterThanOrEqual(30);
    expect(f.writes.length - writes).toBeLessThanOrEqual(41);
    expect(seen.size).toBeGreaterThan(3);
    expect(border(f)).not.toBe(edge);
    // The pointer and the text do not move or change colour.
    expect(f.codesOf("❯")).toBe(pointer);
  });

  it("stops the beam at once on a key press, in one write", () => {
    const f = open(COLOURS);
    const edge = border(f);
    vi.advanceTimersByTime(200);
    expect(border(f)).not.toBe(edge);
    const writes = f.writes.length;
    f.type("/");
    expect(f.writes.length - writes).toBe(1);
  });

  it("sweeps the small logo on a narrow screen without moving a sign or overflowing", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    const f = home({ env: COLOURS, size: [80, 24], facts: undefined }).f;
    const still = signs(f);
    const codes = f.codesOf("█▀▀▀▄");
    const seen = new Set<string>();
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersByTime(33);
      seen.add(f.codesOf("█▀▀▀▄"));
      expect(signs(f)).toEqual(still);
      expect(f.screen().every((l) => l.length <= 79)).toBe(true);
      expect(f.unknown).toEqual([]);
    }
    expect(seen.size).toBeGreaterThan(3);
    expect(f.codesOf("█▀▀▀▄")).toBe(codes);
  });

  it("does not sweep where the logo has no picture, while the border still breathes", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    const f = home({ env: COLOURS, size: [110, 14], facts: undefined }).f;
    const still = signs(f);
    const writes = f.writes.length;
    vi.advanceTimersByTime(5_000);
    expect(f.writes.length).toBeGreaterThan(writes);
    expect(signs(f)).toEqual(still);
  });

  it("starts the working mark after 80 ms while the folder is read", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    const f = home({ env: COLOURS, facts: undefined }).f;
    expect(f.text().join("\n")).toContain("Looking at the folder");
    expect(f.text().join("\n")).not.toMatch(/[▘▝▗▖] Looking at the folder/);
    vi.advanceTimersByTime(90);
    expect(f.text().join("\n")).toMatch(/[▘▝▗▖] Looking at the folder/);
  });

  it("stands still while a question waits for an answer", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    const f = home({ env: COLOURS, facts: undefined }).f;
    f.type("/gate\r");
    expect(f.text().join("\n")).toContain("Where is the port?");
    const writes = f.writes.length;
    vi.advanceTimersByTime(5_000);
    expect(f.writes.length).toBe(writes);
  });

  it("stops every animation with motion reduced, REWA_REDUCED_MOTION and REWA_NO_ANIMATION", () => {
    for (const env of [{ ...COLOURS, REWA_REDUCED_MOTION: "1" }, { ...COLOURS, REWA_NO_ANIMATION: "1" }]) {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
      const f = home({ env, facts: undefined }).f;
      const writes = f.writes.length;
      vi.advanceTimersByTime(5_000);
      expect(f.writes.length).toBe(writes);
      vi.useRealTimers();
    }
  });
});

describe("the look", () => {
  it("shows the chosen row as a reversed pill and the input frame in the colour of its state", async () => {
    const h = home();
    await settle();
    h.f.type("/");
    const row = h.f.picture()[h.f.rowOf("❯ /rewrite")]!;
    expect(row.find((c) => c.sign === "/")!.codes).toMatch(/(^|;)7(;|$)/);
    expect(h.f.codesOf("╭")).toContain("38;2;149;116;255");
    h.f.type("gate\r");
    expect(h.f.codesOf("╭")).toContain("38;2;224;91;184");
    expect(h.f.codesOf("Where is the port?")).toMatch(/(^|;)1(;|$)/);
    expect(h.f.codesOf("Where is the port?")).toContain("38;2;224;91;184");
    h.f.type(CTRL_C, CTRL_C, CTRL_D);
    await h.left;
  });

  it("keeps the plain look without colour", async () => {
    const h = home({ env: { ...COLOURS, NO_COLOR: "1" } });
    await settle();
    h.f.type("/");
    expect(h.f.writes.join("")).not.toMatch(/\u001b\[[\d;]*m/);
    expect(inputLine(h.f)).toBe("❯ /");
    expect(rows(h.f)[0]).toMatch(/^❯ \/rewrite {2}\(\/rw\) {2}--to <language> {2}rewrite this project/);
    h.f.type(CTRL_C, CTRL_C, CTRL_D);
    await h.left;
  });
});

describe("other terminals", () => {
  it("shows no colour code with NO_COLOR and only ASCII signs without UTF-8", async () => {
    const h = home({ env: PLAIN_ASCII });
    await settle();
    h.f.type("/gate\r\r\r");
    await settle();
    const written = h.f.writes.join("");
    expect(written.replace(/\u001b\[0m/g, "")).not.toMatch(/\u001b\[[\d;]*m/);
    if (process.platform !== "win32") expect(written).not.toMatch(/[^\u0000-\u007e]/);
  });

  it("fits in 40 columns", async () => {
    const h = home({ size: [40, 24] });
    await settle();
    for (const keys of ["", "/", "\t", "\r", CTRL_C, "rewrite this whole project in rust please"]) {
      h.f.type(keys);
      expect(h.f.unknown).toEqual([]);
      expect(h.f.screen().every((l) => l.length <= 39)).toBe(true);
      expect(h.f.screen().join("\n")).toContain("❯");
    }
    h.f.type(CTRL_C, "/gate\r\r\r");
    await settle();
    expect(h.runs).toHaveLength(1);
  });

  it.each([[20, 10], [12, 6], [8, 4], [3, 2], [1, 1]])("still works with %i columns and %i rows", async (columns, height) => {
    const h = home({ size: [columns, height] });
    await settle();
    h.f.type("/", "d", "o", "c", "\r");
    await settle();
    expect(h.runs).toEqual([["doctor"]]);
    h.f.type("/exit\r");
    expect(await h.left).toBe(0);
    expectRestored(h);
  });
});

describe("a new size", () => {
  /** A home where one command ran and the list is open. */
  async function withList(size: [number, number], reflows: boolean): Promise<Opened> {
    const f = new FakeTerminal(...size, { reflows });
    f.output.write("the shell before\r\n");
    const h = home({ f, env: reflows ? MODERN : { ...MODERN, XTERM_VERSION: "XTerm(390)" } });
    await settle();
    f.type("/doctor\r");
    await settle();
    f.type("/");
    return h;
  }
  /** The live frame: from the box around the input line to the end of the screen. */
  function frame(f: FakeTerminal): string[] {
    const above = f.screen()[f.cursor.y - 1]?.includes("╭") ? 1 : 0;
    return f.screen().slice(f.cursor.y - above).join("\n").trimEnd().split("\n");
  }

  it.each([[true], [false]])("leaves nothing of the old frame as long as it fits (the terminal breaks lines anew: %s)", async (reflows) => {
    const h = await withList([100, 30], reflows);
    for (const [columns, height] of [[90, 30], [70, 26], [52, 30], [120, 40], [119, 25]] as const) {
      h.f.resize(columns, height);
      expect(h.f.text().filter((l) => l.includes("╭"))).toHaveLength(1);
      expect(h.f.text().filter((l) => l.includes("the output of doctor"))).toHaveLength(1);
      expect(h.f.text()[0]).toBe("the shell before");
    }
  });

  it.each([[true], [false]])("shows the same as a fresh screen, however small it was before (the terminal breaks lines anew: %s)", async (reflows) => {
    const h = await withList([100, 30], reflows);
    for (const size of [[60, 20], [40, 12], [20, 10], [120, 40], [30, 30], [100, 8], [9, 5], [1, 1], [80, 24], [20, 3], [100, 30]] as [number, number][]) {
      h.f.resize(...size);
      expect(frame(h.f)).toEqual(frame((await withList(size, reflows)).f));
    }
    h.f.type(CTRL_C, "/exit\r");
    await h.left;
    expectRestored(h);
  });

  it("draws nothing while a command has the terminal", async () => {
    let end: (code: number) => void = () => {};
    const h = home({ run: () => new Promise((done) => (end = done)) });
    await settle();
    h.f.type("/doctor\r");
    await settle();
    const before = h.f.writes.length;
    h.f.resize(80, 25);
    h.tell({ holds: "news" });
    expect(h.f.writes.length).toBe(before);
    end(0);
    await settle();
    expect(h.f.screen().filter((l) => l.includes("╭"))).toHaveLength(1);
    expect(h.f.screen().find((l) => l.includes("╭"))!.length).toBe(79);
  });
});

describe("a command", () => {
  it("has the terminal for itself", async () => {
    let seen: unknown;
    const h = home({
      run: async () => {
        seen = { raw: h.f.input.isRaw, reading: h.f.input.reading, paste: h.f.paste, keys: h.f.input.listenerCount("data") };
        return 1;
      },
    });
    await settle();
    h.f.type("/doctor\r");
    await settle();
    expect(seen).toEqual({ raw: false, reading: false, paste: false, keys: 0 });
    expect(h.f.text().join("\n")).toContain("✗ Not passed");
    expect(h.f.input.isRaw).toBe(true);
    expect(h.f.paste).toBe(true);
  });

  it.each([
    [0, "✓ Done"], [1, "✗ Not passed"], [2, "! The command was not right, see above"], [3, "! Not finished, see above. /doctor shows what is missing."],
    [4, "✗ Invalid receipt, see above"],
    [4294967295, "! The command broke off with code 4294967295"], [130, "! Stopped"], [0xc000013a, "! Stopped"],
  ])("that ends with %i says what that means", async (code, says) => {
    const h = home({ run: async () => code });
    await settle();
    h.f.type("/pairs\r");
    await settle();
    expect(h.f.text()).toContain(says);
  });

  // Nothing was compared here, and a missing compiler is what the doctor is asked for.
  it.each([["doctor", 0, "✓ Done"], ["doctor", 3, "✓ Done"], ["doctor --json", 3, "✓ Done"], ["setup", 1, "✗ It did not work, see above"]])("/%s that ends with %i says what that means for it", async (line, code, says) => {
    const h = home({ run: async () => code });
    await settle();
    h.f.type(`/${line}\r`);
    await settle();
    expect(h.f.text()).toContain(says);
  });

  it("that takes a second or more says how long it took", async () => {
    const h = home({ run: () => new Promise((done) => setTimeout(() => done(0), 1_050)) });
    await settle();
    h.f.type("/doctor\r");
    await new Promise((done) => setTimeout(done, 1_150));
    expect(h.f.text().join("\n")).toMatch(/✓ Done, 1\.\d s\n/);
  });

  it.each([
    ["throws", () => { throw new Error("boom \u001b[31m"); }],
    ["rejects", () => Promise.reject(new Error("boom"))],
    ["rejects with no error", () => Promise.reject("boom")],
  ])("that %s leaves the home screen open", async (_, run) => {
    const h = home({ run: run as HomeOptions["run"] });
    await settle();
    h.f.type("/doctor\r");
    await settle();
    expect(h.f.text().join("\n")).toContain("✗ The command crashed: boom");
    h.f.type("/help\r");
    expect(h.f.text().join("\n")).toContain("Commands");
  });

  it("that crashes outside of its promise leaves the home screen open", async () => {
    let stop: AbortSignal | undefined;
    const h = home({ run: (_, signal) => ((stop = signal), new Promise(() => {})) });
    await settle();
    h.f.type("/doctor\r");
    await settle();
    h.host.emit("uncaughtException", new Error("late boom"));
    await settle();
    expect(h.f.text().join("\n")).toContain("✗ The command crashed: late boom");
    // The command is over, so nothing of it may write on this screen later.
    expect(stop!.aborted).toBe(true);
    expect(h.host.codes).toEqual([]);
    expect(h.f.input.isRaw).toBe(true);
  });

  it("starts on a line of its own again after output without a line end", async () => {
    const h = home({ run: async () => (h.f.output.write("no line end"), 3) });
    await settle();
    h.f.type("/pairs\r");
    await settle();
    expect(h.f.text().join("\n")).toContain("no line end\n\n! Not finished, see above. /doctor shows what is missing.");
  });

  it("stops on Ctrl+C, and the home screen stays", async () => {
    const h = home({ run: (_, stop) => new Promise((done) => stop.addEventListener("abort", () => done(0))) });
    await settle();
    h.f.type("/gate --port-dir x --approve\r");
    await settle();
    h.host.emit("SIGINT");
    await settle();
    expect(h.f.text().join("\n")).toContain("! Stopped");
    expect(h.host.codes).toEqual([]);
    expect(h.f.input.isRaw).toBe(true);
  });

  it("that does not stop can be left with a third Ctrl+C", async () => {
    const h = home({ run: () => new Promise(() => {}) });
    await settle();
    h.f.type("/doctor\r");
    await settle();
    h.host.emit("SIGINT");
    h.host.emit("SIGINT");
    expect(h.f.text().join("\n")).toContain("Ctrl+C once more leaves REWA.");
    h.host.emit("SIGINT");
    expect(h.host.codes).toEqual([130]);
    expect(h.f.input.isRaw).toBe(false);
  });
});

describe("leaving", () => {
  it.each([["Ctrl+D", [CTRL_D]], ["two times Ctrl+C", [CTRL_C, CTRL_C]], ["Ctrl+C as newer terminals can send it", ["\u001b[99;5u", "\u001b[99;5u"]], ["/exit", ["/exit\r"]]])("with %s gives the terminal back", async (_, keys) => {
    const h = home();
    await settle();
    h.f.type(...keys);
    expect(await h.left).toBe(0);
    expectRestored(h);
    // The picture stays, the input line and its list are gone.
    const text = h.f.text().join("\n");
    expect(text).toContain("JavaScript package, 42 files");
    expect(text).not.toContain("/rewrite");
  });

  it("needs two presses of Ctrl+C close together", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = home({ facts: undefined });
    h.f.type(CTRL_C);
    expect(keyLine(h.f)).toContain("Press Ctrl+C again to leave.");
    vi.advanceTimersByTime(3_000);
    expect(keyLine(h.f)).not.toContain("again");
    h.f.type(CTRL_C);
    expect(keyLine(h.f)).toContain("again");
    expect(h.f.input.isRaw).toBe(true);
    h.f.type(CTRL_C);
    expect(await h.left).toBe(0);
  });

  it("clears the text first on Ctrl+C", async () => {
    const h = home();
    await settle();
    h.f.type("/gate\r", CTRL_C);
    expect(h.f.text().join("\n")).not.toContain("Where is the port?");
    h.f.type("text", CTRL_C);
    expect(inputLine(h.f)).toContain("/ for a command");
    expect(h.f.input.isRaw).toBe(true);
  });

  it.each([["SIGTERM", 143], ["SIGHUP", 129], ["SIGINT", 130], ["SIGBREAK", 149]])("on %s gives the terminal back first", async (signal, code) => {
    const h = home();
    await settle();
    h.f.type("half a wor");
    h.host.emit(signal);
    expect(h.host.codes).toEqual([code]);
    expectRestored(h);
  });

  it("gives the terminal back when the process ends in the middle", async () => {
    const h = home();
    await settle();
    h.host.emit("exit", 0);
    expectRestored(h);
  });

  it("gives the terminal back after a mistake of its own, and says so", async () => {
    const h = home();
    await settle();
    h.host.emit("uncaughtException", new Error("a mistake"));
    expect(await h.left).toBe(3);
    expect(h.f.text().join("\n")).toContain("REWA had to stop: Error: a mistake");
    expect(h.f.input.isRaw).toBe(false);
    expect(h.host.eventNames()).toEqual([]);
  });

  it("gives the terminal back also when it cannot draw its picture any more", async () => {
    const h = home();
    await settle();
    expect(() => h.tell({ known: 5 as unknown as [] })).toThrow();
    expect(() => h.host.emit("uncaughtException", new Error("a mistake in the picture"))).toThrow();
    expect([h.f.input.isRaw, h.f.input.reading, h.f.paste, h.f.cursor.shown]).toEqual([false, false, false, true]);
    expect(h.host.eventNames()).toEqual([]);
  });

  it.each([["end"], ["close"], ["error"]])("ends quietly when the terminal goes away (%s)", async (event) => {
    const h = home();
    await settle();
    const before = h.f.writes.length;
    h.f.input.emit(event, new Error("EIO"));
    expect(await h.left).toBe(0);
    expect(h.f.writes.length).toBe(before);
  });

  it("ends quietly when the output is closed, also when a write fails later", async () => {
    const h = home();
    await settle();
    h.f.output.emit("error", new Error("EPIPE"));
    expect(await h.left).toBe(0);
    expect(() => h.f.output.emit("error", new Error("EPIPE"))).not.toThrow();
  });

  it("stops looking for facts", async () => {
    let stopped = 0;
    const h = home({ facts: () => () => void stopped++ });
    await settle();
    h.f.type(CTRL_D);
    await h.left;
    expect(stopped).toBe(1);
  });
});

describe("without a terminal", () => {
  it.each<[string, (f: FakeTerminal) => void, NodeJS.ProcessEnv]>([
    ["a pipe", (f) => (f.output.isTTY = false), {}],
    ["input from a file", (f) => (f.input.isTTY = false), {}],
    ["CI", () => {}, { CI: "true" }],
    ["a dumb terminal or a screen reader", () => {}, { TERM: "dumb" }],
  ])("prints the start text once and ends: %s", async (_, change, env) => {
    const f = new FakeTerminal();
    change(f);
    const run = vi.fn();
    const facts = vi.fn((tell: (part: Facts) => void) => (tell({ over: true }), () => {}));
    expect(await openHome({ input: f.input, output: f.output, env: { ...env, NO_COLOR: "1" }, cwd: "/x", version: "1", run, facts })).toBe(0);
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0]).not.toMatch(/\u001b/);
    expect(f.writes[0]).toContain("rewa --help");
    expect(f.input.isRaw).toBe(false);
    expect(f.input.eventNames()).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    expect(facts).toHaveBeenCalledTimes(1);
  });
});

describe("the folder", () => {
  it("is written as people write it", () => {
    expect(shortFolder("/home/lan/shop", "/home/lan")).toBe("~/shop");
    expect(shortFolder("/home/lan", "/home/lan")).toBe("~");
    expect(shortFolder("/home/lana/shop", "/home/lan")).toBe("/home/lana/shop");
    expect(shortFolder("D:\\people\\lan\\shop", "D:\\people\\lan")).toBe("~\\shop");
    expect(shortFolder("/tmp/a\u001b[31m\nb", "/home/lan")).toBe("/tmp/a b");
  });
});

describe("settings, themes and the commands around them", () => {
  const made: string[] = [];
  afterEach(() => {
    while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
  });
  /** A project and a home of their own, so no test touches the real folders. */
  function folder(extra: NodeJS.ProcessEnv = {}): { cwd: string; env: NodeJS.ProcessEnv } {
    const home = mkdtempSync(join(tmpdir(), "rewa-home-test-"));
    const cwd = mkdtempSync(join(tmpdir(), "rewa-project-test-"));
    made.push(home, cwd);
    return { cwd, env: { ...COLOURS, HOME: home, USERPROFILE: home, REWA_NO_ANIMATION: "1", ...extra } };
  }
  const settingsFile = (cwd: string, name = "settings.json"): string => join(cwd, ".rewa", name);
  const put = (file: string, value: unknown): void => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  };
  const textOf = (h: Opened): string => h.f.text().join("\n");

  it("lists the settings in force with /config", async () => {
    const { cwd, env } = folder({ EDITOR: "nano" });
    put(settingsFile(cwd), { theme: "light" });
    const h = home({ cwd, env });
    await settle();
    h.f.type("/config\r");
    await settle();
    const text = textOf(h);
    expect(text).toContain("Settings");
    expect(text).toContain("key");
    expect(text).toContain("source");
    expect(text).toContain("default");
    expect(text).toContain("light");
    expect(text).toContain("project");
    expect(text).toContain("nano");
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("sets and unsets one setting with /config, writes the project file and says what changed", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/config set theme light\r");
    await settle();
    expect(JSON.parse(readFileSync(settingsFile(cwd), "utf8"))).toEqual({ theme: "light" });
    expect(textOf(h)).toContain("theme = light  (project)");
    h.f.type("/config set editor \"code --wait\"\r");
    await settle();
    expect(JSON.parse(readFileSync(settingsFile(cwd), "utf8"))).toEqual({ theme: "light", editor: "code --wait" });
    h.f.type("/config unset theme\r");
    await settle();
    expect(JSON.parse(readFileSync(settingsFile(cwd), "utf8"))).toEqual({ editor: "code --wait" });
    expect(textOf(h)).toContain("theme unset  (project)");
    h.f.type("/config set ascii true --scope local\r");
    await settle();
    expect(JSON.parse(readFileSync(settingsFile(cwd, "settings.local.json"), "utf8"))).toEqual({ ascii: true });
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("refuses a bad value where it is typed and changes nothing", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/config set theme neon\r");
    expect(keyLine(h.f)).toContain("theme must be one of auto, dark, light, ansi, plain");
    expect(existsSync(settingsFile(cwd))).toBe(false);
    h.f.type("/config set ascii maybe\r");
    expect(keyLine(h.f)).toContain("ascii must be true or false");
    expect(existsSync(settingsFile(cwd))).toBe(false);
    h.f.type("/config set colour never\r");
    expect(keyLine(h.f)).toContain('unknown key "colour"');
    expect(existsSync(settingsFile(cwd))).toBe(false);
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("lists the themes with the current one marked, and sets one in the project", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/theme\r");
    await settle();
    const list = textOf(h);
    expect(list).toContain("Themes (current: auto)");
    expect(list).toMatch(/\* auto/);
    expect(list).toContain("dark");
    expect(list).toContain("plain");
    h.f.type("/theme dark\r");
    await settle();
    expect(JSON.parse(readFileSync(settingsFile(cwd), "utf8"))).toEqual({ theme: "dark" });
    h.f.type("/theme\r");
    await settle();
    expect(textOf(h)).toContain("Themes (current: dark)");
    h.f.type("/theme neon\r");
    expect(keyLine(h.f)).toContain("theme must be one of");
    expect(JSON.parse(readFileSync(settingsFile(cwd), "utf8"))).toEqual({ theme: "dark" });
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("takes the next frame without colour after /theme plain", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/theme plain");
    const before = h.f.writes.length;
    h.f.type("\r");
    await settle();
    expect(JSON.parse(readFileSync(settingsFile(cwd), "utf8"))).toEqual({ theme: "plain" });
    const written = h.f.writes.slice(before).join("");
    expect(written.replace(/\u001b\[0m/g, "")).not.toMatch(/\u001b\[[\d;]*m/);
    expect(h.f.text().join("\n")).toContain("theme = plain  (project)");
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("prints the version and how to update with /version", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/version\r");
    await settle();
    const text = textOf(h);
    expect(text).toContain("REWA 1.2.3");
    expect(text).toContain("npm install -g rewa-agents@latest");
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("says in /help what /help <name>, /help config and rewa --help do", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/help\r");
    const text = textOf(h);
    expect(text).toContain("/help <name>");
    expect(text).toContain("/help config");
    expect(text).toContain("environment variables that change behaviour");
    expect(text).toContain("rewa --help lists them all");
    expect(text).toContain("/config");
    expect(text).toContain("/theme");
    expect(text).toContain("/version");
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("runs a home command or a rewa command with --help, and names the nearest for a wrong name", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/help gate\r");
    await settle();
    h.f.type("/help review\r");
    await settle();
    h.f.type("/help rewrite\r");
    await settle();
    expect(h.runs).toEqual([["gate", "--help"], ["review", "--help"], ["rewrite", "start", "--help"]]);
    h.f.type("/help gaet\r");
    expect(textOf(h)).toContain('There is no command "gaet". Did you mean /gate?');
    h.f.type("/help config\r");
    await settle();
    const text = textOf(h);
    expect(text).toContain("/config");
    expect(text).toContain("NO_COLOR=1");
    expect(text).toContain("REWA_REDUCED_MOTION=1");
    expect(h.runs).toHaveLength(3);
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("runs a command that only the command line has, from a slash", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/review --json\r");
    await settle();
    expect(h.runs).toEqual([["review", "--json"]]);
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("suggests a command for a mistyped plain word too", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("gaet");
    expect(rows(h.f)[0]).toContain("There is no gaet. Did you mean /gate?");
    expect(rows(h.f)[0]).toContain("rewa --help lists every command.");
    h.f.type("\r");
    expect(inputLine(h.f)).toBe("❯ /gate");
    h.f.type(CTRL_C, "/exit\r");
    expect(await h.left).toBe(0);
  });

  it("shows which toolchains are ready and which are missing after /doctor", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("/doctor\r");
    await settle();
    const text = textOf(h);
    expect(text).toContain("Ready: JavaScript, Rust.");
    expect(text).toContain("Missing: TypeScript, Go, Python.");
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("says once why a settings file is bad and falls back to its defaults", async () => {
    const { cwd, env } = folder();
    put(settingsFile(cwd), "{ broken");
    const h = home({ cwd, env });
    await settle();
    expect(keyLine(h.f)).toContain("settings.json");
    expect(keyLine(h.f)).toContain("not valid JSON");
    h.f.type("/");
    expect(keyLine(h.f)).not.toContain("settings.json");
    h.f.type(CTRL_C, "/config\r");
    await settle();
    expect(textOf(h)).toContain("Problems");
    expect(textOf(h)).toContain("not valid JSON");
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("uses ASCII signs with ascii true", async () => {
    const { cwd, env } = folder();
    put(settingsFile(cwd), { ascii: true });
    const h = home({ cwd, env });
    await settle();
    const text = textOf(h);
    expect(text).not.toContain("╭");
    expect(text).toContain("+");
    expect(text).toContain(">");
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("writes no colour with color never, like NO_COLOR", async () => {
    const { cwd, env } = folder();
    put(settingsFile(cwd), { color: "never" });
    const h = home({ cwd, env });
    await settle();
    h.f.type("/");
    expect(h.f.writes.join("").replace(/\u001b\[0m/g, "")).not.toMatch(/\u001b\[[\d;]*m/);
    expect(inputLine(h.f)).toBe("❯ /");
    h.f.type(CTRL_C, CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("hides the key line with footer false, but keeps a message", async () => {
    const { cwd, env } = folder();
    put(settingsFile(cwd), { footer: false });
    const h = home({ cwd, env });
    await settle();
    const text = textOf(h);
    expect(text).not.toContain("ctrl+d leave");
    expect(inputLine(h.f)).toContain("/ for a command");
    h.f.type("/zzzzzz\r");
    expect(keyLine(h.f)).toContain("There is no command in this text.");
    h.f.type(CTRL_C, CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("does not sweep the logo with motion reduced", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    const { cwd, env } = folder();
    put(settingsFile(cwd), { motion: "reduced" });
    const h = home({ cwd, env, facts: undefined });
    const writes = h.f.writes.length;
    vi.advanceTimersByTime(5_000);
    expect(h.f.writes.length).toBe(writes);
    vi.useRealTimers();
  });

  it("keeps /config, /theme, /version and /help inside 40 columns", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env, size: [40, 24] });
    await settle();
    for (const line of ["/config\r", "/theme\r", "/version\r", "/help\r", "/config set theme neon\r", "/help config\r"]) {
      h.f.type(line);
      await settle();
      expect(h.f.unknown).toEqual([]);
      expect(h.f.screen().every((l) => l.length <= 39)).toBe(true);
    }
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("prints plain start text in a pipe when color is never", async () => {
    const { cwd, env } = folder();
    put(settingsFile(cwd), { color: "never" });
    const f = new FakeTerminal();
    f.output.isTTY = false;
    const run = vi.fn();
    const facts = vi.fn((tell: (part: Facts) => void) => (tell({ over: true }), () => {}));
    expect(await openHome({ input: f.input, output: f.output, env, cwd, version: "1", run, facts })).toBe(0);
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0]).not.toMatch(/\u001b/);
    expect(f.writes[0]).toContain("rewa --help");
    expect(run).not.toHaveBeenCalled();
  });

  it("asks for an editor on Ctrl+G and edits the line in it", async () => {
    const { cwd, env } = folder();
    const h = home({ cwd, env });
    await settle();
    h.f.type("hello", "\u0007");
    await settle();
    expect(keyLine(h.f)).toContain("No editor is set");
    h.f.type(CTRL_U);
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);

    // An editor that writes a new text into the file it is given.
    const script = join(cwd, "ed.js");
    writeFileSync(script, "require('fs').writeFileSync(process.argv[2], 'hello edited\\n');\n");
    const editorEnv = { ...env, EDITOR: `"${process.execPath}" "${script}"` };
    const g = home({ cwd, env: editorEnv });
    await settle();
    g.f.type("hello", "\u0007");
    for (let i = 0; i < 60 && !inputLine(g.f).includes("hello edited"); i++) await new Promise((done) => setTimeout(done, 50));
    expect(inputLine(g.f)).toBe("❯ hello edited");
    g.f.type(CTRL_U, CTRL_D);
    expect(await g.left).toBe(0);
  });
});

describe("the slash menu, the palette and the footer", () => {
  const CTRL_P = "\u0010";
  const CTRL_K = "\u000b";

  it("lists the commands in groups with help, aliases and the argument hint, then subcommands and flags", async () => {
    const h = home();
    await settle();
    h.f.type("/");
    const screen = h.f.screen().join("\n");
    expect(screen).toMatch(/Rewrite ─+/);
    expect(screen).toMatch(/Verify ─+/);
    expect(screen).toContain("(/rw)");
    expect(screen).toContain("--to <language>");
    expect(screen).toContain("rewrite this project in another language");
    h.f.type("g", "a");
    expect(rows(h.f)).toHaveLength(1);
    expect(rows(h.f)[0]).toContain("/gate");
    expect(rows(h.f)[0]).toContain("(/g)");
    expect(rows(h.f)[0]).toContain("--port-dir <folder>");
    h.f.type(CTRL_U, "/rewrite ");
    const rewrite = h.f.screen().join("\n");
    for (const word of ["next", "brief", "check", "note", "block", "--to"]) expect(rewrite).toContain(word);
    h.f.type("\r");
    expect(h.f.text().join("\n")).toContain("Which language should it become?");
    h.f.type(CTRL_C, "/gate ");
    const gate = h.f.screen().join("\n");
    for (const flag of ["--port-dir", "--approve", "--help"]) expect(gate).toContain(flag);
    h.f.type("\r");
    expect(h.f.text().join("\n")).toContain("Where is the port?");
    h.f.type(CTRL_C, "/review --json\r");
    await settle();
    expect(h.runs).toEqual([["review", "--json"]]);
    h.f.type("/verfy\r");
    expect(keyLine(h.f)).toContain("Did you mean rewa verify?");
    expect(keyLine(h.f)).toContain("rewa --help lists every command.");
    h.f.type(CTRL_C, CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("opens the command palette with Ctrl+P and Ctrl+K, filters, fills settings and runs commands", async () => {
    const h = home();
    await settle();
    h.f.type(CTRL_P);
    expect(h.f.screen().join("\n")).toContain("Commands");
    expect(inputLine(h.f)).toContain("Type to filter");
    h.f.type("dark");
    expect(rows(h.f)[0]).toContain("theme: dark");
    expect(rows(h.f)[0]).toContain("colours for a dark background");
    h.f.type("\r");
    expect(inputLine(h.f)).toBe("❯ /theme dark");
    // The focus is back on the input line.
    h.f.type("!");
    expect(inputLine(h.f)).toBe("❯ /theme dark!");
    h.f.type(CTRL_U, CTRL_K, "footer.items");
    expect(rows(h.f)[0]).toContain("footer.items");
    expect(rows(h.f)[0]).toContain("what the status footer shows");
    h.f.type("\r");
    expect(inputLine(h.f)).toBe("❯ /config set footer.items");
    h.f.type(CTRL_U, CTRL_P, "doctor");
    expect(rows(h.f)[0]).toContain("/doctor");
    h.f.type("\r");
    await settle();
    expect(h.runs).toEqual([["doctor"]]);
    // Esc closes the palette and gives the input line back as it was.
    h.f.type("/ga", CTRL_P);
    expect(rows(h.f)[0]).toContain("/rewrite");
    h.f.type("zzz");
    expect(rows(h.f)).toEqual([]);
    h.f.type(ESC);
    await pause();
    expect(inputLine(h.f)).toBe("❯ /ga");
    expect(rows(h.f)[0]).toContain("/gate");
    h.f.type(CTRL_C, CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("shows the footer from the settings and hides it with an empty list", async () => {
    const homeFolder = mkdtempSync(join(tmpdir(), "rewa-home-foot-"));
    const cwd = mkdtempSync(join(tmpdir(), "rewa-project-foot-"));
    try {
      const env = { ...MODERN, HOME: homeFolder, USERPROFILE: homeFolder };
      const h = home({ cwd, env });
      await settle();
      const footer = (): string => h.f.screen().filter((l) => l !== "").at(-1)!;
      // The screen is 100 columns wide at most, and a temp folder has a longer path on some systems. The default list is checked with a short folder elsewhere, so the items are named here.
      h.f.type("/config set footer.items version,rewrite,ready\r");
      await settle();
      expect(footer()).toContain("REWA 1.2.3");
      expect(footer()).toContain("no rewrite");
      expect(footer()).toContain("ready: JavaScript, Rust");
      h.f.type("/config set footer.items cwd,elapsed\r");
      await settle();
      expect(h.f.text().join("\n")).toContain("footer.items = cwd, elapsed  (project)");
      expect(footer()).toContain("elapsed 0.0 s");
      expect(footer()).not.toContain("REWA 1.2.3");
      h.f.type("/config set footer.items none\r");
      await settle();
      expect(footer()).not.toContain("elapsed");
      expect(footer()).toContain("commands");
      h.f.type(CTRL_D);
      expect(await h.left).toBe(0);
    } finally {
      rmSync(homeFolder, { recursive: true, force: true });
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe("large pastes", () => {
  it("shows a large paste as a chip and still sends the whole text", async () => {
    const h = home();
    await settle();
    const long = "a".repeat(900);
    h.f.type(`\u001b[200~${long}\u001b[201~`);
    expect(inputLine(h.f)).toBe("❯ [Pasted #1 +1 lines]");
    h.f.type(CTRL_C);
    h.f.type("\u001b[200~one\ntwo\nthree\nfour\u001b[201~");
    expect(inputLine(h.f)).toBe("❯ [Pasted #1 +4 lines]");
    h.f.type(CTRL_C);
    h.f.type("\u001b[200~one\ntwo\nthree\u001b[201~");
    expect(inputLine(h.f)).toBe("❯ one two three");
    h.f.type(CTRL_C);
    h.f.type("/gate\r");
    h.f.type(`\u001b[200~${long}\u001b[201~`);
    expect(inputLine(h.f)).toBe("❯ [Pasted #1 +1 lines]");
    h.f.type("\r", "\r");
    await settle();
    expect(h.runs).toEqual([["gate", "--port-dir", long, "--approve"]]);
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("numbers two pastes and removes a chip whole with Backspace", async () => {
    const h = home();
    await settle();
    h.f.type("\u001b[200~" + "a".repeat(801) + "\u001b[201~");
    expect(inputLine(h.f)).toBe("❯ [Pasted #1 +1 lines]");
    h.f.type("\u001b[200~" + "b".repeat(801) + "\u001b[201~");
    expect(inputLine(h.f)).toBe("❯ [Pasted #1 +1 lines][Pasted #2 +1 lines]");
    h.f.type("\u007f");
    expect(inputLine(h.f)).toBe("❯ [Pasted #1 +1 lines]");
    h.f.type(CTRL_C, CTRL_D);
    expect(await h.left).toBe(0);
  });
});

describe("terminal effects on the home screen", () => {
  it("wraps every frame in synchronized output when the terminal has it", async () => {
    const h = home();
    await settle();
    h.f.type("/");
    const framed = h.f.writes.filter((w) => w.includes("\u001b[?2026h"));
    expect(framed.length).toBeGreaterThan(0);
    for (const w of framed) {
      expect(w.startsWith("\u001b[?2026h")).toBe(true);
      expect(w.endsWith("\u001b[?2026l")).toBe(true);
    }
    expect(h.f.sync).toBe(false);
    h.f.type(CTRL_C, CTRL_D);
    await h.left;
    const off = home({ env: { ...MODERN, REWA_NO_SYNC: "1" } });
    await settle();
    expect(off.f.writes.join("")).not.toContain("\u001b[?2026h");
    off.f.type(CTRL_D);
    await off.left;
    const old = home({ env: { TERM: "xterm-256color", LANG: "en_US.UTF-8", NO_COLOR: "1" } });
    await settle();
    expect(old.f.writes.join("")).not.toContain("\u001b[?2026h");
    old.f.type(CTRL_D);
    await old.left;
  });

  it("shows tab progress and the title while a command runs, and clears them when it ends or on Ctrl+C", async () => {
    let end: (code: number) => void = () => {};
    const h = home({ run: () => new Promise((done) => (end = done)) });
    await settle();
    h.f.type("/doctor\r");
    await settle();
    expect(h.f.osc.some((s) => s.startsWith("\u001b]0;rewa - doctor"))).toBe(true);
    expect(h.f.osc.some((s) => s.startsWith("\u001b]9;4;3;"))).toBe(true);
    end(0);
    await settle();
    expect(h.f.osc.some((s) => s.startsWith("\u001b]9;4;0;"))).toBe(true);
    expect(h.f.osc.at(-1)).toBe("\u001b]0;rewa\u0007");
    h.f.type(CTRL_D);
    await h.left;

    const g = home({ run: () => new Promise(() => {}) });
    await settle();
    g.f.type("/doctor\r");
    await settle();
    const seen = g.f.osc.length;
    g.host.emit("SIGINT");
    expect(g.f.osc.slice(seen).some((s) => s.startsWith("\u001b]9;4;0;"))).toBe(true);
    g.host.emit("SIGINT");
    g.host.emit("SIGINT");
    expect(g.host.codes).toEqual([130]);
  });

  it("writes no OSC sequence with REWA_NO_OSC", async () => {
    const h = home({ env: { ...MODERN, REWA_NO_OSC: "1" } });
    await settle();
    h.f.type("/doctor\r");
    await settle();
    expect(h.f.osc).toEqual([]);
    h.f.type(CTRL_D);
    expect(await h.left).toBe(0);
  });

  it("copies the report path with c when the terminal has a clipboard", async () => {
    const facts: Facts = { ...FACTS, report: ".rewa/last/report.json" };
    const h = home({ facts: (tell) => (tell(facts), () => {}) });
    await settle();
    expect(keyLine(h.f)).toContain("c copy path");
    h.f.type("c");
    expect(h.f.osc).toContain(`\u001b]52;c;${Buffer.from(".rewa/last/report.json").toString("base64")}\u0007`);
    expect(keyLine(h.f)).toContain("Copied .rewa/last/report.json.");
    h.f.type(CTRL_D);
    await h.left;
    const off = home({ env: { ...MODERN, REWA_NO_OSC: "1" }, facts: (tell) => (tell(facts), () => {}) });
    await settle();
    expect(keyLine(off.f)).not.toContain("copy path");
    off.f.type("c");
    expect(off.f.osc).toEqual([]);
    off.f.type(CTRL_C, CTRL_D);
    await off.left;
  });
});

describe("the start screen in a pipe", () => {
  it("prints the same facts and starter commands without ANSI or cursor movement", async () => {
    let out = "";
    const code = await openHome({
      input: new FakeInput(),
      output: { write: (text: string) => void (out += text) },
      env: { TERM: "xterm-256color" },
      cwd: "/code/shop",
      version: "1.2.3",
      run: async () => 0,
      facts: (tell) => (tell(FACTS), () => {}),
    });
    expect(code).toBe(0);
    expect(out).not.toContain("\u001b");
    expect(out).not.toContain("\r");
    for (const part of [
      "/code/shop",
      "JavaScript package, 42 files",
      "Languages: JavaScript",
      "Ports: go-port (Go), rust-port (Rust)",
      "Config: rewa.app.json",
      ...STARTERS.map((s) => s.name),
      ...STARTERS.map((s) => s.cli),
    ]) expect(out, part).toContain(part);
  });
});
