// Limits stated in a unit's comments and in the package README reach the generated calls.
import { describe, expect, it } from "vitest";
import type { Binding, Param } from "../../src/port-project/analyze.js";
import { mine, probes } from "../../src/port-project/cases.js";

const param = (): Param => ({ name: "n", type: "number", optional: false, rest: false, properties: [], form: { t: "float" } });
const binding = (): Binding => ({ api: "count", symbol: "count", file: "src/limits.ts", target: "Count", params: [param()] });

describe("documented limits in package probes", () => {
  it("adds the boundaries of a limit stated in the unit's JSDoc", () => {
    const corpus = mine(
      new Map([
        ["src/limits.ts", "/** Accepts a count between 1 and 50. */\nexport function count(n: number): number { return n; }\n"],
        ["test/limits.test.ts", 'import { count } from "../src/limits";\ncount(25);\n'],
      ]),
    );
    const values = probes(binding(), 1, corpus, 1).map((p) => p.args[0]);
    for (const n of [0, 1, 2, 49, 50, 51]) expect(values).toContain(n);
  });

  it("adds the boundaries of a limit stated in the package README", () => {
    const corpus = mine(
      new Map([
        ["src/limits.ts", "export function count(n: number): number { return n; }\n"],
        ["README.md", "# limits\n\nThe batch size must be at most 100.\n"],
      ]),
    );
    const values = probes(binding(), 1, corpus, 1).map((p) => p.args[0]);
    for (const n of [99, 100, 101]) expect(values).toContain(n);
  });
});
