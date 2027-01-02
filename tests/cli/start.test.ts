// `rewa` for people new to it: the start screen, help by task, one suggestion
// for a slip and the table of languages. `twinport` keeps its own output.
import { describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { REWA } from "../../src/product.js";
import { demoCommand, doctorCommand, setupCommand } from "../../src/setup/commands.js";
import { hookCommand } from "../../src/setup/hooks.js";
import { REWA_COMMANDS, run } from "../../src/toolkit-cli.js";
import { type CommandSpec, findCommand, parseFlags } from "../../src/toolkit-cli/command.js";
import { startScreen } from "../../src/toolkit-cli/help.js";
import { languageName } from "../../src/toolkit-cli/languages.js";
import { repoCommand } from "../../src/toolkit-cli/repo.js";
import { closest } from "../../src/toolkit-cli/suggest.js";
import { noAnimation, setNoAnimation } from "../../src/tui/motion.js";
import { STARTERS } from "../../src/tui/starters.js";
import { terminalOf } from "../../src/tui/terminal.js";

async function rewa(...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => "0.0.0", { commands: REWA_COMMANDS });
  return { code, out, err };
}

describe("rewa alone", () => {
  it("prints the start screen and exits 0", async () => {
    const r = await rewa();
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(r.out).toBe(startScreen((_, t) => t));
    expect(r.out.split("\n")).toHaveLength(11);
    for (const starter of STARTERS) {
      expect(r.out).toContain(starter.cli);
      expect(r.out).toContain(starter.name);
    }
  });

  it("names only commands and flags that exist", () => {
    const all = [...REWA_COMMANDS, demoCommand, doctorCommand, setupCommand, hookCommand, repoCommand];
    const lines = startScreen((_, t) => t).split("\n").filter((l) => /^ {2}rewa /.test(l));
    expect(lines).toHaveLength(STARTERS.length);
    for (const line of lines) {
      const argv = line.trim().split(/ {2,}/)[0]!.replaceAll('"', "").split(" ").slice(1);
      const found = findCommand(all, argv);
      expect(found, line).toBeDefined();
      const parsed = parseFlags(found!.spec, found!.rest, process.cwd());
      if (!parsed.ok) expect(parsed.reason).toMatch(/path does not exist/);
    }
  });

  it("prints the facts of the folder and the same starters in plain text", () => {
    const facts = {
      holds: "TypeScript package, 1,240 files, and 312 in Python",
      languages: [{ id: "typescript", name: "TypeScript" }, { id: "go", name: "Go" }],
      ports: [{ folder: "go-port", language: "Go" }],
      configs: ["rewa.app.json"],
      open: "Rust",
    };
    const text = startScreen((_, t) => t, { folder: "~/code/shop", facts });
    for (const part of [
      "REWA rewrites software in another language",
      "This folder",
      "~/code/shop",
      "TypeScript package, 1,240 files, and 312 in Python",
      "Languages: TypeScript, Go",
      "Port: go-port (Go)",
      "Config: rewa.app.json",
      "A rewrite in Rust is open: /status",
      "Start here",
      ...STARTERS.map((s) => s.name),
      ...STARTERS.map((s) => s.cli),
    ]) expect(text, part).toContain(part);
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\r");
    expect(Math.max(...text.split("\n").map((l) => l.length))).toBeLessThan(80);
  });
});

describe("rewa --help", () => {
  it("lists every command once, by task", async () => {
    const { code, out } = await rewa("--help");
    expect(code).toBe(0);
    const at = ["Rewrite a project", "Functions and libraries", "Programs, servers and web pages", "Receipts and contracts", "Setup", "Interface", "Older commands", "Other"].map((t) => out.indexOf(`\n${t}\n`));
    expect(at.every((n, i) => n > (at[i - 1] ?? 0))).toBe(true);
    const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const name of [...REWA_COMMANDS.map((c) => c.name), "mcp"]) {
      expect(out.split("\n").filter((l) => new RegExp(`^  ${escape(name)} {2,}`).test(l)), name).toHaveLength(1);
    }
  });
});

describe("one suggestion for a slip", () => {
  it.each([
    [["gte"], 'rewa: unknown command "gte". Did you mean "gate"?\n  rewa gate --help\n'],
    [["app", "recrod", "--config", "x"], 'rewa: unknown command "app recrod". Did you mean "app record"?\n  rewa app record --help\n'],
    [["audit"], 'rewa: unknown command "audit". Did you mean "audit verify"?\n  rewa --help\n'],
    [["mpc"], 'rewa: unknown command "mpc". Did you mean "mcp"?\n  rewa mcp --help\n'],
    [["frobnicate"], 'rewa: unknown command "frobnicate".\n  rewa --help\n'],
    [["--bogus"], "rewa: unknown flag --bogus.\n  rewa --help\n"],
    [["gate", "--port-dirr", "x"], "rewa gate: unknown flag --port-dirr. Did you mean --port-dir?\n  rewa gate --help\n"],
    [["gate", "--bogus"], "rewa gate: unknown flag --bogus.\n  rewa gate --help\n"],
    [["record"], "rewa record: missing --pair, --unit\n  rewa record --help\n"],
  ])("%j", async (argv, err) => {
    expect(await rewa(...argv)).toEqual({ code: 2, out: "", err });
  });

  it("suggests nothing that is far from the word", () => {
    expect(closest("gtae", ["gate", "plan"])).toBe("gate");
    expect(closest("Plan", ["gate", "plan"])).toBe("plan");
    expect(closest("xy", ["gate", "plan"])).toBeUndefined();
    expect(closest("x".repeat(100_000), ["gate"])).toBeUndefined();
  });
});

describe("rewa pairs", () => {
  it("shows every registered pair in one table", async () => {
    const { code, out } = await rewa("pairs");
    expect(code).toBe(0);
    const registry = createDefaultRegistry();
    const [head, ...rows] = out.split("\n\n")[0]!.split("\n").map((l) => l.split(/ {2,}/));
    const seen: string[] = [];
    for (const [source, ...cells] of rows) cells.forEach((c, i) => c !== "-" && seen.push(`${source}->${head![i + 1]} ${c}`));
    const wanted = registry.names().map((n) => registry.get(n)).map((p) => `${languageName(p.sourceLang)}->${languageName(p.targetLang)} ${p.experimental === undefined ? "✓" : "experimental"}`);
    expect(seen.sort()).toEqual(wanted.sort());
    expect(Math.max(...out.split("\n").map((l) => l.length))).toBeLessThan(110);
  });

  it("accepts a short name", async () => {
    expect((await rewa("pairs", "--pair", "ts:go")).out).toBe((await rewa("pairs", "--pair", "typescript->go")).out);
    expect(await rewa("pairs", "--pair", "typscript:go")).toMatchObject({ code: 2, err: 'rewa pairs: unknown language pair "typscript->go". Did you mean "typescript->go"?\n' });
  });
});

describe("--no-animation", () => {
  const spec: CommandSpec = { name: "x", summary: "x", flags: [], examples: ["x"], usesLlm: false, run: async () => 0 };

  it("is accepted by every command and turns movement off", () => {
    try {
      expect(parseFlags(spec, ["--no-animation"], process.cwd())).toMatchObject({ ok: true, flags: { "no-animation": true } });
      expect(noAnimation()).toBe(true);
      const t = terminalOf({ isTTY: true, columns: 100, rows: 30 }, { WT_SESSION: "1", COLORTERM: "truecolor" }, "win32", "10.0.26100", () => "en");
      expect(t.moves).toBe(false);
    } finally {
      setNoAnimation(false);
    }
    try {
      expect(noAnimation()).toBe(false);
      expect(parseFlags(spec, ["--no-animation=1"], process.cwd())).toEqual({ ok: false, reason: "--no-animation takes no value" });
      expect(parseFlags(spec, ["--no-animation", "--no-animation"], process.cwd())).toEqual({ ok: false, reason: "flag given twice: --no-animation" });
      expect(parseFlags(spec, ["--bogus"], process.cwd())).toMatchObject({ ok: false, reason: "unknown flag: --bogus" });
    } finally {
      setNoAnimation(false);
    }
  });

  it("leaves the plain output of a pipe, CI and a dumb terminal without ANSI or cursor movement", async () => {
    for (const env of [{ CI: "true" }, { TERM: "dumb" }, {}]) {
      const out: string[] = [];
      const code = await run([], { out: (t) => void out.push(t), err: () => {} }, REWA, () => "0.0.0", { commands: REWA_COMMANDS, context: { env } });
      expect(code).toBe(0);
      const text = out.join("");
      expect(text).not.toContain("\u001b");
      expect(text).not.toContain("\r");
      expect(text).toBe(startScreen((_, t) => t));
    }
  });
});
