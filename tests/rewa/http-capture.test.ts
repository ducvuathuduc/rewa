// `rewa http capture` and `rewa http import`: requests that nobody has to
// write by hand. What they give must work on the next run of the server, where
// every id, token and cookie is another one.

import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import { type Capture, Tape, requestLine, startCapture } from "../../src/rewa/http/capture.js";
import type { Answer } from "../../src/rewa/http/client.js";
import { loadRequests, parseRequest } from "../../src/rewa/http/config.js";
import { importOpenApi } from "../../src/rewa/http/openapi.js";
import { recordHttp } from "../../src/rewa/http/record.js";
import { removeTemp } from "../../src/temp.js";
import { run } from "../../src/toolkit-cli.js";
import { HTTP_COMMANDS } from "../../src/toolkit-cli/commands/http.js";

let work: string;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-capture-"));
});
afterAll(() => removeTemp(work));

// ---------------------------------------------------------------------------
// The conversation

const JSON_TYPE = { "content-type": "application/json" };
type Sent = { headers?: Record<string, string>; body?: string | Buffer };
type Got = { headers?: [string, string][]; body?: string };

/** A tape and a way to put one exchange on it. */
function tape(ownHosts: string[] = []): { t: Tape; go(line: string, sent?: Sent, status?: number, got?: Got): void; lines(): string[] } {
  const t = new Tape(ownHosts);
  return {
    t,
    go(line, { headers = {}, body = "" } = {}, status = 200, got = {}) {
      const [method, path] = line.split(" ") as [string, string];
      const raw = { method, path, headers: Object.entries(headers), body: Buffer.from(body as string) };
      const type: [string, string][] = got.headers?.some(([n]) => n === "content-type") || got.body === undefined ? [] : [["content-type", "application/json"]];
      const answer: Answer = { status, statusText: "", headers: [...type, ...(got.headers ?? [])], body: Buffer.from(got.body ?? ""), at: 0, ms: 0 };
      t.finish(t.add(raw), raw, answer);
    },
    lines: () => t.requests().map(requestLine),
  };
}
/** A made-up JSON web token: {"alg":"HS256"}, {"sub":"1"} and the word signature. */
const TOKEN = ['{"alg":"HS256"}', '{"sub":"1"}', "signature"].map((part) => Buffer.from(part).toString("base64url")).join(".");

describe("what an answer gave is named in later requests", () => {
  it("names a new id in paths, queries and bodies, each by the thing it belongs to", () => {
    const { go, lines } = tape();
    go("POST /api/posts", { headers: JSON_TYPE, body: '{"title":"a"}' }, 201, { body: '{"id":7,"title":"a"}' });
    go("POST /api/posts/7/comments", { headers: JSON_TYPE, body: '{"text":"b"}' }, 201, { body: '{"id":7,"postId":7}' });
    go("GET /api/posts/7", {}, 200, { body: '{"id":7}' });
    go("DELETE /api/posts/7/comments/7");
    go("GET /api/comments?postId=7&page=7");
    go("PUT /api/likes", { headers: JSON_TYPE, body: '{"postId":7,"stars":7}' });
    expect(lines()).toEqual([
      '{"method":"POST","path":"/api/posts","json":{"title":"a"},"save":{"post_id":"/id"}}',
      '{"method":"POST","path":"/api/posts/{{post_id}}/comments","json":{"text":"b"},"save":{"comment_id":"/id"}}',
      '{"path":"/api/posts/{{post_id}}"}',
      '{"method":"DELETE","path":"/api/posts/{{post_id}}/comments/{{comment_id}}"}',
      '{"path":"/api/comments?postId={{post_id}}&page=7"}',
      '{"method":"PUT","path":"/api/likes","json":{"postId":"{{post_id}}","stars":7}}',
    ]);
  });

  it("leaves an id alone that only a list gave: it stands in the data", () => {
    const { go, lines } = tape();
    go("GET /posts", {}, 200, { body: '[{"id":1},{"id":2}]' });
    go("GET /posts/2");
    expect(lines()[1]).toBe('{"path":"/posts/2"}');
  });

  it("names tokens and cookies, and leaves out what the browser adds by itself", () => {
    const { t, go, lines } = tape(["localhost:4000"]);
    go("POST /login", { headers: { ...JSON_TYPE, origin: "http://localhost:4000", "user-agent": "x", "sec-fetch-mode": "cors", accept: "*/*" }, body: '{"name":"ada"}' }, 200, { headers: [["set-cookie", "sid=abc; Path=/; HttpOnly"]], body: `{"user":{"token":"${TOKEN}"}}` });
    go("GET /me", { headers: { authorization: `Bearer ${TOKEN}`, cookie: "sid=abc; theme=dark", origin: "http://localhost:5173" } });
    expect(lines()).toEqual([
      '{"method":"POST","path":"/login","json":{"name":"ada"},"save":{"token":"/user/token","sid":"cookie:sid"}}',
      '{"path":"/me","headers":{"authorization":"Bearer {{token}}","origin":"http://localhost:5173","cookie":"sid={{sid}}"}}',
    ]);
    expect([...t.notes]).toEqual([expect.stringMatching(/^The cookie theme was set before the capture began/)]);
  });

  it("keeps a token that no answer gave, and says that it is one", () => {
    const { t, go, lines } = tape();
    go("GET /me", { headers: { authorization: "Bearer from-elsewhere-1" } });
    expect(lines()[0]).toContain("Bearer from-elsewhere-1");
    expect([...t.notes][0]).toContain("do not share the file when that value is secret");
  });

  it("finds the hidden mark of a form", () => {
    const { go, lines } = tape();
    go("GET /new", {}, 200, { headers: [["content-type", "text/html"]], body: '<form><input type="hidden" name="_csrf" value="a8Fj2&#43;kLm9Qx7Zt1&#x3D;"></form>' });
    go("POST /new", { headers: { "content-type": "application/x-www-form-urlencoded" }, body: "_csrf=a8Fj2%2BkLm9Qx7Zt1%3D&title=a+b" }, 302);
    expect(lines()[1]).toBe('{"method":"POST","path":"/new","headers":{"content-type":"application/x-www-form-urlencoded"},"text":"_csrf={{_csrf}}&title=a+b"}');
    // The saved value is what the form sent, whatever the page wrote it as.
    const { save } = parseRequest(lines()[0]!, "x");
    expect(new RegExp(save._csrf!.slice(6)).exec('<input type="hidden" name="_csrf" value="other">')?.[1]).toBe("other");
  });

  it("uses the address of what was made when the body does not name it", () => {
    const { go, lines } = tape();
    go("POST /orders", {}, 201, { headers: [["location", "http://localhost:3000/orders/12"]] });
    go("GET /orders/12");
    expect(lines()).toEqual(['{"method":"POST","path":"/orders","save":{"location":"header:location"}}', '{"path":"{{location}}"}']);
  });
});

describe("bodies as they were sent", () => {
  it.each([
    ['{ "a": 1.50, "big": 9007199254740993 }', '"json":{"a":1.50,"big":9007199254740993}'],
    ['{"a":1,"a":2}', '"text":"{\\"a\\":1,\\"a\\":2}"'],
    ['{"2":1,"1":2}', '"text":"{\\"2\\":1,\\"1\\":2}"'],
    ['{"a":', '"text":"{\\"a\\":"'],
  ])("%s", (body, expected) => {
    const { go, lines } = tape();
    go("POST /x", { headers: JSON_TYPE, body });
    expect(lines()[0]).toContain(expected);
  });

  it("writes bytes as base64 and keeps their type", () => {
    const { go, lines } = tape();
    go("PUT /x", { headers: { "content-type": "image/png" }, body: Buffer.from([0, 1, 255]) });
    expect(lines()[0]).toBe('{"method":"PUT","path":"/x","headers":{"content-type":"image/png"},"base64":"AAH/"}');
  });
});

it("drops readings that come again with nothing new, and keeps them after a write", () => {
  const { t, go, lines } = tape();
  go("GET /posts", {}, 200, { body: "[]" });
  go("GET /posts", {}, 200, { body: "[]" });
  for (let i = 0; i < 6; i++) go("GET /time", {}, 200, { body: `[${i}]` });
  go("POST /posts", { headers: JSON_TYPE, body: "{}" }, 422);
  go("GET /posts", {}, 200, { body: "[]" });
  expect(lines().map((l) => parseRequest(l, "x").path)).toEqual(["/posts", "/time", "/time", "/time", "/posts", "/posts"]);
  expect(t.repeats).toBe(4);
});

// ---------------------------------------------------------------------------
// The proxy

describe("the proxy", () => {
  it("passes everything on, and the file it writes works on the next run", async () => {
    const dir = join(work, "posts");
    cpSync(join(__dirname, "../fixtures/http/posts"), dir, { recursive: true });
    const side = { run: ["node", "server.mjs"], env: { PORT: "{port}" } };
    writeFileSync(join(dir, "rewa.http.json"), JSON.stringify({ schema: "rewa.http/1", source: side, candidate: side, fresh: ["data"], requests: "captured.jsonl" }));
    const said = { out: "", err: "" };
    // Without --to it starts the original of the configuration with fresh data.
    const ended = run(["http", "capture", "--listen", "0"], { out: (t) => (said.out += t), err: (t) => (said.err += t) }, REWA, () => "0", { commands: HTTP_COMMANDS, context: { cwd: dir } });
    while (!said.out.includes("Listening on ")) await new Promise((r) => setTimeout(r, 20));
    const url = /Listening on (\S+)/.exec(said.out)![1]!;
    const post = (path: string, body: object, method = "POST"): Promise<Response> => fetch(url + path, { method, headers: JSON_TYPE, body: JSON.stringify(body) });

    const made = await post("/posts", { title: "captured" });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: number };
    expect(await (await fetch(`${url}/posts/${id}`)).json()).toMatchObject({ title: "captured" });
    const { token } = (await (await post("/login", { name: "ada" })).json()) as { token: string };
    expect(await (await fetch(`${url}/me`, { headers: { authorization: `Bearer ${token}` } })).json()).toEqual({ name: "ada" });
    expect((await fetch(`${url}/old`, { redirect: "manual" })).status).toBe(301);
    expect((await fetch(`${url}/posts/${id}`, { method: "DELETE" })).status).toBe(204);
    process.emit("SIGINT");

    expect(await ended).toBe(0);
    expect(said.err).toBe("POST /posts   201\nGET /posts/3   200\nPOST /login   200\nGET /me   200\nGET /old   301\nDELETE /posts/3   204\n");
    expect(said.out).toContain("✓ Wrote 6 requests to captured.jsonl\n");
    expect(said.out).toContain("Next: rewa http record --config rewa.http.json shows what the original answers.");
    expect(readFileSync(join(dir, "captured.jsonl"), "utf8")).toContain('{"path":"/me","headers":{"authorization":"Bearer {{token}}"}}');
    // Only fresh copies were written to.
    expect(readFileSync(join(dir, "data/posts.json"), "utf8")).not.toContain("captured");
    const r = await recordHttp(join(dir, "rewa.http.json"));
    expect(r).toMatchObject({ status: "complete", statuses: { 200: 3, 201: 1, 204: 1, 301: 1 } });
  });

  it("sends redirects back to its own address, passes WebSockets on and answers 502 when the server is gone", async () => {
    const target = createServer((_req, res) => res.writeHead(302, { location: `http://127.0.0.1:${port}/next` }).end());
    target.on("upgrade", (_req, socket) => socket.end("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello"));
    await new Promise<void>((done) => target.listen(0, "127.0.0.1", done));
    const { port } = target.address() as { port: number };
    const out = join(work, "proxy.jsonl");
    const said: string[] = [];
    let capture: Capture | undefined = await startCapture({ to: `http://127.0.0.1:${port}`, listen: 0, out, log: (l) => said.push(l) });
    try {
      const { url } = capture;
      expect((await fetch(url, { redirect: "manual" })).headers.get("location")).toBe(`${url}/next`);
      const answer = await new Promise<string>((done, fail) => {
        const socket = connect(Number(new URL(url).port), "127.0.0.1", () => socket.write("GET /live HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"));
        let text = "";
        socket.on("data", (d) => (text += String(d))).on("end", () => done(text)).on("error", fail);
      });
      expect(answer).toMatch(/^HTTP\/1\.1 101 [^]*hello$/);
      await new Promise<void>((done) => (target.close(() => done()), target.closeAllConnections()));
      const gone = await fetch(`${url}/later`);
      expect(gone.status).toBe(502);
      expect(await gone.text()).toContain(`REWA got no answer from http://127.0.0.1:${port}`);
      const s = await capture.stop();
      capture = undefined;
      expect(s).toMatchObject({ requests: 1, notes: ["/live is a WebSocket. It was passed on and is not in the file: test it with another tool."] });
      expect(said[1]).toContain("not recorded");
      expect(readFileSync(out, "utf8")).toBe('{"path":"/"}\n');
      await expect(startCapture({ to: `http://127.0.0.1:${port}`, listen: 0, out })).rejects.toThrow(/exists already/);
    } finally {
      await capture?.stop();
      target.close();
    }
  });
});

// ---------------------------------------------------------------------------
// Import

const SPEC = `openapi: 3.1.0
info: { title: Shop, version: "1" }
servers: [{ url: "https://example.com/api/{v}", variables: { v: { default: v1 } } }]
security: [{ bearer: [] }]
paths:
  /items/{itemId}:
    parameters: [{ $ref: "#/components/parameters/itemId" }]
    get: { operationId: getItem, responses: { "200": { description: ok } } }
    delete: { operationId: deleteItem, responses: { "204": { description: gone } } }
    put:
      operationId: changeItem
      requestBody: { content: { application/json: { schema: { $ref: "#/components/schemas/Item" } } } }
      responses: { "200": { description: ok } }
  /items:
    get:
      operationId: listItems
      security: []
      parameters:
        - { name: sort, in: query, required: true, schema: { enum: [name, price] } }
        - { name: page, in: query, schema: { type: integer } }
        - { name: X-Shop, in: header, required: true, schema: { type: string, default: main } }
      responses: { "200": { description: ok } }
    post:
      operationId: createItem
      requestBody: { content: { application/json: { schema: { $ref: "#/components/schemas/Item" } } } }
      responses: { "201": { content: { application/json: { schema: { type: object, properties: { data: { $ref: "#/components/schemas/Item" } } } } } } }
  /photos:
    post:
      operationId: upload
      requestBody: { content: { multipart/form-data: { schema: { type: object, properties: { file: { type: string, format: binary }, note: { type: string } } } } } }
      responses: { "201": { description: ok } }
components:
  parameters:
    itemId: { name: itemId, in: path, required: true, schema: { type: integer } }
  schemas:
    Item:
      allOf:
        - { type: object, required: [name, price], properties: { id: { type: integer, readOnly: true }, name: { type: string, minLength: 12 } } }
        - type: object
          required: [code, tags]
          properties:
            price: { type: number, minimum: 2.5 }
            code: { type: string, pattern: "^[A-Z]{3}-\\\\d{3}$" }
            tags: { type: array, items: { type: string } }
            note: { type: [string, "null"] }
            parent: { $ref: "#/components/schemas/Item" }
`;

describe("rewa http import", () => {
  it("writes one request per operation: made first, then read, changed and deleted", () => {
    const [file, out] = [join(work, "shop.yaml"), join(work, "shop.jsonl")];
    writeFileSync(file, SPEC);
    const s = importOpenApi(file, out);
    const lines = readFileSync(out, "utf8").trimEnd().split("\n");
    expect(lines[0]).toBe("# Made by rewa http import from shop.yaml. Change it as you like: one request per line.");
    expect(lines.slice(1)).toEqual([
      '{"name":"createItem","method":"POST","path":"/api/v1/items","json":{"name":"nameaaaaaaaa","price":2.5,"code":"ABC-123","tags":["tag"]},"save":{"item_id":"/data/id"}}',
      '{"name":"upload","method":"POST","path":"/api/v1/photos","headers":{"content-type":"multipart/form-data; boundary=rewa-part"},"text":"--rewa-part\\r\\nContent-Disposition: form-data; name=\\"file\\"; filename=\\"file.txt\\"\\r\\nContent-Type: text/plain\\r\\n\\r\\nfile\\r\\n--rewa-part\\r\\nContent-Disposition: form-data; name=\\"note\\"\\r\\n\\r\\nnote\\r\\n--rewa-part--\\r\\n"}',
      '{"name":"getItem","path":"/api/v1/items/{{item_id}}"}',
      '{"name":"listItems","path":"/api/v1/items?sort=name","headers":{"x-shop":"main"}}',
      '{"name":"changeItem","method":"PUT","path":"/api/v1/items/{{item_id}}","json":{"name":"nameaaaaaaaa","price":2.5,"code":"ABC-123","tags":["tag"]}}',
      '{"name":"deleteItem","method":"DELETE","path":"/api/v1/items/{{item_id}}"}',
    ]);
    expect(s).toMatchObject({ requests: 6, notes: [expect.stringMatching(/^5 of 6 requests need a login: createItem, upload/)] });
    expect(loadRequests({ requestsFile: out })).toHaveLength(6);
  });

  it("reads Swagger 2 with forms and its own base path", () => {
    const [file, out] = [join(work, "old.json"), join(work, "old.jsonl")];
    writeFileSync(file, JSON.stringify({
      swagger: "2.0", basePath: "/v2/", paths: {
        "/users": { post: { parameters: [{ in: "body", name: "user", schema: { $ref: "#/definitions/User" } }], responses: { 200: { description: "ok" } } } },
        "/users/{name}": { post: { consumes: ["application/x-www-form-urlencoded"], parameters: [{ in: "path", name: "name", required: true, type: "string" }, { in: "formData", name: "email", type: "string", required: true }], responses: {} } },
      },
      definitions: { User: { type: "object", properties: { age: { type: "integer", example: 41 }, email: { type: "string" } } } },
    }));
    importOpenApi(file, out);
    expect(readFileSync(out, "utf8").trimEnd().split("\n").slice(1)).toEqual([
      '{"method":"POST","path":"/v2/users","json":{"age":41,"email":"ada@example.com"}}',
      '{"method":"POST","path":"/v2/users/name","headers":{"content-type":"application/x-www-form-urlencoded"},"text":"email=ada%40example.com"}',
    ]);
  });

  it("takes the name of the function out of a name that FastAPI made", () => {
    const [file, out] = [join(work, "fast.json"), join(work, "fast.jsonl")];
    const get = (operationId: string) => ({ get: { operationId, responses: {} } });
    writeFileSync(file, JSON.stringify({ openapi: "3.1.0", paths: { "/tasks/{task_id}": get("read_task_tasks__task_id__get"), "/tasks": get("tasks_get"), "/me": get("me_me_get") } }));
    importOpenApi(file, out);
    expect(loadRequests({ requestsFile: out }).map((r) => r.name)).toEqual(["read_task", "tasks_get", "me"]);
  });

  it("says what is wrong with a file, and never writes over one", () => {
    const file = join(work, "bad.json");
    writeFileSync(file, '{"paths":{}}');
    expect(() => importOpenApi(file, join(work, "bad.jsonl"))).toThrow(/is no OpenAPI description/);
    writeFileSync(file, "{");
    expect(() => importOpenApi(file, join(work, "bad.jsonl"))).toThrow(/is neither JSON nor YAML/);
    expect(existsSync(join(work, "bad.jsonl"))).toBe(false);
    expect(() => importOpenApi(join(work, "shop.yaml"), join(work, "shop.jsonl"))).toThrow(/exists already/);
  });
});
