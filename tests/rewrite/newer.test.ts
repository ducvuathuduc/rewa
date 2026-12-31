// A plan that an older version of REWA made lacks functions that this one finds: the check says so, and `start` adds them.

import { describe, expect, it } from "vitest";
import { HOME } from "../../src/rewrite/state.js";
import { type Place, opened } from "./run.js";

const fn = (name: string, body: string): string => `/** @param {number} n @returns {number} */\nexports.${name} = (n) => ${body};\n`;
const plan = (at: Place): any => JSON.parse(at.read(`${HOME}/plan.json`));

describe("a plan of an older version of REWA", () => {
  let at: Place;
  const START = "rewa rewrite start --to typescript --approve";

  it("is named by both checks, with the functions it lacks and the command that adds them", async () => {
    at = await opened({ "package.json": '{"name":"two","main":"up.js"}', "up.js": fn("up", "n + 1") + fn("down", "n - 1") }, "typescript");
    const now = plan(at);
    expect(now.packages[0].units).toEqual([{ file: "up.js", symbol: "down" }, { file: "up.js", symbol: "up" }]);
    // What an older one wrote: it did not see these functions, and did not say who wrote the plan.
    const { rewa: _, ...old } = now;
    at.write(`${HOME}/plan.json`, JSON.stringify({ ...old, packages: [{ ...now.packages[0], units: [] }] }));
    at.write("typescript/src/up.ts", "export const up = (n: number): number => n + 1;\nexport const down = (n: number): number => n - 2;\n");
    const said = `This version of REWA finds 2 functions that the plan lacks: down, up. Add them: ${START}. What is written stays.`;
    const a = await at.rewa("check", { package: "up", approve: true });
    expect([a.exitCode, a.text]).toEqual([0, expect.stringContaining(said)]);
    const all = await at.rewa("check", { all: true, approve: true });
    expect(all.text).toContain(said);
    expect(all.json).toMatchObject({ lacking: ["down", "up"] });
  });

  it("gets them from the start of the open rewrite, and keeps what is written and noted", async () => {
    const written = at.read("typescript/src/up.ts");
    await at.rewa("note", { text: "Numbers stay numbers" });
    const a = await at.rewa("start", { to: "typescript", approve: true });
    expect([a.exitCode, a.text]).toEqual([0, expect.stringContaining("Added 2 functions that the plan lacked: down, up.")]);
    expect(a.text).toContain("Next: rewa rewrite check up --approve");
    expect(at.read("typescript/src/up.ts")).toBe(written);
    expect(at.read(`${HOME}/notes.md`)).toContain("Numbers stay numbers");
    // Now they are compared, and the mistake is found.
    const b = await at.rewa("check", { package: "up", approve: true });
    expect([b.exitCode, b.text]).toEqual([1, expect.stringMatching(/down/)]);
    expect(b.text).not.toContain("that the plan lacks");
    at.write("typescript/src/up.ts", written.replace("n - 2", "n - 1"));
    expect((await at.rewa("check", { package: "up", approve: true })).text).toContain("2 of 2 functions match");
    // There is nothing more to add, and that is no mistake.
    const c = await at.rewa("start", { to: "typescript" });
    expect([c.exitCode, c.text]).toEqual([0, expect.stringMatching(/^The plan lacks no function that REWA finds now\. The rewrite in TypeScript is open, 1 of 1 package done\. To plan it anew, add --again: the files written so far stay\.\n\nNext: rewa rewrite status\n$/)]);
    expect(c.json).toMatchObject({ addedFunctions: [], next: "rewa rewrite status" });
  });

  it("does not offer again what a person took out", async () => {
    const other = await opened({ "package.json": '{"name":"two","main":"up.js"}', "up.js": fn("up", "n + 1") + fn("down", "n - 1") }, "typescript");
    expect((await other.rewa("note", { skip: "down", why: "nobody calls it" })).exitCode).toBe(0);
    const { rewa: _, ...old } = plan(other);
    other.write(`${HOME}/plan.json`, JSON.stringify(old));
    other.write("typescript/src/up.ts", "export const up = (n: number): number => n + 1;\n");
    const a = await other.rewa("check", { package: "up", approve: true });
    expect([a.exitCode, a.text]).toEqual([0, expect.not.stringContaining("that the plan lacks")]);
    expect((await other.rewa("start", { to: "typescript" })).text).toContain("The plan lacks no function");
  });
});
