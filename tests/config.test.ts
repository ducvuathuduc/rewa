// `rewa config` on the command line: list, get, set, unset and path, the JSON
// output, exit codes and where each message goes.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REWA } from "../src/product.js";
import { configCommand } from "../src/toolkit-cli/commands/config.js";
import { run } from "../src/toolkit-cli.js";

const made: string[] = [];
afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
});

function place(extra: NodeJS.ProcessEnv = {}): { home: string; cwd: string; env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), "rewa-cli-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "rewa-cli-project-"));
  made.push(home, cwd);
  return { home, cwd, env: { HOME: home, USERPROFILE: home, ...extra } };
}

interface Ran {
  code: number;
  out: string;
  err: string;
}

async function cli(argv: readonly string[], o: { cwd: string; env: NodeJS.ProcessEnv }): Promise<Ran> {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => "1.2.3", { commands: [configCommand], context: o });
  return { code, out, err };
}

const writeJson = (file: string, value: unknown): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};

describe("rewa config list", () => {
  it("prints every key with its value, source and default", async () => {
    const { home, cwd, env } = place({ EDITOR: "nano" });
    writeJson(join(cwd, ".rewa", "settings.json"), { theme: "light" });
    const r = await cli(["config", "list"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("theme   light");
    expect(r.out).toContain("source: project");
    expect(r.out).toContain("default: auto");
    expect(r.out).toContain("color   auto");
    expect(r.out).toContain("editor  nano");
    expect(r.out).toContain("source: default");
    expect(r.out).toContain("motion");
    expect(r.out).toContain("ascii");
    expect(r.out).toContain("footer");
    expect(home).toBeTruthy();
  });

  it("prints one JSON document with --json", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, ".rewa", "settings.local.json"), { ascii: true });
    const r = await cli(["config", "list", "--json"], { cwd, env });
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out) as { settings: { key: string; value: unknown; source: string; default: unknown }[]; problems: unknown[] };
    expect(doc.settings.map((s) => s.key)).toEqual(["theme", "color", "motion", "ascii", "footer", "editor"]);
    expect(doc.settings.find((s) => s.key === "ascii")).toEqual({ key: "ascii", value: true, source: "local", default: false });
    expect(doc.settings.find((s) => s.key === "editor")).toMatchObject({ value: null, default: null });
    expect(doc.problems).toEqual([]);
  });

  it("reports a bad file on stderr, falls back for that layer, and still exits 0", async () => {
    const { cwd, env } = place();
    const bad = join(cwd, ".rewa", "settings.json");
    writeJson(bad, "{ oops");
    const r = await cli(["config", "list"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toContain(bad);
    expect(r.err).toContain("not valid JSON");
    expect(r.out).toContain("theme   auto");
    expect(r.out).toContain("source: default");
  });
});

describe("rewa config get", () => {
  it("prints the default and exits 0 when the key has no value", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "get", "theme"], { cwd, env });
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(r.out).toBe("theme = auto  (default)\n");
  });

  it("prints the value and its layer, as JSON too", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, ".rewa", "settings.local.json"), { motion: "reduced" });
    expect((await cli(["config", "get", "motion"], { cwd, env })).out).toBe("motion = reduced  (local)\n");
    const j = await cli(["config", "get", "motion", "--json"], { cwd, env });
    expect(JSON.parse(j.out)).toEqual({ key: "motion", value: "reduced", source: "local", default: "auto" });
  });

  it("exits 2 for an unknown key and names the allowed ones", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "get", "colour"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain('unknown key "colour"');
    expect(r.err).toContain("theme, color, motion, ascii, footer, editor");
  });
});

describe("rewa config set", () => {
  it("validates, writes the chosen layer and creates the folder", async () => {
    const { home, cwd, env } = place();
    const r = await cli(["config", "set", "theme", "light", "--scope", "project"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toBe("theme = light  (project)\n");
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ theme: "light" });
    expect(existsSync(join(cwd, ".rewa", "settings.local.json"))).toBe(false);
    expect(existsSync(join(home, ".rewa", "settings.json"))).toBe(false);
  });

  it("writes the user and local layers too, and defaults to the project layer", async () => {
    const { home, cwd, env } = place();
    expect((await cli(["config", "set", "color", "never", "--scope", "user"], { cwd, env })).code).toBe(0);
    expect(JSON.parse(readFileSync(join(home, ".rewa", "settings.json"), "utf8"))).toEqual({ color: "never" });
    expect((await cli(["config", "set", "motion", "reduced", "--scope=local"], { cwd, env })).code).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.local.json"), "utf8"))).toEqual({ motion: "reduced" });
    expect((await cli(["config", "set", "footer", "false"], { cwd, env })).code).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ footer: false });
  });

  it("takes a command with spaces for editor", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "set", "editor", "code --wait"], { cwd, env });
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ editor: "code --wait" });
  });

  it("refuses a bad value with the reason and writes nothing", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "set", "theme", "neon"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain("theme must be one of auto, dark, light, ansi, plain");
    expect(existsSync(join(cwd, ".rewa", "settings.json"))).toBe(false);
    const b = await cli(["config", "set", "ascii", "maybe"], { cwd, env });
    expect(b.code).toBe(2);
    expect(b.err).toContain("ascii must be true or false");
    expect(existsSync(join(cwd, ".rewa", "settings.json"))).toBe(false);
  });

  it("refuses an unknown key or scope", async () => {
    const { cwd, env } = place();
    const k = await cli(["config", "set", "colour", "never"], { cwd, env });
    expect(k.code).toBe(2);
    expect(k.err).toContain('unknown key "colour"');
    const s = await cli(["config", "set", "theme", "dark", "--scope", "galaxy"], { cwd, env });
    expect(s.code).toBe(2);
    expect(s.err).toContain("scope must be one of user, project, local");
    expect(existsSync(join(cwd, ".rewa", "settings.json"))).toBe(false);
  });
});

describe("rewa config unset", () => {
  it("removes the key from that layer and leaves the rest", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, ".rewa", "settings.json"), { theme: "light", footer: false });
    const r = await cli(["config", "unset", "theme", "--scope", "project"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.out).toBe("theme unset  (project)\n");
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ footer: false });
    const again = await cli(["config", "unset", "theme"], { cwd, env });
    expect(again.code).toBe(0);
    expect(again.out).toContain("theme is not set in project settings");
  });

  it("exits 2 for an unknown key", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "unset", "nope"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.err).toContain("Allowed keys");
  });
});

describe("rewa config path and help", () => {
  it("prints the three files in scope order", async () => {
    const { home, cwd, env } = place();
    const r = await cli(["config", "path"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${join(home, ".rewa", "settings.json")}\n${join(cwd, ".rewa", "settings.json")}\n${join(cwd, ".rewa", "settings.local.json")}\n`);
  });

  it("lists the command and its subcommands in the help", async () => {
    const { cwd, env } = place();
    const own = await cli(["config", "--help"], { cwd, env });
    expect(own.code).toBe(0);
    expect(own.out).toContain("rewa config: read and write settings");
    expect(own.out).toContain("Usage: rewa config");
    expect(own.out).toContain("config list --json");
    const top = await cli(["--help"], { cwd, env });
    expect(top.code).toBe(0);
    expect(top.out).toContain("config");
  });

  it("names the actions when the subcommand is unknown", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "dance"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown action "dance"');
    expect(r.err).toContain("list, get, set, unset or path");
  });
});
