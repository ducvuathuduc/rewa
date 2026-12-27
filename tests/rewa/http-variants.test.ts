// One configuration that starts both servers in several ways. The options of a
// server change its answers, so a port that forgets one has to fail.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import { loadHttpConfig, loadRequests } from "../../src/rewa/http/config.js";
import { verifyHttpReceipt } from "../../src/rewa/http/receipt.js";
import { checkText } from "../../src/rewa/http/report.js";
import { freePort } from "../../src/rewa/http/servers.js";
import { removeTemp } from "../../src/temp.js";

const SERVER = `import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const args = process.argv.slice(2);
const forgets = (name) => (process.env.FORGETS ?? "") === name;
const readOnly = args.includes("--read-only") && !forgets("read-only");
const names = args.includes("--names") ? JSON.parse(readFileSync(args[args.indexOf("--names") + 1], "utf8")) : {};
const hello = forgets("greeting") ? "hello" : (process.env.GREETING ?? "hello");
createServer((q, s) => {
  const send = (status, body) => s.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const count = Number(readFileSync("data/count", "utf8"));
  if (q.method !== "GET") {
    if (readOnly) return send(403, { error: "read only" });
    writeFileSync("data/count", String(count + 1));
    return send(201, { count: count + 1 });
  }
  send(200, { hello, count, name: names[q.url.slice(1)] ?? null });
}).listen(process.env.PORT, "127.0.0.1");
`;

let work: string;
const put = (name: string, value: string | object): string => {
  writeFileSync(join(work, name), typeof value === "string" ? value : JSON.stringify(value));
  return join(work, name);
};
const VARIANTS = [
  { name: "read-only", args: ["--read-only"] },
  { name: "greeting", env: { GREETING: "good morning" }, args: ["--names", "names.json"], requests: "names.jsonl" },
];
function config(forgets = "", more: object = {}): string {
  const side = (FORGETS: string): object => ({ run: ["node", "server.mjs"], env: { PORT: "{port}", FORGETS } });
  return put("rewa.http.json", { schema: "rewa.http/1", source: side(""), candidate: side(forgets), fresh: ["data"], requests: "requests.jsonl", variants: VARIANTS, ...more });
}
const text = (r: HttpCheckResult): string => checkText(r, { cwd: work, paint: (_, t) => t, saved: false });

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-variants-"));
  mkdirSync(join(work, "data"));
  put("data/count", "0");
  put("server.mjs", SERVER);
  put("names.json", { a: "Ada" });
  put("requests.jsonl", '{"name":"count","path":"/"}\n{"name":"add","method":"POST","path":"/"}\n');
  put("names.jsonl", '{"name":"ada","path":"/a"}\n');
});
afterAll(() => removeTemp(work));

describe("variants of a server", () => {
  it("are recorded and checked with their own options, requests and data, and the result names each one", async () => {
    const r = await checkHttp(config(), { extra: 20 });
    expect(r.differences).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", counts: { requests: 5, compared: 5 }, variants: [{ name: "read-only", how: "--read-only", requests: 2, matching: 2 }, { name: "greeting", how: 'GREETING="good morning" --names names.json', requests: 1, matching: 1 }] });
    expect(text(r)).toContain("Both servers were also started in these ways:\n    read-only   --read-only   2 requests match\n    greeting    GREETING=\"good morning\" --names names.json   1 request matches\n");
    expect(await verifyHttpReceipt(r.receiptFile!)).toMatchObject({ decision: "passed" });
    // The receipt is bound to the requests of a variant and to the files that its arguments name.
    put("names.jsonl", '{"name":"ada","path":"/b"}\n');
    put("names.json", { a: "Grace" });
    const changed = await verifyHttpReceipt(r.receiptFile!);
    expect(changed.decision).toBe("invalid");
    expect(changed.invalid.map((f) => f.field)).toEqual(expect.arrayContaining(["variants", "source.files", "candidate.files"]));
    put("names.jsonl", '{"name":"ada","path":"/a"}\n');
    put("names.json", { a: "Ada" });
  });

  it.each<[string, string[]]>([
    ["read-only", ["read-only: add status"]],
    ["greeting", ["greeting: ada body"]],
  ])("find a port that forgets the option for %s", async (option, found) => {
    const r = await checkHttp(config(option), { extra: 0 });
    expect(r.decision).toBe("failed");
    expect(r.differences.filter((d) => !d.part.startsWith("file ")).map((d) => `${d.requests[0]} ${d.part}`)).toEqual(found);
    expect(r.variants!.find((v) => v.name === option)!.matching).toBeLessThan(r.variants!.find((v) => v.name === option)!.requests);
  });

  it("take turns on a port that is written in the code", async () => {
    const port = await freePort();
    const side = { run: ["node", "server.mjs"], env: { PORT: String(port) }, port };
    expect(await checkHttp(config("", { source: side, candidate: side }), { extra: 40 })).toMatchObject({ decision: "passed" });
  });

  it("are refused when a name says nothing or stands for two things", () => {
    const load = (more: object) => () => loadRequests(loadHttpConfig(config("", more)));
    expect(load({ variants: [{ name: "a", args: [] }, { name: "a", args: [] }] })).toThrow("variants: two of them have the name a. Give each one a name of its own");
    expect(load({ variants: [{ name: "a" }] })).toThrow('/variants/0: give "args", "env" or both');
    expect(load({ variants: [{ name: "a", args: [], requests: "none.jsonl" }] })).toThrow("variants[0].requests: none.jsonl does not exist");
    put("sessions.jsonl", '{"path":"/","session":"a"}\n');
    expect(load({ requests: "sessions.jsonl", variants: [{ name: "a", args: [] }] })).toThrow("GET /: its session a has the name of a variant. Give one of them another name");
  });
});
