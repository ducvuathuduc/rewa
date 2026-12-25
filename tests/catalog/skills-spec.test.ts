/**
 * Every generated SKILL.md follows the agentskills.io specification
 * (https://agentskills.io/specification) and the REWA gate rules:
 * `name` equals the directory name, lowercase and hyphens, 64 characters at
 * most, no leading, trailing or doubled hyphen; `description` of 1 to 1024
 * characters that says what and when; `license: MIT`; `compatibility` of 1 to
 * 500 characters; a body of 500 lines at most. Each client holds exactly the
 * four gate Skills, the copies differ only on the invocation line, and the gate
 * Skill links one reference page per registered Language_Pair.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultPairs } from "../../src/adapters/index.js";

const ROOT = resolve(__dirname, "..", "..");
const SKILL_DIRS = ["plugins/claude/skills", "plugins/codex/skills", "plugins/cursor/skills", "skills"];
const SKILLS = ["rewa-gate", "rewa-package-port", "rewa-repair-guard", "rewa-review"];

interface Parsed {
  fields: Record<string, string>;
  body: string;
}

function parse(text: string): Parsed | null {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fields: Record<string, string> = {};
  for (const line of m[1]!.split("\n")) {
    const kv = /^([a-z-]+): (.*)$/.exec(line);
    if (kv) fields[kv[1]!] = kv[2]!;
  }
  return { fields, body: m[2]! };
}

function read(dir: string, name: string): string {
  return readFileSync(join(ROOT, dir, name, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
}

describe("generated SKILL.md files follow the agentskills.io spec", () => {
  for (const dir of SKILL_DIRS) {
    it(`${dir} holds exactly the four gate Skills`, () => {
      const names = readdirSync(join(ROOT, dir)).filter((n) => statSync(join(ROOT, dir, n)).isDirectory()).sort();
      expect(names).toEqual(SKILLS);
    });

    for (const name of SKILLS) {
      it(`${dir}/${name}/SKILL.md`, () => {
        const parsed = parse(read(dir, name));
        expect(parsed, "frontmatter").not.toBeNull();
        const { fields, body } = parsed!;
        expect(fields.name).toBe(name);
        expect(fields.name!.length).toBeLessThanOrEqual(64);
        expect(fields.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
        const description = fields.description ?? "";
        expect(description.length).toBeGreaterThan(0);
        expect(description.length).toBeLessThanOrEqual(1024);
        expect(description).toMatch(/\bUse (?:it )?when\b/);
        expect(description).toMatch(/\bport/i);
        expect(fields.license).toBe("MIT");
        const compatibility = fields.compatibility ?? "";
        expect(compatibility.length).toBeGreaterThan(0);
        expect(compatibility.length).toBeLessThanOrEqual(500);
        expect(compatibility).toContain("Node.js 22");
        expect(body.split("\n").length - 1).toBeLessThanOrEqual(500);
      });
    }
  }

  it("names every trigger in the gate Skill description, in English and Vietnamese", () => {
    const description = parse(read("skills", "rewa-gate"))!.fields.description!;
    for (const word of ["port", "convert", "migrate", "rewrite", "translate", "is my port correct", "kiểm bản port"]) {
      expect(description, word).toContain(word);
    }
  });

  it("states the gate rule and the exact CLI and MCP calls", () => {
    const gate = read("skills", "rewa-gate");
    expect(gate).toContain("Never report a port as correct unless `check` returns status `passed` and `verify` replays its receipt");
    expect(gate).toContain("rewa check --pair");
    expect(gate).toContain("rewa verify --receipt");
    const all = SKILLS.map((name) => read("skills", name)).join("\n");
    for (const tool of ["check", "verify", "gate", "review", "guard", "project", "record", "plan"]) {
      expect(all, tool).toContain(`\`${tool}\` tool`);
    }
    for (const name of ["rewa-gate", "rewa-repair-guard", "rewa-package-port"]) {
      expect(read("skills", name), name).toContain("## Definition of done");
    }
  });

  it("copies each Skill across clients with only the invocation line changed and no other duplicate bodies", () => {
    const bodies = new Map<string, string>();
    for (const name of SKILLS) {
      const copies = SKILL_DIRS.map((dir) => read(dir, name).split("\n"));
      const [first, ...rest] = copies;
      for (const other of rest) {
        expect(other.length).toBe(first!.length);
        const differing = first!.filter((line, i) => line !== other[i]);
        expect(differing.length, name).toBeLessThanOrEqual(1);
        for (const line of differing) expect(line).toMatch(/^Start this Skill as /);
      }
      const body = parse(first!.join("\n"))!.body;
      for (const [seen, text] of bodies) expect(body, `${name} repeats ${seen}`).not.toBe(text);
      bodies.set(name, body);
    }
  });

  it("links one reference page per registered non-experimental pair from the gate Skill", () => {
    // Experimental pairs (Rattle) are unverified on a real toolchain and get no gate reference page.
    const pairs = defaultPairs().filter((p) => p.experimental === undefined).map((p) => p.pair);
    expect(pairs.length).toBeGreaterThan(0);
    for (const dir of SKILL_DIRS) {
      const gate = read(dir, "rewa-gate");
      const refs = readdirSync(join(ROOT, dir, "rewa-gate", "references")).sort();
      expect(refs).toEqual(pairs.map((p) => `${p.replace("->", "-to-")}.md`).sort());
      for (const pair of pairs) {
        const file = `references/${pair.replace("->", "-to-")}.md`;
        expect(gate).toContain(`(${file})`);
        const text = readFileSync(join(ROOT, dir, "rewa-gate", file), "utf8");
        expect(text).toContain(`rewa check --pair "${pair}"`);
        expect(text).toContain(`rewa pairs --pair "${pair}"`);
      }
    }
    for (const dir of SKILL_DIRS) {
      for (const name of SKILLS.filter((n) => n !== "rewa-gate")) {
        expect(existsSync(join(ROOT, dir, name, "references")), `${dir}/${name}`).toBe(false);
      }
    }
  });
});
