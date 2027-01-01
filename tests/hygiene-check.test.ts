import { describe, expect, it } from "vitest";
import { checkHygiene } from "../scripts/hygiene-check.js";

const run = (files: Record<string, string | null>) => checkHygiene(Object.keys(files), (f) => files[f] ?? null);

describe("hygiene-check", () => {
  it("flags root working notes, plan.json, logs, .agents notes and unlisted root Markdown", () => {
    const r = run({
      "LANE-A.md": "notes",
      "plan.json": "{}",
      "runs/x/plan.json": "{}",
      "bench/run.log": "log",
      ".agents/tasks/x/notes.md": "notes",
      ".agents/plugins/marketplace.json": "{}",
      "NOTES.md": "notes",
      "README.md": "ok",
      "docs/LANE-B.md": "nested files are not root notes",
    });
    expect(r.problems.map((p) => p.file).sort()).toEqual([".agents/tasks/x/notes.md", "LANE-A.md", "NOTES.md", "bench/run.log", "plan.json"]);
    expect(r.allowlisted.map((p) => p.file)).toEqual([".agents/plugins/marketplace.json"]);
  });

  it("flags local paths outside the evidence trees and lists allowlisted files", () => {
    const user = ["die", "ut"].join("");
    const r = run({
      "src/a.ts": "const p = 'C:\\\\Users\\\\someone\\\\x';",
      "src/b.ts": "see /Users/alice/project/",
      "src/c.ts": "%LOCALAPPDATA%\\AppData",
      "src/d.ts": `mail ${user}@example.test`,
      "src/clean.ts": "export const x = process.env.LOCALAPPDATA;",
      "docs/evidence/run/audit.jsonl": "C:\\Users\\someone\\x",
      "examples/x/README.md": "/Users/alice/x/",
      "src/setup/catalog.ts": "join(home, 'AppData', 'Roaming')",
      "assets/logo.png": null,
    });
    expect(r.problems.map((p) => p.file).sort()).toEqual(["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]);
    expect(r.allowlisted.map((p) => p.file)).toEqual(["src/setup/catalog.ts"]);
    expect(r.scanned).toBe(6);
  });

  it("passes a clean list", () => {
    expect(
      run({ "AGENTS.md": "# Agent notes", "README.md": "# x", "src/a.ts": "export {}", "CHANGELOG.md": "x", "LICENSE": "MIT" }).problems,
    ).toEqual([]);
  });
});
