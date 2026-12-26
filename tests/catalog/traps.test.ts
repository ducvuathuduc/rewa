import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TRAPS, trapsFor, trapsInto } from "../../src/catalog/traps.js";
import { languageTitle } from "../../src/catalog/targets.js";
import { portBrief } from "../../src/port-project/brief.js";
import { defaultPairs } from "../../src/adapters/index.js";

// scripts/catalog-traps.ts runs the expressions themselves; these tests need no toolchain.

describe("trap table", () => {
  it("runs the same number of inputs in every language of a topic", () => {
    for (const trap of TRAPS) {
      const lengths = Object.values(trap).map((row) => row.runs.length);
      expect(new Set(lengths).size, JSON.stringify(Object.values(trap)[0]!.runs)).toBe(1);
    }
  });

  it("holds no advice that no original language asks for", () => {
    for (const trap of TRAPS) {
      for (const [language, row] of Object.entries(trap)) {
        for (const key of Object.keys(row.use ?? {})) {
          const asked = Object.entries(trap).some(([other, r]) => {
            const gives = r.runs.map(([, result]) => result);
            const first = gives.findIndex((g, i) => g !== row.runs[i]![1]);
            return other !== language && first !== -1 && (gives.join("|") === key || gives[first] === key);
          });
          expect(asked, `${language}: ${row.runs[0]![0]}: ${key}`).toBe(true);
        }
      }
    }
  });

  it("prints no double brace, which a page template takes for a placeholder", () => {
    for (const row of TRAPS.flatMap((trap) => Object.values(trap))) {
      for (const [text] of [...row.runs, ...Object.values(row.use ?? {})]) expect(text).not.toMatch(/\{\{|\}\}/);
    }
  });
});

describe("trapsFor", () => {
  it("returns a line only for a construct that occurs in the source", () => {
    expect(trapsFor("typescript", "go", "export const f = (x: number) => Math.round(x);")).toEqual([
      "`Math.round(-2.5)` gives -2. In the port, `math.Round(-2.5)` gives -3. Use `math.Floor(x)`, plus 1 when the rest is at least 0.5, then `math.Copysign(r, x)`.",
    ]);
    expect(trapsFor("python", "go", "def f(x): return round(x)")).toEqual([
      "`round(2.5)` gives 2. In the port, `math.Round(2.5)` gives 3. Use `math.RoundToEven(x)`.",
      "`round(-0.3)` gives 0. In the port, `math.Round(-0.3)` gives -0. Use `int64(r)`.",
    ]);
    expect(trapsFor("typescript", "go", "export const one = () => 1;")).toEqual([]);
  });

  it("reads JavaScript like TypeScript and knows nothing about a language without a row", () => {
    const text = "const f = (a, b) => a % b;";
    expect(trapsFor("javascript", "python", text)).toEqual(trapsFor("typescript", "python", text));
    expect(trapsFor("javascript", "python", text)).toHaveLength(1);
    expect(trapsFor("cobol", "go", text)).toEqual([]);
    expect(trapsFor("typescript", "cobol", text)).toEqual([]);
  });

  it("reads Go, C++ and Dart as original and as port", () => {
    expect(trapsFor("typescript", "dart", "const f = (a: number, b: number) => a % b;")).toEqual([
      "`-7 % 3` gives -1. In the port, `-7 % 3` gives 2. Use `a.remainder(b)`.",
    ]);
    expect(trapsFor("go", "typescript", "func size(s string) int { return len(s) }")).toEqual([
      '`len("é😀")` gives 6. In the port, `"é😀".length` gives 3. Use `Buffer.byteLength(s)`.',
    ]);
    expect(trapsFor("cpp", "python", "std::int64_t rest(std::int64_t a, std::int64_t b) { return a % b; }")).toEqual([
      "`-7 % 3` gives -1. In the port, `-7 % 3` gives 2. Use `abs(a) % abs(b)`, negated when `a` is negative.",
    ]);
    expect(trapsFor("java", "cpp", "long next(long x) { return x + 1; }")).toEqual([
      "`Long.MAX_VALUE + 1` gives -9223372036854775808. In the port, `INT64_MAX + 1` gives undefined behaviour. Use `static_cast<std::int64_t>(std::uint64_t(a) + std::uint64_t(b))`.",
    ]);
  });

  it("takes a format for no remainder and the length of a list for no text length", () => {
    expect(trapsFor("go", "python", 'func show(xs []int) { fmt.Printf("value %d", len(xs)) }')).toEqual([]);
  });

  it("returns at most 8 lines", () => {
    const text = "Math.round(x) + a % b + x / y + s.length + String(x) + Number(s) + Object.keys(o) + (a << b) + (a || b) + JSON.stringify(o) + s.slice(1) + s.toUpperCase()";
    expect(trapsFor("typescript", "go", text)).toHaveLength(8);
  });
});

describe("trapsInto", () => {
  it("names the originals a line matters to", () => {
    expect(trapsInto("go", ["typescript", "javascript", "python"], languageTitle)[0]).toMatch(/^TypeScript, Python: `7 \/ 2` gives 3\.5\. In the port,/);
    expect(trapsInto("cobol", ["typescript"], languageTitle)).toEqual([]);
  });
});

describe("rewa plan", () => {
  it("prints the traps of the source under one heading", async () => {
    const dir = mkdtempSync(join(tmpdir(), "catalog-traps-"));
    try {
      writeFileSync(join(dir, "money.ts"), "export function cents(x: number): number {\n  return Math.round(x * 100);\n}\n");
      const brief = await portBrief(defaultPairs().find((p) => p.pair === "typescript->rust")!, dir);
      expect(brief.rules.at(-1)).toBe(
        "Calls in this source that behave differently in Rust:\n  - `Math.round(-2.5)` gives -2. In the port, `(-2.5_f64).round()` gives -3. Use `x.floor()`, plus 1 when the rest is at least 0.5, then `r.copysign(x)`.",
      );
      expect(brief.next).toContain("Repair every function listed as failed");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
