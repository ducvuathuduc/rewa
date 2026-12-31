// The requests that nobody recorded: which ones REWA makes, and the mistakes
// that only they show. Original and port are one small server; BUG gives the
// port one mistake. Without it both sides must pass, whatever changes by itself.

import { cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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
  side: "source", moments: [], skipped: new Map(), crashes: [], ended: new Map(), broken: new Map(), files: new Map(), startMs: 0,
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

  it("puts numbers at the edge and rare letters where a request has numbers or letters", () => {
    const list = make([
      request({ name: "bytes", path: "/bytes/16" }),
      request({ name: "delay", path: "/drip?delay=1&name=ada" }),
      request({ name: "note", method: "POST", path: "/notes", json: { title: "milk", count: 3 } }),
      request({ name: "text", method: "POST", path: "/text", headers: { "content-type": "text/plain" }, text: "hello 42" }),
      request({ name: "user", path: "/users/ada" }),
    ], 5_000);
    const edge = list.filter((e) => e.kind === "a number at the edge");
    const paths = edge.filter((e) => e.request.name === "bytes").map((e) => e.request.path);
    for (const x of ["0", "65536", "2147483648", "9007199254740993", "9223372036854775808", "99999999999999999999", "1e21", "1e-7", "1e999", "3.7"]) expect(paths).toContain(`/bytes/${x}`);
    expect(paths).toContain(`/bytes/${encodeURIComponent("٣")}`);
    expect(paths.some((p) => p.endsWith("7".repeat(400)))).toBe(true);
    expect(paths.some((p) => p.endsWith("7".repeat(4_301)))).toBe(true);
    expect(edge.filter((e) => e.request.name === "delay").map((e) => e.request.path)).toContain("/drip?delay=1e21&name=ada");
    const bodies = (name: string, kind: string): string[] => list.filter((e) => e.kind === kind && e.request.name === name).map((e) => {
      const body = e.request.body as { json?: unknown; text?: string };
      return body.json === undefined ? body.text! : JSON.stringify(body.json);
    });
    expect(bodies("note", "a number at the edge")).toContain('{"title":"milk","count":1e21}');
    expect(bodies("note", "a number at the edge")).toContain('{"title":"milk","count":٣}');
    expect(bodies("text", "a number at the edge")).toContain("hello 1e21");
    const rare = list.filter((e) => e.kind === "special letters" || e.kind === "special letters in the path");
    const encoded = encodeURIComponent("İßǅ");
    expect(rare.some((e) => e.request.name === "bytes" && e.request.path.includes(encoded))).toBe(true);
    expect(rare.some((e) => e.request.name === "delay" && e.request.path.includes(`name=${encoded}`))).toBe(true);
    expect(rare.some((e) => e.request.name === "note" && bodies("note", "special letters").some((b) => b.includes("İßǅ")))).toBe(true);
    expect(rare.some((e) => e.request.name === "text" && bodies("text", "special letters").some((b) => b.includes("İßǅ")))).toBe(true);
    expect(rare.some((e) => e.request.name === "user" && e.request.path.includes(encoded))).toBe(true);
  });
});

describe("data and headers that break programs", () => {
  const extras = (r: object, headers: [string, string][] = []): Extra[] => {
    const run = ran([200]);
    run.answers[0]!.headers.push(...headers);
    return makeExtras([request(r)], run, 1_000, 1);
  };
  const of = (kind: string, list: readonly Extra[]): Extra[] => list.filter((e) => e.kind === kind);

  it("are tried in every field of a body", () => {
    const list = extras({ method: "POST", path: "/posts", json: { title: "a", stars: 1 } });
    const bodies = (kind: string): string[] => of(kind, list).map((e) => JSON.stringify((e.request.body as { json: unknown }).json)).sort();
    expect(bodies("a number out of range")).toEqual(['{"title":"a","stars":1e999}']);
    expect(bodies("half of an emoji")).toEqual(['{"title":"a\\ud83d","stars":1}']);
    expect(bodies("200 nested lists")[0]).toHaveLength(200 * 2 + 2 + '{"title":,"stars":1}'.length);
    expect(bodies("a field with a special name")).toEqual(['{"title":"a","stars":1,"__proto__":{"a":1}}', '{"title":"a","stars":1,"constructor":"a"}', '{"title":"a","stars":1,"length":4}', '{"title":"a","stars":1,"toString":"a"}']);
  });

  it("are standard headers only where the answer shows that the server uses them", () => {
    const names = (headers: [string, string][]): string[] => [...new Set(of("a standard header with an edge value", extras({ path: "/a.css" }, headers)).flatMap((e) => Object.keys(e.request.headers)))].sort();
    expect(names([])).toEqual([]);
    expect(names([["accept-ranges", "bytes"], ["etag", '"1"'], ["last-modified", "x"], ["vary", "Accept-Encoding"]])).toEqual(["accept-encoding", "if-modified-since", "if-none-match", "range"]);
  });

  it("are the own headers of a request twice, but no login", () => {
    const list = extras({ method: "POST", path: "/posts/1", json: {}, headers: { "x-http-method-override": "PATCH", authorization: "Bearer x", "x-api-key": "k" } });
    expect(of("the same header twice", list).map((e) => e.request.twice)).toEqual([{ "x-http-method-override": "PUT" }]);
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

describe("forms that few people send", () => {
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "rewa-http-forms-"));
    const put = (path: string, text: string): void => writeFileSync(join(work, path), text);
    mkdirSync(join(work, "data"));
    put("data/page.html", "<p>page</p>");
    put("server.mjs", SERVER);
    put("requests.jsonl", ['{"name":"list","path":"/items?title_like=ap"}', '{"name":"create","method":"POST","path":"/items","json":{"title":"apple"}}', '{"name":"read","path":"/items/1"}', '{"name":"page","path":"/page.html"}', '{"name":"delete","method":"DELETE","path":"/owners/7"}', '{"name":"all","path":"/items"}', '{"name":"in English","path":"/items/2","headers":{"x-lang":"en"}}'].join("\n"));
  });
  afterAll(() => removeTemp(work));

  /** Items with a filter, an id in the path, files and owners whose items go with them. BUG is the one mistake of the port. */
  const SERVER = `import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { posix } from "node:path";
const bug = (name) => process.env.BUG === name;
let items = [{ id: 1, title: "apple", ownerId: 7, meta: { open: true } }, { id: 2, title: "pear", ownerId: 8, meta: { open: false } }];
const matches = (v, text) => { try { return new RegExp(text).test(v); } catch { return false; } };
const fits = (item, [name, value]) => {
  if (name === "title_like") { if (bug("pattern") && value.includes("(?=")) throw new Error("look-around is not supported"); return matches(item.title, value); }
  const keys = name.split(/[[\\].]+/).filter((k) => k !== "");
  if (keys[0] !== "meta" || (bug("nested") && name.includes("["))) return true;
  return String(item.meta?.[keys[1]]) === value;
};
const answer = (method, path, query, body) => {
  // As the library of Go does: a broken path never reaches the program.
  if (bug("early") && /%(?![0-9a-f]{2})/i.test(path)) return [404, "Not here"];
  const id = path.split("/").filter((p) => p !== "")[1];
  if (/^\\/owners\\//.test(path) && method === "DELETE") {
    if (bug("null")) items = items.filter((i) => i.ownerId != null && String(i.ownerId) !== id);
    else items = items.filter((i) => (i.ownerId === undefined ? true : i.ownerId.toString() !== id));
    return [200, {}];
  }
  if (method === "GET" && /^\\/items\\/?$/.test(path)) return [200, items.filter((i) => [...query].every((q) => fits(i, q)))];
  if (method === "GET" && (bug("slash") ? /^\\/items\\/[^/]+$/ : /^\\/+items\\/+[^/]+$/).test(path)) {
    let plain = id;
    try { plain = decodeURIComponent(id); } catch { return bug("percent") ? [200, items[0]] : [400, { error: "bad path" }]; }
    return [404, { error: "no " + (bug("letters") ? id : plain) }].map((x, n) => { const item = items.find((i) => String(i.id) === plain); return item === undefined ? x : [200, item][n]; });
  }
  if (method === "POST" && path === "/items") {
    const item = { id: items.length + 10, ownerId: 9, ...body };
    items.push(item);
    return [201, item, { location: "/items/" + (bug("location") ? String(item.id).replaceAll(" ", "+") : encodeURIComponent(item.id)) }];
  }
  if (method === "GET" && path.endsWith(".html")) {
    const at = bug("parent") ? path.split("/").at(-1) : posix.normalize("." + decodeURIComponent(path));
    if (at.startsWith("..")) return [403, { error: "forbidden" }];
    if (at === "page.html") return [200, readFileSync("data/page.html", "utf8")];
  }
  return [404, { error: "not found" }];
};
createServer((req, res) => {
  let text = "";
  req.on("data", (d) => (text += d)).on("end", () => {
    const [path, query = ""] = req.url.split("?", 2).length === 2 ? [req.url.slice(0, req.url.indexOf("?")), req.url.slice(req.url.indexOf("?") + 1)] : [req.url];
    let said;
    try {
      said = answer(req.method, path, new URLSearchParams(query), text === "" ? {} : JSON.parse(text));
    } catch (e) {
      said = [500, { error: "internal error" }];
    }
    const [status, body, headers = {}] = said;
    if (bug("ascii") && Object.values(req.headers).some((v) => /[^\\x20-\\x7e]/.test(v))) return req.socket.destroy();
    if (req.headers["x-lang"] !== undefined) headers["content-language"] = bug("last") ? req.headers["x-lang"].split(", ").at(-1) : req.headers["x-lang"].split(", ")[0];
    res.writeHead(status, { "content-type": typeof body === "string" ? "text/html" : "application/json", ...headers }).end(typeof body === "string" ? body : JSON.stringify(body));
  });
}).listen(process.env.PORT, "127.0.0.1");
`;
  const check = (bug: string): Promise<HttpCheckResult> => {
    const side = (BUG: string): object => ({ run: ["node", "server.mjs"], env: { PORT: "{port}", BUG } });
    writeFileSync(join(work, "rewa.http.json"), JSON.stringify({ schema: "rewa.http/1", source: side(""), candidate: side(bug), fresh: ["data"], requests: "requests.jsonl" }));
    return checkHttp(join(work, "rewa.http.json"), { extra: 100 });
  };

  it("leave a right port right", async () => {
    const r = await check("");
    expect(r.differences).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", counts: { requests: 7, leftOut: 0 } });
  });

  it("are refused by each library in its own way", async () => {
    const r = await check("early");
    expect(r.differences).toEqual([]);
    expect(r.changing).toContainEqual(expect.objectContaining({ part: "status", kind: "neither side takes it, each library in its own way" }));
  });

  // Each port is wrong in one form only.
  it.each<[bug: string, request: RegExp, original: RegExp, port: RegExp]>([
    ["nested", /^all with meta\[open\]=false$/, /^1 item$/, /^\d+ items$/],
    ["pattern", /^list with title_like as the pattern \(\?=a\)$/, /^200 /, /^500 /],
    ["slash", /^(?:read|list|all) with a doubled slash$/, /^200 /, /^404 /],
    ["percent", /with (?:the id %zz|\/%zz at the end)$/, /^400 /, /^200 /],
    ["letters", /with the id as ٣|with (?:the id|\/)a?.*%/, /no (?:a(?:\/b| bé)|٣)/, /no (?:a%2|%D9%A3)/],
    ["location", /^create with the id a bé\/c$/, /^\/items\/a%20b%C3%A9%2Fc$/, /^\/items\/a\+bé\/c$/],
    ["parent", /^page with \//, /^(?:200|403) /, /^(?:200|403) /],
    ["null", /^delete$/, /^500 /, /^200 /],
    ["ascii", / with (?:x-note|user-agent): café$/, /^200 /, /^the connection ended without an answer/],
    ["last", /^in English with x-lang twice$/, /^en$/, /^b$/],
  ])("find the port that is wrong with %s", async (bug, request, original, port) => {
    const r = await check(bug);
    expect(r.decision).toBe("failed");
    // Nothing that was recorded shows the mistake. After the item without an owner, the original cannot delete one any more.
    if (bug !== "null") expect(r.counts.differing).toBe(0);
    const d = r.differences.find((x) => x.requests.some((q) => request.test(q)));
    expect(d, JSON.stringify(r.differences.map((x) => [x.requests, x.part, x.place, x.original, x.port]))).toBeDefined();
    if (original !== null) expect(d!.original).toMatch(original);
    if (port !== null) expect(d!.port).toMatch(port);
  });
});

describe("numbers at the edge and rare letters", () => {
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "rewa-http-edges-"));
    cpSync(join(__dirname, "../fixtures/http/edges"), work, { recursive: true });
  });
  afterAll(() => removeTemp(work));

  /** The edges fixture with the mistake of the port; both sides are the same server. */
  const check = (bug: string, extra = 1_000): Promise<HttpCheckResult> => {
    const side = (BUG: string): object => ({ run: ["node", "server.mjs"], env: { PORT: "{port}", BUG } });
    writeFileSync(join(work, "rewa.http.json"), JSON.stringify({ schema: "rewa.http/1", source: side(""), candidate: side(bug), requests: "requests.jsonl" }));
    return checkHttp(join(work, "rewa.http.json"), { extra });
  };

  it("leaves a right port right", async () => {
    const r = await check("");
    expect(r.differences).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", counts: { requests: 6, leftOut: 0 } });
  });

  it.each<[bug: string, request: RegExp, original: RegExp | null, port: RegExp | null]>([
    ["parse", /^bytes with the id as 1e21$/, null, null],
    ["bits", /^bytes with the id as 2147483648$/, /2147483648/, /-2147483648/],
    ["arabic", /^bytes with the id as ٣, the 3 of another script$/, /NaN/, /^3$/],
    ["arabic", /^note with count as ٣, the 3 of another script$/, /^400 /, /^201 /],
    ["upper", /^user with the id İßǅ$/, /İSSǄ/, /İßǄ/],
    ["trim", /^user with the id the signs U\+0085, U\+2028 and U\+FEFF$/, /\u0085/, /XYZX/],
  ])("catches the port that is wrong with %s", async (bug, request, original, port) => {
    const r = await check(bug);
    expect(r.decision).toBe("failed");
    const d = r.differences.find((x) => x.requests.some((q) => request.test(q)));
    expect(d, JSON.stringify(r.differences.map((x) => [x.requests, x.part, x.place, x.original, x.port]))).toBeDefined();
    if (original !== null) expect(d!.original).toMatch(original);
    if (port !== null) expect(d!.port).toMatch(port);
  });
});
