// What only many requests, or odd ones, show: an original in Node and its
// ports in Python and Go. The right ports have to pass, and each wrong one
// makes a mistake that no recorded request and no change of one shows.

import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckOptions, type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import { parseRequest } from "../../src/rewa/http/config.js";
import { questionsFor } from "../../src/rewa/http/last-round.js";
import { checkText } from "../../src/rewa/http/report.js";
import { removeTemp } from "../../src/temp.js";
import { findGo, findPython, requireToolchain } from "../helpers/toolchains.js";

let work: string;
let python: string;
let go: string;
requireToolchain(() => {
  python = findPython();
  go = findGo();
});
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-crowd-"));
});
afterAll(() => removeTemp(work));

async function check(candidate: object, more: object = {}, options: HttpCheckOptions = {}): Promise<HttpCheckResult> {
  const dir = join(work, "crowd");
  if (!existsSync(dir)) cpSync(join(__dirname, "../fixtures/http/crowd"), dir, { recursive: true });
  const config = join(dir, "rewa.http.json");
  writeFileSync(config, JSON.stringify({ schema: "rewa.http/1", source: { run: ["node", "server.mjs"], env: { PORT: "{port}" } }, candidate, requests: "requests.jsonl", ...more }));
  return checkHttp(config, { extra: 60, ...options });
}
const inPython = (BUG = ""): object => ({ run: [python, "port.py"], env: { PORT: "{port}", BUG } });
const inGo = (): object => ({ run: ["./goport/server"], env: { PORT: "{port}" }, build: [go, "build", "-C", "goport", "-o", "server"] });
const text = (r: HttpCheckResult): string => checkText(r, { cwd: work, paint: (_, t) => t, saved: false });
const told = (r: HttpCheckResult): string[] => r.differences.map((d) => `${d.requests[0]}: ${d.part} ${d.place} ${d.original} | ${d.port}`);

describe("a right port", () => {
  it.each([["Python", () => inPython()], ["Go", () => inGo()]])("in %s passes", async (name, side) => {
    const r = await check(side(), {}, { extra: 300 });
    expect(told(r)).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", counts: { requests: 5, differing: 0, differingExtra: 0 } });
    // What each library answers in its own way is named, and refuses no port.
    if (name === "Go") expect(r.changing.filter((c) => c.seen !== undefined).flatMap((c) => c.requests)).toContain("all with a header of 20,000 letters");
  });
});

describe("a port that serves on and is wrong", () => {
  /** Mistakes that do not hide one another go into one port, because each check starts ten servers. */
  let r: HttpCheckResult;
  beforeAll(async () => {
    r = await check(inPython("types infinite length mixed"), {}, { extra: 150 });
  }, 60_000);

  it("is found when a sort fails on values of several types in a long list", () => {
    expect(told(r)).toContainEqual(expect.stringMatching(/^by title with 80 more items as sort=stars: status {2}200 \[.* \| 500 /));
  });

  it("is found when it sends a number that JSON does not have", () => {
    expect(told(r)).toContainEqual(expect.stringMatching(/^create with stars as 1e999: body {2}\{.*"stars":null.* \| \{.*"stars": Infinity/));
  });

  it("is found when it answers a request inside the body of another one", () => {
    const d = r.differences.find((x) => x.requests[0] === "create with Content-Length and chunks, and another request inside");
    expect(d).toMatchObject({ part: "answer", original: "400", port: expect.stringMatching(/^\d+ and 200/), why: "the port answers a request that hides in the body of another one" });
  });

  it("is found when it mixes up the answers to several requests at once", () => {
    expect(r.counts.differing).toBe(0);
    expect(r.differences.filter((d) => d.cause.startsWith("crowd "))[0]).toMatchObject({ requests: ["all among 40 requests at once"], why: "the port answers it right when it comes alone" });
  });
});

describe("a port in a crowd", () => {
  /** Few extra requests, because the slow one waits each time. */
  const crowd = async (side: object): Promise<HttpCheckResult> => {
    const dir = join(work, "crowd");
    if (!existsSync(dir)) cpSync(join(__dirname, "../fixtures/http/crowd"), dir, { recursive: true });
    writeFileSync(join(dir, "slow.jsonl"), ['{"name":"all","path":"/notes"}', '{"name":"one","path":"/notes/2"}', '{"name":"slow","path":"/slow"}'].join("\n"));
    return check(side, { requests: "slow.jsonl" }, { extra: 4 });
  };

  it.each([["Python", () => inPython()], ["Go", () => inGo()]])("passes in %s when all of them wait at the same time", async (_, side) => {
    const r = await crowd(side());
    expect(told(r)).toEqual([]);
    expect(r.decision).toBe("passed");
  });

  it("is found when eight threads wait one after the other", async () => {
    const r = await crowd(inPython("eight"));
    expect(r.differences.map((d) => [d.requests[0], d.part, d.why])).toEqual([["slow 40 times at once", "time", "the port lets requests wait for each other"]]);
    // Half a request from each of twelve clients takes all eight threads. The port serves again afterwards, so this is only named.
    expect(r.changing).toContainEqual(expect.objectContaining({ kind: "slow clients hold up all others", requests: ["all while 12 clients have sent half a request"] }));
  });
});

describe("a port that stops to serve", () => {
  it("is found with the request that did it, and what fails later is no other mistake", async () => {
    const r = await check(inPython("lock"));
    expect(told(r)).toEqual([expect.stringMatching(/^by title .*sort.*: answer {2}the server goes on after it \| it answers 500 from then on$/)]);
    expect(r.counts.differing).toBe(0);
  });

  it("is found when each error takes one of its threads", async () => {
    const r = await check(inPython("pool"));
    expect(told(r)).toEqual([expect.stringMatching(/^by title .*sort.*, \d+ times: answer {2}the server goes on after it \| it does not answer any more$/)]);
    expect(text(r)).toContain("last lines of the port:");
    // Nobody should be told to leave such a mistake out, and equal errors are nothing to look at.
    expect(text(r)).not.toMatch(/a person can leave|internal error/);
    // Only the many errors show it: without this kind nothing else asks for them.
    const failed = [{ request: parseRequest('{"path":"/notes?sort=none"}', "line") }];
    const kinds = (ignore: string[]): string[] => questionsFor([], [], failed, ignore).map((q) => q.step.kind);
    expect([kinds([]), kinds(["an error many times"])]).toEqual([["an error many times"], []]);
  });
});
