// `rewa http check` on real servers: the original in Node and its port in
// Python, once right and once with each mistake that a rewrite makes. Every
// mistake has to be found under its own name, and the right port has to pass.

import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckOptions, type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import { verifyHttpReceipt } from "../../src/rewa/http/receipt.js";
import { checkText } from "../../src/rewa/http/report.js";
import { removeTemp } from "../../src/temp.js";
import { findPython, requireToolchain } from "../helpers/toolchains.js";

const FIXTURE = join(__dirname, "../fixtures/http/posts");
let work: string;
let python: string;

/** A copy of the fixture with its configuration; `bug` is the mistake of the port. */
function project(name: string, bug = "", more: object = {}): string {
  const dir = join(work, name);
  if (!existsSync(dir)) cpSync(FIXTURE, dir, { recursive: true });
  writeFileSync(join(dir, "rewa.http.json"), JSON.stringify({
    schema: "rewa.http/1",
    source: { run: ["node", "server.mjs"], env: { PORT: "{port}" } },
    candidate: { run: [python, "port.py"], env: { PORT: "{port}", BUG: bug } },
    fresh: ["data"],
    requests: "requests.jsonl",
    ...more,
  }));
  return join(dir, "rewa.http.json");
}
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
    r = await checkHttp(project("posts"));
  }, 60_000);

  it("passes with the recorded and with the extra requests", () => {
    expect(r.differences).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", exitCode: 0, notCompared: [], counts: { requests: 13, compared: 13, differing: 0, differingFiles: 0, differingExtra: 0 } });
    expect(r.counts.extra + r.counts.leftOut).toBe(60);
    expect(r.counts.extra).toBeGreaterThan(50);
  });

  it("lists every place where only the kind was compared", () => {
    const kinds = Object.fromEntries(r.changing.map((c) => [`${c.part} ${c.place}`.trimEnd(), c.kind.replace(/such as .*/, "")]));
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

describe("a wrong port is found", () => {
  /** The mistake, and the first difference it has to show. */
  const WRONG: [bug: string, first: { request?: string; part: string; place?: string; original?: string; port?: string; why?: string | RegExp }, options?: HttpCheckOptions][] = [
    ["title", { request: "list", part: "body", place: "/0/title", original: '"First post"', port: '"FIRST POST"' }],
    ["status", { request: "unknown", part: "status", original: '404 {"error":"not found"}', port: "200" }],
    ["number", { request: "list", part: "body", place: "/0/id", original: "1", port: '"1"', why: "the port sends a text, the original a number" }],
    ["header", { request: "list", part: "header x-total-count", original: "2", port: "(missing)" }],
    ["lost", { request: "after restart", part: "status" }],
    ["names", { request: "list", part: "body", place: "/0/createdAt", original: '"createdAt"', port: '"created_at"', why: "the key has another name" }],
    ["order", { request: "list", part: "body", why: "the same 2 items in another order" }],
    ["cookie", { request: "login", part: "cookie sid", original: "HttpOnly", port: "no HttpOnly" }],
    ["redirect", { request: "old", part: "status", original: "301 to /posts", port: "302 to /posts" }],
    // Two reads in the same millisecond look right, so the request that shows it varies.
    ["now", { part: "body", place: "/createdAt", why: /the original sends the value of \/createdAt of create again, the port sends another one/ }],
    ["crash", { request: "me", part: "answer", original: '200 {"name":"ada"}', port: "no answer: it ended with exit code 3" }],
    ["error", { request: "create with broken JSON", part: "body", place: "/error", original: '"error"', port: '"message"' }, { extra: 60 }],
    ["accepts", { request: "create without title", part: "status" }, { extra: 60 }],
  ];

  it.each(WRONG)("%s", async (bug, { request, part, place = "", original, port, why }, options) => {
    const r = await checkHttp(project("posts", bug), { extra: 0, ...options });
    expect(r).toMatchObject({ decision: "failed", exitCode: 1 });
    const [first] = r.differences;
    expect({ request: request === undefined ? undefined : first!.requests[0], part: first!.part, place: first!.place }).toEqual({ request, part, place });
    if (original !== undefined) expect(first!.original).toBe(original);
    if (port !== undefined) expect(first!.port).toBe(port);
    if (why !== undefined) expect(first!.why).toMatch(why);
    expect(text(r)).toContain(`✗ ${first!.requests[0]}   `);
    expect(text(r)).toMatch(/\nNext: fix /);
  });

  it("when it writes into the project and not into the copy", async () => {
    const config = project("inplace", "", { candidate: { run: ["node", "port.mjs"], env: { PORT: "{port}" } } });
    const dir = join(work, "inplace");
    writeFileSync(join(dir, "port.mjs"), readFileSync(join(dir, "server.mjs"), "utf8").replace('"data/posts.json"', 'new URL("./data/posts.json", import.meta.url)'));
    const r = await checkHttp(config, { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, reason: "The port wrote into data of your project and not into the copy that REWA made for this run." });
    expect(r.next).toContain("a variable in candidate.env that names the data folder");
    expect(r.next).toContain("put the changed files back");
  });

  it("when it hangs, long before the time limit of a build", async () => {
    const r = await checkHttp(project("posts", "hang", { limits: { timeoutMs: 1_500 } }), { extra: 0 });
    expect(r.differences.map((d) => [d.requests[0], d.part, d.port])).toEqual([["me", "answer", "no answer within 1500 ms"]]);
  });
});
