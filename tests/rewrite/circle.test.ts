// Files that all use each other and are too long for one writer: one package declares everything, then the bodies are
// written side by side. A body that is there calls bodies that are not, and that is no fault of its writer.

import { describe, expect, it } from "vitest";
import type { Answer } from "../../src/rewrite/answer.js";
import { type Place, place } from "./run.js";

const NEXT = { a: "b", b: "c", c: "a" } as const;
type Name = keyof typeof NEXT;
const NAMES = Object.keys(NEXT) as Name[];
const FAILS = 'throw new Error("not implemented");';
const long = Array.from({ length: 700 }, (_, i) => `export const v${i} = ${i};`).join("\n");

/** `a0` asks `b0`, which asks `c0`, which asks `a0` again; `a1` needs nobody. */
const original = (me: Name): string => `import { ${NEXT[me]}0 } from "./${NEXT[me]}.js";
/** @param {number} n @returns {number} */
export const ${me}0 = (n) => (n > 0 && n < 40 ? ${NEXT[me]}0(n - 1) + ${NAMES.indexOf(me)} : 0);
/** @param {number} n @returns {number} */
export const ${me}1 = (n) => n * ${NAMES.indexOf(me) + 7};
${long}
`;
const port = (me: Name, first: string, second: string): string => `import { ${NEXT[me]}0 } from "./${NEXT[me]}.js";
export function ${me}0(n: number): number {
  ${first}
}
export function ${me}1(n: number): number {
  ${second}
}
${long}
`;
const FIRST = (me: Name): string => `return n > 0 && n < 40 ? ${NEXT[me]}0(n - 1) + ${NAMES.indexOf(me)} : 0;`;
const SECOND = (me: Name): string => `return n * ${NAMES.indexOf(me) + 7};`;

describe("a circle of files that is too large for one writer", () => {
  let at: Place;
  const write = (me: Name, first: string, second: string): void => at.write(`typescript/src/${me}.ts`, port(me, first, second));
  const check = (id: string): Promise<Answer> => at.rewa("check", { package: id, approve: true });

  it("lets the bodies begin as soon as the declarations compile", async () => {
    at = place({ "package.json": '{"name":"ring","type":"module","main":"m/a.js"}', ...Object.fromEntries(NAMES.map((n) => [`m/${n}.js`, original(n)])) });
    const start = await at.rewa("start", { to: "typescript" });
    expect(start.exitCode, start.text).toBe(0);
    expect((await at.rewa("next")).text).toMatch(/1 can be written now:\n {2}rewa rewrite brief m-outline .*only declarations/);
    for (const n of NAMES) write(n, FAILS, FAILS);
    const a = await check("m-outline");
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toMatch(/✓ m-outline compiles, [\d.]+ s\. The packages that write its bodies can start\./);
    expect(a.text).toContain("3 packages can start now: a, b, c");
  });

  it("names the bodies that are still empty instead of calling them different", async () => {
    write("a", FAILS, SECOND("a"));
    const a = await check("a");
    expect(a.exitCode).toBe(1);
    expect(a.text).toContain('1 place is not finished: typescript/src/a.ts:3 (throw new Error("not implemented"))');
    expect(a.text).toContain("1 function matches already: a1");
    expect(a.text).not.toContain("differ");
    expect(at.state().a).toMatchObject({ status: "differs", tries: 0, differs: [] });
  });

  it("passes a body that only waits for others, and says when to check it again", async () => {
    write("a", FIRST("a"), SECOND("a"));
    const a = await check("a");
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("a passed: a1 matches the original");
    expect(a.text).toContain("not compared: a0: it calls a function that has no body yet. Check a again when b, c are done");
  });

  it("compares all of it once every body is there", async () => {
    for (const n of ["b", "c"] as const) {
      write(n, FIRST(n), SECOND(n));
      expect((await check(n)).exitCode).toBe(0);
    }
    const a = await at.rewa("check", { all: true, approve: true });
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("3 of 3 packages done, 6 functions compared");
    expect(at.state().a!.unchecked).toEqual([]);
  });
});
