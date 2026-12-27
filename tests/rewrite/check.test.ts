// `check <package>` on a project that needs only Node: CommonJS to TypeScript. The steps follow each other as they
// do for a writer, each on what the one before left behind.

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Answer } from "../../src/rewrite/answer.js";
import { plainPaths } from "../../src/rewrite/check.js";
import { HOME } from "../../src/rewrite/state.js";
import { type Place, place, written } from "./run.js";

type Json = Record<string, any>;
const json = (a: Answer): Json => a.json as Json;

const ROUND = "typescript/src/money/round.ts";
const SUM = "typescript/src/cart/sum.ts";
const round = (body: string): string => `export function round(x: number): number {\n  ${body}\n}\n`;

/** `cli` uses `sum`, and `sum` uses `round`. `each` takes a function, so REWA cannot call it. */
async function started(): Promise<Place> {
  const at = place("tiny");
  const { exitCode, text } = await at.rewa("start", { to: "typescript" });
  expect(exitCode, text).toBe(0);
  return at;
}
const check = (at: Place, id: string): Promise<Answer> => at.rewa("check", { package: id, approve: true });

describe("the output of a compiler", () => {
  const copy = String.raw`D:\work space\My Projects\shop\.rewa\rewrite\stage\3\port`;

  it.each([
    [String.raw`D:\work space\My Projects\shop\.rewa\rewrite\stage\3\port\src\a.ts(2,3): error TS1`, "ts/src/a.ts(2,3): error TS1"],
    [String.raw`at file:///D:/work space/My Projects/shop/.rewa/rewrite/stage/3/port/src/a.js:7`, "at ts/src/a.js:7"],
    [String.raw`\\?\D:\work space\My Projects\shop\.rewa\rewrite\stage\3\port\src\a.rs`, "ts/src/a.rs"],
    // From the folder that `go` runs in, and with the short name of a folder.
    [String.raw`..\..\..\me\My Projects\shop\.rewa\rewrite\stage\3\port\ab\ab.go:4:2: package x/a is not in std (C:\go\src\x\a)`, String.raw`ts/ab/ab.go:4:2: package x/a is not in std (C:\go\src\x\a)`],
    [String.raw`..\stage\3\x and .rewa\rewrite\stage\3\port\ab.go:1`, String.raw`..\stage\3\x and ts/ab.go:1`],
    [String.raw`(D:\WORKSP~1\MYPROJ~1\shop\.rewa\rewrite\stage\3\port\a.cs)`, "(ts/a.cs)"],
    [String.raw`in D:\work space\My Projects\shop\.rewa\rewrite\stage\3\port.`, "in ts."],
    // The copy of another check, and a folder that only begins like this one.
    [String.raw`D:\work space\My Projects\shop\.rewa\rewrite\stage\33\port\a.ts`, String.raw`D:\work space\My Projects\shop\.rewa\rewrite\stage\33\port\a.ts`],
    [String.raw`.rewa\rewrite\stage\3\portable\a.ts`, String.raw`.rewa\rewrite\stage\3\portable\a.ts`],
  ])("names files of the port in %s", (said, plain) => {
    expect(plainPaths(said, copy, "ts")).toBe(plain);
  });
});

describe("the check of a package that cannot be compared", () => {
  it("is not done while the original does not run, and says what it lacks", async () => {
    const at = place({ "a.js": 'const { double } = require("double-it");\n/** @param {number} n @returns {number} */\nexports.twice = (n) => double(n);\n' });
    await at.rewa("start", { to: "typescript" });
    at.write("typescript/src/a.ts", "export const twice = (n: number): number => n * 2;\n");
    const a = await check(at, "a");
    expect(a).toMatchObject({ exitCode: 3, text: expect.stringContaining("nothing of a was compared: the original does not run without double-it, which is not installed. Install its libraries with `npm install`, then run rewa rewrite check a --approve again") });
    expect(at.state().a).toMatchObject({ status: "taken", tries: 0 });
  });
});

describe("the check of a package", () => {
  let at: Place;

  it("says what is missing before anything is built", async () => {
    at = await started();
    expect(await at.rewa("check")).toMatchObject({ exitCode: 2, text: expect.stringContaining("name a package, for example rewa rewrite check round --approve, or check the whole port: rewa rewrite check --all --approve") });
    expect(await check(at, "round")).toMatchObject({ exitCode: 3, text: expect.stringContaining(`round is not written yet: ${ROUND} is missing. What to write: rewa rewrite brief round --approve`) });
    written(at, "tiny-typescript", "round");
    expect(await at.rewa("check", { package: "round" })).toMatchObject({ exitCode: 3, text: expect.stringContaining("this check runs 1 function of the original and of the port on this computer. Allow it: rewa rewrite check round --approve") });
    written(at, "tiny-typescript", "sum");
    expect(await check(at, "sum")).toMatchObject({ exitCode: 3, text: expect.stringContaining("sum uses round, which has no version that compiles yet. Check that first: rewa rewrite check round --approve") });
    // Nothing was tried, so nothing is counted.
    expect(Object.values(at.state()).map((s) => [s.status, s.tries])).toEqual([["open", 0], ["open", 0], ["open", 0]]);
  });

  it("names the lines that do not compile as they are in the port, and counts the failed checks", async () => {
    at.write(ROUND, round("return x.toFixed();"));
    const first = await check(at, "round");
    expect(first.exitCode).toBe(1);
    expect(first.text).toContain(`${ROUND}(2,3): error TS2322`);
    expect(first.text).not.toContain("stage");
    expect(first.text).toMatch(/Next: .*fix these errors in typescript, then run rewa rewrite check round --approve again/);
    expect(at.read(`${HOME}/checks/round/build.txt`)).toContain("TS2322");
    expect(at.state().round).toMatchObject({ status: "differs", tries: 1, reason: "does not build" });
    // Whoever checks a package works on it, also without having taken it.
    expect((await at.rewa("brief", { package: "round" })).exitCode).toBe(3);
    at.state((s) => void (s.round!.tries = 2));
    expect((await check(at, "round")).text).toContain("Next: write the part with these errors again from the original instead of repairing it, then run");
    at.state((s) => void (s.round!.tries = 5));
    expect((await check(at, "round")).text).toContain('Next: 6 checks failed. Block the package and stop, so that others go on: rewa rewrite block round --why "');
  });

  it("prints and keeps no key of this computer, also when the compiler shows it", async () => {
    vi.stubEnv("SIE_API_KEY", "not_a_real_key_123");
    at.write(ROUND, round("return x.not_a_real_key_123;"));
    const a = await check(at, "round");
    vi.unstubAllEnvs();
    expect(a.text).toContain("Property '[redacted]' does not exist on type 'number'");
    expect(JSON.stringify(a.json) + at.read(`${HOME}/checks/round/build.txt`)).not.toContain("not_a_real_key");
  });

  it("does not count a body that nobody has written yet as a failed check", async () => {
    at.state((s) => void (s.round!.tries = 0));
    at.write(ROUND, round('throw new Error("not implemented");'));
    const a = await check(at, "round");
    expect(a.exitCode).toBe(1);
    expect(a.text).toContain(`1 place is not finished: ${ROUND}:2 (throw new Error("not implemented"))`);
    expect(a.text).toContain("Next: finish it, then run rewa rewrite check round --approve again");
    expect(at.state().round).toMatchObject({ status: "differs", tries: 0, reason: "1 unfinished place" });
    expect(json(a).unwritten).toMatchObject([{ file: "src/money/round.ts", line: 2 }]);
  });

  it("shows a call that differs, and keeps all of them in a report", async () => {
    at.write(ROUND, round("return Math.round(x);"));
    const a = await check(at, "round");
    expect(a.exitCode).toBe(1);
    expect(a.text).toMatch(/round\(-\d*\.5\) {3}original returns -\d+, port returns -?\d+/);
    expect(a.text).toContain("Next: fix round, then run rewa rewrite check round --approve again");
    expect(a.text).toContain(`Every differing call: ${HOME}/checks/round/report.md`);
    expect(at.read(`${HOME}/checks/round/report.md`)).toContain("round(-");
    expect(existsSync(join(at.root, HOME, "checks/round/build.txt"))).toBe(false);
    expect(at.state().round).toMatchObject({ status: "differs", tries: 1, functions: 1, differs: ["round"], reason: "1 of 1 function differs", kinds: ["rounding"] });
    expect(json(a)).toMatchObject({ schema: "rewa.rewrite-check/1", package: "round", decision: "failed", tries: 1 });
    // It compiles, so whoever needs it can go on.
    expect(json(await at.rewa("next")).packages.map((p: Json) => p.package)).toEqual(["sum"]);
  });

  it("shows the error inside a file that nobody planned when the package uses it, and only names it otherwise", async () => {
    at.write("typescript/src/digits.ts", 'export const half: number = "0.5";\n');
    at.write(ROUND, `import { half } from "../digits.js";\n${round("return Math.round(x + half - 0.5);")}`);
    const used = await check(at, "round");
    expect(used.exitCode).toBe(1);
    expect(used.text).toContain("typescript/src/digits.ts(1,14): error TS2322");
    expect(used.text).not.toMatch(/Built without|cannot find module/i);
    at.write(ROUND, round("return Math.round(x);"));
    const other = await check(at, "round");
    expect(other.text).toContain("Next: ");
    expect(other.text).toContain("Built without src/digits.ts: it does not compile now, and round does not use it.\n  typescript/src/digits.ts(1,14): error TS2322");
    rmSync(join(at.root, "typescript/src/digits.ts"));
  });

  it("passes a right port, and says what can start now", async () => {
    written(at, "tiny-typescript", "round");
    const a = await check(at, "round");
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toMatch(/✓ round passed: round matches the original in \d+ calls, [\d.]+ s\./);
    expect(a.text).toContain("1 of 3 packages done. 1 package can start now: sum");
    expect(a.text).toContain('What the writers of sum cannot see in its declarations: rewa rewrite note --for round "<one sentence>"');
    expect(a.text.trimEnd().split("\n").at(-1)).toBe("Next: round is done, so its writer stops here. Whoever leads the rewrite goes on with rewa rewrite next");
    expect(at.state().round).toMatchObject({ status: "passed", tries: 0, functions: 1, differs: [] });
    expect(at.state().round!.by).toBeUndefined();
    expect(at.state().round!.cases).toBeGreaterThan(100);
    expect(at.read(`${HOME}/good/round/src/money/round.ts`)).toBe(at.read(ROUND));
    expect(json(a)).toMatchObject({ decision: "passed", done: 1, total: 3, free: ["sum"] });
  });

  it("does not count a package whose files changed after its check", async () => {
    at.write(ROUND, `// faster\n${round("return Math.round(x);")}`);
    expect((await at.rewa("status")).text).toContain("Changed since its check: round. Check it again: rewa rewrite check round --approve");
    // The others are still built with the version that passed.
    const a = await check(at, "sum");
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("1 of 3 packages done.");
    // The same text again is the version that passed.
    written(at, "tiny-typescript", "round");
    expect(json(await at.rewa("status")).done).toBe(2);
  });

  it("names what no call compared, every time", async () => {
    at.write(SUM, `${at.read(SUM)}// checked again\n`);
    const a = await check(at, "sum");
    expect(a.exitCode).toBe(0);
    expect(a.text).toMatch(/✓ sum passed: 2 of 2 functions match the original/);
    expect(a.text).toContain("not compared: each: show is a function");
    expect(at.state().sum!.unchecked).toEqual([{ name: "each", reason: "show is a function" }]);
    expect((await at.rewa("status")).text).toContain("Not compared: each. The check of the finished program has to cover them.");
  });

  it("names who was compared with an earlier version of a package", async () => {
    at.write(ROUND, round("return x < 0 ? -Math.round(-x) : Math.round(x);"));
    expect((await check(at, "round")).text).toContain("sum was checked with an earlier version of round. Check again: rewa rewrite check sum --approve");
  });

  it("says plainly that a file without functions was only compiled", async () => {
    written(at, "tiny-typescript", "cli");
    const a = await check(at, "cli");
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toMatch(/✓ cli compiles, [\d.]+ s\. It has no function that REWA calls, so nothing was compared\./);
    expect(at.state().cli).toMatchObject({ status: "built", functions: 0 });
    expect(a.text.trimEnd().split("\n").at(-1)).toContain("rewa rewrite check --all --approve");
  });
});
