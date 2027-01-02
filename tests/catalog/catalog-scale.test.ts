import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildCatalogTree } from "../../src/catalog/build.js";
import {
  AGENT_DESCRIPTION_TOKEN_LIMIT,
  CatalogRenderError,
  MAX_FRONT_AGENTS,
  SKILL_DESCRIPTION_TOKEN_BUDGET,
  budgetLines,
  generateCatalog,
  triggerPhrase,
} from "../../src/catalog/generator.js";
import type { GateSkill, Role } from "../../src/catalog/task-kinds.js";
import { REWA } from "../../src/product.js";
import { skillsListCommand } from "../../src/toolkit-cli/commands/skills.js";
import { run } from "../../src/toolkit-cli.js";

const ROOT = resolve(__dirname, "..", "..");
const temps: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "catalog-scale-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

function writeTemplates(files: Record<string, string>): string {
  const dir = join(tempDir(), "templates");
  for (const [rel, text] of Object.entries(files)) {
    const file = join(dir, ...rel.split("/"));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return dir;
}

function skillTemplate(description: string): string {
  return `---\nname: {{name}}\ndescription: ${description}\nlicense: MIT\ncompatibility: {{compatibility}}\n---\n\nDo the task.\n`;
}

function agentTemplate(description: string, front = false): string {
  return `---\nname: {{name}}\ndescription: ${description}\n${front ? "front-agent: true\n" : ""}---\n\nYou work.\n`;
}

function skill(slug: string, template: string, title = `Skill ${slug}`): GateSkill {
  return { slug, title, template, editsFiles: false, compatibility: "Requires Node.js 22 or later.", references: [] };
}

function role(slug: string, template: string, title = `Role ${slug}`): Role {
  return { slug, title, template };
}

function generate(templates: Record<string, string>, skills: GateSkill[], roles: Role[]): ReturnType<typeof generateCatalog> {
  return generateCatalog({ templatesDir: writeTemplates(templates), skills, roles });
}

function errorOf(fn: () => unknown): CatalogRenderError {
  try {
    fn();
  } catch (err) {
    if (err instanceof CatalogRenderError) return err;
    throw err;
  }
  throw new Error("expected a CatalogRenderError");
}

/** A 1024-character description whose trigger sentence names its index. */
function longDescription(index: number): string {
  const head = `Use when task number ${index} applies. `;
  return (head + "x".repeat(1024)).slice(0, 1024);
}

describe("trigger phrases", () => {
  it("takes the sentences that begin with Use, or the whole description when there are none", () => {
    expect(triggerPhrase("Does a thing. Use when the user asks to port code. More text.")).toBe("use when the user asks to port code");
    expect(triggerPhrase("No use sentence here.")).toBe("no use sentence here");
  });

  it("accepts two skills that share common words but neither trigger holds the other", () => {
    const templates = {
      "skills/a.md.tmpl": skillTemplate("Use when the user asks to port code to Rust."),
      "skills/b.md.tmpl": skillTemplate("Use when the user asks to review a port."),
    };
    const catalog = generate(templates, [skill("a", "a.md.tmpl"), skill("b", "b.md.tmpl")], []);
    expect(catalog.skills).toHaveLength(2);
  });

  it("fails two skills with the same trigger phrase and names both templates", () => {
    const templates = {
      "skills/a.md.tmpl": skillTemplate("Use when the user asks to port code. First does one thing."),
      "skills/b.md.tmpl": skillTemplate("Use when the user asks to port code. Second does another."),
    };
    const err = errorOf(() => generate(templates, [skill("a", "a.md.tmpl"), skill("b", "b.md.tmpl")], []));
    expect(err.parameter).toBe("trigger");
    expect(err.message).toContain("templates/skills/a.md.tmpl");
    expect(err.message).toContain("templates/skills/b.md.tmpl");
  });

  it.each([
    ["short first", "Use when the user asks to port code.", "Use when the user asks to port code to Rust."],
    ["long first", "Use when the user asks to port code to Rust.", "Use when the user asks to port code."],
  ])("fails two skills when one trigger contains the other (%s)", (_name, first, second) => {
    const templates = {
      "skills/a.md.tmpl": skillTemplate(first),
      "skills/b.md.tmpl": skillTemplate(second),
    };
    const err = errorOf(() => generate(templates, [skill("a", "a.md.tmpl"), skill("b", "b.md.tmpl")], []));
    expect(err.parameter).toBe("trigger");
    expect(err.message).toContain("templates/skills/a.md.tmpl");
    expect(err.message).toContain("templates/skills/b.md.tmpl");
  });

  it("accepts two sub-agents that share common words but neither trigger holds the other", () => {
    const templates = {
      "agents/a.md.tmpl": agentTemplate("Use when the user asks to review a port."),
      "agents/b.md.tmpl": agentTemplate("Use when the user asks to port code to Rust."),
    };
    const catalog = generate(templates, [], [role("a", "a.md.tmpl"), role("b", "b.md.tmpl")]);
    expect(catalog.agents).toHaveLength(2);
  });

  it("fails two sub-agents with the same trigger phrase and names both templates", () => {
    const templates = {
      "agents/a.md.tmpl": agentTemplate("Use when the user asks to review a port. First does one thing."),
      "agents/b.md.tmpl": agentTemplate("Use when the user asks to review a port. Second does another."),
    };
    const err = errorOf(() => generate(templates, [], [role("a", "a.md.tmpl"), role("b", "b.md.tmpl")]));
    expect(err.parameter).toBe("trigger");
    expect(err.message).toContain("templates/agents/a.md.tmpl");
    expect(err.message).toContain("templates/agents/b.md.tmpl");
  });

  it("fails two sub-agents when one trigger contains the other", () => {
    const templates = {
      "agents/a.md.tmpl": agentTemplate("Use when the user asks to review a port."),
      "agents/b.md.tmpl": agentTemplate("Use when the user asks to review a port before merge."),
    };
    const err = errorOf(() => generate(templates, [], [role("a", "a.md.tmpl"), role("b", "b.md.tmpl")]));
    expect(err.parameter).toBe("trigger");
    expect(err.message).toContain("templates/agents/a.md.tmpl");
    expect(err.message).toContain("templates/agents/b.md.tmpl");
  });
});

describe("duplicate names", () => {
  it("accepts two skills with different names", () => {
    const templates = {
      "skills/a.md.tmpl": skillTemplate("Use when task alpha applies."),
      "skills/b.md.tmpl": skillTemplate("Use when task beta applies."),
    };
    const catalog = generate(templates, [skill("a", "a.md.tmpl"), skill("b", "b.md.tmpl")], []);
    expect(catalog.skills.map((entry) => entry.name)).toEqual(["rewa-a", "rewa-b"]);
  });

  it("fails two skills with the same name and names both templates", () => {
    const templates = {
      "skills/a.md.tmpl": skillTemplate("Use when task alpha applies."),
      "skills/b.md.tmpl": skillTemplate("Use when task beta applies."),
    };
    const err = errorOf(() => generate(templates, [skill("same", "a.md.tmpl"), skill("same", "b.md.tmpl")], []));
    expect(err.parameter).toBe("name");
    expect(err.message).toContain('duplicate Skill name "rewa-same"');
    expect(err.message).toContain("templates/skills/a.md.tmpl");
    expect(err.message).toContain("templates/skills/b.md.tmpl");
  });

  it("accepts two sub-agents with different names", () => {
    const templates = {
      "agents/a.md.tmpl": agentTemplate("Use when task alpha applies."),
      "agents/b.md.tmpl": agentTemplate("Use when task beta applies."),
    };
    const catalog = generate(templates, [], [role("a", "a.md.tmpl"), role("b", "b.md.tmpl")]);
    expect(catalog.agents.map((entry) => entry.name)).toEqual(["rewa-a", "rewa-b"]);
  });

  it("fails two sub-agents with the same name and names both templates", () => {
    const templates = {
      "agents/a.md.tmpl": agentTemplate("Use when task alpha applies."),
      "agents/b.md.tmpl": agentTemplate("Use when task beta applies."),
    };
    const err = errorOf(() => generate(templates, [], [role("same", "a.md.tmpl"), role("same", "b.md.tmpl")]));
    expect(err.parameter).toBe("name");
    expect(err.message).toContain('duplicate Subagent name "rewa-same"');
    expect(err.message).toContain("templates/agents/a.md.tmpl");
    expect(err.message).toContain("templates/agents/b.md.tmpl");
  });
});

describe("description budgets", () => {
  const longSkillFile = "skills/long.md.tmpl";
  const longAgentFile = "agents/long.md.tmpl";
  const longSkillTemplate = "long.md.tmpl";
  const longAgentTemplate = "long.md.tmpl";

  it("accepts seven long skills under 1% of the context and marks eight over it without failing", () => {
    const seven = generate({ [longSkillFile]: skillTemplate("{{title}}") }, Array.from({ length: 7 }, (_, i) => skill(`s${i}`, longSkillTemplate, longDescription(i))), []);
    expect(seven.budget.skills.chars).toBe(7 * 1024);
    expect(seven.budget.skills.tokens).toBeLessThanOrEqual(SKILL_DESCRIPTION_TOKEN_BUDGET);
    expect(seven.budget.skillsOverBudget).toBe(false);
    expect(budgetLines(seven.budget)[0]).not.toContain("over");

    const eight = generate({ [longSkillFile]: skillTemplate("{{title}}") }, Array.from({ length: 8 }, (_, i) => skill(`s${i}`, longSkillTemplate, longDescription(i))), []);
    expect(eight.budget.skills.tokens).toBeGreaterThan(SKILL_DESCRIPTION_TOKEN_BUDGET);
    expect(eight.budget.skillsOverBudget).toBe(true);
    expect(budgetLines(eight.budget)[0]).toContain(`over ${SKILL_DESCRIPTION_TOKEN_BUDGET}`);
  });

  it("accepts sub-agent descriptions under the token limit and fails above it", () => {
    const roles = (count: number): Role[] => Array.from({ length: count }, (_, i) => role(`a${String(i).padStart(2, "0")}`, longAgentTemplate, longDescription(i)));
    const passing = generate({ [longAgentFile]: agentTemplate("{{title}}") }, [], roles(58));
    expect(passing.budget.agents.chars).toBe(58 * 1024);
    expect(passing.budget.agents.tokens).toBeLessThanOrEqual(AGENT_DESCRIPTION_TOKEN_LIMIT);
    expect(passing.budget.agentsOverLimit).toBe(false);

    const err = errorOf(() => generate({ [longAgentFile]: agentTemplate("{{title}}") }, [], roles(59)));
    expect(err.parameter).toBe("budget");
    expect(err.message).toContain(String(AGENT_DESCRIPTION_TOKEN_LIMIT));
    expect(err.message).toContain("15104");
  });

  it("reports the same numbers for the shipped catalog and for rewa skills list", async () => {
    const catalog = generateCatalog();
    expect(catalog.budget.skills.count).toBe(catalog.skills.length);
    expect(catalog.budget.agents.count).toBe(catalog.agents.length);
    expect(catalog.budget.skills.chars).toBe(catalog.skills.reduce((sum, entry) => sum + entry.description.length, 0));
    expect(catalog.budget.agents.chars).toBe(catalog.agents.reduce((sum, entry) => sum + entry.description.length, 0));
    expect(catalog.budget.skills.tokens).toBe(Math.ceil(catalog.budget.skills.chars / 4));
    expect(catalog.budget.agents.tokens).toBe(Math.ceil(catalog.budget.agents.chars / 4));
    expect(catalog.budget.skillsOverBudget).toBe(false);
    expect(catalog.budget.agentsOverLimit).toBe(false);

    const home = tempDir();
    const cwd = tempDir();
    let out = "";
    const code = await run(
      ["skills", "list"],
      { out: (text) => (out += text), err: () => {} },
      REWA,
      () => "0.0.0",
      { commands: [skillsListCommand], context: { cwd, env: { HOME: home, USERPROFILE: home } } },
    );
    expect(code).toBe(0);
    for (const line of budgetLines(catalog.budget)) expect(out).toContain(line);
  });
});

describe("front agents", () => {
  const leadTemplate = "skills/lead.md.tmpl";
  const leadSkill = skillTemplate("Use when leading a team.").replace("Do the task.", "{{team}}");
  const frontTemplate = agentTemplate("{{title}}", true);
  const plainTemplate = agentTemplate("{{title}}", false);

  it("accepts six front agents and one called by name only, and lists the front agents in the lead Skill", () => {
    const templates = {
      [leadTemplate]: leadSkill,
      "agents/front.md.tmpl": frontTemplate,
      "agents/plain.md.tmpl": plainTemplate,
    };
    const roles = [
      ...Array.from({ length: MAX_FRONT_AGENTS }, (_, i) => role(`f${i}`, "front.md.tmpl", longDescription(i))),
      role("plain", "plain.md.tmpl", longDescription(99)),
    ];
    const catalog = generate(templates, [skill("lead", "lead.md.tmpl")], roles);
    expect(catalog.agents.filter((entry) => entry.frontAgent)).toHaveLength(MAX_FRONT_AGENTS);
    const front = catalog.agents.find((entry) => entry.name === "rewa-f0")!;
    const plain = catalog.agents.find((entry) => entry.name === "rewa-plain")!;
    expect(front.content).toContain("\nfront-agent: true\n");
    expect(plain.content).not.toContain("front-agent:");
    const lead = catalog.skills[0]!.content;
    expect(lead).toContain("Front agents (marked `front-agent: true`):");
    for (const entry of catalog.agents.filter((item) => item.frontAgent)) expect(lead).toContain(`\`${entry.name}\``);
    expect(lead).not.toContain("`rewa-plain`");
    expect(lead).toContain("Call every other sub-agent by name only.");
  });

  it("fails seven front agents", () => {
    const templates = { "agents/front.md.tmpl": frontTemplate };
    const roles = Array.from({ length: MAX_FRONT_AGENTS + 1 }, (_, i) => role(`f${i}`, "front.md.tmpl", longDescription(i)));
    const err = errorOf(() => generate(templates, [], roles));
    expect(err.parameter).toBe("front-agent");
    expect(err.message).toContain(String(MAX_FRONT_AGENTS));
    expect(err.message).toContain("7 sub-agents");
  });

  it("says that every sub-agent is called by name when none is a front agent", () => {
    const templates = {
      [leadTemplate]: leadSkill,
      "agents/plain.md.tmpl": plainTemplate,
    };
    const catalog = generate(templates, [skill("lead", "lead.md.tmpl")], [role("plain", "plain.md.tmpl", longDescription(0))]);
    expect(catalog.skills[0]!.content).toContain("No sub-agent is a front agent. Call every sub-agent by name only.");
  });
});

describe("committed catalog", () => {
  it("equals a fresh generator run byte for byte", () => {
    const build = buildCatalogTree({ root: ROOT });
    expect(build.files.length).toBeGreaterThan(0);
    for (const file of build.files) {
      const abs = join(ROOT, ...file.path.split("/"));
      expect(existsSync(abs), file.path).toBe(true);
      const expected = typeof file.content === "string" ? Buffer.from(file.content, "utf8") : file.content;
      expect(readFileSync(abs).equals(expected), file.path).toBe(true);
    }
  });
});
