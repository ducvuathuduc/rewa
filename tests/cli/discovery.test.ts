// Read-only discovery commands: commands, inspect, languages, pairs matrix,
// pairs types, pairs errors and completion. Doctor results are replaced by a
// fixture so the tests do not depend on the tools installed on the machine.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { KITS } from "../../src/adapters/lang/kits.js";
import { REWA } from "../../src/product.js";
import type { DoctorCheck, DoctorReport } from "../../src/setup/doctor.js";
import { folderFacts } from "../../src/tui/facts-main.js";
import { OWN } from "../../src/tui/offer.js";
import { HOME_COMMANDS } from "../../src/tui/table.js";
import { REWA_COMMANDS, run } from "../../src/toolkit-cli.js";
import { languageName } from "../../src/toolkit-cli/languages.js";

const made: string[] = [];
afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

function report(checks: DoctorCheck[], ready: string[] = []): DoctorReport {
  return { ok: checks.every((c) => c.ok), checks, ready };
}

interface Options {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  doctor?: DoctorReport;
}

async function rewa(argv: readonly string[], o: Options = {}): Promise<{ code: number; out: string; err: string }> {
  const home = temp("rewa-discovery-home-");
  const cwd = o.cwd ?? temp("rewa-discovery-cwd-");
  const env = o.env ?? { HOME: home, USERPROFILE: home };
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => "0.0.0", {
    commands: REWA_COMMANDS,
    context: { cwd, env, services: o.doctor === undefined ? {} : { doctorReport: () => Promise.resolve(o.doctor) } },
  });
  return { code, out, err };
}

function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      out.push(`${relative(dir, path).split("\\").join("/")}${entry.isDirectory() ? "/" : ""}`);
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return out.sort();
}

describe("rewa commands", () => {
  it("lists every CLI command and every home command once, with its group and summary", async () => {
    const r = await rewa(["commands", "--json"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    const doc = JSON.parse(r.out) as { schema: string; ok: boolean; rows: { name: string; group: string; summary: string; approve: boolean }[] };
    expect(doc.schema).toBe("rewa.commands/1");
    expect(doc.ok).toBe(true);
    const expected = new Set([...REWA_COMMANDS.map((c) => c.name), ...HOME_COMMANDS.map((c) => c.name), ...OWN.map((c) => c.name)]);
    expect(new Set(doc.rows.map((row) => row.name))).toEqual(expected);
    expect(doc.rows).toHaveLength(expected.size);
    for (const spec of REWA_COMMANDS) {
      const row = doc.rows.find((r) => r.name === spec.name)!;
      expect(row, spec.name).toBeDefined();
      expect(row.summary).toBe(spec.summary);
      expect(row.group).not.toBe("");
      expect(row.approve).toBe(spec.flags.some((f) => f.name === "approve"));
    }
    expect(doc.rows.find((row) => row.name === "gate")!.approve).toBe(true);

    const text = await rewa(["commands"]);
    expect(text.code).toBe(0);
    for (const row of doc.rows) {
      expect(text.out).toContain(row.name);
      expect(text.out).toContain(row.summary);
    }
  });
});

describe("rewa inspect", () => {
  it("prints the folder facts as JSON and text, and writes nothing", async () => {
    const root = temp("rewa-inspect-");
    mkdirSync(join(root, "go-port"), { recursive: true });
    mkdirSync(join(root, ".rewa", "rewrite"), { recursive: true });
    mkdirSync(join(root, ".rewa", "last"), { recursive: true });
    writeFileSync(join(root, "index.ts"), "export const x = 1;\n");
    writeFileSync(join(root, "util.py"), "def x():\n    return 1\n");
    writeFileSync(join(root, "go-port", "main.go"), "package main\n");
    writeFileSync(join(root, "rewa.app.json"), "{}\n");
    writeFileSync(join(root, ".rewa", "rewrite", "plan.json"), JSON.stringify({ to: "rust" }));
    writeFileSync(join(root, ".rewa", "last", "report.json"), "{}\n");
    const before = tree(root);
    const home = temp("rewa-inspect-home-");
    const doctor = report([], ["Go"]);

    const json = await rewa(["inspect", "--json"], { cwd: root, env: { HOME: home, USERPROFILE: home }, doctor });
    expect(json.code).toBe(0);
    expect(json.err).toBe("");
    const doc = JSON.parse(json.out) as Record<string, unknown>;
    const facts = folderFacts(root, home);
    expect(doc).toMatchObject({ schema: "rewa.inspect/1", ok: true, ...facts });
    expect(doc.ready).toEqual(["go"]);
    const registry = createDefaultRegistry();
    expect(doc.pairs).toEqual(registry.names());
    expect(doc.known).toEqual([...new Set(registry.names().flatMap((p) => p.split("->")))].map((id) => ({ id, name: languageName(id) })));

    const text = await rewa(["inspect"], { cwd: root, env: { HOME: home, USERPROFILE: home }, doctor });
    expect(text.code).toBe(0);
    expect(text.out).toContain(facts.holds!);
    expect(text.out).toContain("go-port (Go)");
    expect(text.out).toContain("rewa.app.json");
    expect(text.out).toContain("open rewrite: Rust");
    expect(tree(root)).toEqual(before);
  });
});

describe("rewa languages", () => {
  function checks(missing: readonly string[]): DoctorCheck[] {
    const titles = new Set<string>([...KITS.map((k) => k.title), "TypeScript", "JavaScript", "Rattle"]);
    const tools: Record<string, string> = {
      TypeScript: "node",
      JavaScript: "node",
      Go: "go",
      Python: "python",
      Rust: "rustc",
      Java: "javac",
      Kotlin: "javac",
      "C#": "dotnet",
      PHP: "php",
      Ruby: "ruby",
      "C++": "cpp",
      Dart: "dart",
      Rattle: "rattle",
    };
    const byTool = new Map<string, DoctorCheck>();
    for (const title of titles) {
      const tool = tools[title] ?? title.toLowerCase();
      const old = byTool.get(tool);
      if (old === undefined) byTool.set(tool, { name: tool, ok: !missing.includes(tool), languages: [title], ...(missing.includes(tool) ? { fix: `install ${tool}` } : { version: "1.0", path: `/bin/${tool}` }) });
      else old.languages!.push(title);
    }
    return [...byTool.values()];
  }

  it("lists every language with its adapter kind and readiness, and exits 0 when tools are missing", async () => {
    const r = await rewa(["languages", "--json"], { doctor: report(checks(["rattle", "javac"])) });
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out) as { schema: string; ok: boolean; languages: { id: string; name: string; kind: string; ready: boolean; missing: { tool: string; fix: string }[] }[] };
    expect(doc.schema).toBe("rewa.languages/1");
    expect(doc.ok).toBe(true);
    const ids = new Set(doc.languages.map((l) => l.id));
    for (const id of ["typescript", "javascript", "python", "go", "rattle", ...KITS.map((k) => k.id)]) expect(ids.has(id), id).toBe(true);
    const java = doc.languages.find((l) => l.id === "java")!;
    expect(java.kind).toBe("kit");
    expect(java.ready).toBe(false);
    expect(java.missing).toEqual([{ tool: "javac", fix: "install javac" }]);
    const rattle = doc.languages.find((l) => l.id === "rattle")!;
    expect(rattle.kind).toBe("experimental");
    expect(rattle.ready).toBe(false);
    expect(rattle.missing[0]!.tool).toBe("rattle");
    const ts = doc.languages.find((l) => l.id === "typescript")!;
    expect(ts.kind).toBe("built-in");
    expect(ts.ready).toBe(true);

    const text = await rewa(["languages"], { doctor: report(checks(["rattle"])) });
    expect(text.code).toBe(0);
    expect(text.out).toContain("Java");
    expect(text.out).toContain("missing rattle: install rattle");
  });
});

describe("rewa pairs matrix, types and errors", () => {
  function pairChecks(): DoctorCheck[] {
    const registry = createDefaultRegistry();
    const names = [...new Set(registry.names().flatMap((n) => registry.get(n).toolchains.map((t) => t.name)))];
    return names.map((name) => ({ name, ok: name !== "go" && name !== "rattle", ...(name === "go" || name === "rattle" ? { fix: `install ${name}` } : { version: "1.0", path: `/bin/${name}` }) }));
  }

  it("pairs matrix lists every registered pair with tool readiness", async () => {
    const r = await rewa(["pairs", "matrix", "--json"], { doctor: report(pairChecks()) });
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out) as { schema: string; ok: boolean; rows: { pair: string; source: string; target: string; ready: boolean; tools: { name: string; ok: boolean }[] }[] };
    expect(doc.schema).toBe("rewa.pairs-matrix/1");
    expect(doc.ok).toBe(true);
    const registry = createDefaultRegistry();
    expect(doc.rows.map((row) => row.pair)).toEqual(registry.names());
    for (const row of doc.rows) {
      expect(row.ready).toBe(row.tools.every((t) => t.ok));
      expect(row.tools.length).toBeGreaterThan(0);
    }
    expect(doc.rows.find((row) => row.pair === "typescript->go")!.ready).toBe(false);
    expect(doc.rows.find((row) => row.pair === "typescript->rust")!.ready).toBe(true);
    const text = await rewa(["pairs", "matrix"], { doctor: report(pairChecks()) });
    expect(text.code).toBe(0);
    for (const name of registry.names()) expect(text.out).toContain(name);
  });

  it("pairs types prints the Type_Map section of one pair", async () => {
    const registry = createDefaultRegistry();
    const tables = registry.tables("typescript->go");
    const lines = tables.split("\n");
    const start = lines.indexOf("Type_Map");
    const end = lines.indexOf("", start + 1);
    const expected = `${lines.slice(start, end).join("\n")}\n`;
    const r = await rewa(["pairs", "types", "--pair", "typescript->go"]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toBe(expected);
    expect(r.out).toContain("Type_Map");
    expect(r.out).not.toContain("Error_Map");
  });

  it("pairs errors prints the Error_Map section of one pair", async () => {
    const registry = createDefaultRegistry();
    const tables = registry.tables("typescript->go");
    const lines = tables.split("\n");
    const start = lines.indexOf("Error_Map");
    const end = lines.indexOf("", start + 1);
    const expected = `${lines.slice(start, end).join("\n")}\n`;
    const r = await rewa(["pairs", "errors", "--pair", "typescript->go"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(expected);
    expect(r.out).toContain("Error_Map");
    expect(r.out).not.toContain("Type_Map");
  });

  it("an unknown pair exits 2 and suggests the closest pair", async () => {
    for (const action of ["types", "errors"]) {
      const r = await rewa(["pairs", action, "--pair", "typscript->go"]);
      expect(r.code).toBe(2);
      expect(r.out).toBe("");
      expect(r.err).toContain(`rewa pairs ${action}: unknown language pair "typscript->go".`);
      expect(r.err).toContain('Did you mean "typescript->go"?');
    }
  });
});

describe("rewa completion", () => {
  it.each(["bash", "zsh", "fish", "powershell"])("%s prints a script that names every command and flag", async (shell) => {
    const r = await rewa(["completion", shell]);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    for (const spec of REWA_COMMANDS) expect(r.out, spec.name).toContain(spec.name);
    for (const flag of new Set(REWA_COMMANDS.flatMap((spec) => spec.flags.map((f) => `--${f.name}`)))) {
      expect(r.out, flag).toContain(flag);
    }
  });

  it("accepts the shell through --shell as well", async () => {
    const positional = await rewa(["completion", "zsh"]);
    const flagged = await rewa(["completion", "--shell", "zsh"]);
    expect(flagged.code).toBe(0);
    expect(flagged.out).toBe(positional.out);
  });

  it("an unknown shell exits 2 and lists the allowed shells", async () => {
    const r = await rewa(["completion", "tcsh"]);
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain("unknown shell");
    expect(r.err).toContain("bash, zsh, fish, powershell");
  });
});
