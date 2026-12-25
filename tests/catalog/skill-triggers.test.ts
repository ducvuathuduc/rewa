/**
 * Deterministic description-coverage check for the rewa-gate Skill. Every
 * prompt that should start the Skill shares at least one trigger term with its
 * description; prompts about unrelated coding tasks share none. This is a
 * lexical proxy: a model-based trigger eval was not run (Claude Code is blocked
 * in this environment), so it does not measure how a client ranks Skills.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..", "..");
const set = JSON.parse(readFileSync(join(__dirname, "skill-triggers.json"), "utf8")) as {
  skill: string;
  positive: string[];
  negative: string[];
};

/** Trigger stems: each matches at a word start, so "report" does not match "port". */
const TRIGGERS = ["port", "conver", "migrat", "rewrit", "translat", "chuyển đổi", "bản port"];

function terms(text: string): string[] {
  const lower = text.toLowerCase();
  return TRIGGERS.filter((stem) => new RegExp(`(?<![\\p{L}\\p{N}])${stem}`, "u").test(lower));
}

const description = (() => {
  const text = readFileSync(join(ROOT, "skills", set.skill, "SKILL.md"), "utf8");
  return /^description: (.*)$/m.exec(text)![1]!;
})();

describe("rewa-gate trigger coverage (lexical)", () => {
  it("holds 20 positive and 20 negative prompts in English and Vietnamese", () => {
    expect(set.positive).toHaveLength(20);
    expect(set.negative).toHaveLength(20);
    const vietnamese = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
    expect(set.positive.some((p) => vietnamese.test(p))).toBe(true);
    expect(set.negative.some((p) => vietnamese.test(p))).toBe(true);
  });

  it("names every trigger term in the description", () => {
    expect(terms(description).sort()).toEqual([...TRIGGERS].sort());
  });

  it.each(set.positive)("positive: %s", (prompt) => {
    expect(terms(prompt).filter((t) => terms(description).includes(t)).length).toBeGreaterThan(0);
  });

  it.each(set.negative)("negative: %s", (prompt) => {
    expect(terms(prompt)).toEqual([]);
  });
});
