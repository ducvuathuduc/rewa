// What `rewa http` calls a difference, on answers made here: two runs of an
// original and one of a port. Every value that changes between the runs may be
// another one of the same kind; everything else a client can see must be equal.
import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { Links, type Moment, asksFor } from "../../src/rewa/http/changing.js";
import type { Answer } from "../../src/rewa/http/client.js";
import { type Result, compareAnswer } from "../../src/rewa/http/compare.js";
import type { HttpRequest } from "../../src/rewa/http/config.js";
import type { SideRun } from "../../src/rewa/http/run.js";
import { compareRuns, confirmed } from "../../src/rewa/http/runs.js";

const T0 = Date.parse("2026-03-01T10:00:00.000Z");
/** Run `n` begins 7 seconds after the one before; its request leaves half a second later. */
const moment = (n: number, later = 0): Moment => ({ start: T0 + n * 7_000, at: T0 + n * 7_000 + 500 + later });
const iso = (n: number, more = 0): string => new Date(moment(n).at + 3 + more).toISOString();

interface Given {
  status?: number;
  /** The words behind the status. */
  words?: string;
  headers?: Record<string, string | string[]>;
  json?: unknown;
  text?: string;
  bytes?: Buffer;
}

function answer(a: Given, m: Moment): Answer {
  const body = a.bytes ?? Buffer.from(a.text ?? (a.json === undefined ? "" : JSON.stringify(a.json)));
  const type = a.json === undefined ? [] : [["content-type", "application/json"] as [string, string]];
  return { status: a.status ?? 200, statusText: a.words ?? "", headers: [...type, ...Object.entries(a.headers ?? {}).flatMap(([k, v]) => [v].flat().map((x): [string, string] => [k, x]))], body, at: m.at, ms: 1 };
}

const request = (more: Partial<HttpRequest> = {}): HttpRequest => ({ name: "r", method: "GET", path: "/", headers: {}, save: {}, restart: false, session: "", ...more });
const NOTHING = { headers: [], json: [], files: [], bodies: [], extra: [] };

/** Compares `make(2)` of the port with `make(0)` and `make(1)` of the original. */
function compare(original: (n: number) => Given, port: Given, more: { request?: Partial<HttpRequest>; links?: Links; ignore?: Partial<typeof NOTHING>; later?: number } = {}): Result {
  const moments = [moment(0, more.later), moment(1, more.later)];
  return compareAnswer({
    request: request(more.request),
    samples: moments.map((m, n) => answer(original(n), m)),
    moments,
    port: answer(port, moment(2, more.later)),
    portMoment: moment(2, more.later),
    links: more.links ?? new Links(),
    ignore: { ...NOTHING, ...more.ignore },
  });
}

const places = (r: Result): string[] => r.differences.map((d) => `${d.part} ${d.place}`.trim());
const json = (v: unknown) => () => ({ json: v });

describe("values that never change", () => {
  it.each<[string, Given, Given, string[]]>([
    ["the same JSON with other spaces and another key order", { json: { a: 1, b: [1, 2] } }, { text: '{ "b": [1, 2],\n "a": 1 }', headers: { "content-type": "application/json" } }, []],
    ["a changed text", { json: { title: "a" } }, { json: { title: "b" } }, ["body /title"]],
    ["a number sent as text", { json: { id: 5 } }, { json: { id: "5" } }, ["body /id"]],
    ["a missing key", { json: { id: 5, tag: null } }, { json: { id: 5 } }, ["body /tag"]],
    ["another key", { json: { id: 5 } }, { json: { id: 5, more: 1 } }, ["body /more"]],
    ["another name for a key", { json: { createdAt: "x" } }, { json: { created_at: "x" } }, ["body /createdAt"]],
    ["null instead of an empty list", { json: { items: [] } }, { json: { items: null } }, ["body /items"]],
    ["another status", { status: 404, json: { error: "not found" } }, { status: 200, json: null }, ["status"]],
    ["another error body", { status: 404, json: { error: "not found" } }, { status: 404, json: { message: "not found" } }, ["body /error"]],
    ["another error text", { status: 404, json: { error: "not found" } }, { status: 404, json: { error: "Not found" } }, ["body /error"]],
    ["a list in another order", { json: [{ n: 1 }, { n: 2 }, { n: 3 }] }, { json: [{ n: 2 }, { n: 1 }, { n: 3 }] }, ["body"]],
    ["a list with one item less", { json: { l: [1, 2, 3] } }, { json: { l: [1, 3] } }, ["body /l"]],
    ["another body text", { text: "a\nb\nc" }, { text: "a\nB\nc" }, ["body line 2"]],
    ["other bytes", { bytes: Buffer.from([0, 255, 1]) }, { bytes: Buffer.from([0, 255, 2]) }, ["body byte 2"]],
    ["a body where the original has none", { status: 204 }, { status: 204, text: "x" }, ["body"]],
    ["words behind the status that the original chose", { status: 400, words: "No title" }, { status: 400, words: "Bad Request" }, ["status text"]],
    ["an older name of a status", { status: 422, words: "Unprocessable Content" }, { status: 422, words: "Unprocessable Entity" }, []],
    ["a name of a status in other letters", { status: 504, words: "Gateway Time-out" }, { status: 504, words: "Gateway Timeout" }, []],
    ["a status that has no name", { status: 520, words: "unknown" }, { status: 520, words: "status code 520" }, []],
    ["another place to go", { status: 302, headers: { location: "/a" } }, { status: 302, headers: { location: "/b" } }, ["header location"]],
    ["a missing header", { headers: { "x-total": "3" } }, {}, ["header x-total"]],
    ["another header", {}, { headers: { "x-total": "3" } }, ["header x-total"]],
    ["the server's own headers", { headers: { server: "a", "x-powered-by": "Express", date: "x", connection: "keep-alive", "transfer-encoding": "chunked" } }, { headers: { server: "b", "content-length": "0" } }, []],
    ["a content type in another spelling", { headers: { "content-type": "text/html; charset=UTF-8" } }, { headers: { "content-type": 'Text/HTML;charset="utf-8"' } }, []],
    ["a content type without its character set", { headers: { "content-type": "text/html; charset=utf-8" } }, { headers: { "content-type": "text/html" } }, ["header content-type"]],
    ["the methods of Allow in another order", { headers: { allow: "GET, POST" } }, { headers: { allow: "POST,GET" } }, []],
    ["one method less in Allow", { headers: { allow: "GET, POST" } }, { headers: { allow: "GET" } }, ["header allow"]],
    ["another version mark", { headers: { etag: 'W/"2a-abc"' } }, { headers: { etag: 'W/"zz"' } }, []],
    ["a strong version mark for a weak one", { headers: { etag: 'W/"2a-abc"' } }, { headers: { etag: '"zz"' } }, ["header etag"]],
  ])("%s", (_, original, port, expected) => {
    expect(places(compare(() => original, port))).toEqual(expected);
  });

  it("reads numbers by their exact value and keeps whole numbers whole", () => {
    const text = (n: string): Given => ({ text: `{"n":${n}}`, headers: { "content-type": "application/json" } });
    const same = (a: string, b: string): boolean => compare(() => text(a), text(b)).differences.length === 0;
    expect(same("9007199254740993", "9007199254740992")).toBe(false);
    expect(same("1.50", "1.5")).toBe(true);
    expect(same("5.0", "5")).toBe(true);
    expect(same("5", "5.0")).toBe(false);
    expect(same("1e3", "1000")).toBe(true);
  });

  it("calls a key that stands twice in an object a difference", () => {
    const r = compare(json({ a: 1 }), { text: '{"a":2,"a":1}', headers: { "content-type": "application/json" } });
    expect(r.differences).toMatchObject([{ place: "/a", original: "once", port: "twice" }]);
  });

  it("says where a body stops being JSON", () => {
    const r = compare(json({ a: 1 }), { text: '{"a":1,}', headers: { "content-type": "application/json" } });
    expect(r.differences[0]!.why).toBe('the port\'s body is not JSON: unexpected "}", at character 8');
  });

  it("reports a key with another name once, and another item in a list once", () => {
    expect(compare(json({ createdAt: "x", n: 1 }), { json: { created_at: "x", n: 1 } }).differences).toMatchObject([{ place: "/createdAt", original: '"createdAt"', port: '"created_at"', why: "the key has another name" }]);
    expect(compare(json([{ id: 1, t: "a", n: 1 }]), { json: [{ id: 2, t: "b", n: 2 }] }).differences).toMatchObject([{ place: "/0", why: "another item stands here" }]);
  });

  it("names the item that a shorter list lost", () => {
    const r = compare(json([{ id: 1, t: "a" }, { id: 2, t: "b" }]), { json: [{ id: 1, t: "a" }] });
    expect(r.differences).toMatchObject([{ original: "2 items", port: "1 item", why: 'this item is missing: {"id":2,"t":"b"}' }]);
  });

  it("leaves out what the configuration ignores", () => {
    const ignore = { json: ["/items/*/at", "/took"], headers: ["x-build"] };
    const r = compare(() => ({ json: { took: 1, items: [{ at: 1, n: 1 }] }, headers: { "x-build": "1" } }), { json: { items: [{ at: "z", n: 1 }], took: null } }, { ignore });
    expect(r.differences).toEqual([]);
  });

  it("compares the length that HEAD tells, when the original tells one", () => {
    const head = (length?: string): Given => ({ headers: { "content-type": "text/plain", ...(length === undefined ? {} : { "content-length": length }) } });
    const at = (a: Given, b: Given): string[] => places(compare(() => a, b, { request: { method: "HEAD" } }));
    expect(at(head("5"), head("5"))).toEqual([]);
    expect(at(head("5"), head("6"))).toEqual(["header content-length"]);
    expect(at(head("5"), head())).toEqual(["header content-length"]);
    expect(at(head(), head("5"))).toEqual([]);
    const packed = (length: string): Given => ({ headers: { "content-type": "text/plain", "content-encoding": "gzip", "content-length": length } });
    expect(at(packed("323"), packed("317"))).toEqual([]);
  });

  it("does not compare the length that HEAD tells when the page has another one now and then", () => {
    const steps = [{ request: request({ name: "report" }) }, { request: request({ name: "report", method: "HEAD" }), extra: "as HEAD" }];
    const run = (n: number, page: string, length: string): SideRun => ({ side: "source", answers: [answer({ text: page }, moment(n)), answer({ headers: { "content-type": "text/plain", "content-length": length } }, moment(n))], moments: [moment(n), moment(n)], skipped: new Map(), crashes: [], ended: new Map(), broken: new Map(), files: new Map(), startMs: 0 });
    const parts = (originals: SideRun[]) => compareRuns({ steps, ignore: NOTHING, originals, port: run(2, `at ${iso(2)}`, "23") }).flatMap((r) => r.differences.map((d) => d.part));
    expect(parts([run(0, `at ${iso(0)}`, "27"), run(1, `at ${iso(1)}`, "27")])).toEqual([]);
    expect(parts([run(0, `at ${iso(2)}`, "27"), run(1, `at ${iso(2)}`, "27")])).toEqual(["header content-length"]);
  });

  it("reads two spellings of one sign in a page as one, and never an unescaped sign", () => {
    const html = (text: string): Given => ({ headers: { "content-type": "text/html" }, text });
    const at = (a: string, b: string): string[] => places(compare(() => html(a), html(b)));
    expect(at("<p>It&#039;s &quot;a&quot; &amp; &lt;b&gt; a&#x2F;b</p>", "<p>It&#39;s &#34;a&#34; &#38; &#x3c;b&#62; a/b</p>")).toEqual([]);
    expect(at("<p>&lt;script&gt;</p>", "<p><script></p>")).toEqual(["body"]);
    expect(at("<p>It&#039;s</p>", "<p>It's</p>")).toEqual(["body"]);
    // Only in a page: JSON and plain text are read as they are.
    expect(places(compare(json({ t: "&#039;" }), { json: { t: "&#39;" } }))).toEqual(["body /t"]);
  });

  it("are text like any other inside of a script or a style, where a browser reads no escapes", () => {
    const at = (original: string, port: string, type = "text/html; charset=utf-8"): string[] => places(compare(() => ({ headers: { "content-type": type }, text: original }), { headers: { "content-type": type }, text: port }));
    expect(at("<script>if (a < b) say('x')</script>", "<script>if (a &lt; b) say(&#39;x&#39;)</script>")).toEqual(["body"]);
    expect(at("<p>a</p>\n<SCRIPT type=module>\nsay('x')\n</SCRIPT>", "<p>a</p>\n<SCRIPT type=module>\nsay(&#39;x&#39;)\n</SCRIPT>")).toEqual(["body line 3"]);
    expect(at("<style>a > b { }</style>", "<style>a &gt; b { }</style>")).toEqual(["body"]);
    // One spelling of a sign is as good as another only where a browser reads it as the sign.
    expect(at("<script>x = '&#39;'</script>", "<script>x = '&#039;'</script>")).toEqual(["body"]);
    // Around them, in the tag itself and in XML the escapes are signs.
    expect(at("<p>&#39;</p><script src='/a?b&amp;c'>1</script><p>&#39;</p><style>i{}</style><p>&#39;</p>", "<p>&#x27;</p><script src='/a?b&#38;c'>1</script><p>&#039;</p><style>i{}</style><p>&apos;</p>")).toEqual([]);
    expect(at("<svg><style>a &gt; b { }</style></svg>", "<svg><style>a &#62; b { }</style></svg>", "image/svg+xml")).toEqual([]);
  });

  it("compares a redirect by its status, place and cookies, not by the words that the framework adds", () => {
    const to = (more: Given): Given => ({ status: 302, ...more, headers: { location: "/", ...more.headers } });
    const express = to({ headers: { "content-type": "text/plain; charset=utf-8" }, text: "Found. Redirecting to /" });
    const go = to({ headers: { "content-type": "text/html; charset=utf-8" }, text: '<a href="/">Found</a>.\n\n' });
    expect(compare(() => express, go)).toMatchObject({ differences: [], changing: [{ part: "body", kind: "the text of a redirect, which the framework writes" }] });
    expect(compare(() => to({ headers: { "content-type": "text/html" } }), to({})).differences).toEqual([]);
    expect(places(compare(() => express, to({ headers: { location: "/login" } })))).toEqual(["header location"]);
    expect(places(compare(() => to({ json: { next: "redirect to /" } }), to({ json: { next: "x" } })))).toEqual(["body /next"]);
    // An answer that is no redirect keeps its text.
    expect(places(compare(() => ({ text: "Found. Redirecting to /" }), { text: "ok" }))).toEqual(["body"]);
  });

  it("does not ask for the type of a body that is not there", () => {
    const type = { "content-type": "text/html; charset=UTF-8" };
    expect(compare(() => ({ status: 204, headers: type }), { status: 204 }).differences).toEqual([]);
    expect(places(compare(() => ({ status: 200, headers: type }), { status: 200 }))).toEqual(["header content-type"]);
  });

  it("knows a bcrypt hash of every language, and holds the port to its cost", () => {
    const hash = (form: string, cost: string): Given => ({ json: { hash: ["", form, cost, randomBytes(60).toString("hex").slice(0, 53)].join("$") } });
    expect(compare(() => hash("2y", "10"), hash("2a", "10"))).toMatchObject({ differences: [], changing: [{ kind: "a bcrypt hash of cost 10" }] });
    expect(compare(() => hash("2y", "10"), hash("2a", "04")).differences).toMatchObject([{ why: "the original sends a bcrypt hash of cost 10 here" }]);
  });

  it("compares a refused port only by its failure", () => {
    const m = moment(2);
    const r = compareAnswer({
      request: request(), samples: [answer({ json: { a: 1 } }, moment(0)), answer({ json: { a: 1 } }, moment(1))], moments: [moment(0), moment(1)],
      port: { ...answer({}, m), status: 0, failure: { kind: "closed", text: "the connection ended without an answer" } }, portMoment: m, links: new Links(), ignore: NOTHING,
    });
    expect(r.differences).toMatchObject([{ part: "answer", original: '200 {"a":1}', port: "the connection ended without an answer" }]);
  });
});

describe("whole runs", () => {
  const run = (...texts: (string | undefined)[]): SideRun => ({ side: "source", answers: texts.map((t, i) => (t === undefined ? undefined : answer({ text: t }, moment(i)))), moments: texts.map((_, i) => moment(i)), skipped: new Map(), crashes: [], ended: new Map(), broken: new Map(), files: new Map(), startMs: 0 });

  it("compare a request that a later run of the original did not answer with the runs that did", () => {
    const steps = [{ request: request({ name: "a" }) }, { request: request({ name: "b" }) }];
    const originals = [run("one", "two"), run("one", "two"), run("one", undefined)];
    expect(compareRuns({ steps, ignore: NOTHING, originals, port: run("one", "three") })).toMatchObject([{ step: 1, differences: [{ part: "body", original: "two", port: "three" }] }]);
    expect(compareRuns({ steps, ignore: NOTHING, originals, port: run("one", "two") })).toEqual([]);
    expect(compareRuns({ steps, ignore: NOTHING, originals, port: run("one", undefined) })).toMatchObject([{ step: 1, skipped: "the port was not running" }]);
  });

  it("say that any refusal will do for an extra request on which the original itself breaks down", () => {
    const steps = [{ request: request({ name: "a" }), extra: "with a huge n", kind: "a huge number" }];
    const broken = { ...run("broken"), answers: [answer({ status: 500, text: "broken" }, moment(0))] };
    const port = (status: number): SideRun => ({ ...run("x"), answers: [answer({ status, text: "x" }, moment(0))] });
    const of = (status: number) => compareRuns({ steps, ignore: NOTHING, originals: [broken, broken], port: port(status) });
    expect(of(422)).toMatchObject([{ differences: [], changing: [{ kind: "the original fails with 500, so any refusal will do" }] }]);
    expect(of(201)[0]!.differences).toMatchObject([{ part: "status", why: expect.stringMatching(/any status of 400 or above will do/) }]);
  });
});

describe("times that the original sends once more", () => {
  const steps = ["create", "change", "read"].map((name, i) => ({ request: request({ name, method: ["POST", "PATCH", "GET"][i]! }) }));
  /** A run whose requests leave at 0, `gap` and twice `gap` milliseconds; `at` are the times of its thing: created, and changed at the second request. */
  const run = (n: number, gap: number, [created, changed]: readonly [number, number]): SideRun => {
    const start = T0 + n * 60_000;
    const time = (ms: number): string => new Date(start + ms).toISOString();
    const things = [{ created: time(created), changed: time(created) }, { created: time(created), changed: time(changed) }, { created: time(created), changed: time(changed) }];
    const moments = things.map((_, i) => ({ start, at: start + i * gap }));
    return { side: "source", answers: things.map((t, i) => answer({ json: t }, moments[i]!)), moments, skipped: new Map(), crashes: [], ended: new Map(), broken: new Map(), files: new Map(), startMs: 0 };
  };
  const whys = (originals: SideRun[], port: SideRun): (string | undefined)[] => compareRuns({ steps, ignore: NOTHING, originals, port }).flatMap((r) => r.differences.map((d) => `${steps[r.step]!.request.name} ${d.place}: ${d.why}`));

  it("may be two times in the port when one tick of the clock explains it, and the other way round", () => {
    expect(whys([run(0, 5, [1, 1]), run(1, 5, [1, 1])], run(2, 5, [1, 8]))).toEqual([]);
    expect(whys([run(0, 5, [1, 6]), run(1, 5, [1, 7])], run(2, 5, [1, 1]))).toEqual([]);
  });

  it("are differences when no tick explains them: a change that is not stored, and a date of creation that moves", () => {
    const originals = [run(0, 300, [1, 302]), run(1, 300, [1, 303])];
    expect(whys(originals, run(2, 300, [1, 302]))).toEqual([]);
    expect(whys(originals, run(2, 300, [1, 1]))).toEqual([
      "change /changed: the original sends a new time here, the port repeats the one of /created of create",
      "read /changed: the original sends a new time here, the port repeats the one of /created of create",
    ]);
    const moved = run(2, 300, [1, 302]);
    const late = new Date(T0 + 2 * 60_000 + 302).toISOString();
    moved.answers[1] = answer({ json: { created: late, changed: late } }, moved.moments[1]!);
    expect(whys(originals, moved)[0]).toBe("change /created: the original sends the value of /created of create again, the port sends another one");
  });
});

describe("times in answers that take seconds", () => {
  /** One run with one answer that took `ms`, and in which the server read its clock after `read` milliseconds. */
  const run = (n: number, ms: number, read: number, more = 0): SideRun => {
    const m = moment(n * 10);
    const at = m.at + read + more;
    return { side: "source", answers: [{ ...answer({ json: { at: new Date(at).toISOString(), unix: Math.floor(at / 1000) }, headers: { "x-ratelimit-reset": String(60 - Math.floor(read / 1000)) } }, m), ms }], moments: [m], skipped: new Map(), crashes: [], ended: new Map(), broken: new Map(), files: new Map(), startMs: 0 };
  };
  const found = (originals: SideRun[], port: SideRun): string[] => compareRuns({ steps: [{ request: request() }], ignore: NOTHING, originals, port }).flatMap((r) => r.differences.map((d) => `${d.part} ${d.place} ${d.why ?? ""}`.trim()));

  it.each<[string, SideRun[], SideRun]>([
    ["a quick original and a slow port", [run(0, 5, 2), run(1, 5, 2)], run(2, 9_000, 8_900)],
    ["a slow original and a quick port", [run(0, 9_000, 8_900), run(1, 8_000, 7_900)], run(2, 5, 2)],
    ["an original that is slow once", [run(0, 5, 2), run(1, 9_000, 8_900)], run(2, 5, 2)],
    ["a clock that is read before the slow part", [run(0, 9_000, 1), run(1, 9_000, 1)], run(2, 9_000, 8_900)],
  ])("are no difference: %s", (_, originals, port) => {
    expect(found(originals, port)).toEqual([]);
  });

  it("are one when the time lies behind the end of the answer", () => {
    expect(found([run(0, 5, 2), run(1, 5, 2)], run(2, 9_000, 8_900, 20_000))[0]).toBe("body /at the time is 29 seconds after the request, in the original it is at the time of the request");
    expect(found([run(0, 9_000, 8_900), run(1, 9_000, 8_900)], run(2, 5, 2, -20_000))[0]).toBe("body /at the time is 20 seconds before the request, in the original it is at the time of the request");
  });
});

describe("things with ids that change", () => {
  /** Whole runs of JSON answers: `make` gives those of one run, with the ids of three notes that are other ones in each run. */
  const differences = (make: (ids: string[], n: number) => unknown[]) => {
    const steps = Array.from({ length: make(["a", "b", "c"], 0).length }, (_, i) => ({ request: request({ name: `r${i}`, method: i < 3 ? "POST" : "GET" }) }));
    const run = (n: number): SideRun => {
      const answers = make([1, 2, 3].map(() => randomBytes(8).toString("hex")), n);
      return { side: "source", answers: answers.map((json, i) => answer({ json }, moment(n, i))), moments: answers.map((_, i) => moment(n, i)), skipped: new Map(), crashes: [], ended: new Map(), broken: new Map(), files: new Map(), startMs: 0 };
    };
    const results = compareRuns({ steps, ignore: NOTHING, originals: [run(0), run(1)], port: run(2) });
    return { found: results.flatMap((r) => r.differences.map((d) => ({ at: `r${r.step} ${d.place}`, original: d.original, port: d.port, why: d.why }))), changing: results.flatMap((r) => r.changing.map((c) => `r${r.step} ${c.place}: ${c.kind}`)) };
  };
  const note = (id: string, title: string, more = {}) => ({ id, title, ...more });
  const TITLES = ["one", "two", "three"];
  const created = (ids: string[]) => ids.map((id, i) => note(id, TITLES[i]!));

  it("may be other ones on the first page of a list that is sorted by them, with another link to the next page", () => {
    const page = (first: number, second: number, next = "") => (ids: string[]) => ({ next: Buffer.from(`${ids[second]}${next}`).toString("base64url"), items: [first, second].map((i) => note(ids[i]!, TITLES[i]!)) });
    const pages = [page(0, 1), page(1, 2), page(2, 0)];
    const r = differences((ids, n) => [...created(ids), pages[n]!(ids), n === 2 ? page(1, 2, "x")(ids) : pages[n]!(ids)]);
    expect(r.found).toEqual([]);
    expect(r.changing).toContain("r3 /items: other items in each run");
    expect(differences((ids, n) => [...created(ids), n === 2 ? { ...page(2, 0)(ids), items: [note(ids[2]!, "three")] } : pages[n]!(ids)]).found).toMatchObject([{ at: "r3 /items", original: "2 items", port: "1 item" }]);
  });

  it("may be another one in an answer that holds one of them by chance", () => {
    expect(differences((ids, n) => [...created(ids), note(ids[n]!, TITLES[n]!)])).toMatchObject({ found: [], changing: expect.arrayContaining(["r3 : another item in each run"]) });
  });

  it("are named when the port sends another one than the original", () => {
    expect(differences((ids, n) => [...created(ids), note(ids[n === 2 ? 1 : 0]!, n === 2 ? "two" : "one", { stars: 1 })]).found).toMatchObject([{ at: "r3 ", why: "another item stands here" }]);
  });

  it("are paired by what they hold in a list and in an object with ids as keys, so one wrong value is one difference", () => {
    const orders = [[0, 1, 2], [2, 0, 1], [1, 2, 0]];
    const rows = (ids: string[], n: number, last = "three") => orders[n]!.map((i) => note(ids[i]!, i === 2 ? last : TITLES[i]!, { n: i }));
    const byId = (list: ReturnType<typeof rows>) => Object.fromEntries(list.map((x) => [x.id, x]));
    expect(differences((ids, n) => [...created(ids), rows(ids, n), byId(rows(ids, n))]).found).toEqual([]);
    expect(differences((ids, n) => [...created(ids), rows(ids, n, n === 2 ? "tree" : "three")]).found).toEqual([{ at: "r3 /2/title", original: '"three"', port: '"tree"' }]);
    expect(differences((ids, n) => [...created(ids), byId(rows(ids, n, n === 2 ? "tree" : "three"))]).found).toMatchObject([{ original: '"three"', port: '"tree"' }]);
  });
});

describe("lines that come in another order", () => {
  const lines = (order: string, n: number, more = "") => `Notes at ${iso(n)}\n${[...order].map((c) => `${c}: 1\n`).join("")}${more}`;
  const text = (orders: readonly [string, string], port: string, more = "") => compare((n) => ({ text: lines(orders[n]!, n) }), { text: lines(port, 2, more) });

  it("are no difference when the original itself mixes them", () => {
    const r = text(["abc", "cab"], "bca");
    expect(r.differences).toEqual([]);
    expect(r.changing.map((c) => c.kind)).toContain("the order of the lines");
    expect(text(["abc", "cab"], "bcd").differences).toMatchObject([{ place: "line 2", original: "a: 1", port: "d: 1" }]);
    expect(text(["abc", "cab"], "bca", "one more\n").differences).toMatchObject([{ port: "one more" }]);
  });

  it("are one difference otherwise, at the first line with other words and not at one with another time", () => {
    expect(text(["abc", "abc"], "acb").differences).toMatchObject([{ place: "line 3", original: "b: 1", port: "c: 1", why: "the same 4 lines in another order", asks: 19 }]);
  });

  /** One run in which the lines came in this order. */
  const run = (n: number, order: string): SideRun => ({ side: "source", answers: [answer({ text: lines(order, n) }, moment(n))], moments: [moment(n)], skipped: new Map(), crashes: [], ended: new Map(), broken: new Map(), files: new Map(), startMs: 0 });
  const found = async (port: string, orderOf: (n: number) => string): Promise<[differences: number, runs: number]> => {
    const originals = [run(0, orderOf(0)), run(1, orderOf(1))];
    const compare = () => compareRuns({ steps: [{ request: request() }], ignore: NOTHING, originals, port: run(50, port) });
    const results = await confirmed({ compare, originals, ask: async () => run(originals.length, orderOf(originals.length)) });
    return [results.flatMap((r) => r.differences).length, originals.length];
  };

  it("are asked for until chance is no answer any more: an open order of two comes out the same seven times in one of 128 checks", async () => {
    expect(await found("ba", (n) => (n < 7 ? "ab" : "ba"))).toEqual([0, 8]);
    expect(await found("ba", () => "ab")).toEqual([1, 21]);
    expect(await found("ab", () => "ab")).toEqual([0, 2]);
  });

  it.each<[port: string, asks: number]>([["bacd", 19], ["badc", 9], ["cabd", 7], ["dabc", 4], ["bacdfe", 9], ["fabcde", 2], ["zabcdefghijklmnopqrstuvwxy", 1]])("take the more runs the fewer orders there are: %s", (port, asks) => {
    expect(asksFor([...port].sort(), [...port])).toBe(asks);
  });
});

describe("cookies", () => {
  const set = (...lines: string[]): Given => ({ headers: { "set-cookie": lines } });
  it.each<[string, Given, Given, string[]]>([
    ["deleted with another word", set("sid=deleted; Expires=Thu, 01 Jan 1970 00:00:01 GMT; Max-Age=0"), set("sid=; Max-Age=0"), []],
    ["set twice, where the last one counts", set("sid=1; Path=/; HttpOnly", "sid=2; Path=/"), set("sid=2; Path=/"), []],
    ["one of two for two paths missing", set("sid=1; Path=/a", "sid=2; Path=/b"), set("sid=1; Path=/a"), ["cookie sid for /b"]],
    ["the same two", set("a=1; Path=/", "b=2; HttpOnly; SameSite=Lax"), set("b=2; httponly; samesite=lax", "a=1; path=/"), []],
    ["one less", set("a=1", "b=2"), set("a=1"), ["cookie b"]],
    ["one that a page can read now", set("sid=1; HttpOnly"), set("sid=1"), ["cookie sid"]],
    ["another path", set("sid=1; Path=/"), set("sid=1; Path=/api"), ["cookie sid"]],
    ["another value that a page reads", set("theme=dark"), set("theme=light"), ["cookie theme"]],
    ["another value that only the server reads", set("sid=eyJ1IjoxfQ.sig; HttpOnly"), set("sid=other; HttpOnly"), []],
    ["Max-Age for Expires", set(`sid=1; Expires=${new Date(moment(0).at + 3_600_000).toUTCString()}`), set("sid=1; Max-Age=3600"), []],
    ["a day for an hour", set("sid=1; Max-Age=3600"), set("sid=1; Max-Age=86400"), ["cookie sid"]],
    ["kept instead of deleted", set("sid=; Expires=Thu, 01 Jan 1970 00:00:00 GMT"), set("sid="), ["cookie sid"]],
  ])("%s", (_, original, port, expected) => {
    expect(places(compare(() => original, port))).toEqual(expected);
  });
});

describe("values that change between two runs of the original", () => {
  const post = (n: number, id = randomUUID() as string) => ({ id, title: "a", createdAt: iso(n), token: randomBytes(24).toString("base64url") });

  it("accepts another id, date and token of the same kind, and lists the three places", () => {
    const r = compare((n) => ({ json: post(n) }), { json: post(2) });
    expect(r.differences).toEqual([]);
    expect(r.changing.map((c) => c.place)).toEqual(["/id", "/createdAt", "/token"]);
  });

  it.each<[string, (p: ReturnType<typeof post>) => object, string]>([
    ["no date", ({ createdAt: _, ...p }) => p, "/createdAt"],
    ["null for the id", (p) => ({ ...p, id: null }), "/id"],
    ["a number for the id", (p) => ({ ...p, id: 7 }), "/id"],
    ["a word for the id", (p) => ({ ...p, id: "undefined" }), "/id"],
    ["the id in capital letters", (p) => ({ ...p, id: p.id.toUpperCase() }), "/id"],
    ["a date in another form", (p) => ({ ...p, createdAt: p.createdAt.replace("Z", "+00:00") }), "/createdAt"],
    ["a date in seconds", (p) => ({ ...p, createdAt: Math.floor(T0 / 1000) }), "/createdAt"],
    ["a date in another time zone", (p) => ({ ...p, createdAt: iso(2, 7 * 3_600_000) }), "/createdAt"],
    ["an empty token", (p) => ({ ...p, token: "" }), "/token"],
    ["another title next to them", (p) => ({ ...p, title: "b" }), "/title"],
  ])("still catches %s", (_, change, place) => {
    expect(places(compare((n) => ({ json: post(n) }), { json: change(post(2)) }))).toEqual([`body ${place}`]);
  });

  it("wants an id that comes back to be the same one, and two things to have two ids", () => {
    const ids = [0, 1, 2].map(() => randomUUID());
    const later = [0, 1, 2].map(() => randomUUID());
    const pass = (third: string, fourth: string): (string | undefined)[] => {
      const links = new Links();
      return ([[ids, ids[2]!], [ids, third], [later, fourth]] as const).map(([theirs, own], i) => compare((n) => ({ json: { id: theirs[n] } }), { json: { id: own } }, { links, request: { name: `r${i}` } }).differences[0]?.why);
    };
    expect(pass(ids[2]!, later[2]!)).toEqual([undefined, undefined, undefined]);
    expect(pass(randomUUID(), later[2]!)[1]).toBe("the original sends the value of /id of r0 again, the port sends another one");
    expect(pass(ids[2]!, ids[2]!)[2]).toBe("the original sends a new value here, the port repeats the one of /id of r0");
  });

  it("compares a list that the original sends in any order without its order", () => {
    const rows = (order: number[], n: number) => order.map((i) => ({ id: randomUUID(), name: `n${i}`, at: iso(n) }));
    const r = compare((n) => ({ json: rows(n === 0 ? [1, 2, 3] : [3, 1, 2], n) }), { json: rows([2, 3, 1], 2) });
    expect(r.differences).toEqual([]);
    expect(r.changing[0]).toEqual({ part: "body", place: "", kind: "the order of the items" });
    expect(places(compare((n) => ({ json: rows(n === 0 ? [1, 2, 3] : [3, 1, 2], n) }), { json: rows([2, 3, 4], 2) }))).not.toEqual([]);
    expect(compare((n) => ({ json: rows([1, 2, 3], n) }), { json: rows([1, 3, 2], 2) }).differences).toMatchObject([{ why: "the same 3 items in another order", asks: 19 }]);
  });

  it("reads an object whose keys are ids, and a list that changes its length", () => {
    const byId = (n: number, word = "a") => ({ [randomUUID()]: { n: 1, word }, [randomUUID()]: { n: 2, word } , total: n < 3 ? 2 : 0 });
    expect(compare((n) => ({ json: byId(n) }), { json: byId(2) }).differences).toEqual([]);
    expect(places(compare((n) => ({ json: byId(n) }), { json: byId(2, "b") }))).toContain("body /*/word");
    const some = (n: number, more = {}) => Array.from({ length: n }, (_, i) => ({ id: i, kind: "x", ...more }));
    expect(compare((n) => ({ json: some(n + 2) }), { json: some(7) }).differences).toEqual([]);
    expect(places(compare((n) => ({ json: some(n + 2) }), { json: some(7, { kind: 1 }) }))[0]).toBe("body /*/kind");
  });

  it.each<[string, (t: Date) => string, (t: Date) => string]>([
    ["of HTTP", (t) => t.toUTCString(), (t) => t.toISOString()],
    ["of a JavaScript Date", (t) => `${t.toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) (\S+) GMT$/, "$1 $3 $2 $4 $5")} GMT+0000 (Coordinated Universal Time)`, (t) => t.toUTCString()],
    ["of SQL", (t) => t.toISOString().slice(0, 19).replace("T", " "), (t) => t.toISOString().slice(0, 19)],
    ["with slashes", (t) => t.toLocaleString("en-US", { timeZone: "UTC" }), (t) => t.toLocaleString("en-GB", { timeZone: "UTC" })],
  ])("reads a date %s inside a sentence as one date", (_, form, other) => {
    const text = (n: number, f = form): Given => ({ text: `Saved on ${f(new Date(moment(n).at + 3))}, thank you` });
    const r = compare((n) => text(n), text(2));
    expect(r.differences).toEqual([]);
    expect(r.changing).toMatchObject([{ kind: expect.stringMatching(/^a date such as /) }]);
    expect(places(compare((n) => text(n), text(2, other)))).toEqual(["body"]);
  });

  it("reads a time without a zone as UTC or as local time, and says which side writes which", () => {
    const zone = vi.spyOn(Date.prototype, "getTimezoneOffset").mockReturnValue(-7 * 60);
    try {
      const at = (n: number, hours = 0): string => iso(n, hours * 3_600_000).slice(0, 19).replace("T", " ");
      const local = compare((n) => ({ json: { at: at(n, 7) } }), { json: { at: at(2, 7) } });
      expect(local.differences).toEqual([]);
      expect(local.changing[0]!.kind).toMatch(/^a date such as 2026-03-01 17:00:00 in local time$/);
      const why = (theirs: number, own: number): string | undefined => compare((n) => ({ json: { at: at(n, theirs) } }), { json: { at: at(2, own) } }).differences[0]?.why;
      expect(why(0, 7)).toBe("the time is 7 hours after the request, in the original it is at the time of the request: the port writes local time, the original UTC");
      expect(why(7, 0)).toBe("the time is at the time of the request, in the original it is 7 hours after the request: the original writes local time, the port UTC");
      expect(why(0, 2)).toBe("the time is 2 hours after the request, in the original it is at the time of the request");
      // Two runs in the same second show one time: it is a clock all the same.
      const m = moment(0);
      expect(compareAnswer({ request: request(), samples: [answer({ text: at(0, 7) }, m), answer({ text: at(0, 7) }, m)], moments: [m, m], port: answer({ text: at(2, 7) }, moment(2)), portMoment: moment(2), links: new Links(), ignore: NOTHING }).differences).toEqual([]);
    } finally {
      zone.mockRestore();
    }
  });

  it("checks the words around a changing part of a page and of a header", () => {
    const page = (n: number, word = "Hello") => `<html>\n<meta name="csrf" content="${randomBytes(18).toString("base64")}">\n<p>${word}</p>\n<i>${iso(n)}</i>\n</html>`;
    expect(compare((n) => ({ text: page(n) }), { text: page(2) }).differences).toEqual([]);
    expect(compare((n) => ({ text: page(n) }), { text: page(2, "Hallo") }).differences).toMatchObject([{ place: "line 3", original: "<p>Hello</p>", port: "<p>Hallo</p>" }]);
    const to = (path: string): Given => ({ status: 201, headers: { location: `http://localhost:{port}${path}/${randomUUID()}` } });
    expect(compare(() => to("/posts"), to("/posts")).differences).toEqual([]);
    expect(places(compare(() => to("/posts"), to("/post")))).toEqual(["header location"]);
  });

  it.each([
    ["end with the same letter", "buau7qySrecTefrAR7e58f+H", "Vfn2o46+26hVfiyTE58dxJ/H", "MaXkAeqpwE98835xYX0nIxUi"],
    ["have no digit", "lTepTqKnIhUAAPREOCAXcY/m", "HejzdGF/JzibwwNZukZntJCu", "3cm0rUuAVVjkcxR3cq2+Sz0M"],
  ])("takes two tokens for random that %s", (_, a, b, port) => {
    const page = (token: string): Given => ({ text: `<meta name="csrf" content="${token}">` });
    expect(compare((n) => page([a, b][n]!), page(port)).differences).toEqual([]);
  });

  it("takes no letter and no sign of a path for a part of the random id behind it", () => {
    const link = (folder: string, id: string): Given => ({ text: `<a href="/${folder}/${id}">` });
    // By chance the first two ids have neither - nor _.
    const ids = ["uQQjz4cJdsjTqikRuDLavg", "t23IIEikkccUwyqcYwmEeA"];
    expect(compare((n) => link("p", ids[n]!), link("p", "-DyMTk6r-hiDLCOYUivKSg")).differences).toEqual([]);
    expect(compare((n) => link("p", ids[n]!), link("q", "-DyMTk6r-hiDLCOYUivKSg")).differences).toHaveLength(1);
  });

  it("reads the claims of a JSON web token", () => {
    const part = (v: object): string => Buffer.from(JSON.stringify(v)).toString("base64url");
    const token = (n: number, more: object = {}) => {
      const iat = Math.floor(moment(n).at / 1000);
      return { json: { token: `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: 1, iat, exp: iat + 3600, ...more })}.${randomBytes(32).toString("base64url")}` } };
    };
    expect(compare((n) => token(n), token(2)).differences).toEqual([]);
    expect(compare((n) => token(n), token(2, { exp: Math.floor(moment(2).at / 1000) + 86_400 })).differences[0]!.why).toBe("exp in the token: the time is 24 hours after the request, in the original it is 60 minutes after the request");
    expect(compare((n) => token(n), token(2, { sub: "1" })).differences[0]!.why).toBe('sub in the token is "1", in the original it is 1');
  });

  it("does not hold the port to the original's own error texts, and lists them", () => {
    const r = compare(json({ error: "Unexpected token '}', \"{\"a\":}\" is not valid JSON" }), { json: { error: "invalid JSON" } });
    expect(r.differences).toEqual([]);
    expect(r.changing).toEqual([{ part: "body", place: "/error", kind: "a message of the original's own language", seen: { original: "Unexpected token '}', \"{\"a\":}\" is not valid JSON", port: "invalid JSON" } }]);
    expect(places(compare(json({ error: "Page index out of range" }), { json: { error: "no such page" } }))).toEqual(["body /error"]);
  });

  it("holds the port to the status and the headers of a framework's error page, not to its words", () => {
    const own = { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'", "x-content-type-options": "nosniff" };
    const page = (said: string) => (): Given => ({ status: 400, headers: { ...own, vary: "Origin" }, text: `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>${said}</pre>\n</body>\n</html>\n` });
    for (const said of ["Bad Request", "Cannot GET /none", "SyntaxError: Unexpected token"]) {
      const r = compare(page(said), { status: 400, headers: { vary: "Origin", allow: "GET" }, json: { error: "bad request" } });
      expect(r.differences).toEqual([]);
      expect(r.changing).toEqual([{ part: "body", place: "", kind: "an error page that the original's framework writes", seen: { original: said, port: '{"error":"bad request"}' } }]);
    }
    expect(places(compare(page("Bad Request"), { status: 400 }))).toEqual(["header vary"]);
    expect(places(compare(page("Bad Request"), { status: 422, headers: { vary: "Origin" } }))).toEqual(["status"]);
  });

  it("shows both values that stay the same and do not count, and no value that changes by itself", () => {
    const tag = (etag: string): Given => ({ headers: { etag } });
    expect(compare(() => tag('W/"588-74"'), tag('W/"588-73"'))).toMatchObject({ differences: [], changing: [{ part: "header etag", kind: "a version mark", seen: { original: 'W/"588-74"', port: 'W/"588-73"' } }] });
    expect(compare((n) => tag(`W/"${n}"`), tag('W/"9"')).changing).toEqual([{ part: "header etag", place: "", kind: "a version mark" }]);
    expect(compare(() => tag('W/"1"'), tag('W/"1"')).changing).toEqual([]);
    const cookie = (v: string): Given => ({ headers: { "set-cookie": `sid=${v}; HttpOnly` } });
    expect(compare(() => cookie("a1"), cookie("b2")).changing).toMatchObject([{ part: "cookie sid", seen: { original: "a1", port: "b2" } }]);
  });

  it("names a body that never ends as not compared", () => {
    const events: Given = { headers: { "content-type": "text/event-stream" } };
    const m = [moment(0), moment(1), moment(2)];
    const [a, b, c] = m.map((x) => ({ ...answer(events, x), events: true as const }));
    expect(compareAnswer({ request: request(), samples: [a!, b!], moments: m.slice(0, 2), port: c!, portMoment: m[2]!, links: new Links(), ignore: NOTHING }).notCompared).toEqual(["the body: server-sent events do not end"]);
  });
});

describe("the page of an error with its stack trace", () => {
  const trace = "\n    at expand ([PROJECT]\\lib\\server.js:12:9)\n    at Layer.handle (C:\\app\\node_modules\\router\\layer.js:95:5)\n    at node:internal/process/task_queues:95:5\n";
  const page = (text: string, status = 500): Given => ({ status, text, headers: { "content-type": "text/plain" } });
  it.each<[string, Given, Given, string[]]>([
    ["passes a port that sends the error alone", page(`Error: Unknown list x${trace}`), page("Error: Unknown list x"), []],
    ["passes a port with a trace of its own language", page(`Error: Unknown list x${trace}`), page("Error: Unknown list x\n\tat shop.Lists.expand(Lists.java:12)\n"), []],
    ["fails a port with another message", page(`Error: Unknown list x${trace}`), page("Error: no such list"), ["body"]],
    ["fails a port that sends nothing", page(`Error: Unknown list x${trace}`), page(""), ["body"]],
    ["takes any words for an error of the language itself", page(`TypeError: Cannot read properties of null (reading 'toString')${trace}`), page("internal error"), []],
    ["leaves out the trace in a JSON field, and not the message next to it", { status: 500, json: { message: "bad", stack: "Error: bad\n    at x ([PROJECT]/a.js:1:2)" } }, { status: 500, json: { message: "worse" } }, ["body /message"]],
  ])("%s", (_, original, port, found) => {
    const r = compare(() => original, port);
    expect(places(r)).toEqual(found);
    if (found[0] !== "body") expect(r.changing).toContainEqual(expect.objectContaining({ kind: "a stack trace of the original" }));
  });
});
