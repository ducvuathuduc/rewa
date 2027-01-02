// A library whose functions REWA cannot call: a port that only compiles was compared with nothing, and says so everywhere.

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { Answer } from "../../src/rewrite/answer.js";
import { openRewrite, recordOriginal } from "../../src/rewrite/state.js";
import { type Place, place } from "./run.js";

const TSC = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const all = (at: Place): Promise<Answer> => at.rewa("check", { all: true, approve: true });
const last = (a: Answer): string => a.text.slice(a.text.lastIndexOf("\nNext: ") + 1);

describe("a port of which nothing was compared", () => {
  const LIBRARY = "/** @param {number[]} list @param {(n: number) => void} show */\nexports.each = (list, show) => {\n  for (const n of list) show(n * 2);\n};\n";
  const port = (times: number): string => `export const each = (list: number[], show: (n: number) => void): void => {\n  for (const n of list) show(n * ${times});\n};\n`;
  let at: Place;

  it("says after the check of its only package that nothing was compared, and what shows the rest", async () => {
    at = place({ "package.json": '{"name":"walk","main":"walk.js"}', "walk.js": LIBRARY });
    await at.rewa("start", { to: "typescript" });
    // It is wrong, and it compiles.
    at.write("typescript/src/walk.ts", port(3));
    const a = await at.rewa("check", { package: "walk", approve: true });
    expect(a.text).toMatch(/✓ walk compiles, [\d.]+ s\. Nothing of it was compared:\n! not compared: each: show is a function\n/);
    expect((await at.rewa("status")).text).toContain("Nothing was compared yet: REWA only compiled this package, so nobody knows whether it answers like the original.");
  });

  it("does not end as done, and says how to compare a library", async () => {
    const a = await all(at);
    expect(a.exitCode).toBe(3);
    expect(a.text).toContain("INCOMPLETE   walk in TypeScript compiles, but nothing of it was compared");
    expect(a.text).toContain("not compared: each: show is a function");
    expect(last(a)).toContain("Next: write a small program that calls the library and prints what it gets, once in JavaScript and once in TypeScript. REWA compares both programs.");
    expect(last(a)).toContain('Write rewa.app.json, for example: {"schema":"rewa.app/1"');
    expect(last(a)).toContain("Record the original with it: rewa app record --config rewa.app.json");
    expect(last(a)).toContain("run rewa rewrite check --all --approve again");
    // A new session gets the same step.
    const { text } = await at.rewa("status");
    expect(text).toContain("The whole port was checked less than a minute ago: incomplete.");
    expect(text).toContain("Next: write a small program that calls the library");
  });

  it("is compared through that program, which finds the mistake", async () => {
    at.write("try.js", 'const { each } = require("./walk");\neach(process.argv.slice(2).map(Number), (n) => console.log(n));\n');
    // The comparison program is part of the original now: record it as the baseline.
    recordOriginal(openRewrite(at.root));
    at.write("typescript/src/try.ts", 'import { each } from "./walk.js";\ndeclare const process: { argv: string[] };\neach(process.argv.slice(2).map(Number), (n) => console.log(n));\n');
    at.write("rewa.app.json", JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "try.js"] }, candidate: { build: ["node", TSC, "-p", "typescript"], run: ["node", "typescript/dist/try.js"] }, fresh: [], cases: "cases.jsonl" }));
    at.write("cases.jsonl", '{"name":"two","args":["1","2"],"stdin":""}\n');
    const wrong = await all(at);
    expect([wrong.exitCode, wrong.text]).toEqual([1, expect.stringContaining("FAILED")]);
    at.write("typescript/src/walk.ts", port(2));
    const right = await all(at);
    expect(right.exitCode, right.text).toBe(0);
    expect(right.text).toContain("rewa.app.json: passed");
    expect(right.text).toContain("not compared: each: show is a function");
  });
});

describe("a command that other programs also call as a library", () => {
  const CLI = 'const { each } = require("./walk");\neach(process.argv.slice(2).map(Number), (n) => console.log(n));\n';

  it("is not ready while only the command was compared, unless a person takes the library out", async () => {
    const at = place({ "package.json": '{"name":"walk","main":"walk.js","bin":{"walk":"cli.js"}}', "walk.js": "/** @param {number[]} list @param {(n: number) => void} show */\nexports.each = (list, show) => {\n  for (const n of list) show(n * 2);\n};\n", "cli.js": CLI });
    await at.rewa("start", { to: "typescript" });
    at.write("typescript/src/walk.ts", "export const each = (list: number[], show: (n: number) => void): void => {\n  for (const n of list) show(n * 2);\n};\n");
    at.write("typescript/src/cli.ts", 'import { each } from "./walk.js";\ndeclare const process: { argv: string[] };\neach(process.argv.slice(2).map(Number), (n) => console.log(n));\n');
    at.write("rewa.app.json", JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.js"] }, candidate: { build: ["node", TSC, "-p", "typescript"], run: ["node", "typescript/dist/cli.js"] }, fresh: [], cases: "cases.jsonl" }));
    at.write("cases.jsonl", '{"name":"two","args":["1","2"],"stdin":""}\n');
    const a = await all(at);
    expect([a.exitCode, a.text]).toEqual([3, expect.stringContaining("INCOMPLETE   nothing differs, but no function of the library was compared")]);
    expect(a.text).toMatch(/Other programs can call this project as a library \(package\.json names an entry\), and none of its functions was compared\./);
    expect(last(a)).toContain('rewa rewrite note --skip "the library" --why "<reason>"');
    expect((await at.rewa("note", { skip: "the library", why: "only the command is used" })).exitCode).toBe(0);
    const after = await all(at);
    expect(after.exitCode, after.text).toBe(0);
    expect(after.text).toContain("Taken out: the library: only the command is used");
  });
});
