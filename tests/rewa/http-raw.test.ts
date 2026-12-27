// What a requests file says about the connection: a request as its bytes, a
// header that comes several times, and whether the server closes. The port is
// a server on plain sockets; WAY names its mistake.

import { mkdtempSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import { type Answer, send } from "../../src/rewa/http/client.js";
import { parseRequest } from "../../src/rewa/http/config.js";
import { checkText } from "../../src/rewa/http/report.js";
import { outgoing } from "../../src/rewa/http/run.js";
import { removeTemp } from "../../src/temp.js";

const ORIGINAL = `import { createServer } from "node:http";
createServer((q, s) => s.writeHead(200, { "content-type": "text/plain" }).end((q.headers["accept-encoding"] ?? "nothing") + " " + (q.headers.cookie ?? ""))).listen(process.env.PORT, "127.0.0.1");
`;
const PORT = `import { createServer } from "node:net";
const is = (way) => process.env.WAY === way;
createServer((s) => {
  let text = "";
  s.on("error", () => {}).on("data", (d) => {
    text += d.toString("latin1");
    for (let end; (end = text.indexOf("\\r\\n\\r\\n")) !== -1; text = text.slice(end + 4)) {
      const [first, ...lines] = text.slice(0, end).split("\\r\\n");
      const all = lines.map((l) => l.split(/: ?(.*)/s));
      const values = (name) => all.filter(([n]) => n.toLowerCase() === name).map(([, v]) => v);
      const old = first.endsWith("HTTP/1.0");
      const bad = !/^GET \\/\\S* HTTP\\/1\\.[01]$/.test(first) || (!old && values("host").length === 0 && !is("host"));
      const packs = is("first") ? values("accept-encoding").slice(0, 1) : values("accept-encoding");
      const body = bad ? "" : (packs.join(", ") || "nothing") + " " + values("cookie").join("; ");
      const close = bad || old || values("connection").includes("close");
      s.write("HTTP/1.1 " + (bad ? "400 Bad Request" : "200 OK") + "\\r\\n" + (bad ? "" : "Content-Type: text/plain\\r\\n") + "Content-Length: " + body.length + "\\r\\n\\r\\n" + body);
      if (close && !is("open")) return s.end();
    }
  });
}).listen(process.env.PORT, "127.0.0.1");
`;

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-raw-"));
  writeFileSync(join(work, "server.mjs"), ORIGINAL);
  writeFileSync(join(work, "port.mjs"), PORT);
  writeFileSync(join(work, "requests.jsonl"), [
    { name: "plain", path: "/a" },
    { name: "lists", path: "/a", headers: { "Accept-Encoding": ["br", "gzip", "zstd"], cookie: "a=1" } },
    { name: "old", raw: "GET /a HTTP/1.0\r\n\r\n" },
    { name: "two", raw: "GET /a HTTP/1.1\r\nHost: x\r\nCookie: a=1\r\n\r\nGET /b HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n" },
    { name: "no host", raw: "GET /a HTTP/1.1\r\n\r\n" },
    { name: "stays", raw: "GET /a HTTP/1.1\r\nHost: x\r\n\r\n" },
  ].map((r) => `${JSON.stringify(r)}\n`).join(""));
});
afterAll(() => removeTemp(work));

const check = (WAY: string): Promise<HttpCheckResult> => {
  const env = { PORT: "{port}" };
  const config = join(work, "rewa.http.json");
  writeFileSync(config, JSON.stringify({ schema: "rewa.http/1", source: { run: ["node", "server.mjs"], env }, candidate: { run: ["node", "port.mjs"], env: { ...env, WAY } }, requests: "requests.jsonl" }));
  return checkHttp(config, { extra: 0 });
};
const told = (r: HttpCheckResult): string[] => r.differences.map((d) => `${d.requests.join(", ")}: ${d.part}   ${d.original} | ${d.port}`);

describe("a port on plain sockets", () => {
  it("passes when it is right", async () => {
    const r = await check("");
    expect(told(r)).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", counts: { requests: 6, compared: 6 } });
  });

  it.each([
    ["open", "old, two, no host: connection   closed behind the answer | left open"],
    ["host", "no host: status   400 | 200 nothing"],
    ["first", "lists: body   br, gzip, zstd a=1 | br a=1"],
  ])("is found when it is wrong with %s", async (way, first) => {
    const r = await check(way);
    expect(told(r)).toEqual([first]);
    if (way === "open") expect(checkText(r, { cwd: work, paint: (_, t) => t, saved: false })).toContain("✗ old   GET /a HTTP/1.0\n    connection   original closed behind the answer, port left open");
  });
});

describe("the bytes of an answer", () => {
  let server: Server;
  let say: (string | Buffer)[] = [];
  let ends = true;
  beforeAll(() => new Promise<void>((up) => {
    server = createServer((s) => {
      s.on("error", () => undefined).once("data", () => {
        for (const part of say) s.write(part);
        if (ends) s.end();
      });
    }).listen(0, "127.0.0.1", up);
  }));
  afterAll(() => server.close());

  const ask = (parts: (string | Buffer)[], more: { stays?: true; raw?: string } = {}): Promise<Answer> => {
    [say, ends] = [parts, more.stays !== true];
    return send(outgoing(parseRequest(JSON.stringify({ raw: more.raw ?? "GET / HTTP/1.1\r\n\r\n" }), "x"), new Map()), { host: "127.0.0.1", port: (server.address() as { port: number }).port, timeoutMs: 1_500, bodyBytes: 1_000 });
  };
  const text = (a: Answer): unknown[] => [a.status, a.body.toString(), a.closed, a.failure?.kind];

  it("are read by their length, in chunks or to the end of the connection", async () => {
    expect(text(await ask(["HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nab"], { stays: true }))).toEqual([200, "ab", false, undefined]);
    expect(text(await ask(["HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nab\r\n", "1\r\nc\r\n0\r\nx: y\r\n\r\n"]))).toEqual([200, "abc", true, undefined]);
    expect(text(await ask(["HTTP/1.0 200 OK\r\n\r\nto the ", "end"]))).toEqual([200, "to the end", true, undefined]);
    expect(text(await ask(["HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n"], { raw: "HEAD / HTTP/1.1\r\n\r\n" }))).toEqual([200, "", true, undefined]);
  });

  it("say what is missing, what is no HTTP and which answers came besides", async () => {
    expect(text(await ask(["HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nab"]))).toEqual([200, "ab", true, "closed"]);
    expect(text(await ask(["hello"]))).toEqual([0, "", true, "invalid"]);
    expect(text(await ask([]))).toEqual([0, "", true, undefined]);
    expect(text(await ask([], { stays: true }))).toEqual([0, "", false, "timeout"]);
    const more = await ask(["HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n"]);
    expect([more.status, more.headers.filter(([n]) => n === "another answer")]).toEqual([200, [["another answer", "100"], ["another answer", "400"]]]);
  });
});

describe("a line of the requests file", () => {
  it("holds the whole request, or its parts, and never both", () => {
    expect(parseRequest('{"raw":"post /x HTTP/1.1\\r\\nHost: a\\r\\n\\r\\n{}"}', "x")).toMatchObject({ name: "post /x HTTP/1.1", method: "POST", path: "/x", headers: {} });
    expect(() => parseRequest('{"raw":"GET / HTTP/1.1\\r\\n\\r\\n","path":"/","headers":{}}', "line 1")).toThrow("line 1: raw holds the whole request, so take out path and headers");
    expect(() => parseRequest('{"raw":"GET /\\u20ac"}', "line 1")).toThrow(/\/raw: one character for each byte, up to \\u00ff/);
    expect(() => parseRequest('{"name":"a"}', "line 1")).toThrow(/\/path: Required/);
  });

  it("gives a header several values, each with its saved values filled in", () => {
    const r = parseRequest('{"path":"/","headers":{"X-A":["1","{{id}}"],"x-b":["2"]}}', "x");
    expect(r).toMatchObject({ headers: { "x-a": "1", "x-b": "2" }, twice: { "x-a": ["{{id}}"] } });
    expect(outgoing(r, new Map([["id", "7"]])).twice).toEqual({ "x-a": ["7"] });
    expect(() => parseRequest('{"path":"/","headers":{"x-a":["1","a\\nb"]}}', "x")).toThrow(/the header "x-a" holds a character/);
  });
});
