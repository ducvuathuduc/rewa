import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir, hostname, userInfo } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_TARGETS,
  CatalogRenderError,
  DEFAULT_TEMPLATES_DIR,
  GATE_RULE_TEMPLATE,
  MAX_DESCRIPTION,
  NAME_PATTERN,
  countsLine,
  generateCatalog,
  renderTemplate,
  runGenerator,
  writeCatalog,
  type GeneratorIo,
} from "../../src/catalog/generator.js";
import { GATE_SKILLS, REFERENCE_PAIRS, ROLES } from "../../src/catalog/task-kinds.js";
import { REWA, type Product } from "../../src/product.js";
import { findBanned } from "../../scripts/lib/banned-words.js";
import { EM_DASH, splitBodyParagraphs } from "../../scripts/lib/style-check.js";

const temps: string[] = [];
function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "catalog-"));
  temps.push(d);
  return d;
}
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(relative(root, p).split(sep).join("/"));
    }
  };
  walk(root);
  return out.sort();
}

function capture(argv: string[]): { code: number; out: string; err: string } {
  let out = "";
  let err = "";
  const io: GeneratorIo = { out: (t) => (out += t), err: (t) => (err += t) };
  return { code: runGenerator(argv, io), out, err };
}

const FILE_COUNT = GATE_SKILLS.length + REFERENCE_PAIRS.length + ROLES.length;

describe("Catalog_Generator determinism (Req 17.4)", () => {
  it.each([...AGENT_TARGETS, "skills"])("renders byte-identical files twice into two temp dirs for %s", (agent) => {
    const a = tempDir();
    const b = tempDir();
    expect(capture(["--out", a, "--agent", agent]).code).toBe(0);
    expect(capture(["--out", b, "--agent", agent]).code).toBe(0);
    const filesA = listFiles(a);
    expect(filesA).toEqual(listFiles(b));
    expect(filesA.length).toBe(FILE_COUNT);
    const forbidden = [a, b, process.cwd(), DEFAULT_TEMPLATES_DIR, userInfo().username, hostname()]
      .filter((v) => v.length >= 3)
      .map((v) => v.toLowerCase());
    for (const f of filesA) {
      const bytesA = readFileSync(join(a, f));
      expect(bytesA.equals(readFileSync(join(b, f))), f).toBe(true);
      const text = bytesA.toString("utf8");
      expect(text.includes("\r"), f).toBe(false);
      expect(text.endsWith("\n") && !text.endsWith("\n\n"), f).toBe(true);
      for (const v of forbidden) expect(text.toLowerCase().includes(v), `${f} holds ${v}`).toBe(false);
    }
  });
});

describe("Catalog counts (Req 14.5, 17.1, 17.2, 17.3)", () => {
  it("renders the 4 gate Skills, one reference page per registered pair and 6 Subagents", () => {
    const catalog = generateCatalog();
    expect(catalog.skills.map((s) => s.name)).toEqual(["rewa-gate", "rewa-review", "rewa-repair-guard", "rewa-package-port"]);
    expect(ROLES.map((r) => r.slug)).toEqual(["planner", "recorder", "porter", "parity-reviewer", "numeric-auditor", "safety-reviewer"]);
    expect(catalog.agents).toHaveLength(ROLES.length);
    expect(REFERENCE_PAIRS.map((p) => p.id)).toEqual([
      "typescript->go",
      "python->go",
      "javascript->typescript",
      "python->typescript",
      "typescript->rust",
      "python->rust",
    ]);
    expect(catalog.references.map((r) => r.path)).toEqual(REFERENCE_PAIRS.map((p) => `skills/rewa-gate/references/${p.slug}.md`));
    expect(capture([]).out).toBe(`${countsLine(catalog)}\n`);
    expect(countsLine(catalog)).toBe("Catalog: 4 Skills, 6 Subagents");
  });
});

describe("Catalog naming and content (Req 14.5, 14.6, 17.1, 17.7, 17.8)", () => {
  const catalog = generateCatalog();

  it("gives every Skill and Subagent a valid name, a description and frontmatter", () => {
    for (const e of [...catalog.skills, ...catalog.agents]) {
      expect(e.name).toMatch(NAME_PATTERN);
      expect(e.description.length).toBeGreaterThanOrEqual(1);
      expect(e.description.length).toBeLessThanOrEqual(MAX_DESCRIPTION);
      expect(e.content.startsWith(`---\nname: ${e.name}\ndescription: ${e.description}\n`)).toBe(true);
    }
    for (const s of catalog.skills) expect(s.content).toMatch(/^license: MIT$/m);
  });

  it("links every reference page from the gate Skill", () => {
    const gate = catalog.skills.find((s) => s.name === "rewa-gate")!;
    for (const ref of catalog.references) {
      const rel = ref.path.replace("skills/rewa-gate/", "");
      expect(gate.content).toContain(`(${rel})`);
    }
  });

  it("puts the gate rule in every Skill that edits files", () => {
    const editing = catalog.skills.filter((s) => s.editsFiles);
    expect(editing.map((s) => s.name)).toEqual(["rewa-gate", "rewa-repair-guard", "rewa-package-port"]);
    for (const s of editing) {
      expect(s.content).toContain(GATE_RULE_TEMPLATE);
      expect(s.content).toContain("Never report a port as correct unless");
    }
  });

  it("runs record, check, evidence, verify in order in the gate Skill", () => {
    const gate = catalog.skills.find((s) => s.name === "rewa-gate")!;
    const at = ["rewa record --pair", "rewa check --pair", "rewa evidence show", "rewa verify --receipt"].map((m) => gate.content.indexOf(m));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
  });

  it("renders only the invocation lines differently across agents", () => {
    const claude = generateCatalog({ agent: "claude" });
    const codex = generateCatalog({ agent: "codex" });
    expect(codex.skills.map((s) => s.name)).toEqual(claude.skills.map((s) => s.name));
    for (let i = 0; i < claude.skills.length; i++) {
      const a = claude.skills[i]!.content.split("\n");
      const b = codex.skills[i]!.content.split("\n");
      expect(b.length).toBe(a.length);
      const diff = a.map((line, j) => (line === b[j] ? -1 : j)).filter((j) => j >= 0);
      expect(diff.length).toBe(1);
      expect(a[diff[0]!]).toContain(`/${REWA.cliName}:${claude.skills[i]!.name}`);
      expect(b[diff[0]!]).toContain(`$${claude.skills[i]!.name}`);
    }
    expect(codex.references).toEqual(claude.references);
  });

  it("follows the style guide: no banned word, no em dash, sentences of 25 words or fewer", () => {
    for (const e of [...catalog.skills, ...catalog.agents, ...catalog.references.map((r) => ({ name: r.path, content: r.content, description: "" }))]) {
      expect(findBanned(e.content), e.name).toEqual([]);
      expect(e.content.includes(EM_DASH), e.name).toBe(false);
      const body = e.content.replace(/^---\n[\s\S]*?\n---\n/, "");
      const prose = [e.description, ...splitBodyParagraphs(body).map((p) => p.text.replace(/\n/g, " "))];
      for (const text of prose) {
        for (const sentence of text.split(/(?<=[.!?])\s+/)) {
          const words = sentence.split(/\s+/).filter(Boolean).length;
          expect(words, `${e.name}: ${sentence}`).toBeLessThanOrEqual(25);
        }
      }
    }
  });

  it("reads the product name from the Product constant (Req 23.3)", () => {
    const test: Product = { displayName: "Zeta Test Name", cliName: "zeta-test" };
    const c = generateCatalog({ product: test, packageName: "zeta-pkg" });
    for (const e of [...c.skills, ...c.agents, ...c.references]) {
      // Schema identifiers such as rewa.contract/1, rewa.app/1 and the .rewa/ state directory name a format, not the product.
      const text = e.content.replace(/\brewa\.(?:contract|project|receipt|check|verify|hook|app)\b|\.rewa\b|\bREWA_[A-Z_]+\b/g, "");
      expect(text.toLowerCase()).not.toContain(REWA.cliName);
    }
    expect(c.skills.map((s) => s.name)).toEqual(["zeta-test-gate", "zeta-test-review", "zeta-test-repair-guard", "zeta-test-package-port"]);
    expect(c.skills.find((s) => s.name === "zeta-test-gate")!.content).toContain("`/zeta-test:zeta-test-gate`");
  });
});

describe("Catalog render failures (Req 17.9)", () => {
  function brokenTemplates(file: string, text: string): string {
    const dir = join(tempDir(), "templates");
    cpSync(DEFAULT_TEMPLATES_DIR, dir, { recursive: true });
    writeFileSync(join(dir, file), text);
    return dir;
  }

  it("throws naming the template and the parameter with no value", () => {
    expect(() => renderTemplate("a {{missing}} b", {}, "templates/skills/x.md.tmpl")).toThrow(
      'templates/skills/x.md.tmpl: parameter "missing"',
    );
    expect(() => renderTemplate("a {{ok}} {{ b", { ok: "1" }, "t")).toThrow(CatalogRenderError);
  });

  it("exits 1, names the template and parameter, and leaves the output directory unchanged", () => {
    const templates = brokenTemplates(
      "skills/rewa-review.md.tmpl",
      "---\nname: {{name}}\ndescription: x {{noSuchParam}}\n---\n",
    );
    const out = tempDir();
    mkdirSync(join(out, "skills", "kept"), { recursive: true });
    writeFileSync(join(out, "skills", "kept", "SKILL.md"), "committed\n");
    const before = listFiles(out);
    const r = capture(["--out", out, "--templates", templates]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("templates/skills/rewa-review.md.tmpl");
    expect(r.err).toContain('parameter "noSuchParam"');
    expect(listFiles(out)).toEqual(before);
    expect(readFileSync(join(out, "skills", "kept", "SKILL.md"), "utf8")).toBe("committed\n");
  });

  it("fails a gate Skill that references a pair parameter", () => {
    const templates = brokenTemplates("skills/rewa-gate.md.tmpl", "---\nname: {{name}}\ndescription: {{source}}\n---\n");
    const r = capture(["--templates", templates]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('templates/skills/rewa-gate.md.tmpl: parameter "source"');
  });

  it("fails an editing Skill that drops the gate rule", () => {
    const templates = brokenTemplates(
      "skills/rewa-repair-guard.md.tmpl",
      "---\nname: {{name}}\ndescription: Guard a port repair.\nlicense: MIT\ncompatibility: {{compatibility}}\n---\n\nNo gate here.\n",
    );
    const r = capture(["--templates", templates]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('templates/skills/rewa-repair-guard.md.tmpl: parameter "gateRule"');
  });

  it("fails a Skill without license MIT or with a body over 500 lines", () => {
    const noLicense = brokenTemplates("skills/rewa-review.md.tmpl", "---\nname: {{name}}\ndescription: Review a port.\n---\n\nBody.\n");
    expect(capture(["--templates", noLicense]).err).toContain('parameter "license"');
    const long = brokenTemplates(
      "skills/rewa-review.md.tmpl",
      `---\nname: {{name}}\ndescription: Review a port.\nlicense: MIT\ncompatibility: {{compatibility}}\n---\n${"line\n".repeat(501)}`,
    );
    expect(capture(["--templates", long]).err).toContain('parameter "body"');
  });

  it("exits 2 on a usage error", () => {
    expect(capture(["--bogus"]).code).toBe(2);
    expect(capture(["--agent", "vim"]).code).toBe(2);
    expect(capture(["--out"]).code).toBe(2);
  });

  it("writes nothing for a render that fails before writeCatalog", () => {
    const out = tempDir();
    expect(() => generateCatalog({ templatesDir: join(out, "none") })).toThrow(CatalogRenderError);
    expect(listFiles(out)).toEqual([]);
    expect(writeCatalog(out, generateCatalog()).length).toBe(FILE_COUNT);
  });
});
