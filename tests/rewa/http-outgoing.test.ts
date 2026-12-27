// What a server asks of other services: asked for real once, answered from the
// record afterwards, and compared like everything else that the server does.

import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type HttpCheckResult, checkHttp } from "../../src/rewa/http/check.js";
import { loadHttpConfig } from "../../src/rewa/http/config.js";
import { type Call, callText } from "../../src/rewa/http/outgoing.js";
import { recordHttp } from "../../src/rewa/http/record.js";
import { checkText } from "../../src/rewa/http/report.js";
import { removeTemp } from "../../src/temp.js";

let work: string;
let config: string;
let services: Server | undefined;
let address: string;
/** What the real services were asked. */
const asked: string[] = [];

const stop = async (): Promise<void> => {
  const s = services;
  services = undefined;
  if (s !== undefined) await new Promise<void>((done) => (s.close(() => done()), s.closeAllConnections()));
};
/** Writes the configuration; `env` is what only the port gets. */
function write(env: object = {}, more: object = {}): string {
  const own = { PORT: "{port}", PRICES: "{outgoing:prices}", BANK: "{outgoing:bank}" };
  const side = (e: object) => ({ run: ["node", "server.mjs"], env: { ...own, ...e } });
  writeFileSync(config, JSON.stringify({ schema: "rewa.http/1", source: side({}), candidate: side({ STYLE: "port", ...env }), outgoing: { prices: address, bank: `${address}/bank` }, requests: "requests.jsonl", ...more }));
  return config;
}
const told = (r: HttpCheckResult): string[] => r.differences.map((d) => `${d.requests[0]}: ${d.part}${d.place === "" ? "" : ` ${d.place}`}: ${d.original.slice(0, 60)} -> ${d.port.slice(0, 60)}${d.why === undefined ? "" : ` (${d.why.slice(0, 80)})`}`);

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), "rewa-http-outgoing-"));
  cpSync(join(__dirname, "../fixtures/http/gateway"), work, { recursive: true });
  config = join(work, "rewa.http.json");
  const requests = [
    { name: "total", path: "/total?sku=red%20mug" },
    { name: "order", method: "POST", path: "/orders", json: { skus: ["mug", "cup"] } },
    { name: "total again", path: "/total?sku=cup" },
  ];
  writeFileSync(join(work, "requests.jsonl"), requests.map((r) => `${JSON.stringify(r)}\n`).join(""));
  let charges = 0;
  services = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    const { pathname, searchParams } = new URL(req.url!, "http://localhost");
    const price = { mug: 9.5, cup: 4.25, "red mug": 10 }[searchParams.get("sku") ?? ""];
    const body = pathname === "/quote" ? { price } : pathname === "/bank/v1/charges" ? { charge: `c${++charges}` } : {};
    req.resume().on("end", () => setTimeout(() => res.writeHead(price === undefined && pathname === "/quote" ? 404 : 200, { "content-type": "application/json" }).end(JSON.stringify(body)), 15));
  });
  await new Promise<void>((done) => services!.listen(0, "127.0.0.1", done));
  address = `http://127.0.0.1:${(services.address() as { port: number }).port}`;
});
afterAll(async () => {
  await stop();
  removeTemp(work);
});

describe("a server that asks other services", () => {
  it("is recorded with one real run, and needs them no more", async () => {
    const r = await recordHttp(write());
    expect(r.problems).toEqual([]);
    expect(asked).toEqual(["GET /quote?count=1&sku=red+mug", "GET /quote?count=2&sku=mug", "GET /quote?count=2&sku=cup", "POST /bank/v1/charges", "POST /bank/v1/events", "GET /quote?count=1&sku=cup"]);
    expect(r.changing.map((c) => `${c.part} ${c.place} ${c.kind.replace(/such as .*/, "")}`)).toEqual(expect.arrayContaining(["body /id a UUID", "call 3 to bank /body/order a UUID", "call 3 to bank /body/at a date ", "call 4 to bank /body/order a UUID"]));
    await stop();
  });

  it("passes when the port asks the same in another way, although the services are gone", async () => {
    const r = await checkHttp(write(), { extra: 30 });
    expect(told(r)).toEqual([]);
    expect(r).toMatchObject({ decision: "passed", calls: 6 });
    const text = checkText(r, { cwd: work, paint: (_, t) => t, saved: false });
    expect(text).toMatch(/^✓ PASSED {3}3 requests, 6 calls to other services and \d+ extra requests match/);
    expect(text).toContain("! The calls to other services were compared for the recorded requests only.");
  });

  it.each<[bug: string, found: string]>([
    ["name", 'total: call 1 to prices /query/sku: "sku" -> "SKU" (the key has another name)'],
    ["key", 'order: call 3 to bank /headers/authorization: "Bearer k1" -> "Bearer none"'],
    ["amount", "order: call 3 to bank /body/amount: 13.75 -> 13.76"],
    ["id", "order: call 3 to bank /body/order: "],
    ["free", "order: calls to other services: 4 items -> 3 items (this item is missing: "],
    ["quiet", "order: calls to other services: 4 items -> 3 items (this item is missing: "],
  ])("fails for a port with the mistake %s", async (bug, found) => {
    const r = await checkHttp(write({ BUG: bug, STYLE: "" }), { extra: 0 });
    expect(r.decision).toBe("failed");
    expect(told(r).find((t) => t.startsWith(found)), told(r).join("\n")).toBeDefined();
  });

  it("does not pass when no call came to REWA: the server may read the address somewhere else", async () => {
    const other = join(work, "rewa.http.quiet.json");
    const side = { run: ["node", "server.mjs"], env: { PORT: "{port}", PRICES: "{outgoing:prices}", BANK_ADDRESS: "{outgoing:bank}" } };
    writeFileSync(join(work, "quiet.jsonl"), '{"path":"/none"}\n');
    const back = createServer((_, res) => res.end("{}"));
    await new Promise<void>((done) => back.listen(0, "127.0.0.1", done));
    try {
      const at = `http://127.0.0.1:${(back.address() as { port: number }).port}`;
      writeFileSync(other, JSON.stringify({ schema: "rewa.http/1", source: side, candidate: side, outgoing: { prices: at, bank: at }, requests: "quiet.jsonl" }));
      const r = await checkHttp(other, { extra: 0 });
      expect(r).toMatchObject({ decision: "incomplete", exitCode: 3, reason: "No request made the original ask the service prices, so nothing about it was compared." });
      expect(r.next).toMatch(/^Check that the server reads the address of prices where \{outgoing:prices\} stands in rewa\.http\.quiet\.json\./);
    } finally {
      back.close();
    }
  });

  it("says which service is missing when it has to be asked again", async () => {
    writeFileSync(join(work, "requests.jsonl"), `${readFileSync(join(work, "requests.jsonl"), "utf8")}{"name":"more","path":"/total?sku=mug"}\n`);
    const r = await checkHttp(write(), { extra: 0 });
    expect(r).toMatchObject({ decision: "incomplete", reason: `Nothing answers at ${address}. Start the service prices there first, then run this command again.` });
  });
});

it("needs the address of each service on both sides", () => {
  const load = (more: object) => () => loadHttpConfig(write({}, more));
  expect(load({ outgoing: { prices: "http://127.0.0.1:1" } })).toThrow('source: {outgoing:bank} names no service. Add its real address, such as "outgoing": {"bank": "http://127.0.0.1:5000"}');
  expect(load({ candidate: { run: ["node", "server.mjs"], env: { PORT: "{port}", BANK: "{outgoing:bank}" } } })).toThrow('candidate: this server does not know the address that REWA uses for prices, so it would ask the real service. Write {outgoing:prices} where the server reads that address, for example "env": {"PRICES_URL": "{outgoing:prices}"}');
});

it("reads a call as the other service does: the order of a query, a form and the headers of a library mean nothing", () => {
  const call = (path: string, headers: [string, string][] = [], body = ""): string => callText({ to: "a", method: "GET", step: 0, group: 0, path, headers, body: Buffer.from(body) } satisfies Call);
  expect(call("/a%20b?x=1&y=2+3")).toBe(call("/a b?y=2%203&x=1", [["user-agent", "Go"], ["accept", "*/*"]]));
  const form: [string, string] = ["content-type", "application/x-www-form-urlencoded"];
  expect(call("/", [form], "a=1&b=2")).toBe(call("/", [form], "b=2&a=1"));
  expect(call("/", [["accept", "text/xml"]])).not.toBe(call("/"));
});
