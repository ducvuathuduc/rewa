// A second check of the whole port takes over what cannot have changed, and nothing else.

import { describe, expect, it } from "vitest";
import type { Answer } from "../../src/rewrite/answer.js";
import { HOME, openRewrite, recordOriginal } from "../../src/rewrite/state.js";
import { type Place, place, written } from "./run.js";

type Json = Record<string, any>;
const json = (a: Answer): Json => a.json as Json;
const all = (at: Place, more: { fresh?: boolean } = {}): Promise<Answer> => at.rewa("check", { all: true, approve: true, ...more });

describe("the second check of the whole port", () => {
  let at: Place;
  const ROUND = "typescript/src/money/round.ts";

  it("takes over the results of packages that have not changed, and says so", async () => {
    at = place("tiny");
    await at.rewa("start", { to: "typescript" });
    for (const id of ["round", "sum", "cli"]) written(at, "tiny-typescript", id);
    const first = json(await all(at));
    expect(first).toMatchObject({ unchanged: [], functions: 3 });
    const a = await all(at);
    expect(json(a)).toMatchObject({ unchanged: ["round", "sum"], functions: 3, calls: first.calls, decision: first.decision });
    expect(a.text).toContain("Taken over from an earlier check, because nothing they depend on has changed: round, sum. Compare them again: rewa rewrite check --all --fresh --approve");
    // What nothing compared is still named, and the packages are done as before.
    expect(a.text).toContain("not compared: each: show is a function");
    expect(at.state().sum).toMatchObject({ status: "passed", functions: 2, unchecked: [{ name: "each" }] });
    expect(at.read(`${HOME}/report.md`)).toContain("Taken over from an earlier check");
  });

  it("compares everything with --fresh, and after a change of the version, the original or the settings of the port", async () => {
    expect(json(await all(at, { fresh: true })).unchanged).toEqual([]);
    const kept = at.read(`${HOME}/results.json`);
    at.write("money/round.js", `${at.read("money/round.js")}// a remark\n`);
    // The change of the original is on purpose here: record it as the new baseline.
    recordOriginal(openRewrite(at.root));
    expect(json(await all(at)).unchanged).toEqual([]);
    at.write("typescript/package.json", at.read("typescript/package.json").replace("{", '{\n  "description": "new",'));
    expect(json(await all(at)).unchanged).toEqual([]);
    // Another version of REWA chooses other calls.
    expect(at.read(`${HOME}/results.json`)).not.toBe(kept);
    at.write(`${HOME}/results.json`, at.read(`${HOME}/results.json`).replace(/"key": "\w/g, '"key": "x'));
    expect(json(await all(at)).unchanged).toEqual([]);
    expect(json(await all(at)).unchanged).toEqual(["round", "sum"]);
  });

  it("finds a mistake in a helper of others, there and in what uses it", async () => {
    at.write(ROUND, "export function round(x: number): number {\n  return Math.round(x);\n}\n");
    const a = await all(at);
    expect(a.exitCode).toBe(1);
    expect(json(a).unchanged).toEqual([]);
    expect(a.text).toMatch(/Differs:\n {2}round: round differs\n[^\n]+\n {2}sum: /);
    // Nothing that differs is taken over: it is shown again with its calls.
    const b = await all(at);
    expect(b.text).toMatch(/Differs:\n {2}round: round differs\n {4}round\(/);
    written(at, "tiny-typescript", "round");
    expect((await all(at)).text).not.toContain("Differs:");
  });

  it("keeps what it knows when the port does not build for once", async () => {
    at.write("typescript/src/cli.ts", "this is no code\n");
    expect((await all(at)).text).toContain("The whole port does not build");
    written(at, "tiny-typescript", "cli");
    expect(json(await all(at)).unchanged).toEqual(["round", "sum"]);
  });

  it("compares only what uses the changed package", async () => {
    at.write("typescript/src/cart/sum.ts", `${at.read("typescript/src/cart/sum.ts")}// a remark\n`);
    expect(json(await all(at)).unchanged).toEqual(["round"]);
  });
});

describe("a link that only the port has", () => {
  const fn = (name: string, body: string): string => `/** @param {number} n @returns {number} */\nexports.${name} = (n) => ${body};\n`;

  it("makes a change count, also in a helper that nobody planned", async () => {
    const at = place({ "package.json": '{"name":"two","main":"up.js"}', "up.js": fn("up", "n + 1"), "down.js": fn("down", "n - 1") });
    await at.rewa("start", { to: "typescript" });
    const up = (step: number): string => `export const up = (n: number): number => n + 1;\nexport const less = (n: number): number => n - ${step};\n`;
    at.write("typescript/src/up.ts", up(1));
    at.write("typescript/src/down.ts", 'import { less } from "./up.js";\nimport { same } from "./shared.js";\nexport const down = (n: number): number => same(less(n));\n');
    at.write("typescript/src/shared.ts", "export const same = (n: number): number => n;\n");
    await all(at);
    expect(json(await all(at)).unchanged).toEqual(["down", "up"].filter((id) => id in at.state()));
    // `less` is no function of the original, so only \`down\` shows that it is wrong.
    at.write("typescript/src/up.ts", up(2));
    const a = await all(at);
    expect(a.exitCode).toBe(1);
    expect(a.text).toContain("  down: down differs");
    at.write("typescript/src/up.ts", up(1));
    await all(at);
    at.write("typescript/src/shared.ts", "export const same = (n: number): number => n * 2;\n");
    expect((await all(at)).text).toContain("  down: down differs");
  });
});
