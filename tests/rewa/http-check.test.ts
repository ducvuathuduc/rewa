// `rewa http check` on real servers: the original in Node and its port in
// Python. A right port has to pass, whatever changes by itself. The wrong ones
// are in http-wrong.test.ts.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import { verifyHttpReceipt } from "../../src/rewa/http/receipt.js";
import { checkText } from "../../src/rewa/http/report.js";
import { removeTemp } from "../../src/temp.js";
import { postsProject } from "../fixtures/http/project.js";
import { findPython, requireToolchain } from "../helpers/toolchains.js";

let work: string;
let python: string;
const project = (name: string, bug = "", more: object = {}): string => postsProject(join(work, name), python, bug, more);
const text = (r: HttpCheckResult): string => checkText(r, { cwd: work, paint: (_, t) => t, saved: false });

requireToolchain(() => {
  python = findPython();
});
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-check-"));
});
afterAll(() => removeTemp(work));

describe("a right port", () => {
  let r: HttpCheckResult;
  beforeAll(async () => {
    r = await checkHttp(project("posts"), { extra: 60 });
  }, 60_000);

  it("passes with the recorded and with the extra requests", () => {
    expect(r.differences).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", exitCode: 0, notCompared: [], counts: { requests: 13, compared: 13, differing: 0, differingFiles: 0, differingExtra: 0 } });
    // The requests that read a long list come on top.
    expect(r.counts.extra + r.counts.leftOut).toBeGreaterThanOrEqual(60);
    expect(r.counts.extra).toBeGreaterThan(50);
  });

  it("lists every place where only the kind was compared", () => {
    const kinds = Object.fromEntries(r.changing.filter((c) => c.seen === undefined).map((c) => [`${c.part} ${c.place}`.trimEnd(), c.kind.replace(/such as .*/, "")]));
    expect(kinds).toEqual({
      "body /key": "a UUID",
      "body /createdAt": "a date ",
      "body /*/key": "a UUID",
      "body /*/createdAt": "a date ",
      "body /token": "48 hex digits",
      "cookie sid": "a value that only the server reads",
      "file data/posts.json /*/key": "a UUID",
      "file data/posts.json /*/createdAt": "a date ",
    });
    expect(text(r)).toMatch(/✓ PASSED {3}13 requests and \d+ extra requests match/);
    expect(text(r)).toMatch(/body \/key +a UUID +create, read, change and \d+ more/);
    expect(text(r)).toContain("this is strong evidence, not a proof");
  });

  it("gives a receipt that holds until a file changes", async () => {
    const receipt = r.receiptFile!;
    expect(await verifyHttpReceipt(receipt)).toMatchObject({ decision: "passed", exitCode: 0, reason: "Every digest matches, and the port gave the same answers again." });
    const port = join(work, "posts/port.py");
    const before = readFileSync(port, "utf8");
    writeFileSync(port, `${before}\n`);
    try {
      const changed = await verifyHttpReceipt(receipt);
      expect(changed).toMatchObject({ decision: "invalid", exitCode: 4 });
      expect(changed.invalid.map((f) => f.field)).toEqual(["candidate.files"]);
    } finally {
      writeFileSync(port, before);
    }
    writeFileSync(receipt, readFileSync(receipt, "utf8").replace('"differing": 0', '"differing": 1'));
    expect((await verifyHttpReceipt(receipt)).invalid.map((f) => f.field)).toEqual(["seal", "decision"]);
  });
});

describe("the check stops at a port", () => {
  it("that writes into the project and not into the copy", async () => {
    const config = project("inplace", "", { candidate: { run: ["node", "port.mjs"], env: { PORT: "{port}" } } });
    const dir = join(work, "inplace");
    writeFileSync(join(dir, "port.mjs"), readFileSync(join(dir, "server.mjs"), "utf8").replace('"data/posts.json"', 'new URL("./data/posts.json", import.meta.url)'));
    const r = await checkHttp(config, { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, reason: "The port wrote into data of your project and not into the copy that REWA made for this run." });
    expect(r.next).toContain("a variable in candidate.env that names the data folder");
    expect(r.next).toContain("put the changed files back");
  });

  it("that hangs, long before the time limit of a build", async () => {
    const r = await checkHttp(project("posts", "hang", { limits: { timeoutMs: 1_500 } }), { extra: 0 });
    expect(r.differences.map((d) => [d.requests[0], d.part, d.port])).toEqual([["me", "answer", "no answer within 1500 ms"]]);
  });
});
