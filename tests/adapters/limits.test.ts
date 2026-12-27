import { describe, expect, it } from "vitest";
import { cannotHold, isRuntimeLimit, sortedTables } from "../../src/adapters/limits.js";
import { type Canonical, apart, datetime, entriesOf, float, list, object, str } from "../../src/engine/canonical.js";
import { planCases } from "../../src/engine/fuzzer.js";
import type { CanonicalType, UnitSignature } from "../../src/engine/types.js";

const table = (...keys: string[]): Canonical => entriesOf(keys.map((k): [Canonical, Canonical] => [str(k), float(1)]), {});

describe("values a language has no place for", () => {
  it("names the reason, at any depth and on either side", () => {
    const late = list([datetime(253_402_300_800_000n)]);
    expect(cannotHold("javascript->python")!(late)).toBe("Python has no dates outside the years 1 to 9999");
    expect(cannotHold("csharp->go")!(late)).toBe("C# has no dates outside the years 1 to 9999");
    expect(cannotHold("javascript->python")!(list([datetime(253_402_300_799_999n)]))).toBeUndefined();
    expect(cannotHold("javascript->go")!(late)).toBeUndefined();
    expect(cannotHold("javascript->dart")).toBeUndefined();
  });

  it("keeps half of an emoji away from a language with UTF-8 text, as the original and as the port", () => {
    const half = list([str("a"), str("b\ud83d")]);
    for (const pair of ["javascript->go", "javascript->rust", "java->php", "python->ruby", "cpp->java", "go->typescript"]) {
      expect(cannotHold(pair)!(half), pair).toMatch(/UTF-8, which has no place for half of a surrogate pair/);
      expect(cannotHold(pair)!(list([str("\u{1f600}")])), pair).toBeUndefined();
    }
    expect(cannotHold("javascript->python")!(half)).toBeUndefined();
  });

  it("knows that PHP turns the text key 3 into a number, for an original in PHP", () => {
    expect(cannotHold("php->go")!(table("a", "3"))).toMatch(/turns an array key such as "3" into a number/);
    expect(cannotHold("php->go")!(table("a", "03", "3.5", "-0", ""))).toBeUndefined();
    expect(cannotHold("go->php")!(table("a", "3"))).toBeUndefined();
  });

  it("leaves such inputs out of the plan and counts them", () => {
    const signature: UnitSignature = { unit: { file: "a.php", symbol: "f" }, params: [{ name: "xs", type: { t: "map", key: { t: "str" }, value: { t: "float" } } }], returns: { t: "null" } };
    const dictionary = { strings: ["3", "7", "x"], params: [["3", "7", "x"]] };
    const plan = planCases(signature, { seed: 1, caseBudget: 60, dictionary, cannotHold: cannotHold("php->go") });
    const keys = plan.cases.flatMap((c) => (c.args[0]!.t === "map" ? c.args[0]!.v.map(([k]) => (k as { v: string }).v) : []));
    expect(keys).toContain("x");
    expect(keys.filter((k) => /^\d+$/.test(k))).toEqual([]);
    expect([...plan.leftOut!.values()][0]).toBeGreaterThan(0);
  });
});

describe("keys that stay apart in every language", () => {
  it("keeps one of two keys that are equal in UTF-8 text", () => {
    const keys = (entries: [Canonical, Canonical][]): string[] => apart(entries).map(([k]) => (k as { v: string }).v);
    expect(keys([[str("\ude00"), float(1)], [str("a"), float(1)], [str("\ud83d"), float(2)], [str("\ufffd"), float(3)], [str("a"), float(4)]])).toEqual(["\ude00", "a"]);
    expect(keys([[str("\u{1f600}"), float(1)], [str("\u{1f601}"), float(1)]])).toHaveLength(2);
  });
});

describe("limits of the runtime itself", () => {
  it.each([
    ["RangeError", "bignum too big to convert into 'long'", true],
    ["RangeError", "Maximum call stack size exceeded", true],
    ["OverflowError", "Python int too large to convert to C ssize_t", true],
    ["MemoryError", "", true],
    ["RangeError", "Invalid count value: -1", false],
    ["OverflowError", "cannot convert float infinity to integer", false],
  ])("%s: %s", (kind, message, own) => expect(isRuntimeLimit({ kind, message })).toBe(own));
});

describe("tables for a port whose maps keep no order", () => {
  const tables: CanonicalType = { t: "map", key: { t: "str" }, value: { t: "float" } };

  it("sorts a table, and leaves an object in the order of its declaration", () => {
    const order: CanonicalType = { t: "map", key: { t: "str" }, value: { t: "float" }, object: true, fields: [{ name: "total", type: { t: "float" } }, { name: "by", type: tables }] };
    expect(sortedTables(object([["total", float(1)], ["by", table("b", "a")]]), order)).toEqual(object([["total", float(1)], ["by", table("a", "b")]]));
    expect(sortedTables(list([table("z", "y")]), { t: "list", of: tables })).toEqual(list([table("y", "z")]));
    expect(sortedTables(table("z", "y"), { t: "union", of: [{ t: "null" }, tables] })).toEqual(table("y", "z"));
  });
});
