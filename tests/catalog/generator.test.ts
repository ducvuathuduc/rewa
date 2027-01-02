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
  budgetLines,
  countsLine,
  generateCatalog,
  renderTemplate,
  runGenerator,
  writeCatalog,
  type GeneratorIo,
} from "../../src/catalog/generator.js";
import { catalogPairs, catalogTargets } from "../../src/catalog/targets.js";
import { GATE_SKILLS, ROLES } from "../../src/catalog/task-kinds.js";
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

const PAGES = [...catalogTargets().map((t) => `rewa-port/references/${t.id}`), "rewa-port/references/apps", "rewa-port/references/servers", "rewa-port/references/web", "rewa-gate/references/receipts", "rewa-gate/references/projects"];
const FILE_COUNT = GATE_SKILLS.length + PAGES.length + ROLES.length;

describe("Catalog_Generator determinism (Req 17.4)", () => {
  it.each([...AGENT_TARGETS, "skills", "setup"])("renders byte-identical files twice into two temp dirs for %s", (agent) => {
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
  it("renders the four Skills, one page per target language and the three Subagents", () => {
    const catalog = generateCatalog();
    expect(catalog.skills.map((s) => s.name)).toEqual(["rewa-rewrite", "rewa-port", "rewa-gate", "rewa-setup"]);
    expect(catalog.agents.map((a) => a.name)).toEqual(["rewa-porter", "rewa-scout", "rewa-reviewer"]);
    expect(catalog.references.map((r) => r.path)).toEqual(PAGES.map((p) => `skills/${p}.md`));
    expect(capture([]).out).toBe(`${[countsLine(catalog), ...budgetLines(catalog.budget)].join("\n")}\n`);
    expect(countsLine(catalog)).toBe("Catalog: 4 Skills, 3 Subagents");
  });

  it("reads the languages from the registry, so a new pair needs no edit here", () => {
    const [first] = catalogPairs();
    const catalog = generateCatalog({ pairs: [{ ...first!, pair: "cobol->zig", sourceLang: "cobol", targetLang: "zig" }] });
    expect(catalog.references[0]!.path).toBe("skills/rewa-port/references/zig.md");
    expect(catalog.references[0]!.content).toContain("# Ports to Zig\n\nOriginals: Cobol.");
    const port = catalog.skills.find((s) => s.name === "rewa-port")!;
    expect(port.content).toContain("Originals: cobol. Targets: zig.");
    expect(port.content).toContain('--pair "cobol->zig"');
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

  it("names every reference page in its own Skill", () => {
    const targets = catalogTargets().map((t) => t.id);
    for (const ref of catalog.references) {
      const skill = catalog.skills.find((s) => ref.path.startsWith(`skills/${s.name}/`))!;
      if (targets.includes(ref.page)) {
        expect(skill.content).toContain("`references/<target>.md`");
        expect(/^Originals: .*Targets: ([^.]*)\./m.exec(skill.content)![1]!.split(", ")).toContain(ref.page);
      } else {
        expect(skill.content).toContain(`\`references/${ref.page}.md\``);
      }
    }
  });

  it("names no reference page in the single file `rewa setup` installs", () => {
    const skill = generateCatalog({ agent: "setup" }).skills.find((s) => s.name === "rewa-port");
    expect(skill!.content).not.toContain("references/");
    expect(skill!.content).toContain("rewa app replay --help");
  });

  it("puts the gate rule in every Skill that edits files", () => {
    const editing = catalog.skills.filter((s) => s.editsFiles);
    expect(editing.map((s) => s.name)).toEqual(["rewa-rewrite", "rewa-port", "rewa-gate"]);
    for (const s of editing) {
      expect(s.content).toContain(GATE_RULE_TEMPLATE);
      expect(s.content).toContain("Call a port correct only after the gate prints PASSED.");
    }
  });

  it("plans once, writes the whole port and gates it in one call in the main Skill", () => {
    const { content } = catalog.skills.find((s) => s.name === "rewa-port")!;
    const at = ["rewa plan --pair", "Write the whole port", "rewa gate --repo <original> --port-dir <port> --approve", "Repair every function listed as failed"].map((m) => content.indexOf(m));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    expect(content).not.toMatch(/rewa (?:record|check|evidence|verify)\b/);
  });

  it("leads a rewrite in order: plan, record, decide, hand out, finish, review, report", () => {
    const { content } = catalog.skills.find((s) => s.name === "rewa-rewrite")!;
    const at = ["rewa rewrite start --to <language> --approve", "`rewa-scout` sub-agent", 'rewa rewrite note "<decision>"', "the workflow `rewa:rewrite`", "rewa rewrite next --count 6", "`rewa-porter` sub-agent", "rewa rewrite check --all --approve", "`rewa-reviewer` sub-agent", "`rewa measure`"].map((m) => content.indexOf(m));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((x, y) => x - y)).toEqual(at);
    // It stays in the context of a long session.
    expect(content.length).toBeLessThan(4_800);
  });

  it("renders the same files for every agent", () => {
    const { agent: _claude, ...claude } = generateCatalog({ agent: "claude" });
    for (const agent of ["codex", "cursor", "skills"] as const) {
      const { agent: _own, ...own } = generateCatalog({ agent });
      expect(own).toEqual(claude);
    }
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
      const text = e.content.replace(/\brewa\.(?:contract|project|receipt|check|verify|hook|app|web|http)\b|\.rewa\b|\bREWA_[A-Z_]+\b/g, "");
      expect(text.toLowerCase()).not.toContain(REWA.cliName);
    }
    expect(c.skills.map((s) => s.name)).toEqual(["zeta-test-rewrite", "zeta-test-port", "zeta-test-gate", "zeta-test-setup"]);
    expect(c.agents.map((a) => a.name)).toEqual(["zeta-test-porter", "zeta-test-scout", "zeta-test-reviewer"]);
    expect(c.skills[1]!.content).toContain("`npx -y zeta-pkg`");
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
    expect(renderTemplate("{{ok}} \\{\\{id\\}\\}", { ok: "1" }, "t")).toBe("1 {{id}}");
  });

  it("exits 1, names the template and parameter, and leaves the output directory unchanged", () => {
    const templates = brokenTemplates(
      "skills/rewa-gate.md.tmpl",
      "---\nname: {{name}}\ndescription: x {{noSuchParam}}\n---\n",
    );
    const out = tempDir();
    mkdirSync(join(out, "skills", "kept"), { recursive: true });
    writeFileSync(join(out, "skills", "kept", "SKILL.md"), "committed\n");
    const before = listFiles(out);
    const r = capture(["--out", out, "--templates", templates]);
    expect(r.code).toBe(1);
    expect(r.out).toBe("");
    expect(r.err).toContain("templates/skills/rewa-gate.md.tmpl");
    expect(r.err).toContain('parameter "noSuchParam"');
    expect(listFiles(out)).toEqual(before);
    expect(readFileSync(join(out, "skills", "kept", "SKILL.md"), "utf8")).toBe("committed\n");
  });

  it("fails a Skill that references a parameter of the target pages", () => {
    const templates = brokenTemplates("skills/rewa-gate.md.tmpl", "---\nname: {{name}}\ndescription: {{target}}\n---\n");
    const r = capture(["--templates", templates]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('templates/skills/rewa-gate.md.tmpl: parameter "target"');
  });

  it("fails an editing Skill that drops the gate rule", () => {
    const templates = brokenTemplates(
      "skills/rewa-gate.md.tmpl",
      "---\nname: {{name}}\ndescription: Guard a port repair.\nlicense: MIT\ncompatibility: {{compatibility}}\n---\n\nNo gate here.\n",
    );
    const r = capture(["--templates", templates]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('templates/skills/rewa-gate.md.tmpl: parameter "gateRule"');
  });

  it("fails a Skill without license MIT or with a body over 500 lines", () => {
    const noLicense = brokenTemplates("skills/rewa-gate.md.tmpl", "---\nname: {{name}}\ndescription: Review a port.\n---\n\nBody.\n");
    expect(capture(["--templates", noLicense]).err).toContain('parameter "license"');
    const long = brokenTemplates(
      "skills/rewa-gate.md.tmpl",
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
