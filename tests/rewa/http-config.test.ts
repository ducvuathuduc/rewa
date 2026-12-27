// `rewa.http/1` and its requests: what is accepted, and what a mistake says.

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpRequest, HttpUsageError, configShape, loadHttpConfig, loadRequests, parseRequest, placeholders } from "../../src/rewa/http/config.js";
import { type Json, JsonNumber } from "../../src/rewa/http/json.js";
import { outgoing, pick } from "../../src/rewa/http/run.js";
import type { Answer } from "../../src/rewa/http/client.js";
import { removeTemp } from "../../src/temp.js";

let dir: string;
const side = { run: ["node", "server.js"], env: { PORT: "{port}" } };
const base = { schema: "rewa.http/1", source: side, candidate: side, requests: "requests.jsonl" };

/** Writes a configuration and loads it. */
function load(config: object, file = "rewa.http.json"): ReturnType<typeof loadHttpConfig> {
  writeFileSync(join(dir, file), typeof config === "string" ? config : JSON.stringify(config));
  return loadHttpConfig(join(dir, file));
}
function requests(lines: string): HttpRequest[] {
  writeFileSync(join(dir, "lines.jsonl"), lines);
  return loadRequests({ requestsFile: join(dir, "lines.jsonl") });
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rewa-http-config-"));
  mkdirSync(join(dir, "data"));
  writeFileSync(join(dir, "app.db"), "x");
  writeFileSync(join(dir, "requests.jsonl"), '{"path":"/"}\n');
});
afterAll(() => removeTemp(dir));

describe("the configuration", () => {
  it("fills in what is left out", () => {
    const c = load({ ...base, fresh: ["data", "app.db"] });
    expect(c).toMatchObject({ source: { ready: "/", cwd: "", env: { PORT: "{port}" } }, fresh: ["data", "app.db"], ignore: { headers: [], json: [], files: [], bodies: [], extra: [] }, limits: { readyTimeoutMs: 60_000, timeoutMs: 10_000 } });
  });

  it("reads a file that starts with a byte order mark, and header names in any case", () => {
    expect(load(`\ufeff${JSON.stringify({ ...base, ready: "/health", ignore: { headers: ["X-Request-Id"] } })}` as never)).toMatchObject({ candidate: { ready: "/health" }, ignore: { headers: ["x-request-id"] } });
  });

  it.each([
    [{ ...base, source: { run: ["node", "server.js"] } }, /source: the server has to listen on the port that REWA picks\. Write \{port\}/],
    [{ ...base, fresh: ["nothing"] }, /fresh\[0\]: nothing does not exist/],
    [{ ...base, fresh: ["../other"] }, /fresh\[0\]: \.\.\/other is outside the configuration folder/],
    [{ ...base, fresh: ["."] }, /name a folder below the configuration folder/],
    [{ ...base, fresh: ["data", "data"] }, /fresh\[1\]: data overlaps another entry/],
    [{ ...base, requests: "none.jsonl" }, /requests: none\.jsonl does not exist\. Write one request per line.*rewa http capture/],
    [{ ...base, candidate: { ...side, cwd: "src" } }, /candidate\.cwd: name a folder inside one of the fresh folders/],
    [{ ...base, ignore: { json: ["createdAt"] } }, /\/ignore\/json\/0: a JSON path starting with \//],
    [{ ...base, sources: 1 }, /Unrecognized key\(s\) in object: 'sources'.*A complete one:/],
    ["{", /is not JSON/],
  ])("explains a mistake: %j", (config, message) => {
    expect(() => load(config as object)).toThrow(HttpUsageError);
    expect(() => load(config as object)).toThrow(message);
  });

  it("accepts a port that is written in the code", () => {
    expect(load({ ...base, source: { run: ["node", "server.js"], port: 3000 } }).source.port).toBe(3000);
  });
});

describe("the requests", () => {
  it("skips blank lines and comments, and gives every request a name of its own", () => {
    const r = requests('# made by hand\n\n{"path":"/a"}\n// again\n{"path":"/a"}\r\n{"name":"x","path":"/b","json":null}\n');
    expect(r.map((x) => [x.name, x.method])).toEqual([["GET /a", "GET"], ["GET /a #2", "GET"], ["x", "POST"]]);
    expect(r[2]!.body).toEqual({ json: null });
  });

  it.each([
    ['{"path":"posts"}', /requests line 1: the path must start with \//],
    ['{"path":"/a"}\n{"path":"/{{id}}"}', /requests line 2: \{\{id\}\} is used before a request saves it\. Add "save": \{"id": "\/id"\}/],
    ['{"path":"/a","json":{},"text":""}', /give one body, not json and text/],
    ['{"path":"/a","headers":{"x y":"1"}}', /the header "x y" holds a character that HTTP does not allow/],
    ['{"path":"/a","save":{"id":"id"}}', /a JSON path such as \/id/],
    ['{"path":"/a","save":{"id":"match:("}}', /save id: Invalid regular expression/],
    ['{"path":"/a","verb":"GET"}', /Unrecognized key/],
    ['{"path":"/a","base64":"%%"}', /base64 holds other characters/],
    ["{path:1}", /requests line 1 is not JSON/],
    ["# nothing\n", /the requests file holds no requests/],
  ])("explains a mistake: %s", (lines, message) => {
    expect(() => requests(lines)).toThrow(message);
  });

  it("escapes a path as a browser does and keeps what is escaped already", () => {
    expect(parseRequest('{"path":"/a b/é?q=ü&x=%20#top"}', "x").path).toBe("/a%20b/%C3%A9?q=%C3%BC&x=%20");
    expect(parseRequest('{"path":"/posts/{{id}}"}', "x").path).toBe("/posts/{{id}}");
  });

  it("finds every name that a request uses", () => {
    expect(placeholders(parseRequest('{"path":"/{{a}}","headers":{"x":"{{b}}"},"json":{"k":["{{ c }}"],"{{d}}":1}}', "x"))).toEqual(["a", "b", "c", "d"]);
  });
});

describe("the JSON schema for editors", () => {
  it("knows every key of the configuration", () => {
    const schema = JSON.parse(readFileSync(join(__dirname, "../../schemas/rewa.http-1.json"), "utf8")) as { properties: object; $defs: Record<"side" | "variant", { properties: object }> };
    const keys = (o: object): string[] => Object.keys(o).sort();
    const { source, variants } = configShape.shape;
    expect(keys(schema.properties)).toEqual(keys(configShape.shape));
    expect(keys(schema.$defs.side.properties)).toEqual(keys(source.shape));
    expect(keys(schema.$defs.variant.properties)).toEqual(keys(variants.unwrap().element.innerType().shape));
  });
});

describe("a request as it goes out", () => {
  const saved = new Map<string, Json>([["id", new JsonNumber("7")], ["name", 'a "b"/ü'], ["big", new JsonNumber("9007199254740993")], ["link", "http://localhost:81/posts/7?x=1"]]);
  const go = (line: string): { path: string; body?: string; headers: Record<string, string> } => {
    const o = outgoing(parseRequest(line, "x"), saved);
    return { path: o.path, headers: o.headers, ...(o.body === undefined ? {} : { body: o.body.toString() }) };
  };

  it("puts saved values into paths, texts and JSON, each with the right escapes", () => {
    expect(go('{"path":"/p/{{id}}?n={{name}}"}').path).toBe("/p/7?n=a%20%22b%22%2F%C3%BC");
    expect(go('{"path":"/p","json":{"a":"{{id}}","b":"x{{id}}","c":"{{name}}","d":"{{big}}","e":1.50}}')).toMatchObject({ body: '{"a":7,"b":"x7","c":"a \\"b\\"/ü","d":9007199254740993,"e":1.50}', headers: { "content-type": "application/json" } });
    expect(go('{"path":"/p","text":"n={{name}}","headers":{"Content-Type":"application/x-www-form-urlencoded"}}').body).toBe("n=a%20%22b%22%2F%C3%BC");
    expect(go('{"path":"/p","text":"n={{name}}"}').body).toBe('n=a "b"/ü');
  });

  it("follows a saved link without its host", () => {
    expect(go('{"path":"{{link}}"}').path).toBe("/posts/7?x=1");
  });

  it("reads the value to save from a body, a header, a cookie or a form", () => {
    const a: Answer = { status: 200, statusText: "OK", headers: [["content-type", "text/html"], ["location", "/x"], ["set-cookie", "sid=a=b; Path=/"]], body: Buffer.from('<input name="_csrf" value="a&#43;b&#x3D;">'), at: 0, ms: 0 };
    expect(pick("header:Location", a)).toBe("/x");
    expect(pick("cookie:sid", a)).toBe("a=b");
    expect(pick('match:name="_csrf" value="(.*?)"', a)).toBe("a+b=");
    expect(pick("match:none", a)).toBeUndefined();
    expect(pick("/id", a)).toBeUndefined();
  });
});
