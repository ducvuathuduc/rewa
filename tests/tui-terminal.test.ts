// What REWA believes about a terminal, from the variables that real terminals
// set. A wrong guess shows as broken signs or as codes in a log.
import { describe, expect, it } from "vitest";
import { type Output, hasBlocks, sizeOf, terminalOf } from "../src/tui/terminal.js";
import { colourDepth, colourOn, inCi, paint } from "../src/ui.js";

const TTY = { isTTY: true, columns: 100, rows: 30 };
type Os = [platform: NodeJS.Platform, version: string];
const WIN11: Os = ["win32", "10.0.26100"];
const WIN10: Os = ["win32", "10.0.19045"];
const WIN10_1607: Os = ["win32", "10.0.14393"];
const WIN8: Os = ["win32", "6.3.9600"];
const MAC: Os = ["darwin", "24.6.0"];
const LINUX: Os = ["linux", "6.8.0"];

const look = (env: NodeJS.ProcessEnv, [platform, version]: Os, language = "en-US") => {
  const t = terminalOf(TTY, env, platform, version, () => language);
  const signs = !hasBlocks(t.signs) ? "ascii" : t.signs.corners[0] === "╭" ? "modern" : "plain";
  return { live: t.live, moves: t.moves, depth: t.depth, signs, reflows: t.reflows };
};
const live = { live: true, moves: true };

describe("terminals", () => {
  it.each<[string, NodeJS.ProcessEnv, Os, object]>([
    ["Windows Terminal", { WT_SESSION: "a-b" }, WIN11, { ...live, depth: 24, signs: "modern", reflows: true }],
    ["the console of Windows 10 and 11", {}, WIN10, { ...live, depth: 24, signs: "plain", reflows: true }],
    ["the console of an early Windows 10", {}, WIN10_1607, { ...live, depth: 8, signs: "plain" }],
    ["the console of Windows 8", {}, WIN8, { ...live, depth: 4, signs: "plain" }],
    ["VS Code on Windows", { TERM_PROGRAM: "vscode", COLORTERM: "truecolor" }, WIN11, { ...live, depth: 24, signs: "modern" }],
    ["a JetBrains terminal on Windows", { TERMINAL_EMULATOR: "JetBrains-JediTerm" }, WIN11, { ...live, depth: 24, signs: "modern" }],
    ["VS Code on macOS", { TERM_PROGRAM: "vscode", TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8" }, MAC, { ...live, depth: 24, signs: "modern" }],
    ["the Terminal of macOS", { TERM_PROGRAM: "Apple_Terminal", TERM: "xterm-256color", LANG: "vi_VN.UTF-8" }, MAC, { ...live, depth: 8, signs: "modern", reflows: true }],
    ["iTerm", { TERM_PROGRAM: "iTerm.app", TERM_PROGRAM_VERSION: "3.5.0", TERM: "xterm-256color" }, MAC, { ...live, depth: 24, signs: "modern" }],
    ["an old iTerm", { TERM_PROGRAM: "iTerm.app", TERM_PROGRAM_VERSION: "2.9", TERM: "xterm-256color" }, MAC, { ...live, depth: 8 }],
    ["GNOME Terminal", { TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8", VTE_VERSION: "7600" }, LINUX, { ...live, depth: 24, signs: "modern", reflows: true }],
    ["kitty over ssh", { TERM: "xterm-kitty" }, LINUX, { ...live, depth: 24, signs: "modern" }],
    ["xterm", { TERM: "xterm", XTERM_VERSION: "XTerm(390)", LANG: "en_US.UTF-8" }, LINUX, { ...live, depth: 4, signs: "modern", reflows: false }],
    ["tmux", { TERM: "tmux-256color", TMUX: "/tmp/tmux-0/default,1,0", LANG: "C.UTF-8" }, LINUX, { ...live, depth: 8, signs: "modern", reflows: true }],
    ["tmux with all colours", { TERM: "tmux-256color", TMUX: "x", COLORTERM: "truecolor" }, LINUX, { ...live, depth: 24 }],
    ["GNU screen", { TERM: "screen.xterm-256color", STY: "1.pts", COLORTERM: "truecolor" }, LINUX, { ...live, depth: 8, reflows: false }],
    ["the Linux console", { TERM: "linux", LANG: "en_US.UTF-8" }, LINUX, { ...live, depth: 4, signs: "plain", reflows: false }],
    ["a locale without UTF-8", { TERM: "xterm-256color", LANG: "C" }, LINUX, { ...live, depth: 8, signs: "ascii" }],
    ["LC_ALL before LANG", { TERM: "xterm-256color", LC_ALL: "POSIX", LANG: "en_US.UTF-8" }, LINUX, { ...live, signs: "ascii" }],
    ["an unknown terminal", { TERM: "adm3a" }, LINUX, { ...live, depth: 0 }],
    ["a dumb terminal, a screen reader", { TERM: "dumb" }, LINUX, { live: false, moves: false, depth: 0 }],
    ["CI with a terminal", { TERM: "xterm-256color", CI: "true" }, LINUX, { live: false, moves: false, depth: 0 }],
    ["CI=false", { TERM: "xterm-256color", CI: "false" }, LINUX, { ...live, depth: 8 }],
    ["NO_COLOR", { TERM: "xterm-256color", NO_COLOR: "1" }, LINUX, { ...live, depth: 0 }],
    ["REWA_NO_ANIMATION", { TERM: "xterm-256color", REWA_NO_ANIMATION: "1" }, LINUX, { live: true, moves: false, depth: 8 }],
  ])("%s", (_, env, os, expected) => {
    expect(look(env, os)).toMatchObject(expected);
  });

  it("draws no frames with an East Asian font of the old Windows console", () => {
    expect(look({}, WIN10, "ja-JP").signs).toBe("ascii");
    expect(look({}, WIN10, "zh-CN").signs).toBe("ascii");
    expect(look({ WT_SESSION: "1" }, WIN10, "ja-JP").signs).toBe("modern");
    expect(look({}, WIN10, "vi-VN").signs).toBe("plain");
  });

  it("is not live without a terminal, whatever the variables say", () => {
    const t = terminalOf({ isTTY: false }, { WT_SESSION: "1", FORCE_COLOR: "3", TERM: "xterm-kitty" }, ...WIN11);
    expect(t).toMatchObject({ live: false, moves: false, depth: 24, columns: 80, rows: 24 });
  });
});

describe("the size", () => {
  it("comes from the terminal, else from the variables, else it is the usual one", () => {
    expect(sizeOf({ columns: 120, rows: 50 }, { COLUMNS: "10", LINES: "5" })).toEqual({ columns: 120, rows: 50 });
    expect(sizeOf({ columns: 0, rows: 0 }, { COLUMNS: "132", LINES: "43" })).toEqual({ columns: 132, rows: 43 });
    expect(sizeOf({}, { COLUMNS: "wide", LINES: "-4" })).toEqual({ columns: 80, rows: 24 });
  });

  it("is asked for again each time", () => {
    const output: Pick<Output, "columns" | "rows" | "_refreshSize"> = {
      columns: 100, rows: 30,
      _refreshSize() {
        this.columns = 72;
      },
    };
    expect(sizeOf(output, {})).toEqual({ columns: 72, rows: 30 });
  });
});

describe("colour", () => {
  it.each<[string | undefined, number]>([["0", 0], ["false", 0], ["1", 4], ["", 4], ["true", 4], ["2", 8], ["3", 24]])("FORCE_COLOR=%s decides also for a pipe", (value, depth) => {
    expect(colourDepth({ FORCE_COLOR: value, CI: "1" }, { isTTY: false }, ...LINUX)).toBe(depth);
    expect(colourDepth({ FORCE_COLOR: value, NO_COLOR: "1" }, { isTTY: true }, ...LINUX)).toBe(0);
  });

  it("writes none to a pipe, a file or CI", () => {
    expect(colourOn({ TERM: "xterm-256color" }, { isTTY: false })).toBe(false);
    expect(colourOn({ TERM: "xterm-256color", CI: "1" }, { isTTY: true })).toBe(false);
    expect(inCi({ CI: "0" })).toBe(false);
    expect(inCi({ CI: "woodpecker" })).toBe(true);
  });

  it("starts and ends each style with the codes of the depth", () => {
    expect(paint("good", "x", 24)).toBe("\u001b[32mx\u001b[39m");
    expect(paint("brand", "x", 24)).toBe("\u001b[38;2;149;116;255mx\u001b[39m");
    expect(paint("brand", "x", 8)).toBe("\u001b[38;5;99mx\u001b[39m");
    expect(paint("brand", "x", 4)).toBe("\u001b[95mx\u001b[39m");
    expect(paint("dim", "x", true)).toBe("\u001b[2mx\u001b[22m");
    expect(paint("mark", "x", 4)).toBe("\u001b[7mx\u001b[27m");
    for (const off of [0, false] as const) expect(paint("bad", "x", off)).toBe("x");
    expect(paint("bad", "", 24)).toBe("");
  });
});

describe("effects a terminal can show", () => {
  const caps = (env: NodeJS.ProcessEnv, [platform, version]: Os = WIN11, tty = true) =>
    terminalOf({ isTTY: tty, columns: 100, rows: 30 }, env, platform, version).caps;

  it("checks each effect from what the terminal says about itself", () => {
    expect(caps({ WT_SESSION: "1" })).toEqual({ sync: true, title: true, tabProgress: true, links: true, clipboard: true });
    expect(caps({ TERM: "xterm-256color", COLORTERM: "truecolor", VTE_VERSION: "7600", LANG: "en_US.UTF-8" }, LINUX)).toMatchObject({
      sync: true, title: true, tabProgress: true, links: true, clipboard: true,
    });
    expect(caps({ TERM: "xterm", XTERM_VERSION: "XTerm(390)", LANG: "en_US.UTF-8" }, LINUX)).toMatchObject({ sync: false, tabProgress: false, links: true });
    expect(caps({ TERM: "linux", LANG: "en_US.UTF-8" }, LINUX)).toEqual({ sync: false, title: false, tabProgress: false, links: false, clipboard: false });
    // An old Windows console has none of them.
    expect(caps({}, WIN10)).toEqual({ sync: false, title: false, tabProgress: false, links: false, clipboard: false });
  });

  it("turns effects off with the environment and with no terminal", () => {
    expect(caps({ WT_SESSION: "1", REWA_NO_OSC: "1" })).toEqual({ sync: true, title: false, tabProgress: false, links: false, clipboard: false });
    expect(caps({ WT_SESSION: "1", REWA_NO_SYNC: "1" })).toMatchObject({ sync: false, title: true });
    expect(caps({ WT_SESSION: "1", NO_COLOR: "1" })).toEqual({ sync: true, title: false, tabProgress: false, links: false, clipboard: false });
    expect(caps({ WT_SESSION: "1", CI: "true" })).toEqual({ sync: false, title: false, tabProgress: false, links: false, clipboard: false });
    expect(caps({ WT_SESSION: "1" }, WIN11, false)).toEqual({ sync: false, title: false, tabProgress: false, links: false, clipboard: false });
    expect(caps({ WT_SESSION: "1", TERM: "dumb" })).toEqual({ sync: false, title: false, tabProgress: false, links: false, clipboard: false });
  });
});
