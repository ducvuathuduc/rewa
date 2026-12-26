import { describe, expect, it } from "vitest";
import { checkReadmeStructure, EXPECTED_H2 } from "../scripts/lib/readme-structure.js";

const badge = (path: string, alt: string, link: string, q = "style=flat-square"): string =>
  `[![${alt}](https://img.shields.io/${path}${path.includes("?") ? "&" : "?"}${q})](${link})`;

const BADGES = [
  badge("github/stars/owner/inferathon-migration-agent", "GitHub stars", "https://github.com/owner/inferathon-migration-agent"),
  badge("badge/node-22%2B-417346", "Node runtime", "#get-started"),
  badge("badge/license-MIT-bb9cff", "MIT license", "LICENSE"),
  badge("badge/X-vtech_studio-202020", "X profile", "CONTRIBUTING.md"),
];

const STEPS = ["1. **REWA records** the original.", "2. **Your agent writes the port.**", "3. **REWA replays** the cases.", "4. **The gate decides.**"];

function readme(o: { badges?: string[]; h1?: string; h2?: string[]; steps?: string[]; extra?: string } = {}): string {
  const sections: Record<string, string> = {
    "How REWA works": (o.steps ?? STEPS).join("\n"),
    Results: "The suite has 120 tests and all pass.",
  };
  return [
    '<div align="center">',
    "",
    '<img src="docs/assets/readme/logo.png" alt="REWA logo" width="200">',
    "",
    o.h1 ?? "# REWA: port the code, prove the port",
    "",
    "**Let your agent port code, and block the port until it gives the same answers.**",
    "",
    "REWA records what a function returns,<br />",
    "then replays those cases against the port.",
    "",
    ...(o.badges ?? BADGES),
    "",
    "</div>",
    "",
    ...(o.h2 ?? [...EXPECTED_H2]).flatMap((h) => [`## ${h}`, "", sections[h] ?? `Text for ${h}.`, ""]),
    o.extra ?? "",
  ].join("\n");
}

const OK = { vitest: { numPassedTests: 120, numFailedTests: 0 } };
const problems = (md: string, opts = OK) => checkReadmeStructure(md, opts);
const rules = (md: string): string[] => problems(md).map((p) => p.rule);

describe("checkReadmeStructure", () => {
  it("accepts a minimal valid README", () => {
    expect(problems(readme())).toEqual([]);
  });

  it("flags wrong H2 order and a missing H2", () => {
    const h2 = [...EXPECTED_H2];
    [h2[0], h2[1]] = [h2[1], h2[0]];
    expect(rules(readme({ h2 }))).toContain("h2");
    expect(problems(readme({ h2: EXPECTED_H2.filter((h) => h !== "Results") })).map((p) => p.detail)).toContain('missing H2 "Results"');
  });

  it("flags an H1 without the REWA: tagline form", () => {
    expect(problems(readme({ h1: "# REWA" })).some((p) => p.rule === "pre-h2" && /H1/.test(p.detail))).toBe(true);
  });

  it("flags a badge row with three badges, a wrong order and a flat badge", () => {
    expect(rules(readme({ badges: BADGES.slice(0, 3) }))).toContain("badge-count");
    expect(rules(readme({ badges: [BADGES[1], BADGES[0], BADGES[2], BADGES[3]] }))).toContain("badge-order");
    const flat = [...BADGES.slice(0, 3), badge("badge/X-vtech_studio-202020", "X profile", "CONTRIBUTING.md", "style=flat")];
    expect(problems(readme({ badges: flat })).find((p) => p.rule === "badge-style")?.detail).toMatch(/badge 4 .*style=flat-square/);
  });

  it("flags empty alt text", () => {
    expect(rules(readme({ extra: "![](docs/assets/x.png)" }))).toContain("alt");
    expect(rules(readme({ extra: '<img src="docs/assets/x.png" alt="">' }))).toContain("alt");
  });

  it("flags two different test counts and a passing badge when tests failed", () => {
    expect(problems(readme({ extra: "Run all 118 tests with npm test." })).filter((p) => p.rule === "test-count").length).toBeGreaterThan(0);
    const failed = problems(readme({ badges: [...BADGES.slice(0, 3), badge("badge/tests-120%20passing-2E7D32", "Tests", "CONTRIBUTING.md")] }), { vitest: { numPassedTests: 120, numFailedTests: 2 } });
    expect(failed.some((p) => p.rule === "test-count" && /passing/.test(p.detail))).toBe(true);
  });

  it("wants four numbered How REWA works steps with bold leads", () => {
    expect(problems(readme({ steps: STEPS.slice(0, 3) })).map((p) => p.detail)).toContain("found 3 numbered steps, expected 4");
    const plain = [...STEPS.slice(0, 3), "4. The gate decides."];
    expect(problems(readme({ steps: plain })).map((p) => p.detail)).toContain("step does not start with a bold lead");
  });

  it("flags any mention of the hackathon but allows the repository name", () => {
    expect(rules(readme({ extra: "Clone https://github.com/owner/inferathon-migration-agent.git" }))).not.toContain("event");
    for (const text of ["Built for the Infer-a-thon.", "A Geek Room entry.", "Our hackathon project.", "Track 2 entry.", "The inferathon demo."]) {
      expect(rules(readme({ extra: text }))).toContain("event");
    }
  });
});
