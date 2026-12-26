import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { authoredMessages } from "../../src/adapters/authored.js";
import { caseLetters, fixedText } from "../../src/adapters/lang/literals.js";
import { float, list, str } from "../../src/engine/canonical.js";
import { type CaseComparison, type DifferOptions, compareCase, utf8Observation } from "../../src/engine/differ.js";
import type { Observation } from "../../src/engine/types.js";

const root = mkdtempSync(join(tmpdir(), "rewa-authored-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
put("src/range.ts", 'import { fail } from "./fail";\nexport function range(s: string) { if (!s) throw new Error("empty"); return fail(`bad range ${s} at ${1 + 1}`); }\n');
put("src/fail.ts", 'export const fail = (m: string) => { throw new TypeError("Refused: " + m + \' for this input\'); };\n');
put("tests/range.test.ts", 'expect(() => range(null)).toThrow("Cannot read properties of null");\n');
put("node_modules/dep/index.js", 'throw new Error("thrown by a dependency");\n');

it("knows the messages the program wrote, whole or around the values in them", () => {
  const wrote = authoredMessages(root, "src/range.ts");
  expect(wrote("empty")).toBe(true);
  expect(wrote("bad range 5- at 2")).toBe(true);
  expect(wrote("something for this input")).toBe(true);
  // Not: a runtime message, even when a test quotes it, one of a dependency, or one that only contains a short word.
  expect(wrote("Cannot read properties of null (reading 'x')")).toBe(false);
  expect(wrote("thrown by a dependency")).toBe(false);
  expect(wrote("the list is empty here")).toBe(false);
  expect(authoredMessages(join(root, "nowhere"), "a.ts")("empty")).toBe(false);
});

it.each([
  ["JavaScript", "throw new Error(`Invalid level ${level}, use 1 to 9`)", ["Invalid level", ", use 1 to 9"]],
  ["Python", 'raise ValueError(f"bad value: {x!r} given")', ["bad value:"]],
  ["Go", 'fmt.Errorf("no such unit %q in table", u)', ["no such unit", "in table"]],
  ["C#", 'throw new FormatException($"not a number: {text}");', ["not a number:"]],
  ["Ruby", 'raise ArgumentError, "wrong size #{n} for box"', ["wrong size", "for box"]],
])("finds the fixed text of a message in %s", (_name, code, parts) => {
  expect(fixedText(code).parts).toEqual(parts);
});

it("asks for letters with an unusual other case only when the program changes case", () => {
  for (const code of ["s.toLowerCase()", "s.upper()", "strings.ToUpper(s)", "mb_strtolower($s)", "s.downcase", "s.ToUpperInvariant()", "s.lowercase()"]) expect(caseLetters(code)).toContain("\u0130");
  for (const code of ["s.slice(1)", "const upper = 3", "lowerBound(x)"]) expect(caseLetters(code)).toEqual([]);
});

const threw = (kind: string, message: string): Observation => ({ kind: "throw", error: { kind, message }, stdout: "", mutated: [] });
const gave = (value: ReturnType<typeof str> | ReturnType<typeof list>): Observation => ({ kind: "return", value, stdout: "", mutated: [] });
const compare = (source: Observation, target: Observation, opts: Partial<DifferOptions>) =>
  compareCase({ case: [float(1)], origin: "generated", zone: "UTC", locale: "en-US", source, target } as CaseComparison, { errorMap: [{ source: "Error", target: "error" }], policy: {}, messageMatching: false, ...opts });

it("compares a message only when the original wrote it", () => {
  const authored = (m: string) => m === "Invalid range";
  expect(compare(threw("Error", "Invalid range"), threw("error", "invalid range"), { authored })?.fields).toEqual(["error message"]);
  expect(compare(threw("Error", "Invalid range"), threw("error", "Invalid range"), { authored })).toBeUndefined();
  expect(compare(threw("Error", "x is not iterable"), threw("error", "cannot iterate"), { authored })).toBeUndefined();
  expect(compare(threw("Error", "Invalid range"), threw("error", "invalid range"), {})).toBeUndefined();
});

it("takes U+FFFD for half of a surrogate pair from a language with UTF-8 text, and nothing else", () => {
  const half = "\u{1F600}".slice(0, 1);
  expect(compare(gave(str(`a${half}`)), gave(str("a\ufffd")), { utf8Text: true })).toBeUndefined();
  expect(compare(gave(list([str(half)])), gave(list([str("\ufffd")])), { utf8Text: true })).toBeUndefined();
  expect(compare(gave(str(`a${half}`)), gave(str("a")), { utf8Text: true })?.kind).toBe("value");
  expect(compare(gave(str(`a${half}`)), gave(str("a\ufffd")), {})?.kind).toBe("value");
  const whole = gave(str("\u{1F600}"));
  expect(utf8Observation(whole)).toBe(whole);
});
