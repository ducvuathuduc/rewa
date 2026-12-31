// `check --all`: the whole port and the finished program, on a project that needs only Node.

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import type { Answer } from "../../src/rewrite/answer.js";
import { HOME } from "../../src/rewrite/state.js";
import { type Place, place, written } from "./run.js";

type Json = Record<string, any>;
const json = (a: Answer): Json => a.json as Json;
const last = (a: Answer): string => a.text.slice(a.text.lastIndexOf("\nNext: ") + 1);
const all = (at: Place, more?: Parameters<Place["rewa"]>[2]): Promise<Answer> => at.rewa("check", { all: true, approve: true }, more);

const TSC = createRequire(import.meta.url).resolve("typescript/bin/tsc");
/** How both programs are started; a project of its own would have the compiler in `typescript/node_modules`. */
const APP = JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.js"] }, candidate: { build: ["node", TSC, "-p", "typescript"], run: ["node", "typescript/dist/cli.js"] }, fresh: [], cases: "cases.jsonl" });
const CASES = ['{"name":"none","args":[],"stdin":""}', '{"name":"half","args":["-1","-1.5"],"stdin":""}', ""].join("\n");

describe("the check of the whole port", () => {
  let at: Place;

  it("asks before it runs anything, and says what is not done", async () => {
    at = place("tiny");
    await at.rewa("start", { to: "typescript" });
    expect(await at.rewa("check", { all: true })).toMatchObject({ exitCode: 3, text: expect.stringContaining("this check runs the original and the port on this computer. Allow it: rewa rewrite check --all --approve") });
    written(at, "tiny-typescript", "round");
    const a = await all(at);
    expect(a.exitCode).toBe(3);
    expect(a.text).toContain("INCOMPLETE   nothing differs, but not everything was compared");
    expect(a.text).toContain("1 of 3 packages done, 1 function compared in ");
    expect(a.text).toContain("Not done: sum, cli");
    expect(a.text).toContain("tiny (command): not checked, because sum, cli are not finished");
    expect(last(a)).toMatch(/^Next: rewa rewrite next\. When all packages are done, run rewa rewrite check --all --approve again\n/);
    // The package it compared needs no check of its own.
    expect(at.state().round).toMatchObject({ status: "passed", functions: 1 });
  });

  it("does not pass while nothing compares the finished program, and says how to do that", async () => {
    for (const id of ["sum", "cli"]) written(at, "tiny-typescript", id);
    const a = await all(at);
    expect(a.exitCode).toBe(3);
    expect(a.text).toContain("3 of 3 packages done, 3 functions compared in ");
    expect(a.text).toContain("Only compiled, nothing in them was called: cli");
    expect(a.text).toContain("tiny (command): not checked yet: rewa.app.json is missing");
    expect(a.text).toContain("not compared: each: show is a function");
    expect(last(a)).toContain('Next: write rewa.app.json, for example: {"schema":"rewa.app/1"');
    expect(last(a)).toContain('"run":["node","typescript/dist/cli.js"]');
    expect(json(a)).toMatchObject({ decision: "incomplete", parts: [{ kind: "app", file: "rewa.app.json", missing: true }] });
    // A new session reads the same next step from the report.
    expect((await at.rewa("status")).text).toContain("The whole port was checked less than a minute ago: incomplete.");
  });

  it("passes when every function that can be called and every program match", async () => {
    at.write("rewa.app.json", APP);
    at.write("cases.jsonl", CASES);
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("PASSED   tiny in TypeScript does what the original does in every compared case");
    expect(a.text).toMatch(/tiny \(command\): passed.*\n {4}2 recorded cases compared, and \d+ extra ones that REWA made from them\./);
    expect(a.text).toContain("Compared as part of the finished program, not function by function: cli");
    expect(a.text).not.toContain("Only compiled");
    // Also then it says what no call compared.
    expect(a.text).toContain("not compared: each: show is a function");
    expect(a.text).not.toContain("nothing in the port uses");
    expect(last(a)).toContain("Next: the port is ready. Tell the user what was compared, and what was not");
    expect(at.read(`${HOME}/report.md`)).toMatch(/^# PASSED: tiny in TypeScript[\s\S]*## Functions\n\n- round: matches in \d+ calls\n/);
    expect(JSON.parse(at.read(`${HOME}/report.json`))).toMatchObject({ schema: "rewa.rewrite-report/1", decision: "passed", functions: 3, blocked: [], open: [], onlyCompiled: [], byProgram: ["cli"], parts: [{ decision: "passed", file: "rewa.app.json", extra: { made: expect.any(Number), differing: 0 }, notes: [expect.stringContaining("2 recorded cases compared, and ")] }] });
    expect(at.read(`${HOME}/report.md`)).toContain("2 recorded cases compared, and ");
  });

  it("fails when only the finished program differs, and shows where", async () => {
    const right = at.read("typescript/src/cli.ts");
    at.write("typescript/src/cli.ts", right.replace("label(total", '" " + label(total'));
    const a = await all(at);
    expect(a.exitCode).toBe(1);
    expect(a.text).toContain("FAILED   tiny in TypeScript does not do what the original does yet");
    expect(a.text).toMatch(/tiny \(command\): failed.*\n {4}none: .+/);
    expect(last(a)).toContain("Next: repair what tiny (command) shows (");
    at.write("typescript/src/cli.ts", right);
  });

  it("names a compared function that the port does not use, although the original does", async () => {
    const right = at.read("typescript/src/cart/sum.ts");
    expect(right).toMatch(/\bround\(/);
    at.write("typescript/src/cart/sum.ts", right.replace(/^import .*round.*\r?\n/m, "const own = (x: number): number => (x < 0 ? -Math.round(-x) : Math.round(x));\n").replace(/(?<![\w.])round\b/g, "own"));
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("Compared, but nothing in the port uses it: round. When the program does this work in another place, no call compared that code.");
    expect(json(a).unused).toEqual(["round"]);
    at.write("typescript/src/cart/sum.ts", right);
  });

  it("names the package to repair first, and the ones that may only differ because of it", async () => {
    at.write("typescript/src/money/round.ts", "export function round(x: number): number {\n  return Math.round(x);\n}\n");
    const a = await all(at);
    expect(a.exitCode).toBe(1);
    expect(a.text).toMatch(/Differs:\n {2}round: round differs\n {4}round\(-\d*\.5\) {3}original returns -\d+, port returns -?\d+\n {2}sum: /);
    expect(last(a)).toContain("Next: repair round (sum uses it and may be right), run rewa rewrite check round --approve, then run rewa rewrite check --all --approve again");
    // The finished program shows it as well.
    expect(json(a)).toMatchObject({ decision: "failed", parts: [{ decision: "failed", differs: [expect.stringContaining("half: ")] }] });
    // Nobody works on it, so it is offered again.
    expect((await at.rewa("next")).text).toMatch(/rewa rewrite brief round.*to repair: 1 of 1 function differs/);
  });

  it("shows the compiler's lines when the port does not build", async () => {
    at.write("typescript/src/money/round.ts", "export const round = (x: number): string => x;\n");
    const a = await all(at);
    expect(a.exitCode).toBe(1);
    expect(a.text).toContain("The whole port does not build, so nothing was compared");
    expect(a.text).toContain("typescript/src/money/round.ts(1,45): error TS2322");
    written(at, "tiny-typescript", "round");
  });

  it("repeats what the last check of a blocked package found, and fails because of it", async () => {
    at.write("typescript/src/money/round.ts", "export function round(x: number): number {\n  return Math.round(x);\n}\n");
    expect((await at.rewa("check", { package: "round", approve: true })).exitCode).toBe(1);
    await at.rewa("block", { package: "round", why: "needs a bank" });
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(1);
    expect(a.text).not.toContain("nothing differs");
    expect(a.text).toContain("1 of 3 packages done, 3 functions compared");
    expect(a.text).toMatch(/Blocked: round: needs a bank\n {2}Its last check: 1 of 1 function differs\n {4}round\(-\d*\.5\) {3}original returns -\d+, port returns -?\d+/);
    expect(last(a)).toContain("Next: repair sum, run rewa rewrite check sum --approve");
    expect(json(a).packages.find((p: Json) => p.package === "round")).toMatchObject({ status: "blocked", differs: ["round"], reason: "needs a bank" });
    written(at, "tiny-typescript", "round");
    await at.rewa("brief", { package: "round" });
    expect((await at.rewa("check", { package: "round", approve: true })).exitCode).toBe(0);
  });

  it("does not pass with a blocked package, and compares the others nevertheless", async () => {
    await at.rewa("block", { package: "cli", why: "needs a terminal" });
    const a = await all(at);
    expect(a.exitCode).toBe(3);
    expect(a.text).toContain("2 of 3 packages done, 3 functions compared");
    expect(a.text).toContain("Blocked: cli: needs a terminal");
    expect(last(a)).toContain("Next: take the blocked package up again: rewa rewrite brief cli");
    // Its file may be in any state: the functions of the others are built with its last good version, the program is not.
    at.write("typescript/src/cli.ts", "this is no code\n");
    const b = await all(at);
    expect(b.exitCode).toBe(1);
    expect(b.text).toContain("2 of 3 packages done, 3 functions compared");
    expect(b.text).toMatch(/tiny \(command\): failed.*\n.*typescript\/src\/cli\.ts\(1,\d+\): error TS/);
    // Nothing of it ran, so nothing was compared as part of it.
    expect(b.text).not.toContain("Compared as part of the finished program");
    expect(json(b).parts).toMatchObject([{ decision: "failed", notBuilt: true }]);
  });
});

describe("the check of a finished service", () => {
  const SERVER = 'const { createServer } = require("node:http");\ncreateServer((_, answer) => answer.end("ok")).listen(Number(process.env.PORT));\n';
  const PORT = 'declare const process: { env: Record<string, string> };\nconsole.log(process.env.PORT);\n';

  it("runs the check that the command line connects, and shows what it found", async () => {
    const at = place({ "package.json": '{"name":"hello"}', "server.js": SERVER, "rewa.http.json": "{}" });
    expect((await at.rewa("start", { to: "typescript" })).text).toContain("(service): rewa.http.json is there");
    at.write("typescript/src/server.ts", PORT);
    const none = await all(at);
    expect([none.exitCode, none.text]).toEqual([3, expect.stringContaining('not checked: run "rewa http check --config rewa.http.json"')]);
    const with_ = (result: Json) => ({ services: { checkHttp: async (_: string, o: { runsDir: string }) => (expect(o.runsDir).toContain("rewrite"), result) } });
    const failed = await all(at, with_({ decision: "failed", differences: [{ requests: ["home"], part: "status", place: "", original: "200", port: "404" }] }));
    expect([failed.exitCode, failed.text]).toEqual([1, expect.stringContaining("    home: status: original 200, port 404")]);
    expect((await all(at, with_({ decision: "passed" }))).exitCode).toBe(0);
    // What it saw and did not compare changes no result, and stands in the report.
    const seen = await all(at, with_({ decision: "passed", config: "rewa.http.json", counts: { requests: 3, compared: 3, extra: 60, leftOut: 1, differingExtra: 0 }, borrowed: { request: "home", line: "at main (server.js:1:2)" } }));
    expect([seen.exitCode, seen.text]).toEqual([0, expect.stringMatching(/\(service\): passed\n {4}3 recorded requests compared, and 61 extra ones[^\n]*\n {4}Warning: in home the port sends a line of the original's runtime: at main/)]);
  });
});
