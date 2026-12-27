// The requests that nobody recorded: which ones REWA makes, and the mistakes
// that only they show. Original and port are one small server; BUG gives the
// port one mistake. Without it both sides must pass, whatever changes by itself.

import { cpSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckOptions, type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import type { Answer } from "../../src/rewa/http/client.js";
import { type HttpRequest, parseRequest } from "../../src/rewa/http/config.js";
import { type Extra, makeExtras, withExtras } from "../../src/rewa/http/extra.js";
import type { SideRun } from "../../src/rewa/http/run.js";
import { removeTemp } from "../../src/temp.js";

const request = (r: object): HttpRequest => parseRequest(JSON.stringify(r), "line");
/** A run in which every request got the status given for it, 200 if none is. */
const ran = (statuses: readonly number[]): SideRun => ({
  side: "source", moments: [], skipped: new Map(), crashes: [], ended: new Map(), files: new Map(), startMs: 0,
  answers: statuses.map((status): Answer => ({ status, statusText: "", headers: [["content-type", "application/json"]], body: Buffer.from('{"id":7}'), at: 0, ms: 1 })),
});
const make = (requests: readonly HttpRequest[], n: number, { seed = 1, statuses = requests.map(() => 200), ignore = [] as string[] } = {}): Extra[] => makeExtras(requests, ran(statuses), n, seed, ignore);
const words = (list: readonly Extra[]): string[] => list.map((e) => `${e.request.name} ${e.extra}`);

describe("the choice", () => {
  const fields = { title: "a", body: "b", author: "c", mood: "d", place: "e", stars: 1, due: "2026-12-27" };
  const requests = [
    ...Array.from({ length: 12 }, (_, i) => request({ name: `page ${i}`, path: `/posts?page=${i}` })),
    request({ name: "refused", method: "POST", path: "/posts", json: { ...fields, title: "" } }),
    request({ name: "create", method: "POST", path: "/posts", json: fields, save: { id: "/id" } }),
    request({ name: "change", method: "PATCH", path: "/posts/{{id}}", json: { title: "b" } }),
  ];
  const statuses = requests.map((r) => (r.name === "refused" ? 422 : 200));

  it("is the same for the same seed, another one for another seed, and a smaller number takes the first ones", () => {
    const all = words(make(requests, 80));
    expect(words(make(requests, 80))).toEqual(all);
    expect(words(make(requests, 80, { seed: 2 }))).not.toEqual(all);
    expect(words(make(requests, 40))).toEqual(all.slice(0, 40));
  });

  it("tries every field before one of them twice, and begins with requests that the original took", () => {
    const missing = make(requests, 1_000, { statuses }).filter((e) => e.kind === "a missing field").map((e) => `${e.request.name} ${e.extra}`);
    expect(missing).toHaveLength(14);
    expect(missing.slice(0, 8).sort()).toEqual([...Object.keys(fields).map((f) => `create without ${f}`), "change without title"].sort());
    expect(missing.slice(8).every((m) => m.startsWith("refused "))).toBe(true);
  });

  it("tries other routes before one of them twice", () => {
    const unknown = make(requests, 1_000, { statuses }).filter((e) => e.kind === "another method").slice(0, 4);
    expect(new Set(unknown.map((e) => e.route)).size).toBeGreaterThan(1);
  });

  it("makes no request of a kind that is left out, and names the kinds for a wrong word", () => {
    expect(make(requests, 1_000, { ignore: ["a long text"] }).filter((e) => e.kind === "a long text")).toEqual([]);
    expect(() => make(requests, 1, { ignore: ["long texts"] })).toThrow(/"long texts" is no kind of extra request\. The kinds: a missing field, .*a long text/);
  });

  it("replaces a day by one that does not exist", () => {
    const [e] = make(requests, 1_000, { statuses }).filter((x) => x.kind === "a date that does not exist");
    expect((e!.request.body as { json: typeof fields }).json).toMatchObject({ title: "a", due: "2026-02-30" });
  });
});

describe("a login that is not the right one", () => {
  const sent = (headers: Record<string, string>): (string | undefined)[] => {
    const all = make([request({ name: "me", path: "/me", headers })], 1_000);
    return ["a wrong login", "a changed login", "without the login"].map((kind) => JSON.stringify(all.find((e) => e.kind === kind)?.request.headers));
  };
  const basic = (text: string): string => `Basic ${Buffer.from(text).toString("base64")}`;

  it.each<[string, Record<string, string>, object, object]>([
    ["a saved token", { authorization: "Bearer {{token}}" }, { authorization: "Bearer wrong" }, { authorization: "Bearer {{token}}0000" }],
    ["a key", { "x-api-key": "k1" }, { "x-api-key": "wrong" }, { "x-api-key": "k10000" }],
    ["a password", { authorization: basic("ada:love") }, { authorization: basic("ada:wrong") }, { authorization: basic("ada:love0000") }],
    ["a saved cookie next to another one", { cookie: "theme=dark; sid={{sid}}" }, { cookie: "theme=dark; sid=wrong" }, { cookie: "theme=dark; sid={{sid}}0000" }],
    ["a cookie that ends with =", { cookie: "sid=YWRh==" }, { cookie: "sid=wrong" }, { cookie: "sid=YWRh==0000" }],
  ])("%s", (_, headers, wrong, changed) => {
    expect(sent(headers)).toEqual([JSON.stringify(wrong), JSON.stringify(changed), "{}"]);
  });
});

describe("requests that go out once more", () => {
  const login = { authorization: "Bearer {{t}}" };
  const requests = [
    request({ name: "login", method: "POST", path: "/login", json: {}, save: { t: "/id" } }),
    request({ name: "me", path: "/me", headers: login }),
    request({ name: "delete", method: "DELETE", path: "/posts/4", headers: login }),
    request({ name: "log out", method: "POST", path: "/logout", headers: login }),
    request({ name: "list", path: "/posts", restart: true }),
  ];
  /** The recorded names in order, each with the ones that follow it. */
  const order = (list: readonly HttpRequest[]): string[][] => {
    const out: string[][] = [];
    for (const s of withExtras(list, make(list, 1_000).filter((e) => /^a (?:read|write) at the end$/.test(e.kind)))) {
      if (s.extra === undefined) out.push([s.request.name]);
      else out.at(-1)!.push(`${s.request.name} ${s.extra}`);
    }
    return out.map(([name, read, ...writes]) => [name!, ...(read === undefined ? [] : [read]), ...writes.sort()]);
  };

  it("stand behind the last request, and before a restart that ends all logins", () => {
    expect(order(requests)).toEqual([
      ["login"], ["me"], ["delete"],
      ["log out", "me again before the restart", "delete again before the restart", "login again before the restart"],
      ["list", "me again at the end", "delete again at the end", "log out again at the end", "login again at the end"],
    ]);
    expect(order(requests.slice(0, 4))).toEqual([["login"], ["me"], ["delete"], ["log out", "me again at the end", "delete again at the end", "login again at the end"]]);
  });

  it("begin with a read that needs the login", () => {
    expect(words(make(requests, 1_000).filter((e) => e.kind === "a read at the end"))[0]).toBe("me again before the restart");
  });
});

describe("a port", () => {
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "rewa-http-extra-"));
  });
  afterAll(() => removeTemp(work));

  /** The fixture with the clock given; one record serves all its ports. */
  async function check(clock: string, bug: string, options: HttpCheckOptions = {}): Promise<HttpCheckResult> {
    const dir = join(work, clock);
    if (!existsSync(dir)) cpSync(join(__dirname, "../fixtures/http/notes"), dir, { recursive: true });
    const side = (BUG: string): object => ({ run: ["node", "server.mjs"], env: { PORT: "{port}", CLOCK: clock, BUG } });
    const config = join(dir, "rewa.http.json");
    // The record holds as long as the original's own entry stays the same.
    writeFileSync(config, JSON.stringify({ schema: "rewa.http/1", source: side(""), candidate: side(bug), requests: "requests.jsonl" }));
    return checkHttp(config, options);
  }

  it.each(["milliseconds", "seconds"])("without a mistake passes, although ids, times in %s, the order of copies and the lines of the report change", async (clock) => {
    const r = await check(clock, "", { extra: 100 });
    expect(r.differences).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", counts: { requests: 10, differing: 0, differingExtra: 0 } });
    expect(r.changing.map((c) => c.kind)).toEqual(expect.arrayContaining(["the order of the items", "the order of the lines"]));
  });

  // Mistakes that do not hide one another go into one port, because each check starts six servers and more.
  it.each<[bugs: string, extra: number, found: [request: string, part: string, original: string | RegExp, port: string | RegExp][]]>([
    ["upper report", 0, [
      ["create", "body /id", /^"[-0-9a-f]+"$/, /^"[-0-9A-F]+"$/],
      ["report", "body line 2", "2 in all", "3 in all"],
    ]],
    ["unsigned logout photo long", 300, [
      ["me with a changed end of the login", "status", /^401 /, /^200 /],
      ["me again at the end", "status", /^401 /, /^200 /],
      ["photo without a body", "status", /^400 /, /^200 /],
      ["create with title of 1001 letters", "status", /^422 /, /^201 /],
    ]],
    ["bytes huge count", 300, [
      ["create with title of 120 letters é", "status", /^201 /, /^422 /],
      ["create with stars huge", "status", /^500 /, /^201 /],
      ["create again at the end", "body /number", /^\d+$/, /^\d+$/],
    ]],
  ])("with the mistakes %s", async (bugs, extra, found) => {
    const r = await check("milliseconds", bugs, { extra });
    expect(r.decision).toBe("failed");
    for (const [name, part, original, port] of found) {
      const d = r.differences.find((x) => x.requests.includes(name) && `${x.part} ${x.place}`.trimEnd() === part);
      expect(d, `${name} ${part} in ${JSON.stringify(r.differences.map((x) => [x.requests, x.part, x.place]))}`).toBeDefined();
      expect(d!.original).toMatch(original);
      expect(d!.port).toMatch(port);
    }
  });

  it.each(["milliseconds", "seconds"])("with a time that it forgets or renews, in %s", async (clock) => {
    const whys = async (bug: string): Promise<string[]> => (await check(clock, bug, { extra: 0 })).differences.map((d) => `${d.requests[0]} ${d.place}: ${d.why}`);
    expect((await whys("touch"))[0]).toBe("change /updatedAt: the original sends a new time here, the port repeats the one of /createdAt of create");
    expect((await whys("renew"))[0]).toBe("change /createdAt: the original sends the value of /createdAt of create again, the port sends another one");
  });
});
