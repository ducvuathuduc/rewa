// `rewa` for people new to it: the start screen, help by task, one suggestion
// for a slip and the table of languages. `twinport` keeps its own output.
import { describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { REWA } from "../../src/product.js";
import { REWA_COMMANDS, run } from "../../src/toolkit-cli.js";
import { findCommand, parseFlags } from "../../src/toolkit-cli/command.js";
import { startScreen } from "../../src/toolkit-cli/help.js";
import { languageName } from "../../src/toolkit-cli/languages.js";
import { closest } from "../../src/toolkit-cli/suggest.js";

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
    expect(r.out.split("\n")).toHaveLength(14);
  });

  it("names only commands and flags that exist", () => {
    const lines = startScreen((_, t) => t).split("\n").filter((l) => /^ {2}rewa (rewrite|plan|gate|app|http|web|measure)/.test(l));
    expect(lines).toHaveLength(7);
    for (const line of lines) {
      const argv = line.trim().split(/ {2,}/)[0]!.replaceAll('"', "").split(" ").slice(1);
      const found = findCommand(REWA_COMMANDS, argv)!;
      const parsed = parseFlags(found.spec, found.rest, process.cwd());
      if (!parsed.ok) expect(parsed.reason).toMatch(/path does not exist/);
    }
  });
});

describe("rewa --help", () => {
  it("lists every command once, by task", async () => {
    const { code, out } = await rewa("--help");
    expect(code).toBe(0);
    const at = ["Rewrite a project", "Functions and libraries", "Programs, servers and web pages", "Receipts and contracts", "Setup", "Older commands", "Other"].map((t) => out.indexOf(`\n${t}\n`));
    expect(at.every((n, i) => n > (at[i - 1] ?? 0))).toBe(true);
    for (const name of [...REWA_COMMANDS.map((c) => c.name), "mcp"]) expect(out.split("\n").filter((l) => l.startsWith(`  ${name} `)), name).toHaveLength(1);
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
