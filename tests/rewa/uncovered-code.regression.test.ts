// Regression: review passed Go candidates that are wrong only in code no scheduled call runs.
// bench/gate-accuracy measured 2 false PASS of 42 on 2026-12-25 (fc377b2): a fault on call 5000
// (the default warm stream is 1232 calls) and a fault on one private input no case contains.
// Review now builds the Go runner with go build -cover and returns incomplete (uncovered-code)
// instead of passed while any candidate statement block never ran.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { review, uncoveredBlocks } from "../../src/rewa/review.js";
import { goOnPath } from "../helpers/toolchains.js";

const root = mkdtempSync(join(tmpdir(), "rewa-uncovered-"));
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
const runsDir = join(root, "runs");
const good = readFileSync("review/escape/good/escape.go", "utf8");
// The same injection as bench/fixed-candidates/candidates.mjs.
const inject = (decl: string, code: string) => good.replace("func Escape", decl + "\nfunc Escape").replace("return htmlEscapes", code + "\n\treturn htmlEscapes");
let n = 0;
const port = (source: string): string => {
  const dir = join(root, "p" + ++n);
  mkdirSync(dir);
  writeFileSync(join(dir, "escape.go"), source);
  return dir;
};

describe("uncoveredBlocks", () => {
  it("merges the lines of every process, skips blocks without statements and other packages", () => {
    const profile = [
      "mode: set",
      "review/port/escape.go:15.30,15.44 1 0",
      "review/port/escape.go:12.40,14.2 2 1",
      "review/port/escape.go:12.40,14.2 2 0",
      "review/port/escape.go:20.1,20.2 0 0",
      "review/port/a.go:3.10,4.2 1 0",
      "review/main.go:61.13,70.2 5 0",
      "review/port/escape.go:15.30,15.44 1 0",
      "",
    ].join("\n");
    expect(uncoveredBlocks(profile)).toEqual(["a.go:3.10-4.2", "escape.go:15.30-15.44"]);
    expect(uncoveredBlocks("mode: set\nreview/port/escape.go:15.30,15.44 1 0\r\nreview/port/escape.go:15.30,15.44 1 1\r\n")).toEqual([]);
  });
});

describe.skipIf(!goOnPath())("review refuses to pass Go code no scheduled call ran", () => {
  it("a fault on call 5000 is incomplete, not passed", () => {
    const r = review({ suite: "escape", candidate: port(inject("var calls int", 'calls++; if calls == 5000 { return "bad" }')), runsDir });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, failure: { kind: "uncovered-code" } });
    expect(r.failure?.detail).toMatch(/escape\.go:15\.\d+-15\.\d+/);
    expect(r.receipt).toBeUndefined();
  }, 240000);

  it("a fault on a private input no case contains is incomplete, not passed", () => {
    const r = review({ suite: "escape", candidate: port(inject("", 'if value == "ZZ<&" { return value }')), runsDir });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, failure: { kind: "uncovered-code" } });
    expect(r.failure?.detail).toMatch(/escape\.go:15\.\d+-15\.\d+/);
  }, 240000);

  it("the same private input in a challenge file decides it: failed", () => {
    const challenge = join(root, "zz.json");
    writeFileSync(challenge, JSON.stringify([{ op: "escape", value: "ZZ<&" }]));
    const r = review({ suite: "escape", candidate: port(inject("", 'if value == "ZZ<&" { return value }')), runsDir, challenge });
    expect(r).toMatchObject({ decision: "failed", failure: { kind: "behavioral-mismatch" } });
  }, 240000);

  it("a correct candidate whose every statement runs still passes", () => {
    const r = review({ suite: "escape", candidate: port(inject("var memo = map[string]string{}", "if v, ok := memo[value]; ok { return v }; defer func() { memo[value] = htmlEscapes.Replace(value) }()")), runsDir });
    expect(r).toMatchObject({ decision: "passed", exitCode: 0 });
  }, 240000);
});
