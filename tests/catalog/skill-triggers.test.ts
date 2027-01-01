/**
 * Deterministic description-coverage check for the rewa-port and rewa-setup
 * Skills. Every prompt that should start the Skill shares at least one trigger
 * term with its description; prompts about unrelated coding tasks share none.
 * This is a lexical proxy: a model-based trigger eval was not run (Claude Code
 * is blocked in this environment), so it does not measure how a client ranks
 * Skills.
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "..", "..");

interface TriggerSet {
  file: string;
  triggers: readonly string[];
}

const SETS: readonly TriggerSet[] = [
  {
    file: "skill-triggers.json",
    triggers: ["port", "conver", "migrat", "rewrit", "translat", "chuyển đổi", "bản port"],
  },
  {
    file: "skill-triggers-setup.json",
    triggers: ["connect", "install", "remove", "setup", "setting", "hook", "agent", "kết nối", "cài đặt", "gỡ cài đặt"],
  },
];

interface SetData {
  skill: string;
  positive: string[];
  negative: string[];
}

/** Trigger stems: each matches at a word start, so "report" does not match "port". */
function terms(text: string, triggers: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return triggers.filter((stem) => new RegExp(`(?<![\\p{L}\\p{N}])${stem}`, "u").test(lower));
}

for (const set of SETS) {
  const data = JSON.parse(readFileSync(join(__dirname, set.file), "utf8")) as SetData;
  const description = (() => {
    const text = readFileSync(join(ROOT, "skills", data.skill, "SKILL.md"), "utf8");
    return /^description: (.*)$/m.exec(text)![1]!;
  })();

  describe(`${data.skill} trigger coverage (lexical)`, () => {
    it("holds 20 positive and 20 negative prompts in English and Vietnamese", () => {
      expect(data.positive).toHaveLength(20);
      expect(data.negative).toHaveLength(20);
      const vietnamese = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
      expect(data.positive.some((p) => vietnamese.test(p))).toBe(true);
      expect(data.negative.some((p) => vietnamese.test(p))).toBe(true);
    });

    it("names every trigger term in the description", () => {
      expect(terms(description, set.triggers).sort()).toEqual([...set.triggers].sort());
    });

    it.each(data.positive)("positive: %s", (prompt) => {
      expect(terms(prompt, set.triggers).filter((t) => terms(description, set.triggers).includes(t)).length).toBeGreaterThan(0);
    });

    it.each(data.negative)("negative: %s", (prompt) => {
      expect(terms(prompt, set.triggers)).toEqual([]);
    });
  });
}
