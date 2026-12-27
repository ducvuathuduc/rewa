// The record of an original: when it is made, when it holds, when it is made
// again, and what it tells the person who made it. Also sessions and values
// that one answer gives to a later request.

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkHttp } from "../../src/rewa/http/check.js";
import { recordHttp } from "../../src/rewa/http/record.js";
import { recordText } from "../../src/rewa/http/report.js";
import { redact } from "../../src/redact.js";
import { removeTemp } from "../../src/temp.js";
import { findPython, requireToolchain } from "../helpers/toolchains.js";

const FIXTURE = join(__dirname, "../fixtures/http/posts");
let work: string;
let python: string;

/** A copy of the fixture with its configuration. */
function project(name: string): string {
  const dir = join(work, name);
  if (!existsSync(dir)) cpSync(FIXTURE, dir, { recursive: true });
  const env = { PORT: "{port}" };
  writeFileSync(join(dir, "rewa.http.json"), JSON.stringify({ schema: "rewa.http/1", source: { run: ["node", "server.mjs"], env }, candidate: { run: [python, "port.py"], env }, fresh: ["data"], requests: "requests.jsonl" }));
  return join(dir, "rewa.http.json");
}
const lines = (path: string, requests: readonly object[]): void => writeFileSync(path, requests.map((r) => `${JSON.stringify(r)}\n`).join(""));

requireToolchain(() => {
  python = findPython();
});
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-record-"));
});
afterAll(() => removeTemp(work));

describe("the record", () => {
  it("is not renewed when the original answers in another way than before", async () => {
    const config = project("stale");
    expect((await recordHttp(config)).exitCode).toBe(0);
    const server = join(work, "stale/server.mjs");
    writeFileSync(server, readFileSync(server, "utf8").replace('{ error: "not found" }', '{ error: "nothing here" }'));
    const r = await checkHttp(config, { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, reason: 'The original answers in another way than when it was recorded (unknown: body /error was "not found" and is "nothing here").' });
    expect(r.next).toContain("rewa http record --config rewa.http.json");
    // Recorded on purpose, the new answer is the measure: now the port is wrong.
    await recordHttp(config);
    expect((await checkHttp(config, { extra: 0 })).differences.map((d) => [d.requests[0], d.original, d.port])).toEqual([["unknown", '"nothing here"', '"not found"']]);
  });

  it("is renewed when only an open order came out in another way than in both recorded runs", async () => {
    const dir = join(work, "order");
    mkdirSync(dir);
    // Counts its starts. Starts 3 and 4 send the other order.
    writeFileSync(join(dir, "server.mjs"), `import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const file = new URL("starts.txt", import.meta.url);
const n = process.env.SIDE === "port" ? 1 : existsSync(file) ? Number(readFileSync(file, "utf8")) + 1 : 1;
if (process.env.SIDE !== "port") writeFileSync(file, String(n));
const tags = n === 3 || n === 4 ? ["b", "a"] : ["a", "b"];
createServer((req, res) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(tags))).listen(Number(process.env.PORT), "127.0.0.1");`);
    const side = (SIDE: string) => ({ run: ["node", "server.mjs"], env: { PORT: "{port}", SIDE } });
    lines(join(dir, "requests.jsonl"), [{ path: "/tags" }]);
    const config = join(dir, "rewa.http.json");
    writeFileSync(config, JSON.stringify({ schema: "rewa.http/1", source: side("original"), candidate: side("port"), requests: "requests.jsonl" }));
    expect((await recordHttp(config)).exitCode).toBe(0);
    writeFileSync(join(dir, "notes.txt"), "A changed file, so REWA asks the original again.");
    const r = await checkHttp(config, { extra: 0 });
    expect(r.reason).toBeUndefined();
    expect(r).toMatchObject({ decision: "passed", differences: [], changing: [{ part: "body", place: "", kind: "the order of the items" }] });
  });

  it("is made again by itself when the requests change, and refuses one that was edited", async () => {
    const config = project("edited");
    lines(join(work, "edited/requests.jsonl"), [{ path: "/posts" }]);
    expect((await checkHttp(config, { extra: 0 })).decision).toBe("passed");
    lines(join(work, "edited/requests.jsonl"), [{ path: "/posts" }, { path: "/posts/2" }]);
    expect(await checkHttp(config, { extra: 0 })).toMatchObject({ decision: "passed", counts: { requests: 2 } });
    const record = join(work, "edited/.rewa/http-record/record.json");
    writeFileSync(record, readFileSync(record, "utf8").replace("First post", "First p0st"));
    expect((await checkHttp(config, { extra: 0 })).reason).toContain("was changed by hand");
  });

  it("is another one for each configuration of a folder, and holds until a file next to the original changes", async () => {
    const config = project("two");
    const second = join(work, "two/rewa.http.second.json");
    lines(join(work, "two/requests.jsonl"), [{ path: "/posts" }]);
    lines(join(work, "two/second.jsonl"), [{ path: "/posts/1" }]);
    writeFileSync(second, readFileSync(config, "utf8").replace("requests.jsonl", "second.jsonl"));
    /** What the check of a configuration says about the original. */
    const asked = async (path: string): Promise<string[]> => {
      const log: string[] = [];
      expect((await checkHttp(path, { extra: 0, log: (l) => log.push(l) })).decision).toBe("passed");
      return log.filter((l) => l.includes("the original"));
    };
    for (const path of [config, second]) expect(await asked(path)).toHaveLength(2);
    expect(readdirSync(join(work, "two/.rewa")).filter((f) => f.startsWith("http-record")).sort()).toEqual(["http-record", "http-record-second"]);
    writeFileSync(second, `${readFileSync(second, "utf8")}\n`);
    for (const path of [config, second]) expect(await asked(path)).toEqual([]);
    writeFileSync(join(work, "two/helper.mjs"), "export const x = 1;\n");
    expect((await asked(config))[0]).toBe("Files next to the original changed, so it is asked again ...");
  });

  it("stays out of Git, and a folder with other files is no place for it", async () => {
    const config = project("edited");
    expect(readFileSync(join(work, "edited/.rewa/.gitignore"), "utf8")).toBe("*\n");
    await expect(recordHttp(config, { out: join(work, "edited/data") })).rejects.toThrow(/is inside the fresh folder data/);
    await expect(recordHttp(config, { out: join(work, "edited/goport") })).rejects.toThrow(/exists and holds other files/);
  });

  it("says that the original wrote into the project, and its advice works", async () => {
    const config = project("up/posts");
    const server = join(work, "up/posts/server.mjs");
    writeFileSync(server, readFileSync(server, "utf8").replace('"data/posts.json"', 'new URL("./data/posts.json", import.meta.url)'));
    const r = await recordHttp(config);
    expect(r).toMatchObject({ status: "incomplete", exitCode: 3 });
    expect(r.problems[0]!.text).toContain("The original wrote into data of your project");
    expect(r.problems[0]!.next).toContain('Move rewa.http.json one folder up, name the folder of the server in "fresh" and as "cwd"');

    const data = join(work, "up/posts/data/posts.json");
    cpSync(join(FIXTURE, "data/posts.json"), data);
    const side = { run: ["node", "server.mjs"], env: { PORT: "{port}" }, cwd: "posts" };
    writeFileSync(join(work, "up/rewa.http.json"), JSON.stringify({ schema: "rewa.http/1", source: side, candidate: side, fresh: ["posts"], requests: "posts/requests.jsonl" }));
    expect((await recordHttp(join(work, "up/rewa.http.json"))).status).toBe("complete");
    expect(readFileSync(data, "utf8")).toBe(readFileSync(join(FIXTURE, "data/posts.json"), "utf8"));
  });

  it("tells what the requests do not show yet", async () => {
    const config = project("hints");
    lines(join(work, "hints/requests.jsonl"), [{ name: "login", method: "POST", path: "/login", json: { name: "ada" } }, { path: "/me" }, { path: "/me", headers: { authorization: "Bearer x" } }]);
    const { hints } = await recordHttp(config);
    expect(hints[0]).toBe('2 of 3 answers say that a login or a key is needed (401). For a key, add "headers": {"<name of its header>": "<test key>"} to the configuration: every request gets it. For a login, record it first, save its token or cookie with "save", and send it in the later requests.');
    expect(hints[1]).toContain('login sets the cookie sid, and no request sends it back. To test what comes after it, add "save": {"sid": "cookie:sid"}');
    // The command writes them through this filter for secrets, which must find none in an example.
    for (const hint of hints) expect(redact(hint, [])).toBe(hint);
  });

  it("names a request that sends the name of a value and not the value", async () => {
    const config = project("hints");
    const hintsOf = async (requests: object[]): Promise<string[]> => {
      lines(join(work, "hints/requests.jsonl"), requests);
      return (await recordHttp(config)).hints.filter((h) => h.includes("{etag}"));
    };
    const save = { path: "/posts", save: { etag: "header:etag" } };
    expect(await hintsOf([{ ...save, save: {} }, { name: "again", path: "/posts", headers: { "if-none-match": "{etag}" } }, { path: "/posts/{etag}" }])).toEqual(['again and 1 more request send {etag} as it is written. To send a value of an earlier answer, write {{etag}} and add "save": {"etag": "/id"} to the request that gets it.']);
    expect(await hintsOf([{ path: "/posts/1", save: { etag: "/id" } }, { name: "one", path: "/posts/{etag}?a={}" }])).toEqual(["one sends {etag} as it is written. To send the saved value, write {{etag}}."]);
    expect(await hintsOf([{ path: "/posts/1", save: { etag: "/id" } }, { name: "one", path: "/posts/{{etag}}", headers: { "x-data": '{"a":{"etag":1}}' } }])).toEqual([]);
  });
});

/** Sends a body that is not packed as it says, the first bytes of a packed one, and something that is no HTTP. */
const UNREADABLE = `import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
createServer((q, s) => {
  if (q.url === "/packed") return s.writeHead(200, { "content-encoding": "br", "x-kind": "br" }).end("not packed at all");
  if (q.url === "/part") return s.writeHead(206, { "content-encoding": "gzip" }).end(gzipSync("hello").subarray(0, 4));
  if (q.url === "/odd") return q.socket.end("HELLO\\r\\n\\r\\n");
  s.end(process.env.BODY);
}).listen(process.env.PORT, "127.0.0.1");
`;

describe("an answer that nobody can read", () => {
  it("costs only its own request: the others are kept and compared, and the result names it", async () => {
    const dir = join(work, "unreadable");
    mkdirSync(dir);
    writeFileSync(join(dir, "server.mjs"), UNREADABLE);
    const all = [{ name: "home", path: "/" }, { name: "packed", path: "/packed" }, { name: "part", path: "/part" }];
    lines(join(dir, "requests.jsonl"), [...all, { name: "odd", path: "/odd" }]);
    const config = join(dir, "rewa.http.json");
    const put = (body: string, more: object = {}): void => {
      const side = (BODY: string): object => ({ run: ["node", "server.mjs"], env: { PORT: "{port}", BODY } });
      writeFileSync(config, JSON.stringify({ schema: "rewa.http/1", source: side("hello"), candidate: side(body), requests: "requests.jsonl", ...more }));
    };
    put("hello");
    const r = await recordHttp(config);
    expect(r).toMatchObject({ status: "incomplete", exitCode: 3, total: 4, recorded: 1 });
    expect(r.problems.map((p) => p.text)).toEqual([
      expect.stringMatching(/^The original gave no usable answer to packed: the body is not br: /),
      expect.stringMatching(/^The original gave no usable answer to part: the body is not gzip: /),
      expect.stringMatching(/^The original gave no usable answer to odd: the answer is not valid HTTP: /),
    ]);
    const said = recordText(r, { cwd: dir, paint: (_, t) => t }, config);
    expect(said).toMatch(/^! INCOMPLETE {3}1 of 4 requests recorded /);
    expect(said).toContain('add "packed" to "ignore": {"bodies": [...]}');
    expect(said).toContain("The other answers are kept, and rewa http check --config rewa.http.json compares them.");

    // The other answers are there: a right port is not passed in silence, and a wrong one is found.
    const open = await checkHttp(config, { extra: 0 });
    expect(open).toMatchObject({ decision: "incomplete", differences: [], reason: expect.stringMatching(/^3 requests could not be compared in full\. packed: the body: the body is not br: /) });
    put("goodbye");
    expect((await checkHttp(config, { extra: 0 })).differences).toMatchObject([{ requests: ["home"], part: "body", original: "hello", port: "goodbye" }]);

    // What a person accepts by name is left out, and the rest still counts.
    lines(join(dir, "requests.jsonl"), all);
    put("hello", { ignore: { bodies: ["packed", "part"] } });
    expect(await recordHttp(config)).toMatchObject({ status: "complete", exitCode: 0, recorded: 3, problems: [] });
    expect(await checkHttp(config, { extra: 0 })).toMatchObject({ decision: "passed", differences: [], notCompared: [] });
  });
});

/** A server that keeps its rows in the service at DB; as the wrong port it says that a row was made, and sends none. */
const ROWS = `import { createServer } from "node:http";
createServer((q, s) => {
  let body = "";
  q.on("data", (d) => (body += d));
  q.on("end", async () => {
    s.setHeader("content-type", "application/json");
    if (q.method !== "POST") return s.end(await (await fetch(process.env.DB)).text());
    const lost = process.env.WRONG === "1";
    s.writeHead(201).end(lost ? body : await (await fetch(process.env.DB, { method: "POST", body })).text());
  });
}).listen(process.env.PORT);
`;

describe("data in a database server", () => {
  it("is put back before each run by the command in reset, and without one the record says what is missing", async () => {
    // Stands for the database: it outlives every run.
    let rows = ['{"title":"one"}'];
    const database = createServer((q, s) => {
      let body = "";
      q.on("data", (d) => (body += d));
      q.on("end", () => {
        if (q.url === "/reset") rows = rows.slice(0, 1);
        else if (q.method === "POST") rows.push(body);
        s.end(q.method === "POST" ? body : `[${rows.join(",")}]`);
      });
    });
    await new Promise<void>((up) => database.listen(0, "127.0.0.1", up));
    const DB = `http://127.0.0.1:${(database.address() as { port: number }).port}`;
    const dir = join(work, "database");
    mkdirSync(dir);
    writeFileSync(join(dir, "server.mjs"), ROWS);
    writeFileSync(join(dir, "reset.mjs"), 'await fetch(process.env.DB + "/reset");\n');
    lines(join(dir, "requests.jsonl"), [{ name: "list", path: "/rows" }, { name: "add", method: "POST", path: "/rows", json: { title: "two" } }, { name: "list again", path: "/rows" }]);
    const config = join(dir, "rewa.http.json");
    const side = (more: object = {}): object => ({ run: ["node", "server.mjs"], env: { PORT: "{port}", DB, ...more } });
    const put = (more: object, port: object = {}): void => writeFileSync(config, JSON.stringify({ schema: "rewa.http/1", source: side(), candidate: side(port), requests: "requests.jsonl", ...more }));
    const reset = ["node", "reset.mjs"];
    try {
      put({});
      const weak = await recordHttp(config);
      expect(weak.changing).toContainEqual({ part: "body", place: "", kind: "a list of 1 to 2 items", requests: ["list"] });
      expect(weak.hints).toEqual([expect.stringMatching(/^list gives a list of 1 to 2 items: .*"reset": \["node", "reset-data\.mjs"\]\.$/)]);

      put({ reset });
      expect(await recordHttp(config)).toMatchObject({ exitCode: 0, changing: [], hints: [] });
      expect(await checkHttp(config, { extra: 20 })).toMatchObject({ decision: "passed", changing: [], hints: [] });
      put({ reset }, { WRONG: "1" });
      expect((await checkHttp(config, { extra: 0 })).differences).toMatchObject([{ requests: ["list again"], original: "2 items", port: "1 item" }]);
    } finally {
      database.closeAllConnections();
      database.close();
    }
    const down = await checkHttp(config, { extra: 0 });
    expect(down).toMatchObject({ decision: "incomplete", exitCode: 3, reason: 'The command in "reset" failed (exit code 1).' });
    expect(down.log!.join("\n")).toContain("ECONNREFUSED");
    expect(down.next).toContain(`Run it yourself with "DB=${DB} WRONG=1 node reset.mjs"`);
  });
});

describe("sessions and saved values", () => {
  it("gives each session a server and data of its own", async () => {
    const config = project("sessions");
    lines(join(work, "sessions/requests.jsonl"), [
      { name: "delete", method: "DELETE", path: "/posts/1" },
      { name: "list", path: "/posts" },
      { name: "list of the other", path: "/posts", session: "b" },
      { name: "made", method: "POST", path: "/posts", json: { title: "from a" }, save: { link: "header:location", title: "/title" } },
      { name: "made in the other", method: "POST", path: "/posts", session: "b", json: { title: "{{title}} and b" } },
      { name: "by link", path: "{{link}}" },
    ]);
    const r = await checkHttp(config, { extra: 0 });
    expect(r.differences).toEqual([]);
    expect(r.decision).toBe("passed");
    const { runs } = JSON.parse(readFileSync(join(work, "sessions/.rewa/http-record/record.json"), "utf8"));
    const sent = runs[0].answers.map((a: { status: number; body: { text: string } }) => [a.status, a.body.text]);
    expect(JSON.parse(sent[1][1])).toHaveLength(1);
    expect(JSON.parse(sent[2][1])).toHaveLength(2);
    expect(JSON.parse(sent[4][1]).title).toBe("from a and b");
    expect(sent[5][1]).toBe(sent[3][1]);
    expect(Object.keys(runs[0].files)).toEqual(["b", ""]);
  });

  it("names a request that could not be sent because its value is missing", async () => {
    const config = project("sessions");
    lines(join(work, "sessions/requests.jsonl"), [{ path: "/posts", save: { id: "/id" } }, { name: "one", path: "/posts/{{id}}" }]);
    const r = await checkHttp(config, { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", reason: "one was not sent: it needs {{id}}, and no answer of the original held that value." });
    expect(r.next).toContain('Look at the "save" of the request before it');
    rmSync(join(work, "sessions"), { recursive: true });
  });
});
