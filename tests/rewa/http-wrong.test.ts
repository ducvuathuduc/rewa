// Each mistake that a rewrite makes, one at a time, in a port in Python of an
// original in Node: `rewa http check` has to find it under its own name.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckOptions, checkHttp } from "../../src/rewa/http/check.js";
import { checkText } from "../../src/rewa/http/report.js";
import { removeTemp } from "../../src/temp.js";
import { postsProject } from "../fixtures/http/project.js";
import { findPython, requireToolchain } from "../helpers/toolchains.js";

let work: string;
let python: string;

requireToolchain(() => {
  python = findPython();
});
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-wrong-"));
});
afterAll(() => removeTemp(work));

describe("a wrong port is found", () => {
  /** The mistake, and the first difference it has to show. */
  const WRONG: [bug: string, first: { request?: string | RegExp; part: string; place?: string; original?: string; port?: string; why?: string | RegExp }, options?: HttpCheckOptions][] = [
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
    // The seed picks which of the requests with a body goes out as broken JSON.
    ["error", { request: /^(?:create|change|login) with broken JSON$/, part: "body", place: "/error", original: '"error"', port: '"message"' }, { extra: 60 }],
    ["accepts", { request: "create without title", part: "status" }, { extra: 60 }],
  ];

  it.each(WRONG)("%s", async (bug, { request, part, place = "", original, port, why }, options) => {
    const r = await checkHttp(postsProject(join(work, "posts"), python, bug), { extra: 0, ...options });
    expect(r).toMatchObject({ decision: "failed", exitCode: 1 });
    const [first] = r.differences;
    expect({ request: request === undefined ? undefined : first!.requests[0], part: first!.part, place: first!.place }).toEqual({ request: request instanceof RegExp ? expect.stringMatching(request) : request, part, place });
    if (original !== undefined) expect(first!.original).toBe(original);
    if (port !== undefined) expect(first!.port).toBe(port);
    if (why !== undefined) expect(first!.why).toMatch(why);
    const text = checkText(r, { cwd: work, paint: (_, t) => t, saved: false });
    expect(text).toContain(`✗ ${first!.requests[0]}   `);
    expect(text).toMatch(/\nNext: fix /);
  });
});
