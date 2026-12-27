// One rule for a mistake that several writers make.

import { describe, expect, it } from "vitest";
import type { Answer } from "../../src/rewrite/answer.js";
import { kindOf } from "../../src/rewrite/patterns.js";
import { lines } from "./project.js";
import { type Place, opened } from "./run.js";

type Json = Record<string, any>;

describe("the way in which an answer is wrong", () => {
  it.each([
    ["returns 2.68", "returns 2.67", "rounding"],
    ["returns -2", "returns -3", "rounding"],
    ['returns "Total: 2.50 EUR"', 'returns "Total: 2.51 EUR"', "rounding"],
    ["returns 0.30000000000000004", "returns 0.3", "last digits"],
    ["returns -0", "returns 0", "sign of zero"],
    ['returns "1e+21"', 'returns "1000000000000000000000"', "number format"],
    ['throws RangeError: "bad"', "returns 1", "missing error"],
    ['throws RangeError: "bad"', 'throws RangeError: "Bad"', "error text"],
    ['throws TypeError: "bad"', 'throws Error: "bad"', "error name"],
    ["returns null", "returns []", "empty value"],
    ['returns ["b", "a"]', 'returns ["a", "b"]', "order"],
    ['returns {"a": 1, "b": 2}', 'returns {"b": 2, "a": 1}', "order"],
    ['returns "Ab"', 'returns "ab"', "letter case"],
    ['returns "a b"', 'returns "a  b"', "white space"],
    // These say nothing about other packages.
    ["returns 17", "returns 4", undefined],
    ['returns "yes"', 'returns "no"', undefined],
    ["returns true", "returns false", undefined],
    ["returns 1", 'throws Error: "bad"', undefined],
  ])("knows %s and %s", (original, port, kind) => {
    expect(kindOf(original, port)).toBe(kind);
  });
});

describe("the same mistake in several packages", () => {
  const rounds = (name: string): string => lines(200, `export const ${name} = (n: number): number => Math.round(n);`);
  const text = async (at: Place): Promise<string> => (await at.rewa("next")).text;
  const wrong = (at: Place, ...ids: string[]): void => void at.state((s) => ids.forEach((id) => Object.assign(s[id]!, { status: "passed", kinds: ["rounding"] })));

  it("starts the next step with one rule, and names the finished packages with the same call", async () => {
    const at = await opened({ "a/cart.ts": rounds("cart"), "b/tax.ts": rounds("tax"), "c/fees.ts": rounds("fees"), "d/names.ts": lines(200, "export const names = (n: string): string => n;"), "e/late.ts": rounds("late") }, "go");
    at.state((s) => ["fees", "names"].forEach((id) => Object.assign(s[id]!, { status: "passed" })));
    wrong(at, "cart");
    expect(await text(at)).not.toContain("The same mistake");
    wrong(at, "cart", "tax");
    const said = await text(at);
    expect(said).toMatch(/^The same mistake in 2 packages \(cart, tax\): a number is rounded another way\.\n {2}`Math\.round\(-2\.5\)` gives -2\. In the port, `math\.Round\(-2\.5\)` gives -3\. Use /);
    // It can be copied into any shell.
    const rule = /Write one rule, and every brief shows it: rewa rewrite note "([^"`$]+)"\n/.exec(said)![1]!;
    expect(said).toContain("  fees is done and has the same call. Look at it again.\n\n4 of 5 packages done.");
    expect(((await at.rewa("next")).json as Json).sameMistakes).toMatchObject([{ kind: "rounding", packages: ["cart", "tax"], finished: ["fees"] }]);
    await at.rewa("note", { text: rule });
    expect(await text(at)).not.toContain("The same mistake");
    expect((await at.rewa("brief", { package: "late" })).text).toContain("Math.round(-2.5) gives -2. In the port, math.Round(-2.5) gives -3.");
  });

  it("waits for a third package when no known call explains it", async () => {
    const plain = (name: string): string => lines(200, `export const ${name} = (n: number): number => n;`);
    const at = await opened({ "a/cart.ts": plain("cart"), "b/tax.ts": plain("tax"), "c/fees.ts": plain("fees") }, "go");
    wrong(at, "cart", "tax");
    expect(await text(at)).not.toContain("The same mistake");
    wrong(at, "fees");
    expect(await text(at)).toContain('The same mistake in 3 packages (cart, tax, fees): a number is rounded another way.\n  Write one rule, and every brief shows it: rewa rewrite note "rounding: <what every port does>"');
    await at.rewa("note", { text: "Rounding: half away from zero, with money.Round" });
    expect(await text(at)).not.toContain("The same mistake");
  });
});
