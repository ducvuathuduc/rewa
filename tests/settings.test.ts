// Settings: three layers, the nearest wins, one validator, clear reasons, and
// the look of the terminal that follows from them.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SETTING_KEYS,
  defaultEditor,
  defaultsOf,
  layerPath,
  loadSettings,
  pathsOf,
  setSetting,
  unsetSetting,
  validateSetting,
  valueFromText,
} from "../src/settings.js";
import { hasBlocks, terminalOf } from "../src/tui/terminal.js";

const made: string[] = [];
afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
});

/** A home and a project folder of their own; nothing touches the real ones. */
function place(extra: NodeJS.ProcessEnv = {}): { home: string; cwd: string; env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), "rewa-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "rewa-project-"));
  made.push(home, cwd);
  return { home, cwd, env: { HOME: home, USERPROFILE: home, ...extra } };
}

const write = (file: string, value: unknown): void => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};

describe("defaults", () => {
  it("are documented and used when no file exists", () => {
    const { cwd, env } = place();
    const loaded = loadSettings({ cwd, env });
    expect(loaded.problems).toEqual([]);
    expect(loaded.settings).toEqual({
      theme: "auto",
      color: "auto",
      motion: "auto",
      ascii: false,
      footer: true,
      "footer.items": ["cwd", "version", "rewrite", "ready"],
      editor: "",
    });
    expect(loaded.entries.theme).toEqual({ key: "theme", value: "auto", source: "default", default: "auto" });
    expect(loaded.entries.footer).toEqual({ key: "footer", value: true, source: "default", default: true });
    expect(SETTING_KEYS).toEqual(["theme", "color", "motion", "ascii", "footer", "footer.items", "editor"]);
  });

  it("take the editor from $VISUAL, then $EDITOR", () => {
    expect(defaultEditor({ VISUAL: "code --wait", EDITOR: "vim" })).toBe("code --wait");
    expect(defaultEditor({ EDITOR: "nano" })).toBe("nano");
    expect(defaultEditor({ VISUAL: "  ", EDITOR: "nano" })).toBe("nano");
    expect(defaultEditor({})).toBe("");
    expect(defaultsOf({ EDITOR: "vi" }).editor).toBe("vi");
  });

  it("name the three files in scope order", () => {
    const { home, cwd, env } = place();
    expect(pathsOf(cwd, env).map((p) => p.file)).toEqual([
      join(home, ".rewa", "settings.json"),
      join(cwd, ".rewa", "settings.json"),
      join(cwd, ".rewa", "settings.local.json"),
    ]);
    expect(layerPath("local", cwd, env)).toBe(join(cwd, ".rewa", "settings.local.json"));
  });

  it("read no home folder from a bare environment", () => {
    const loaded = loadSettings({ cwd: "/nowhere", env: { NO_COLOR: "1" } });
    expect(loaded.files.user).toBeUndefined();
    expect(loaded.settings.theme).toBe("auto");
  });
});

describe("the layers", () => {
  it("merge with the nearest one winning", () => {
    const { home, cwd, env } = place();
    write(join(home, ".rewa", "settings.json"), { theme: "dark", color: "never", editor: "vim" });
    write(join(cwd, ".rewa", "settings.json"), { theme: "light", footer: false });
    write(join(cwd, ".rewa", "settings.local.json"), { theme: "ansi" });
    const loaded = loadSettings({ cwd, env });
    expect(loaded.problems).toEqual([]);
    expect(loaded.settings).toEqual({
      theme: "ansi",
      color: "never",
      motion: "auto",
      ascii: false,
      footer: false,
      "footer.items": ["cwd", "version", "rewrite", "ready"],
      editor: "vim",
    });
    expect(loaded.entries.theme.source).toBe("local");
    expect(loaded.entries.color.source).toBe("user");
    expect(loaded.entries.footer.source).toBe("project");
    expect(loaded.entries.editor.source).toBe("user");
    expect(loaded.entries.motion.source).toBe("default");
    expect(loaded.entries.editor.default).toBe("");
  });

  it("fall back to the defaults of a layer that is not JSON, and say which file and why", () => {
    const { home, cwd, env } = place();
    const bad = join(cwd, ".rewa", "settings.json");
    write(bad, "{ not json");
    write(join(home, ".rewa", "settings.json"), { theme: "dark" });
    const loaded = loadSettings({ cwd, env });
    expect(loaded.settings.theme).toBe("dark");
    expect(loaded.problems).toHaveLength(1);
    expect(loaded.problems[0]!.file).toBe(bad);
    expect(loaded.problems[0]!.reason).toContain("not valid JSON");
  });

  it("say which value is bad, drop only that value, and keep the good ones of the same file", () => {
    const { home, cwd, env } = place();
    write(join(home, ".rewa", "settings.json"), { theme: "dark" });
    write(join(cwd, ".rewa", "settings.json"), { theme: "neon", color: "never" });
    const loaded = loadSettings({ cwd, env });
    expect(loaded.settings.theme).toBe("dark");
    expect(loaded.settings.color).toBe("never");
    expect(loaded.problems).toHaveLength(1);
    expect(loaded.problems[0]!.file).toBe(join(cwd, ".rewa", "settings.json"));
    expect(loaded.problems[0]!.reason).toContain("theme must be one of");
    expect(loaded.problems[0]!.reason).toContain('"neon"');
  });

  it("reject unknown keys and name the allowed ones", () => {
    const { cwd, env } = place();
    write(join(cwd, ".rewa", "settings.json"), { colour: "never", footer: false });
    const loaded = loadSettings({ cwd, env });
    expect(loaded.settings.footer).toBe(false);
    expect(loaded.problems).toHaveLength(1);
    expect(loaded.problems[0]!.reason).toContain('unknown key "colour"');
    expect(loaded.problems[0]!.reason).toContain("theme, color, motion, ascii, footer, footer.items, editor");
  });

  it("say when the file is not an object", () => {
    const { cwd, env } = place();
    write(join(cwd, ".rewa", "settings.json"), ["theme", "dark"]);
    const loaded = loadSettings({ cwd, env });
    expect(loaded.problems[0]!.reason).toContain("JSON object");
    expect(loaded.settings.theme).toBe("auto");
  });
});

describe("validation", () => {
  it.each<[string, unknown, string]>([
    ["theme", "neon", "theme must be one of auto, dark, light, ansi, plain; got \"neon\"."],
    ["theme", 3, "theme must be one of"],
    ["color", "sometimes", "color must be one of auto, always, never; got \"sometimes\"."],
    ["motion", "fast", "motion must be one of auto, reduced; got \"fast\"."],
    ["ascii", "true", "ascii must be true or false; got \"true\"."],
    ["footer", 1, "footer must be true or false; got 1."],
    ["editor", "", "editor must not be empty"],
    ["editor", "code\nvim", "one command on one line"],
    ["editor", 7, "editor must be a command"],
    ["footer.items", "cwd", "footer.items must be a list of cwd, version, rewrite, ready, elapsed"],
    ["footer.items", ["cwd", "time"], "footer.items must list only cwd, version, rewrite, ready, elapsed"],
    ["footer.items", ["cwd", "cwd"], "footer.items must not repeat an item"],
    ["nope", "x", 'unknown key "nope". Allowed keys: theme, color, motion, ascii, footer, footer.items, editor.'],
  ])("%j = %j is refused with the reason", (key, value, reason) => {
    const r = validateSetting(key, value);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain(reason);
  });

  it.each<[string, string, unknown]>([
    ["theme", "light", "light"],
    ["color", "never", "never"],
    ["motion", "reduced", "reduced"],
    ["ascii", "true", true],
    ["ascii", "false", false],
    ["footer", "false", false],
    ["footer.items", "cwd, version, rewrite, ready", ["cwd", "version", "rewrite", "ready"]],
    ["footer.items", "cwd version elapsed", ["cwd", "version", "elapsed"]],
    ["footer.items", "[]", []],
    ["footer.items", "none", []],
    ["editor", "  code --wait  ", "code --wait"],
  ])("reads %s = %j from text", (key, text, value) => {
    expect(valueFromText(key, text)).toEqual({ ok: true, value });
  });

  it("refuses a boolean that is neither true nor false", () => {
    expect(valueFromText("ascii", "yes")).toEqual({ ok: false, reason: 'ascii must be true or false; got "yes".' });
  });

  it("validates footer.items in a file, keeps a list per layer and shows it as a list", () => {
    const { cwd, env } = place();
    write(join(cwd, ".rewa", "settings.json"), { "footer.items": ["cwd", "elapsed"] });
    const loaded = loadSettings({ cwd, env });
    expect(loaded.problems).toEqual([]);
    expect(loaded.settings["footer.items"]).toEqual(["cwd", "elapsed"]);
    expect(loaded.entries["footer.items"].source).toBe("project");
    expect(loaded.entries["footer.items"].default).toEqual(["cwd", "version", "rewrite", "ready"]);
    write(join(cwd, ".rewa", "settings.json"), { "footer.items": [] });
    expect(loadSettings({ cwd, env }).settings["footer.items"]).toEqual([]);
    expect(setSetting("footer.items", ["version", "ready"], { cwd, env })).toMatchObject({ ok: true, value: ["version", "ready"] });
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ "footer.items": ["version", "ready"] });
  });
});

describe("set and unset", () => {
  it("create the folder and the file, and write only the chosen layer", () => {
    const { home, cwd, env } = place();
    const r = setSetting("theme", "light", { cwd, env, scope: "project" });
    expect(r).toMatchObject({ ok: true, scope: "project", key: "theme", value: "light" });
    const project = join(cwd, ".rewa", "settings.json");
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({ theme: "light" });
    expect(existsSync(join(cwd, ".rewa", "settings.local.json"))).toBe(false);
    expect(existsSync(join(home, ".rewa", "settings.json"))).toBe(false);
    const user = setSetting("color", "never", { cwd, env, scope: "user" });
    expect(user.ok).toBe(true);
    expect(JSON.parse(readFileSync(join(home, ".rewa", "settings.json"), "utf8"))).toEqual({ color: "never" });
    const local = setSetting("ascii", true, { cwd, env, scope: "local" });
    expect(local.ok).toBe(true);
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.local.json"), "utf8"))).toEqual({ ascii: true });
    const loaded = loadSettings({ cwd, env });
    expect(loaded.settings).toMatchObject({ theme: "light", color: "never", ascii: true });
  });

  it("keep the other keys of the file", () => {
    const { cwd, env } = place();
    setSetting("theme", "dark", { cwd, env });
    setSetting("footer", false, { cwd, env });
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ theme: "dark", footer: false });
  });

  it("refuse a bad value before writing anything", () => {
    const { cwd, env } = place();
    const r = setSetting("theme", "neon", { cwd, env });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("theme must be one of");
    expect(existsSync(join(cwd, ".rewa", "settings.json"))).toBe(false);
    const s = setSetting("theme", "light", { cwd, env, scope: "galaxy" as never });
    expect(s.ok).toBe(false);
    if (!s.ok) expect(s.reason).toContain("scope must be one of");
  });

  it("refuse to write over a file that is not JSON", () => {
    const { cwd, env } = place();
    const file = join(cwd, ".rewa", "settings.json");
    write(file, "{ broken");
    const r = setSetting("theme", "light", { cwd, env });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain("not valid JSON");
    expect(readFileSync(file, "utf8")).toBe("{ broken");
  });

  it("unset removes the key from that layer only", () => {
    const { home, cwd, env } = place();
    write(join(home, ".rewa", "settings.json"), { theme: "dark" });
    write(join(cwd, ".rewa", "settings.json"), { theme: "light", footer: false });
    const r = unsetSetting("theme", { cwd, env, scope: "project" });
    expect(r).toMatchObject({ ok: true, changed: true, scope: "project" });
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ footer: false });
    expect(loadSettings({ cwd, env }).settings.theme).toBe("dark");
    expect(unsetSetting("theme", { cwd, env, scope: "project" })).toMatchObject({ ok: true, changed: false });
    expect(unsetSetting("theme", { cwd, env, scope: "local" })).toMatchObject({ ok: true, changed: false });
  });

  it("refuses an unknown key", () => {
    const { cwd, env } = place();
    const r = unsetSetting("nope", { cwd, env });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toContain('unknown key "nope"');
  });
});

describe("the terminal follows the settings", () => {
  const TTY = { isTTY: true, columns: 100, rows: 30 };
  const COLOURS = { WT_SESSION: "1", TERM: "xterm-256color", COLORTERM: "truecolor", LANG: "en_US.UTF-8" };
  const t = (env: NodeJS.ProcessEnv, settings = {}) => terminalOf(TTY, env, "win32", "10.0.26100", () => "en", settings);

  it("color never works like NO_COLOR, always forces colour in a pipe, and theme plain has none", () => {
    expect(t(COLOURS, { color: "never" }).depth).toBe(0);
    expect(t(COLOURS, { color: "never", theme: "dark" }).depth).toBe(0);
    expect(t(COLOURS, { theme: "plain" }).depth).toBe(0);
    expect(t({ WT_SESSION: "1", NO_COLOR: "1" }, { color: "auto" }).depth).toBe(0);
    expect(terminalOf({ isTTY: false, columns: 80, rows: 24 }, COLOURS, "win32", "10.0.26100", () => "en", { color: "always" }).depth).toBeGreaterThan(0);
    expect(t(COLOURS, { color: "always" }).depth).toBe(24);
  });

  it("theme ansi keeps at most 16 colours and light picks the light palette", () => {
    expect(t(COLOURS, { theme: "ansi" }).depth).toBe(4);
    expect(t({ ...COLOURS, FORCE_COLOR: "2" }, { theme: "ansi" }).depth).toBe(4);
    const dark = t(COLOURS, { theme: "dark" });
    const light = t(COLOURS, { theme: "light" });
    expect(dark.palette.brand).not.toEqual(light.palette.brand);
    expect(t(COLOURS, { theme: "auto" }).palette).toEqual(dark.palette);
  });

  it("ascii true selects the plain ASCII signs", () => {
    const modern = t(COLOURS);
    expect(hasBlocks(modern.signs)).toBe(true);
    const plain = t(COLOURS, { ascii: true });
    expect(hasBlocks(plain.signs)).toBe(false);
    expect(plain.signs.corners).toEqual(["+", "+", "+", "+"]);
    expect(plain.signs.pointer).toBe(">");
  });

  it("motion reduced and REWA_REDUCED_MOTION stop movement, and a pipe never moves", () => {
    expect(t(COLOURS).moves).toBe(true);
    expect(t(COLOURS, { motion: "reduced" }).moves).toBe(false);
    expect(t({ ...COLOURS, REWA_REDUCED_MOTION: "1" }).moves).toBe(false);
    expect(t({ ...COLOURS, REWA_REDUCED_MOTION: "0" }).moves).toBe(true);
    expect(t({ ...COLOURS, REWA_NO_ANIMATION: "1" }).moves).toBe(false);
    expect(terminalOf({ isTTY: false, columns: 80, rows: 24 }, COLOURS, "win32", "10.0.26100", () => "en", { motion: "auto" }).moves).toBe(false);
    expect(terminalOf({ isTTY: true, columns: 80, rows: 24 }, { ...COLOURS, CI: "1" }, "win32", "10.0.26100", () => "en").moves).toBe(false);
  });
});
