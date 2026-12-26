// Texts made from the regular expressions a program reads by (src/engine/patterns.ts).
import { describe, expect, it } from "vitest";
import { allowed, matching } from "../../src/engine/patterns.js";
import { Prng } from "../../src/engine/prng.js";

const PATTERNS: [string, string?][] = [
  ["^#?([a-f\\d]{2})([a-f\\d]{2})([a-f\\d]{2})$", "i"], ["^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$"], ["^(?:(\\d+)h)?(?:(\\d+)m)?(?:(\\d+)s)?$"],
  ["^[\\w.+-]+@[\\w-]+\\.[\\w.-]+$"], ["^(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})$"], ["([a-z0-9])([A-Z])"], ["^[^\\s@]+@[^\\s@]+$"], ["^(['\"]).*\\1$"],
  ["\\{\\{\\s*(\\w+)\\s*\\}\\}"], ["^v?(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:-([\\da-z-]+(?:\\.[\\da-z-]+)*))?$", "i"], ["^[A-Z][a-z]+(?: [A-Z][a-z]+)*$"], ["^.{3,20}$"], ["[\\u4e00-\\u9fff]+"], ["\\p{L}+", "u"], ["^(?!.*\\.\\.)[a-z.]+$"], ["^\\/users\\/(\\d+)\\/?$"], ["a|b|"], ["[-_\\s]+(.)?"], ["[\\]\\[-]"], ["^$"], ["😀+x", "u"],
];

describe("matching", () => {
  it.each(PATTERNS)("writes texts that fit %s", (pattern, flags) => {
    const re = new RegExp(pattern, flags);
    const rng = new Prng(7);
    const texts = Array.from({ length: 60 }, (_, i) => matching(pattern, rng.derive(i)));
    expect(texts.filter((t) => !re.test(t))).toEqual([]);
  });

  it("takes the notations of other languages and patterns that are broken", () => {
    const one = (p: string) => matching(p, new Prng(1));
    expect(one("(?i)^(?P<a>\\w+)=(?P=a)$")).toMatch(/^(\w+)=\1$/);
    expect(one("\\A[[:alpha:]]+\\z")).toMatch(/^\p{L}+$/u);
    expect(one("^\\Qa.b\\E\\d$")).toMatch(/^a\.b\d$/);
    for (const p of ["((a)", "a)b", "[", "\\", "(?", "x{,3}", "x{a}", "[z-a]", "*a"]) expect(typeof one(p)).toBe("string");
  });

  it("gives a text type with a shape only texts of that shape", () => {
    const sizes = allowed({ t: "str", like: "-?\\d+px" });
    expect(sizes?.length).toBeGreaterThan(3);
    expect(sizes?.filter((s) => !/^-?\d+px$/.test(s))).toEqual([]);
  });
});
