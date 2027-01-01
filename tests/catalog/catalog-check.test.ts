import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkCatalog, runCatalogCheck } from "../../scripts/catalog-check.js";
import { GATE_RULE_TEMPLATE } from "../../src/catalog/generator.js";

// Task 17.3: Catalog check (Requirements 15.6, 17.3, 17.5, 17.7, 17.8).

const ROOT = process.cwd();
const temps: string[] = [];

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

/** A temp copy of everything the check reads. */
function tempCopy(): string {
  const dir = mkdtempSync(join(tmpdir(), "catalog-check-"));
  temps.push(dir);
  cpSync(join(ROOT, "templates"), join(dir, "templates"), { recursive: true });
  cpSync(join(ROOT, "plugins"), join(dir, "plugins"), { recursive: true });
  cpSync(join(ROOT, "skills"), join(dir, "skills"), { recursive: true });
  cpSync(join(ROOT, "agents"), join(dir, "agents"), { recursive: true });
  cpSync(join(ROOT, "commands"), join(dir, "commands"), { recursive: true });
  cpSync(join(ROOT, ".agents", "plugins"), join(dir, ".agents", "plugins"), { recursive: true });
  cpSync(join(ROOT, "site", "docs-src"), join(dir, "site", "docs-src"), { recursive: true });
  mkdirSync(join(dir, ".vscode"), { recursive: true });
  for (const file of ["package.json", "gemini-extension.json", ".mcp.json", join(".vscode", "mcp.json")]) {
    copyFileSync(join(ROOT, file), join(dir, file));
  }
  for (const file of ["README.md", join("site", "index.html")]) {
    if (existsSync(join(ROOT, file))) copyFileSync(join(ROOT, file), join(dir, file));
  }
  return dir;
}

function run(root: string): { code: number; out: string; err: string } {
  let out = "";
  let err = "";
  const code = runCatalogCheck(["--root", root], { out: (t) => (out += t), err: (t) => (err += t) });
  return { code, out, err };
}

function edit(root: string, path: string, change: (text: string) => string): void {
  const file = join(root, ...path.split("/"));
  writeFileSync(file, change(readFileSync(file, "utf8")), "utf8");
}

const EDIT_SKILL = "rewa-port";
const claudeSkill = `plugins/claude/skills/${EDIT_SKILL}/SKILL.md`;
const codexSkill = `plugins/codex/skills/${EDIT_SKILL}/SKILL.md`;

describe("catalog-check on the repository (Req 17.5)", () => {
  it("exits 0 on the committed Catalog and prints the generator counts", () => {
    const { code, out, err } = run(ROOT);
    expect(err).toBe("");
    expect(code).toBe(0);
    expect(out).toMatch(/^Catalog: \d+ Skills, \d+ Subagents$/m);
  });

  it("exits 2 on an unknown argument", () => {
    expect(runCatalogCheck(["--nope"], { out: () => {}, err: () => {} })).toBe(2);
  });
});

describe("catalog-check on a temp copy (Req 17.5)", () => {
  it("exits 0 on an unchanged copy", () => {
    expect(run(tempCopy()).code).toBe(0);
  });

  it("names a planted stray file and exits 1", () => {
    const root = tempCopy();
    writeFileSync(join(root, "plugins", "claude", "skills", "stray.txt"), "stray\n");
    mkdirSync(join(root, "skills", "old-skill"));
    writeFileSync(join(root, "skills", "old-skill", "SKILL.md"), "---\nname: old-skill\ndescription: Old.\n---\n");
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain("plugins/claude/skills/stray.txt: stray:");
    expect(err).toContain("skills/old-skill/SKILL.md: stray:");
  });

  it("names a root Skill that differs from the generator", () => {
    const root = tempCopy();
    edit(root, "skills/rewa-gate/SKILL.md", (t) => `${t}hand edit\n`);
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain("skills/rewa-gate/SKILL.md: differs:");
  });

  it("names a missing generated file and a changed committed file", () => {
    const root = tempCopy();
    rmSync(join(root, "plugins", "cursor", "mcp.json"));
    edit(root, "site/docs-src/skills-and-agents.md", (t) => `${t}extra line\n`);
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain("plugins/cursor/mcp.json: missing:");
    expect(err).toContain("site/docs-src/skills-and-agents.md: differs:");
  });
});

describe("catalog-check frontmatter rules (Req 17.8)", () => {
  it("names a bad Skill name and the rule it breaks", () => {
    const root = tempCopy();
    edit(root, claudeSkill, (t) => t.replace(`name: ${EDIT_SKILL}`, "name: Bad_Name"));
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain(`${claudeSkill}: name: Skill name "Bad_Name" must be 1 to 64 characters`);
  });

  it("names a missing description and a too-long one", () => {
    const root = tempCopy();
    edit(root, claudeSkill, (t) => t.replace(/^description: .*$/m, "description:"));
    edit(root, "plugins/cursor/agents/rewa-reviewer.md", (t) => t.replace(/^description: .*$/m, `description: ${"x".repeat(1025)}`));
    const { err } = run(root);
    expect(err).toContain(`${claudeSkill}: description: Skill "${EDIT_SKILL}" has no description`);
    expect(err).toContain("plugins/cursor/agents/rewa-reviewer.md: description: Subagent \"rewa-reviewer\" description has 1025 characters");
  });

  it("names a duplicate Skill name", () => {
    const root = tempCopy();
    const copy = join(root, "plugins", "claude", "skills", "zz-copy");
    mkdirSync(copy);
    copyFileSync(join(root, ...claudeSkill.split("/")), join(copy, "SKILL.md"));
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain(`plugins/claude/skills/zz-copy/SKILL.md: duplicate-name: Skill name "${EDIT_SKILL}" is also used by ${claudeSkill}`);
    expect(err).toContain("plugins/claude/skills/zz-copy/SKILL.md: stray:");
  });
});

describe("catalog-check Codex vs Claude Code (Req 15.6)", () => {
  it("names a Codex Skill that differs outside the invocation lines", () => {
    const root = tempCopy();
    edit(root, codexSkill, (t) => t.replace("# Rewrite with REWA", "# Rewrite"));
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toMatch(new RegExp(`${codexSkill.replace(/[.$]/g, "\\$&")}: codex-invocation: Skill "${EDIT_SKILL}" line \\d+ differs`));
  });

  it("names a Skill that exists only in the Claude Code plugin", () => {
    const root = tempCopy();
    rmSync(join(root, "plugins", "codex", "skills", EDIT_SKILL), { recursive: true });
    const { err } = run(root);
    expect(err).toContain(`${claudeSkill}: codex-skill-set: Skill "${EDIT_SKILL}" is in the Claude Code plugin but not in the Codex plugin`);
  });

  it("accepts the committed Skills, which are the same in both plugins", () => {
    expect(readFileSync(join(ROOT, ...claudeSkill.split("/")), "utf8")).toBe(readFileSync(join(ROOT, ...codexSkill.split("/")), "utf8"));
    expect(checkCatalog(ROOT).failures.filter((f) => f.rule.startsWith("codex"))).toEqual([]);
  });
});

describe("catalog-check Parity_Gate rule (Req 17.7)", () => {
  it("names a file-editing Skill that lacks the gate instruction", () => {
    const root = tempCopy();
    edit(root, claudeSkill, (t) => t.replace(GATE_RULE_TEMPLATE, "You are done when it compiles."));
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toContain(`${claudeSkill}: gate-rule: Skill "${EDIT_SKILL}" edits files but lacks the Parity_Gate instruction`);
  });
});

describe("catalog-check commands", () => {
  it("names a shipped text that teaches a rejected flag or a hidden MCP tool", () => {
    const root = tempCopy();
    edit(root, claudeSkill, (t) => t.replace("--port-dir <port> --approve`", "--port <port> --approve`"));
    edit(root, "plugins/gemini/GEMINI.md", (t) => `${t}\nCall the \`record\` tool.\n`);
    const { code, err } = run(root);
    expect(code).toBe(1);
    expect(err).toMatch(new RegExp(`^${claudeSkill}: command: .*--port`, "m"));
    expect(err).toContain("plugins/gemini/GEMINI.md: command: the MCP server does not show the tool record by default");
  });
});

describe("catalog-check printed counts (Req 17.3)", () => {
  it("fails on a wrong count and accepts the generator count", () => {
    const root = tempCopy();
    const { skillCount, agentCount } = (() => {
      const line = /^Catalog: (\d+) Skills, (\d+) Subagents$/m.exec(run(root).out)!;
      return { skillCount: Number(line[1]), agentCount: Number(line[2]) };
    })();

    writeFileSync(join(root, "README.md"), `# Readme\n\nShips ${skillCount} Skills and ${agentCount} Subagents.\n`);
    const ok = run(root);
    expect(ok.code).toBe(0);
    expect(ok.out).not.toContain("note: README.md");

    writeFileSync(join(root, "site", "index.html"), `<p><strong>${skillCount + 1}</strong> Skills</p>\n`);
    const bad = run(root);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain(`site/index.html: count: line 1 prints "${skillCount + 1} Skills" but the generator renders ${skillCount} Skills`);
  });

  it("reports each surface that prints no count", () => {
    const root = tempCopy();
    writeFileSync(join(root, "README.md"), "# Readme\n");
    const { code, out } = run(root);
    expect(code).toBe(0);
    expect(out).toContain("note: README.md prints no Skill or Subagent count");
  });
});
