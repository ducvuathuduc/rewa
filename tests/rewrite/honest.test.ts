// What the final report counts: only calls that ran in the port. A build that fails inside of the comparison says why.

import { describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import type { AdapterPair, BuildResult, CaseResult } from "../../src/adapters/types.js";
import { callsReached, isAbsent } from "../../src/rewrite/check.js";
import { HOME } from "../../src/rewrite/state.js";
import { type Place, answering, opened } from "./run.js";

const registry = createDefaultRegistry();
/** The pairs of the default registry, with another port in some calls. */
const withPort = (change: (target: ReturnType<AdapterPair["target"]>) => object) =>
  answering({ get: (name: string): AdapterPair => ((pair) => ({ ...pair, target: () => ((own) => Object.assign(own, change(own)))(pair.target()) }))(registry.get(name)) });

const FILES = { "package.json": '{"name":"two","main":"up.js"}', "up.js": "/** @param {number} n */\nexports.up = (n) => n + 1;\n/** @param {number} n */\nexports.down = (n) => n - 1;\n" };
const PORT = "export function up(n: number): number {\n  return n + 1;\n}\nexport function down(n: number): number {\n  return n - 1;\n}\n";
const all = (at: Place, more: ReturnType<typeof withPort>) => at.rewa("check", { all: true, approve: true, fresh: true }, more);

describe("the calls that the final report counts", () => {
  const refused = (u: { unit: { symbol: string } }): CaseResult => ({ kind: "missing", reason: `input cannot be built: ${u.unit.symbol} takes 1 argument, not 2` }) as unknown as CaseResult;
  const row = { api: "up", verdict: "failed", cases: 100 };
  const example = (port: string) => ({ call: "up(1)", original: "returns 2", port });

  it("are the ones that ran in the port", () => {
    const no = "gives no result: input cannot be built: the function takes 3 arguments, not 10";
    expect(callsReached({ ...row, verdict: "parity" })).toBe(100);
    expect(callsReached({ ...row, differences: 3, examples: [example("returns 3"), example(no), example(no)] })).toBe(98);
    // Each differing call stands there once, and it was made more than once.
    expect(callsReached({ ...row, differences: 100, examples: [example(no)] })).toBe(0);
    const absent = { ...row, examples: [example("gives no result: the Rust port has no public function for up; it has down")] };
    expect([isAbsent(absent), callsReached(absent)]).toEqual([true, 0]);
    expect(isAbsent({ ...row, examples: [example("gives no result: the Rust port has 2 functions for up: a::up, b::up; keep one of them public")] })).toBe(true);
  });

  it("leave out a function that no call reached, in the console and in the report", async () => {
    const at = await opened(FILES, "typescript");
    at.write("typescript/src/up.ts", PORT);
    const port = withPort((own) => {
      const [one, many] = [own.runCase.bind(own), own.runCases?.bind(own)];
      const away = (sig: { unit: { symbol: string } }): boolean => sig.unit.symbol === "down";
      return { runCase: async (dir: string, sig: never, ...rest: [never, never]) => (away(sig) ? refused(sig) : one(dir, sig, ...rest)), ...(many === undefined ? {} : { runCases: async (dir: string, sig: never, cases: readonly unknown[], env: never) => (away(sig) ? cases.map(() => refused(sig)) : many(dir, sig, cases as never, env)) }) };
    });
    const a = await all(at, port);
    expect(a.exitCode, a.text).toBe(1);
    expect(a.text).toMatch(/1 of 1 package done|0 of 1 package done, 1 function compared in \d+ calls/);
    expect(a.text).toContain("down differs");
    expect(at.read(`${HOME}/report.md`)).toMatch(/## Functions\n\n- up: matches in \d+ calls\n/);
    expect(at.read(`${HOME}/report.md`)).not.toContain("- down: ");
  });
});

describe("a build that fails only together with the calls of REWA", () => {
  it("shows the lines of the compiler in the full check, once for all packages", async () => {
    const at = await opened({ ...FILES, "sub/more.js": 'const { up } = require("../up");\n/** @param {number} n */\nexports.twice = (n) => up(up(n)) - 1 + n;\n' }, "go");
    at.write("go/go.mod", "module two\n\ngo 1.23\n");
    at.write("go/up.go", "package two\n\nfunc Up(n float64) float64 { return n + 1 }\n\nfunc Down(n float64) float64 { return n - 1 }\n");
    at.write("go/sub/more.go", 'package sub\n\nimport "two"\n\nfunc Twice(n float64) float64 { return two.Up(two.Up(n)) - 1 + n }\n');
    const output = "go: downloading\nup.go:3:9: undefined: Upp\nup.go:4:1: missing return\n";
    const a = await all(at, withPort(() => ({ build: async (): Promise<BuildResult> => ({ exitCode: 1, output }) })));
    expect(a.exitCode, a.text).toBe(3);
    expect(a.text).toContain("INCOMPLETE   two in Go builds, but not together with the calls that compare its functions");
    expect(a.text).toContain("does not build\n    up.go:3:9: undefined: Upp\n    up.go:4:1: missing return\n");
    expect(a.text.split("undefined: Upp")).toHaveLength(2);
    expect(a.text).not.toContain("the target build exited with code 1");
    expect(a.text).toContain("0 functions compared in 0 calls");
  });
});
