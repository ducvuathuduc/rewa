// `rewa http shadow`: the original answers the users, whatever the port does,
// and the report names each kind of difference once, without their data.

import { mkdtempSync, writeFileSync } from "node:fs";
import { type RequestListener, type Server, createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import { targetOf } from "../../src/rewa/http/proxy.js";
import { type Shadow, type ShadowOptions, type ShadowReport, startShadow } from "../../src/rewa/http/shadow.js";
import { routeText } from "../../src/rewa/http/shadow-worker.js";
import { removeTemp } from "../../src/temp.js";
import { run } from "../../src/toolkit-cli.js";
import { HTTP_COMMANDS } from "../../src/toolkit-cli/commands/http.js";

const servers: Server[] = [];
const shadows: Shadow[] = [];
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function serve(f: RequestListener): Promise<string> {
  const s = createServer(f);
  servers.push(s);
  await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(s.address() as { port: number }).port}`;
}
async function shadow(original: RequestListener, port: RequestListener, more: Partial<ShadowOptions> = {}): Promise<Shadow> {
  const s = await startShadow({ original: targetOf(await serve(original), "--to"), port: targetOf(await serve(port), "--copy-to"), listen: 0, ...more });
  shadows.push(s);
  return s;
}
const end = (s: Server): Promise<void> => new Promise((done) => (s.close(() => done()), s.closeAllConnections()));

afterEach(async () => {
  for (const s of shadows.splice(0)) await s.stop();
  for (const s of servers.splice(0)) await end(s);
});

/** A shop. `bug` lists the mistakes of its port; `orders` holds what was written. */
function shop(bug: readonly string[] = [], orders: string[] = []): RequestListener {
  const has = (name: string): boolean => bug.includes(name);
  return (req, res) => {
    const path = req.url!.split("?")[0]!;
    const json = (v: object, status = 200, headers = {}): void => void res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(v));
    if (req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (d) => chunks.push(d)).on("end", () => (orders.push(Buffer.concat(chunks).toString()), json({ id: orders.length }, 201)));
    } else if (path.startsWith("/quote/")) json({ price: has("type") ? "1234.5" : 1234.5, at: new Date().toISOString(), request: randomUUID() });
    else if (path.startsWith("/stock/")) path.endsWith("6") && has("status") ? json({ error: "none" }, 404) : json({ left: 3 });
    else if (path.startsWith("/users/")) json({ name: "Ada Lovelace", ...(has("missing") ? {} : { mail: "ada@example.com" }) });
    else if (path === "/tags") json(has("order") ? ["b", "a"] : ["a", "b"]);
    else if (path === "/page") res.writeHead(200, { "content-type": "text/html", ...(has("header") ? {} : { "x-total": "3" }), "content-encoding": "gzip" }).end(gzipSync("<p>one</p>\n<p>two</p>\n"));
    else json({ error: "not found" }, 404);
  };
}
/** Sends requests as many users at once; returns the texts of the answers. */
async function users(url: string, paths: readonly string[], atOnce = 10): Promise<string[]> {
  const left = [...paths];
  const out: string[] = [];
  await Promise.all(Array.from({ length: atOnce }, async () => {
    for (let p = left.shift(); p !== undefined; p = left.shift()) out.push(await (await fetch(url + p)).text());
  }));
  return out;
}
const lines = (r: ShadowReport): string[] => r.kinds.map((k) => `${k.route} ${k.part} ${k.place}: ${k.what}`).sort();
const PATHS = Array.from({ length: 2_000 }, (_, i) => [`/quote/${i}`, `/stock/${i}`, "/users/ada@example.com?token=s3cret", "/tags", "/page"][i % 5]!);

describe("live requests", () => {
  it("name each of five mistakes once, keep the data of the users out, and write only to the original", async () => {
    const [written, copied]: [string[], string[]] = [[], []];
    const said: string[] = [];
    const s = await shadow(shop([], written), shop(["type", "status", "missing", "order", "header"], copied), { log: (l) => said.push(l) });
    // Users who wait for their answers: the copies keep up with them.
    const answers = users(s.url, PATHS);
    for (let i = 0; i < 5; i++) await fetch(`${s.url}/orders`, { method: "POST", body: `order ${i}` });
    expect((await answers).filter((a) => a.includes("1234.5"))).toHaveLength(400);
    const r = await s.stop();
    expect(lines(r)).toEqual([
      "GET /page header x-total : missing in the port",
      "GET /quote/* body /price: the port sends a text, the original a number",
      "GET /stock/* status : original 200, port 404",
      "GET /tags body : the same 2 items in another order",
      "GET /users/* body /mail: missing in the port",
    ]);
    expect(said).toHaveLength(5);
    expect(r.counts).toMatchObject({ requests: 2_005, writes: 5, unsure: 0 });
    expect(r.counts.compared + r.counts.leftOut).toBe(2_000);
    expect(r.counts.compared).toBeGreaterThan(200);
    expect([written.length, copied.length]).toEqual([5, 0]);
    for (const secret of ["ada", "Ada", "s3cret", "1234.5"]) expect(JSON.stringify([r, said])).not.toContain(secret);
  });

  it("show no difference for ids, times and packed answers, and ask the port to write only when that is wanted", async () => {
    const [written, copied]: [string[], string[]] = [[], []];
    const s = await shadow(shop([], written), shop([], copied), { writes: true });
    await users(s.url, PATHS.slice(0, 50), 2);
    expect((await fetch(`${s.url}/orders`, { method: "POST", body: "one" })).status).toBe(201);
    const r = await s.stop();
    expect(lines(r)).toEqual([]);
    expect(r.counts).toEqual({ requests: 51, compared: 51, differing: 0, writes: 0, leftOut: 0, withoutBody: 0, unsure: 0 });
    expect(copied).toEqual(["one"]);
  });

  it("keep both values of the first difference when that is asked for", async () => {
    const s = await shadow(shop(), shop(["type"]), { keepBodies: true });
    await users(s.url, ["/quote/5", "/quote/6"], 1);
    expect((await s.stop()).kinds).toMatchObject([{ times: 2, example: { path: "/quote/5", original: "1234.5", port: '"1234.5"' } }]);
  });

  it("are answered at once while the port is slow, and as before when it is down", async () => {
    let port: Server | undefined;
    const s = await shadow((_, res) => res.end("ok"), (_, res) => void setTimeout(() => res.end("ok"), 1_000));
    port = servers.at(-1)!;
    const began = performance.now();
    expect(await users(s.url, Array.from({ length: 400 }, () => "/"), 4)).toEqual(Array.from({ length: 400 }, () => "ok"));
    expect(performance.now() - began).toBeLessThan(3_000);
    expect(s.report().counts.leftOut).toBeGreaterThan(100);
    await end(port);
    expect(await users(s.url, ["/", "/"], 1)).toEqual(["ok", "ok"]);
    for (let i = 0; i < 100 && s.report().kinds.length === 0; i++) await sleep(50);
    expect(s.report().kinds[0]).toMatchObject({ route: "GET /", part: "answer", what: expect.stringMatching(/^original 200, port the connection ended without an answer/) });
  });

  it("get the bytes and headers of the original, while they come", async () => {
    let finish: (() => void) | undefined;
    const s = await shadow((_, res) => {
      if (finish !== undefined) return void res.end("first last");
      res.sendDate = false;
      res.writeHead(200, "Fine", [["X-Name", "a"], ["Set-Cookie", "a=1"], ["Set-Cookie", "b=2"]] as never);
      res.write("first ");
      finish = () => res.end("last");
    }, (_, res) => res.end());
    const res = await fetch(s.url);
    expect([res.status, res.statusText, res.headers.get("x-name"), res.headers.getSetCookie(), res.headers.get("date")]).toEqual([200, "Fine", "a", ["a=1", "b=2"], null]);
    const reader = res.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe("first ");
    finish!();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe("last");
  });
});

it.each([
  ["GET", "/users/ada@example.com/posts/17?token=a", "GET /users/*/posts/*"],
  ["GET", "/api/v2/order-items/9f8e7d6c5b4a", "GET /api/v2/order-items/*"],
  ["HEAD", "/files/report.pdf", "HEAD /files/report.pdf"],
])("a route holds no name and no id: %s %s", (method, path, route) => {
  expect(routeText(method, path)).toBe(route);
});

describe("rewa http shadow", () => {
  let work: string;
  beforeAll(() => {
    work = mkdtempSync(join(tmpdir(), "rewa-http-shadow-"));
  });
  afterAll(() => removeTemp(work));
  const cli = (argv: string[]): { said: { out: string; err: string }; code: Promise<number> } => {
    const said = { out: "", err: "" };
    return { said, code: run(["http", "shadow", ...argv], { out: (t) => (said.out += t), err: (t) => (said.err += t) }, REWA, () => "0", { commands: HTTP_COMMANDS, context: { cwd: work } }) };
  };

  it("reports until Ctrl+C, prints the report again, and starts both servers of a configuration", async () => {
    expect(await cli(["--report"]).code).toBe(3);
    // Both servers are one program; the port has a mistake.
    writeFileSync(join(work, "server.mjs"), `import { createServer } from "node:http";\ncreateServer((req, res) => res.writeHead(200, { "content-type": "application/json" }).end(process.env.BUG ? '{"n":2}' : '{"n":1}')).listen(Number(process.env.PORT), "127.0.0.1");\n`);
    const side = (BUG: string) => ({ run: ["node", "server.mjs"], env: { PORT: "{port}", BUG } });
    writeFileSync(join(work, "rewa.http.json"), JSON.stringify({ schema: "rewa.http/1", source: side(""), candidate: side("1"), requests: "requests.jsonl" }));
    const { said, code } = cli(["--listen", "0"]);
    while (!said.out.includes("Listening on ")) await sleep(20);
    const url = /Listening on (\S+)/.exec(said.out)![1]!;
    expect(await (await fetch(`${url}/count`)).text()).toBe('{"n":1}');
    await fetch(`${url}/count`, { method: "POST" });
    while (said.err === "") await sleep(20);
    expect(said.err).toBe("New difference: GET /count   body /n   another value\n");
    process.emit("SIGINT");
    expect(await code).toBe(1);
    const report = said.out.slice(said.out.indexOf("✗"));
    expect(report.replace(/first at \S+/, "first at T")).toBe(`✗ 1 of 1 compared request differs, in 1 way

✗ GET /count   body /n   another value
    1 time, first at T

! 1 request can change data, so the port did not get it. When the port has data of its own, add --writes.

Next: add a request for each route above to requests.jsonl, then run rewa http check. It shows both
values and repeats them while you repair the port.
Everything: .rewa/last/http-shadow.json
`);
    const again = cli(["--report"]);
    expect(await again.code).toBe(1);
    expect(again.said.out).toBe(report.replace(/Everything.*\n/, ""));
  });

  it("says what to start when nothing answers", async () => {
    const { said, code } = cli(["--to", await serve(shop()), "--copy-to", "http://127.0.0.1:1"]);
    expect(await code).toBe(3);
    expect(said.err).toContain("nothing answers at http://127.0.0.1:1. Start the port there first, then run this command again");
  });
});
