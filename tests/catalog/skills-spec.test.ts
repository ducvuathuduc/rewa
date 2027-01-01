/**
 * Every generated SKILL.md follows the agentskills.io specification
 * (https://agentskills.io/specification) and the REWA gate rules:
 * `name` equals the directory name, lowercase and hyphens, 64 characters at
 * most, no leading, trailing or doubled hyphen; `description` of 1 to 1024
 * characters that says what and when; `license: MIT`; `compatibility` of 1 to
 * 500 characters; a body of 500 lines at most. Each client holds exactly the
 * four Skills with the same bytes, and the main Skill has one reference page
 * per target language of the adapter registry.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultPairs } from "../../src/adapters/index.js";
import { loadAppConfig, loadCases } from "../../src/rewa/app/config.js";
import { loadHttpConfig, loadRequests } from "../../src/rewa/http/config.js";
import { loadFlows, loadWebConfig } from "../../src/rewa/web/config.js";

const ROOT = resolve(__dirname, "..", "..");
const SKILL_DIRS = ["plugins/claude/skills", "plugins/codex/skills", "plugins/cursor/skills", "plugins/portable/skills", "skills"];
const SKILLS = ["rewa-gate", "rewa-port", "rewa-rewrite", "rewa-setup"];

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

function page(name: string, file: string): string {
  return readFileSync(join(ROOT, "skills", name, "references", `${file}.md`), "utf8");
}

function jsonBlocks(text: string): string[] {
  return [...text.matchAll(/```json\n([\s\S]*?)```/g)].map((m) => m[1]!.trim());
}

describe("generated SKILL.md files follow the agentskills.io spec", () => {
  for (const dir of SKILL_DIRS) {
    it(`${dir} holds exactly the four Skills`, () => {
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
        if (name !== "rewa-setup") expect(description).toMatch(/\bport/i);
        expect(fields.license).toBe("MIT");
        const compatibility = fields.compatibility ?? "";
        expect(compatibility.length).toBeGreaterThan(0);
        expect(compatibility.length).toBeLessThanOrEqual(500);
        expect(compatibility).toContain("Node.js 22");
        expect(body.split("\n").length - 1).toBeLessThanOrEqual(500);
      });
    }
  }

  it("names every trigger in the main Skill description, in English and Vietnamese", () => {
    const description = parse(read("skills", "rewa-port"))!.fields.description!;
    const words = ["Port", "convert", "migrate", "rewrite", "translate", "upgrade", "whether a port is correct", "Chuyển code", "viết lại", "chuyển đổi", "nâng cấp", "kiểm tra bản port"];
    for (const word of words) expect(description, word).toContain(word);
  });

  it("names every trigger of a whole project in the rewrite Skill, in English and Vietnamese", () => {
    const description = parse(read("skills", "rewa-rewrite"))!.fields.description!;
    for (const word of ["Rewrite", "port", "convert", "migrate", "whole project", "use REWA to rewrite this project in Rust", "app", "service", "library", "command-line tool", "codebase", "Viết lại", "chuyển đổi", "cả dự án", "cả repo"]) expect(description, word).toContain(word);
  });

  it("names every trigger of setup in the setup Skill description, in English and Vietnamese", () => {
    const description = parse(read("skills", "rewa-setup"))!.fields.description!;
    for (const word of ["Connect", "install", "remove", "setup", "setting", "hook", "agent", "Kết nối", "cài đặt", "gỡ cài đặt"]) expect(description, word).toContain(word);
  });

  it("teaches one plan call and one gate call, and no step of the old loop", () => {
    const main = read("skills", "rewa-port");
    expect(main).toContain('rewa plan --pair "');
    expect(main).toContain("rewa gate --repo <original> --port-dir <port> --approve");
    expect(main).toContain("Repair every function listed as failed");
    expect(main).toContain("When a function still fails after two repairs, write it again from the source. If it fails again, stop and report it.");
    expect(main).not.toMatch(/rewa (?:record|check|evidence|verify|baseline)\b/);
  });

  it("holds the same files in every client", () => {
    for (const name of SKILLS) {
      for (const dir of SKILL_DIRS) expect(read(dir, name), `${dir}/${name}`).toBe(read("skills", name));
    }
  });

  it("has one page per target language of the registry and one per kind of task", () => {
    // Experimental pairs (Rattle) are unverified on a real toolchain and get no page.
    const targets = [...new Set(defaultPairs().filter((p) => p.experimental === undefined).map((p) => p.targetLang))];
    expect(targets.length).toBeGreaterThan(0);
    for (const dir of SKILL_DIRS) {
      const pages = (name: string): string[] => readdirSync(join(ROOT, dir, name, "references")).sort();
      expect(pages("rewa-port")).toEqual([...targets, "apps", "servers", "web"].map((p) => `${p}.md`).sort());
      expect(pages("rewa-gate")).toEqual(["projects.md", "receipts.md"]);
    }
    for (const target of targets) {
      const text = page("rewa-port", target);
      expect(text).toContain("rewa gate --repo <original> --port-dir <port> --approve");
      expect(text).toContain(`->${target}" --repo <original>`);
    }
  });

  it("prints app, server and web configurations that the loaders accept", () => {
    const dir = mkdtempSync(join(tmpdir(), "rewa-pages-"));
    try {
      const file = (name: string, text: string): string => {
        writeFileSync(join(dir, name), text);
        return join(dir, name);
      };
      const [config, cases] = jsonBlocks(page("rewa-port", "apps"));
      file("cases.jsonl", cases!);
      expect(loadCases(loadAppConfig(file("rewa.app.json", config!)))).toHaveLength(1);
      const [server, requests] = jsonBlocks(page("rewa-port", "servers"));
      file("requests.jsonl", requests!);
      mkdirSync(join(dir, "data"));
      expect(loadRequests(loadHttpConfig(file("rewa.http.json", server!))).map((r) => r.name)).toEqual(["create", "read", "login", "me", "after restart"]);
      const [web, flows] = jsonBlocks(page("rewa-port", "web"));
      file("flows.json", flows!);
      expect(loadFlows(loadWebConfig(file("rewa.web.json", web!)))).toHaveLength(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
