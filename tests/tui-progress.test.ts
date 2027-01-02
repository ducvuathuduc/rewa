// A long check on a terminal, in a pipe and in CI, and its result as a card.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EngineRunResult } from "../src/engine/engine-run.js";
import { type PackageGateResult, trackGate } from "../src/port-project/package-gate.js";
import { progressLine } from "../src/toolkit-cli/gate-progress.js";
import { differing, gateCard, resultCard } from "../src/tui/card.js";
import { liveProgress, stepLines } from "../src/tui/progress.js";
import { type Terminal, terminalOf } from "../src/tui/terminal.js";
import { widthOf, withoutColour } from "../src/tui/text.js";
import { verdictOf } from "../src/tui/verdict.js";
import { STEP_WORDS, isStepWord, stepOf } from "../src/tui/words.js";
import { FakeTerminal } from "./tui-fake-terminal.js";

const LIVE = { WT_SESSION: "1", COLORTERM: "truecolor" };
const BARE = { WT_SESSION: "1", NO_COLOR: "1" };
const terminal = (columns = 100, env: NodeJS.ProcessEnv = BARE): Terminal => terminalOf({ isTTY: true, columns, rows: 30 }, env, "win32", "10.0.26100", () => "en");
const bare = (lines: readonly string[]): string[] => lines.map((l) => l.replace(/\u001b\[[\d;]*m/g, ""));

beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] }));
afterEach(() => void vi.useRealTimers());

describe("progress on a terminal", () => {
  it("has one line per step that changes in place, and leaves nothing behind", () => {
    const f = new FakeTerminal(100, 12);
    f.output.write("$ rewa gate\r\n");
    const p = liveProgress(f.output, LIVE);
    p.step("Running the original");
    vi.advanceTimersByTime(812);
    expect(f.text()[1]).toMatch(/^[▘▝▗▖] Recording the original$/);
    p.step("Running the original", { ended: "good" });
    p.step("Building the port");
    vi.advanceTimersByTime(2_140);
    expect(f.text().slice(1)).toEqual([
      "✓ Recording the original  0.8 s",
      expect.stringMatching(/^[▘▝▗▖] Building the port {5}2 s$/),
      "  Ctrl+C stops",
    ]);
    p.step("Building the port", { ended: "good" });
    p.step("Comparing", { done: 0, total: 60 });
    vi.advanceTimersByTime(12_000);
    p.step("Comparing", { done: 24, note: "2 differ so far" });
    // The bar eases into place: a few pictures later it stands at the count.
    vi.advanceTimersByTime(400);
    expect(f.text().slice(1)).toEqual([
      "✓ Recording the original  0.8 s",
      "✓ Building the port     2.1 s",
      expect.stringMatching(/^[▘▝▗▖] Comparing the port {4}█{9}▌·{14} {2}24 of 60 {2}12 s {2}2 differ so far$/),
      "  Ctrl+C stops",
    ]);
    expect(f.cursor).toMatchObject({ x: 0, y: 5, shown: true });
    p.end();
    f.output.write("the result\r\n");
    expect(f.text()).toEqual(["$ rewa gate", "the result"]);
    expect(f.unknown).toEqual([]);
    expect(f.output.listenerCount("resize")).toBe(0);
    const writes = f.writes.length;
    vi.advanceTimersByTime(5_000);
    expect(f.writes.length).toBe(writes);
  });

  it("turns the spinner in small writes", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, LIVE);
    p.step("Building the port");
    const before = f.writes.length;
    vi.advanceTimersByTime(800);
    expect(f.writes.length - before).toBe(10);
    expect(Math.max(...f.writes.slice(before).map((w) => w.length))).toBeLessThan(160);
    p.end();
  });

  it("draws at most 30 times a second, however fast the counts come", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, { ...LIVE, REWA_NO_ANIMATION: "1" });
    for (let i = 0; i <= 10_000; i++) {
      p.step("Comparing", { done: i, total: 10_000 });
      if (i % 10 === 0) vi.advanceTimersByTime(1);
    }
    expect(f.writes.length).toBeLessThan(35);
    p.end();
  });

  it("stands still with REWA_NO_ANIMATION, with a steady mark and the elapsed seconds", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, { ...LIVE, REWA_NO_ANIMATION: "1" });
    p.step("Building the port");
    const writes = f.writes.length;
    vi.advanceTimersByTime(900);
    expect(f.writes.length).toBe(writes);
    expect(f.text()[0]).toBe("· Building the port");
    vi.advanceTimersByTime(9_100);
    expect(f.text()[0]).toMatch(/^· Building the port {5}10 s$/);
    // The mark never turns and the name never pulses.
    expect(f.text()[0]).not.toMatch(/[▘▝▗▖]/);
    p.end();
  });

  it("stands still with motion reduced and REWA_REDUCED_MOTION, and writes no colour with color never", () => {
    for (const [env, settings] of [[{ ...LIVE, REWA_REDUCED_MOTION: "1" }, undefined], [LIVE, { motion: "reduced" as const }]] as const) {
      const f = new FakeTerminal(100, 12);
      const p = liveProgress(f.output, env, settings);
      p.step("Building the port");
      const writes = f.writes.length;
      vi.advanceTimersByTime(900);
      expect(f.writes.length).toBe(writes);
      expect(f.text()[0]).toBe("· Building the port");
      vi.advanceTimersByTime(9_100);
      expect(f.text()[0]).toMatch(/^· Building the port {5}10 s$/);
      p.end();
    }
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, LIVE, { color: "never" });
    p.step("Building the port");
    vi.advanceTimersByTime(800);
    expect(f.text()).toEqual([expect.stringMatching(/^[▘▝▗▖] Building the port$/), "  Ctrl+C stops"]);
    expect(f.writes.join("")).not.toMatch(/\u001b\[[\d;]*m/);
    p.end();
  });

  it("survives a new size, down to 20 columns", () => {
    const f = new FakeTerminal(100, 12);
    f.output.write("before\r\n");
    const p = liveProgress(f.output, LIVE);
    p.step("Running the original", { ended: "good", ms: 10 });
    p.step("Comparing", { done: 24, total: 60, note: "2 differ so far" });
    for (const [columns, rows] of [[60, 12], [20, 8], [35, 20], [120, 30]] as const) {
      f.resize(columns, rows);
      expect(f.text()).toHaveLength(4);
      expect(f.text()[0]).toBe("before");
      expect(f.text()[2]).toContain(columns >= 60 ? "Comparing the port" : "Comparing");
      expect(f.text()[3]).toContain("Ctrl+C stops");
    }
    p.end();
    expect(f.text()).toEqual(["before"]);
  });

  it("keeps lines that are logged above the steps", () => {
    const f = new FakeTerminal(60, 12);
    const p = liveProgress(f.output, BARE);
    p.step("Comparing", { done: 1, total: 4 });
    p.log("one\ntwo\ta tab");
    p.step("Comparing", { done: 2 });
    p.end();
    expect(f.text()).toEqual(["one", "two    a tab"]);
  });

  it("stays in one line whatever is in a name", () => {
    const f = new FakeTerminal(60, 12);
    const p = liveProgress(f.output, BARE);
    p.step("Asking the port: GET /a\r\n\u001b[2J?b", { note: "2\ndiffer" });
    expect(f.text()).toEqual([expect.stringMatching(/^· Asking the port: GET \/a \?b {4,}2 differ$/), "  Ctrl+C stops"]);
    p.end();
    expect(f.unknown).toEqual([]);
  });

  it("shows the last steps when there are more than rows", () => {
    const f = new FakeTerminal(60, 5);
    const p = liveProgress(f.output, BARE);
    const words = STEP_WORDS.slice(0, 9);
    for (const word of words) p.step(word, { ended: "good", ms: 0 });
    expect(f.text()).toEqual(words.slice(-3).map((word) => stepLines([{ name: word, ended: "good", ms: 0 }], terminal(60, { WT_SESSION: "1", NO_COLOR: "1" }))[0]!));
    p.end();
  });

  it("begins a step anew when it comes again", () => {
    const f = new FakeTerminal(60, 12);
    const p = liveProgress(f.output, BARE);
    p.step("Writing the brief", { ended: "good", ms: 9_000 });
    p.step("Comparing the port", { ended: "good", ms: 0 });
    p.step("Writing the brief");
    vi.advanceTimersByTime(1_300);
    expect(f.text().slice(0, 2)).toEqual(["✓ Comparing the port    0.0 s", expect.stringMatching(/^[▘▝▗▖] Writing the brief {5}1 s$/)]);
    p.end();
  });

  it("cuts a long name before the time and the counts", () => {
    const long = { name: "Asking the port again, without the requests that only one side accepts" };
    const lines = (columns: number): string[] => bare(stepLines([{ ...long, ended: "good", ms: 4_200 }, { ...long, done: 3, total: 12 }], terminal(columns), 0));
    expect(lines(100)).toEqual([`✓ ${long.name}  4.2 s`, expect.stringMatching(/^[▘▝▗▖] Asking the port again, without the requests that only one si… {2}█{6}·{18} {3}3 of 12$/)]);
    expect(lines(40)).toEqual(["✓ Asking the port again, withou…  4.2 s", expect.stringMatching(/^[▘▝▗▖] Asking the port again, wit… {3}3 of 12$/)]);
    for (const columns of [1, 8, 20, 30]) for (const l of lines(columns)) expect(widthOf(l)).toBeLessThan(Math.max(columns, 2));
  });

  it("does not move the counts while they grow", () => {
    const at = [1, 9, 10, 99, 100].map((done) => bare(stepLines([{ name: "Comparing", done, total: 1_000 }], terminal()))[0]!.indexOf(" of 1,000"));
    expect(new Set(at).size).toBe(1);
  });
});

describe("progress elsewhere", () => {
  it.each<[string, boolean, NodeJS.ProcessEnv]>([["a pipe", false, LIVE], ["CI", true, { CI: "1", TERM: "xterm-256color" }], ["a dumb terminal", true, { TERM: "dumb" }]])("is one plain line per finished step in %s", (_, isTTY, env) => {
    let out = "";
    const p = liveProgress({ write: (t) => (out += t), isTTY }, env);
    p.step("Building the port");
    vi.advanceTimersByTime(2_100);
    p.step("Building the port", { ended: "good" });
    p.step("Building the port", { ended: "good" });
    p.step("Comparing", { done: 1, total: 2 });
    p.log("a line");
    p.step("Comparing", { ended: "bad", ms: 400 });
    p.step("Building the port");
    vi.advanceTimersByTime(700);
    p.step("Building the port", { ended: "good" });
    p.end();
    vi.advanceTimersByTime(10_000);
    expect(out).toBe("Building the port ... ok, 2.1 s\na line\nComparing the port ... failed, 0.4 s\nBuilding the port ... ok, 0.7 s\n");
  });
});

describe("the progress of a gate", () => {
  const same = { status: "verdict", report: { divergenceCount: 0 } } as unknown as EngineRunResult;
  const differs = { status: "verdict", report: { divergenceCount: 2 } } as unknown as EngineRunResult;

  it("has three steps on a terminal and goes away for the result", () => {
    const f = new FakeTerminal(100, 12);
    const line = progressLine((t) => f.output.write(t), true, f.output, LIVE);
    const t = trackGate(4, line.tell);
    vi.advanceTimersByTime(900);
    t.building();
    t.built(true, 2_140);
    t.compared(same);
    t.compared(differs);
    vi.advanceTimersByTime(400);
    expect(f.text()).toEqual([
      "✓ Recording the original  0.9 s",
      "✓ Building the port     2.1 s",
      expect.stringMatching(/^[▘▝▗▖] Comparing the port {4}█{12}·{12} {2}2 of 4 {8}1 differs so far$/),
      "  Ctrl+C stops",
    ]);
    line.end();
    expect(f.text()).toEqual([]);
  });

  it("says that the port does not build", () => {
    const f = new FakeTerminal(100, 12);
    const line = progressLine((t) => f.output.write(t), true, f.output, BARE);
    const t = trackGate(4, line.tell);
    t.building();
    t.built(false, 500);
    expect(f.text()[1]).toBe("✗ Building the port     0.5 s");
    line.end();
  });

  it("shows a dot while the process is blocked, not a mark that stands still", () => {
    const f = new FakeTerminal(100, 12);
    const line = progressLine((t) => f.output.write(t), true, f.output, BARE);
    line.say("Running the original, then building and testing the port ...");
    expect(f.text()).toEqual(["· Comparing the port          the original, then the port", "  Ctrl+C stops"]);
    line.end();
    expect(f.text()).toEqual([]);
  });

  it("shows a steady dot and no stop key while a step is blocked", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, LIVE);
    p.step("Comparing the port", { done: 1, total: 4, blocked: true });
    vi.advanceTimersByTime(2_000);
    expect(f.text()[0]).toMatch(/^· Comparing the port/);
    expect(f.text().join("\n")).not.toMatch(/[▘▝▗▖]/);
    expect(f.text().join("\n")).not.toContain("Ctrl+C stops");
    p.end();
  });

  it("ends a step without counts when the next one begins, as in `rewa http check`", () => {
    const f = new FakeTerminal(100, 12);
    const line = progressLine((t) => f.output.write(t), true, f.output, BARE);
    for (const text of ["Building the port ...", "Asking the port ...", "Asking the port ...", "Asking the original 40 extra requests ..."]) {
      line.say(text);
      vi.advanceTimersByTime(1_000);
    }
    expect(f.text().slice(0, 3)).toEqual([
      "✓ Building the port     1.0 s",
      "✓ Asking the port       2.0 s",
      expect.stringMatching(/^[▘▝▗▖] Asking the original {4}1 s  40 extra requests$/),
    ]);
    line.end();
    expect(f.text()).toEqual([]);
  });

  it("prints nothing when its output goes nowhere, as with --json", () => {
    const f = new FakeTerminal(100, 12);
    const line = progressLine(() => {}, true, f.output, LIVE);
    trackGate(4, line.tell).building();
    vi.advanceTimersByTime(1_000);
    line.end();
    expect(f.writes).toEqual([]);
  });

  it("writes no code to the log of a CI job that has a terminal", () => {
    const f = new FakeTerminal(100, 12);
    const line = progressLine((t) => f.output.write(t), true, f.output, { CI: "true", TERM: "xterm-256color" });
    const t = trackGate(4, line.tell);
    t.building();
    t.built(true, 2_140);
    line.end();
    expect(f.writes.join("")).toBe("Building the port ... ok, 2.1 s\nComparing 4 functions ...\n");
  });
});

describe("where two values differ", () => {
  const marks = (a: string, b: string, width = 60): string => {
    const d = differing(terminal(), a, b, width);
    return `${d.original}\n${d.port}\n${d.under ?? ""}`;
  };

  it.each<[string, string, string]>([
    ["returns 167", "returns 166", "          ^"],
    ["returns true", "returns false", "        ^^^^^"],
    ['returns "Cup: 5.00"', 'returns "Cup: 5.0"', "                 ^"],
    ["returns 1", "throws RangeError", "^^^^^^^^^^^^^^^^^"],
    ["returns the colour", "returns the color", "            ^^^^^^"],
    ["returns 日本", "returns 日木", "          ^^"],
    ["returns [1, 2]", "returns [1, 2]", ""],
  ])("%j and %j", (a, b, under) => {
    expect(marks(a, b)).toBe(`${a}\n${b}\n${under}`);
  });

  it("stays in sight when the values are long", () => {
    const [a, b] = ["x", "y"].map((c) => `returns "${"lorem ipsum ".repeat(20)}${c}${" dolor".repeat(20)}"`) as [string, string];
    const [original, port, under] = marks(a, b, 50).split("\n") as [string, string, string];
    expect(original).toMatch(/^returns ….*ipsum x dolor.*…$/);
    expect(widthOf(original)).toBe(50);
    expect([original, port].map((l) => l[under.indexOf("^")])).toEqual(["x", "y"]);
  });

  it("uses colours where there are some, and no codes from the values", () => {
    const d = differing(terminal(100, LIVE), "returns 167", "returns 16\u001b[2J6", 60);
    expect(d.original).toBe("returns 16\u001b[32m\u001b[7m7\u001b[27m\u001b[39m");
    expect(d.port).toBe("returns 16\u001b[31m\u001b[7m6\u001b[27m\u001b[39m");
    expect(d.under).toBeUndefined();
  });
});

describe("the look of progress and cards", () => {
  it("marks the running step in bold and colours the bar from pink to purple", () => {
    const t = terminal(100, LIVE);
    const lines = stepLines([
      { name: "Running the original", ended: "good", ms: 812 },
      { name: "Comparing", done: 24, total: 60, ms: 12_000 },
    ], t, 800);
    expect(bare(lines)).toEqual([
      "✓ Recording the original  0.8 s",
      expect.stringMatching(/^[▘▝▗▖] Comparing the port {4}█{9}▌·{14} {2}24 of 60 {2}12 s$/),
    ]);
    // The step that runs is in bold, the one that ended is not; the count is bold too.
    expect(lines[1]).toContain("\u001b[1mComparing the port");
    expect(lines[0]).not.toMatch(/\u001b\[1m/);
    expect(lines[1]).toContain("\u001b[1m24\u001b[22m of 60");
    // The filled cells have their own colours.
    const filled = [...lines[1]!.matchAll(/\u001b\[38;2;(\d+);(\d+);(\d+)m([█▌▎▍▊▋▉▏])/g)];
    expect(filled.length).toBeGreaterThan(2);
    expect(new Set(filled.map((m) => m.slice(1, 4).join(","))).size).toBeGreaterThan(2);
    // 16 colours and no colour.
    const low = stepLines([{ name: "Comparing", done: 24, total: 60 }], terminal(100, { ...LIVE, FORCE_COLOR: "1" }), 0);
    expect(low[0]).not.toContain("38;");
    expect(low[0]).toContain("\u001b[95m");
    expect(bare(stepLines([{ name: "Comparing", done: 24, total: 60 }], terminal(100, { ...LIVE, NO_COLOR: "1" }), 0))).toEqual(bare(stepLines([{ name: "Comparing", done: 24, total: 60 }], terminal(100), 0)));
    expect(stepLines([{ name: "Comparing", done: 24, total: 60 }], terminal(100, { ...LIVE, NO_COLOR: "1" }), 0)[0]).not.toContain("\u001b");
  });

  it("keeps the coloured progress inside narrow terminals", () => {
    for (const columns of [8, 20, 40, 80]) {
      for (const step of [{ name: "Comparing", done: 24, total: 60, note: "2 differ so far" }, { name: "A long name of a step that does not fit", ended: "good" as const, ms: 4_200 }]) {
        const line = stepLines([step], terminal(columns, LIVE), 800)[0]!;
        expect(widthOf(line)).toBeLessThan(Math.max(columns, 2));
        expect(bare([line])).toEqual(bare(stepLines([step], terminal(columns), 800)));
      }
    }
  });

  it("strengthens the counts and tints the labels of the result card", () => {
    const card = { style: "bad" as const, title: "Not passed", passed: 1, differs: 2, unchecked: 0, calls: [{ name: "discount", call: "discount(1)", original: "returns 1", port: "returns 2" }] };
    const lines = resultCard(terminal(80, LIVE), card);
    const text = lines.join("\n");
    // Border and title in the colour of the result.
    expect(lines[0]).toContain("\u001b[31m╭");
    expect(lines[0]).toContain("\u001b[31m\u001b[1m✗ Not passed");
    // Counts that matter are bold; a zero count is quiet.
    expect(text).toContain("\u001b[1m\u001b[32m✓ 1 matches\u001b[39m\u001b[22m");
    expect(text).toContain("\u001b[2m! 0 not checked\u001b[22m");
    // The labels of the two sides are tinted.
    expect(text).toContain("\u001b[2m\u001b[32m  original  \u001b[39m\u001b[22m");
    expect(text).toContain("\u001b[2m\u001b[31m  port      \u001b[39m\u001b[22m");
    // No colour keeps the plain card.
    expect(resultCard(terminal(80), card).join("\n")).not.toContain("\u001b");
    // Narrow cards keep their plain text and their width.
    const plain = { style: "bad" as const, title: "Not passed", passed: 1, differs: 2, unchecked: 0 };
    for (const columns of [8, 20, 40]) {
      const narrow = resultCard(terminal(columns, LIVE), plain);
      expect(Math.max(...narrow.map(widthOf))).toBeLessThan(columns);
      expect(bare(narrow)).toEqual(bare(resultCard(terminal(columns), plain)));
    }
  });
});

describe("the result as a card", () => {
  const unit = (api: string, cases: number): PackageGateResult["units"][number] => ({ api, verdict: "parity", cases });
  const wrong = (api: string): PackageGateResult["units"][number] => ({ api, verdict: "failed", cases: 576, differences: 227, examples: [{ call: `${api}(333, 50)`, original: "returns 167", port: "returns 166" }] });
  const result = (r: Partial<PackageGateResult>): PackageGateResult => ({ decision: "failed", exitCode: 1, units: [], notChecked: [], ...r });
  const card = (r: Partial<PackageGateResult>, t = terminal(80)): string => bare(gateCard(t, result(r), { pair: "javascript->go", ms: 3_100 })).join("\n");

  it("shows the call, the original and the port under each other", () => {
    expect(card({ units: [wrong("discount"), unit("lineTotal", 1_000)] })).toBe([
      "╭─ ✗ Not passed ─────────────────────── JavaScript to Go, 1,576 calls, 3.1 s ─╮",
      "│ ✓ 1 matches   ✗ 1 differs   ! 0 not checked                                 │",
      "│                                                                             │",
      "│ discount   227 of 576 calls differ                                          │",
      "│   discount(333, 50)                                                         │",
      "│   original  returns 167                                                     │",
      "│   port      returns 166                                                     │",
      "│                       ^                                                     │",
      "│                                                                             │",
      "│ Matching: lineTotal                                                         │",
      "╰─────────────────────────────────────────────────────────────────────────────╯",
    ].join("\n"));
  });

  it("counts in good English, and never cuts a count", () => {
    const some = { units: [wrong("discount"), { ...wrong("label"), cases: 1_200, differences: 1 }, unit("ok", 1)], notChecked: [{ api: "now", reason: "its answer changes" }] };
    expect(card(some)).toContain("label   1 of 1,200 calls differs");
    expect(card(some, terminal(40))).toContain("│ ✓ 1 matches   ✗ 2 differ            │\n│ ! 1 not checked                     │");
    expect(card(some, terminal(20))).toContain("│ ✓ 1 matches     │\n│ ✗ 2 differ      │\n│ ! 1 not checked │");
  });

  it("leaves out what is behind the title one after the other when it gets narrow", () => {
    const top = (columns: number): string => card({ units: [wrong("discount")] }, terminal(columns)).split("\n")[0]!;
    expect(top(80)).toMatch(/ JavaScript to Go, 576 calls, 3\.1 s ─╮$/);
    expect(top(50)).toMatch(/^╭─ ✗ Not passed ─+ 576 calls, 3\.1 s ─╮$/);
    expect(top(28)).toMatch(/^╭─ ✗ Not passed ─+ 3\.1 s ─╮$/);
    expect(top(20)).toMatch(/^╭─ ✗ Not passed ─+╮$/);
  });

  it("claims no more than was checked when everything matches", () => {
    const text = card({ decision: "passed", exitCode: 0, units: [unit("a", 10), unit("b", 10)], notes: ["no call of a gives cents"] });
    expect(text).toContain("✓ Passed");
    expect(text).toContain("! no call of a gives cents");
    expect(text).toContain("this is strong evidence, not a proof.");
    // The advice belongs to the places it speaks of.
    expect(text).toMatch(/│ ! no call of a gives cents +│\n│ Test these places yourself, or report them as unchecked\. +│\n│ +│\n│ Matching: a, b/);
    expect(card({ decision: "passed", exitCode: 0, units: [unit("a", 10)] })).not.toContain("Test these places");
  });

  it("does not sound better than it is when nothing was compared", () => {
    expect(card({ decision: "incomplete", exitCode: 3, notChecked: [{ api: "now", reason: "every call of the original throws", allFailed: true }] })).toContain("! Nothing was compared");
    const text = card({ reason: "the port has no function discount\n  at main.go:3" });
    expect(text).toContain("✗ The port cannot be checked");
    expect(text).toMatch(/│ The port has no function discount\. +│\n│   at main\.go:3 +│/);
    expect(card({ units: [wrong("a")] })).toContain("✗ Not passed");
  });

  it("stays short for a large package, and says what it leaves out", () => {
    const of = (n: number, name: string): string[] => Array.from({ length: n }, (_, i) => `${name}${i}`);
    const text = card({
      units: [...of(60, "fine").map((api) => unit(api, 1)), ...of(8, "bad").map(wrong)],
      notChecked: [...of(30, "clock").map((api) => ({ api, reason: "its answer changes" })), ...of(8, "odd").map((api) => ({ api, reason: `it needs ${api}` }))],
      notes: of(8, "no call of bad"),
    });
    expect(text).toContain("✓ 60 match   ✗ 8 differ   ! 38 not checked");
    expect(text).not.toContain("fine0");
    expect(text).toContain("Not checked: odd3. It needs odd3.");
    expect(text).not.toContain("odd4");
    expect(text).toContain("and 4 more functions for other reasons");
    expect(text).toContain("! no call of bad4");
    expect(text).toContain("and 3 more");
    expect(text.split("\n").length).toBeLessThan(55);
    // A few names are worth a line, and each kind of line stands on its own.
    expect(card({ units: [...of(12, "fine").map((api) => unit(api, 1)), wrong("bad")], notes: ["no call of bad"] })).toMatch(/│ ! no call of bad +│\n│ +│\n│ Matching: fine0, fine1/);
  });

  it("names what was not checked and why", () => {
    const text = card({ decision: "incomplete", exitCode: 3, units: [unit("a", 10)], notChecked: [{ api: "now", reason: "its answer changes" }, { api: "later", reason: "its answer changes" }] });
    expect(text).toContain("! Not everything was checked");
    expect(text).toContain("! 2 not checked");
    expect(text).toContain("Not checked: now, later. Its answer changes.");
  });

  it("shows the compiler when the port does not build", () => {
    const text = card({ build: "error[E0308]: mismatched types\r\n  --> src/lib.rs:4:5\n\u001b[31mx" });
    expect(text).toContain("✗ The port does not build");
    expect(text).toContain("Nothing was compared.");
    expect(text).toContain("│   --> src/lib.rs:4:5");
    // What could not be checked in any case is still named, the functions that were not built are not.
    const some = card({ build: "error: x", units: [{ api: "label", verdict: "failed", cases: 0, build: "error: x" }], notChecked: [{ api: "now", reason: "its answer changes" }] });
    expect(some).toMatch(/│ error: x +│\n│ +│\n│ Not checked: now\. Its answer changes\. +│/);
    expect(some).not.toContain("label");
  });

  it("says for each function without a call what is wrong with it", () => {
    const text = card({
      units: [
        wrong("discount"), { api: "label", verdict: "failed", cases: 0, reason: "the port has no function with this name" }, { api: "price", verdict: "failed", cases: 0, reason: "the port has no function with this name" },
        { api: "total", verdict: "failed", cases: 0, reason: "the port does not build", build: "main.go:3: undefined: x" },
      ],
    });
    expect(text).toMatch(/│ label, price: the port has no function with this name\. +│\n│ total: cannot be built\. +│\n│ main\.go:3: undefined: x +│/);
  });

  it("shows five calls and names the others", () => {
    const text = card({ units: Array.from({ length: 9 }, (_, i) => wrong(`f${i}`)) });
    expect(text.match(/original/g)).toHaveLength(5);
    expect(text).toContain("Also not right: f5, f6, f7, f8");
  });

  it.each([8, 20, 40, 60, 80, 200])("fits in %i columns", (columns) => {
    const t = terminal(columns, LIVE);
    const r = result({ units: [wrong("discount"), wrong("a name that is very long ".repeat(9)), unit("ok", 1)], notChecked: [{ api: "日本語".repeat(20), reason: "x ".repeat(200) }] });
    for (const l of gateCard(t, r, { pair: "javascript->typescript", ms: 1 })) expect(widthOf(l)).toBeLessThan(columns);
  });

  it("works for other checks too", () => {
    const lines = bare(resultCard(terminal(60), { style: "bad", title: "3 of 40 answers differ", passed: 37, differs: 3, unchecked: 0, calls: [{ name: "GET /posts/9", call: "status", original: "404", port: "500" }] }));
    expect(lines[0]).toMatch(/^╭─ ✗ 3 of 40 answers differ ─+╮$/);
    expect(lines.join("\n")).toContain("GET /posts/9");
  });
});

describe("the effects of progress and cards", () => {
  it("shows the step in the title and the tab, and clears both when it ends", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, LIVE);
    p.step("Building the port");
    expect(f.osc).toContain("\u001b]0;rewa - Building the port\u0007");
    expect(f.osc.some((s) => s.startsWith("\u001b]9;4;3;"))).toBe(true);
    p.step("Comparing", { done: 24, total: 60 });
    expect(f.osc).toContain("\u001b]0;rewa - Comparing the port\u0007");
    expect(f.osc.some((s) => s.startsWith("\u001b]9;4;1;40"))).toBe(true);
    p.end();
    expect(f.osc.some((s) => s.startsWith("\u001b]9;4;0;"))).toBe(true);
    expect(f.osc.at(-1)).toBe("\u001b]0;rewa\u0007");
  });

  it("writes no OSC sequence with REWA_NO_OSC or in a pipe", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, { ...LIVE, REWA_NO_OSC: "1" });
    p.step("Comparing", { done: 1, total: 2 });
    p.end();
    expect(f.osc).toEqual([]);
    const out: string[] = [];
    const pipe = liveProgress({ write: (t) => (out.push(t), true), isTTY: false }, LIVE);
    pipe.step("Comparing", { done: 1, total: 2 });
    pipe.end();
    expect(out.join("")).not.toContain("\u001b]");
  });

  it("eases the bar into place while the count already shows the target", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, LIVE);
    p.step("Comparing", { done: 0, total: 60 });
    vi.advanceTimersByTime(150);
    p.step("Comparing", { done: 24 });
    vi.advanceTimersByTime(10);
    const middle = f.text().find((l) => l.includes("24 of 60"))!;
    expect(middle).not.toContain("█".repeat(9));
    vi.advanceTimersByTime(320);
    expect(f.text().find((l) => l.includes("24 of 60"))).toMatch(/█{9}▌·{14}/);
    p.end();
  });

  it("pulses the running step between the accent and the brand colour", () => {
    const t = terminal(100, LIVE);
    const a = stepLines([{ name: "Comparing" }], t, 0)[0]!;
    const b = stepLines([{ name: "Comparing" }], t, 75)[0]!;
    const nameColour = (line: string): string => /\u001b\[38;2;([\d;]+)m\u001b\[1mComparing the port/.exec(line)?.[1] ?? "";
    expect(nameColour(a)).not.toBe("");
    expect(nameColour(b)).not.toBe("");
    expect(nameColour(a)).not.toBe(nameColour(b));
    expect(withoutColour(a).slice(2)).toBe(withoutColour(b).slice(2));
    expect(a).toContain("\u001b[1mComparing the port");
    expect(b).toContain("\u001b[1mComparing the port");
  });

  it("links report and evidence paths in result cards and flashes once", () => {
    const t = terminal(100, LIVE);
    const card = {
      style: "good" as const, title: "Passed", passed: 3, differs: 0, unchecked: 0,
      report: ".rewa/last/report.json", evidence: [".rewa/evidence/run.jsonl"],
      more: ["See .rewa/last/report.json"],
    };
    const lines = resultCard(t, card);
    const text = lines.join("\n");
    expect(text).toContain("\u001b]8;;file://");
    expect(text).toContain("report.json");
    expect(text).toContain("\u001b]8;;\u001b\\");
    for (const line of lines) expect(widthOf(line)).toBeLessThan(100);
    const plain = resultCard(terminal(100, BARE), card).join("\n");
    expect(plain).not.toContain("\u001b]8;;");
    expect(plain).toContain(".rewa/last/report.json");
    const base = resultCard(t, card);
    const flashed = resultCard(t, card, { flash: 0.5 });
    expect(flashed.map(withoutColour)).toEqual(base.map(withoutColour));
    expect(flashed[0]).not.toBe(base[0]);
    expect(resultCard(t, card, 0.5)[0]).toBe(flashed[0]);
  });
});

describe("the words of a step", () => {
  const LEGACY = [
    "Thinking", "Working", "Comparing", "Running the original", "Building the port", "Building the original",
    "Building cart", "Building the whole port", "Reading the project", "Finding the functions of 2 packages",
    "Looking for functions that the plan lacks", "Reading the declarations of 2 packages",
    "Comparing the finished program: rewa.app.json", "Running the original, then building and testing the port",
    "Asking the original 13 requests, run 1 of 2", "Asking the port", "Asking the port the same",
    "Asking both servers many things at once", "Asking the original 40 extra requests",
    "A difference: asking the original once more", "That may be chance: asking the original again, 1 of at most 3 times",
    "The requests changed, so the original is asked again", "Files next to the original changed, so it is asked again",
    "First the check: only a port that answers like the original is measured",
    "Running both once, so that their files are in memory", "Measuring time, run 5 of 5", "Measuring memory",
    "Measuring, run 1 of 5", "Looking at the files that must be shipped",
    "Other programs use most of the processors, waiting for a calmer moment",
    "no finished record yet: recording the source first", "candidate build: ok (10 ms)", "source build: ok (10 ms)",
    "running both programs on 3 extra cases", "cart: unstable (x)", "cart: refused (x)", "cart: passed",
    "cart: failed (x)", "flow: recorded (3 checkpoints)", "flow: refused (x)", "flow: incomplete (x)",
    "recorded again: x.json", "candidate: 1 on the old recording, 2 on the new one", "ob.id: replaying trace on dir",
    "GET /posts   200", "New difference: GET /posts body", "unchanged candidate: exit 0 in 5 ms",
    "contract has no Obligations: Status is incomplete", "invalid: digest",
    "rerunning 2 required Obligation(s) on the sealed Candidate", "expected 1, observed 2",
  ];

  it("names every step after the local action and never after a thought", () => {
    expect(STEP_WORDS).toEqual(expect.arrayContaining([
      "Looking at the folder", "Planning the rewrite", "Writing the brief", "Recording the original",
      "Comparing the port", "Checking the receipt", "Measuring", "Planting small mistakes", "Writing files",
    ]));
    for (const label of LEGACY) {
      const { word, detail } = stepOf(label);
      expect(isStepWord(word), label).toBe(true);
      expect(word.toLowerCase(), label).not.toContain("thinking");
      expect((detail ?? "").toLowerCase(), label).not.toContain("thinking");
    }
    expect(stepOf("Thinking")).toEqual({ word: "Running the command" });
  });

  it("shows only words of the vocabulary on a terminal", () => {
    const f = new FakeTerminal(100, 30);
    const p = liveProgress(f.output, LIVE);
    for (const label of LEGACY) p.step(label, { ended: "good", ms: 1 });
    for (const line of f.text()) {
      const text = line.replace(/^[✓✗·▘▝▗▖] /, "").toLowerCase();
      expect(text, line).not.toContain("thinking");
      expect(STEP_WORDS.some((word) => text.startsWith(word.toLowerCase())), line).toBe(true);
    }
    p.end();
  });
});

describe("the timing of the indicator", () => {
  it("keeps a dot for the first 80 ms and lights the blocks after", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, LIVE);
    p.step("Comparing the port");
    expect(f.text()[0]).toBe("· Comparing the port");
    vi.advanceTimersByTime(79);
    expect(f.text()[0]).toBe("· Comparing the port");
    vi.advanceTimersByTime(1);
    expect(f.text()[0]).toMatch(/^[▘▝▗▖] Comparing the port$/);
    p.end();
  });

  it("shows elapsed seconds only after 1 s", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, LIVE);
    p.step("Comparing the port");
    vi.advanceTimersByTime(960);
    expect(f.text()[0]).not.toMatch(/\d+ s/);
    vi.advanceTimersByTime(80);
    expect(f.text()[0]).toMatch(/^[▘▝▗▖] Comparing the port {4}1 s$/);
    p.end();
  });

  it("shows the stop key only while a running step can be stopped", () => {
    const f = new FakeTerminal(100, 12);
    const p = liveProgress(f.output, LIVE);
    p.step("Building the port");
    expect(f.text()).toContain("  Ctrl+C stops");
    p.step("Building the port", { ended: "good" });
    expect(f.text().join("\n")).not.toContain("Ctrl+C stops");
    p.end();
  });
});

describe("reduced motion and plain output", () => {
  it("stops the pulse and the bar easing with motion reduced or REWA_REDUCED_MOTION", () => {
    for (const [env, settings] of [[{ ...LIVE, REWA_REDUCED_MOTION: "1" }, undefined], [LIVE, { motion: "reduced" as const }]] as const) {
      const f = new FakeTerminal(100, 12);
      const p = liveProgress(f.output, env, settings);
      p.step("Comparing the port", { done: 0, total: 60 });
      vi.advanceTimersByTime(150);
      p.step("Comparing the port", { done: 24 });
      const line = f.text().find((l) => l.includes("24 of 60"))!;
      expect(line).toMatch(/^· Comparing the port {4}█{9}▌·{14} {2}24 of 60$/);
      const before = f.text()[0]!;
      vi.advanceTimersByTime(400);
      expect(f.text()[0]).toBe(before);
      p.end();
    }
  });

  it.each<[string, boolean, NodeJS.ProcessEnv]>([
    ["no terminal", false, LIVE],
    ["CI", true, { CI: "true", TERM: "xterm-256color" }],
    ["a dumb terminal", true, { TERM: "dumb" }],
  ])("writes one plain line per step with no ANSI or cursor movement in %s", (_, isTTY, env) => {
    let out = "";
    const p = liveProgress({ write: (t) => (out += t), isTTY }, env);
    p.step("Building the port");
    vi.advanceTimersByTime(1_200);
    p.step("Building the port", { ended: "good" });
    p.step("Comparing the port", { done: 1, total: 2 });
    p.step("Comparing the port", { ended: "bad", ms: 400 });
    p.end();
    expect(out).toBe("Building the port ... ok, 1.2 s\nComparing the port ... failed, 0.4 s\n");
    expect(out).not.toContain("\u001b");
    expect(out).not.toContain("\r");
  });

  it.each<[string, NodeJS.ProcessEnv]>([["CI", { CI: "true", TERM: "xterm-256color" }], ["TERM=dumb", { TERM: "dumb" }]])("prints plain lines for a gate in %s", (_, env) => {
    const f = new FakeTerminal(100, 12);
    const line = progressLine((t) => f.output.write(t), true, f.output, env);
    const t = trackGate(4, line.tell);
    t.building();
    t.built(true, 2_140);
    line.end();
    expect(f.writes.join("")).toBe("Building the port ... ok, 2.1 s\nComparing 4 functions ...\n");
    expect(f.writes.join("")).not.toContain("\u001b");
    expect(f.writes.join("")).not.toContain("\r");
  });

  it("writes no ANSI and no box drawing with ascii true or theme plain", () => {
    for (const settings of [{ ascii: true }, { theme: "plain" as const }] as const) {
      const t = terminalOf({ isTTY: true, columns: 100, rows: 30 }, LIVE, "win32", "10.0.26100", () => "en", settings);
      expect(t.depth).toBe(0);
      expect(t.signs.corners).toEqual(["+", "+", "+", "+"]);
      const text = stepLines([
        { name: "Comparing the port", done: 24, total: 60, ms: 12_000 },
        { name: "Building the port", ended: "good", ms: 500 },
      ], t, 800).join("\n");
      expect(text).not.toContain("\u001b");
      expect(text).toMatch(/^[\x20-\x7e\n]*$/);
      expect(text).toContain("Comparing the port");
    }
  });

  it("keeps the same verdict words and exit codes in every mode", () => {
    expect([0, 1, 2, 3, 4].map((code) => verdictOf(code, false))).toEqual([
      ["good", "Done"],
      ["bad", "Not passed"],
      ["warn", "The command was not right, see above"],
      ["warn", "Not finished, see above. /doctor shows what is missing."],
      ["bad", "Invalid receipt, see above"],
    ]);
    expect(verdictOf(0, true)).toEqual(["warn", "Stopped"]);
    expect(verdictOf(new Error("boom"), false)).toEqual(["bad", "The command crashed: boom"]);
    expect(verdictOf(7, false)).toEqual(["warn", "The command broke off with code 7"]);
  });
});
