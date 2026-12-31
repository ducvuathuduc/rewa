// `check --all` names every route, command and option of the original that no request and no case reached.

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { checkHttp } from "../../src/rewa/http/check.js";
import type { Answer } from "../../src/rewrite/answer.js";
import { HOME } from "../../src/rewrite/state.js";
import { pythonAvailable } from "../helpers/toolchains.js";
import { type Place, opened, place } from "./run.js";

type Json = Record<string, any>;
const TSC = createRequire(import.meta.url).resolve("typescript/bin/tsc");
const services = { services: { checkHttp } };
const all = (at: Place): Promise<Answer> => at.rewa("check", { all: true, approve: true }, services);
const last = (a: Answer): string => a.text.slice(a.text.lastIndexOf("\nNext: ") + 1);

const SERVER = `const { createServer } = require("node:http");
createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const send = (body) => res.setHeader("content-type", "application/json").end(JSON.stringify(body));
  if (req.method === "GET" && path === "/price") return send({ price: 2.5 });
  if (req.method === "GET" && path === "/tax") return send({ tax: 0.19 });
  if (req.method === "POST" && path === "/orders") return send({ order: 1 });
  res.statusCode = 404;
  send({ error: "not found" });
}).listen(Number(process.env.PORT));
`;
/** The same in TypeScript, with its own types so that it needs no library. */
const port = (routes: string): string => `declare const process: { env: Record<string, string>; getBuiltinModule(name: string): any };
const { createServer } = process.getBuiltinModule("node:http");
createServer((req: any, res: any) => {
  const path = new URL(req.url, "http://x").pathname;
  const send = (body: object): void => res.setHeader("content-type", "application/json").end(JSON.stringify(body));
${routes}  res.statusCode = 404;
  send({ error: "not found" });
}).listen(Number(process.env.PORT));
`;
const PRICE = '  if (req.method === "GET" && path === "/price") return send({ price: 2.5 });\n';
const TAX = '  if (req.method === "GET" && path === "/tax") return send({ tax: 0.19 });\n';
const ORDERS = '  if (req.method === "POST" && path === "/orders") return send({ order: 1 });\n';
const HTTP = JSON.stringify({ schema: "rewa.http/1", source: { run: ["node", "server.js"], env: { PORT: "{port}" } }, candidate: { build: ["node", TSC, "-p", "typescript"], run: ["node", "typescript/dist/server.js"], env: { PORT: "{port}" } }, ready: "/price", requests: "requests.jsonl" });

describe("the routes of a finished service", () => {
  let at: Place;

  it("does not pass while two of three routes were never asked, and names both", async () => {
    at = place({ "package.json": '{"name":"routes"}', "server.js": SERVER, "rewa.http.json": HTTP, "requests.jsonl": '{"path":"/price"}\n' });
    await at.rewa("start", { to: "typescript" });
    // The port has a wrong tax and no orders at all.
    at.write("typescript/src/server.ts", port(PRICE + TAX.replace("0.19", "0.2")));
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(3);
    expect(a.text).toContain("INCOMPLETE   nothing differs, but 2 of 3 routes were never compared");
    expect(a.text).toMatch(/\n {4}2 of 3 routes were never asked:\n {6}GET \/tax +server\.js:6\n {6}POST \/orders +server\.js:7\n/);
    expect(last(a)).toContain("add a request for each to requests.jsonl");
    expect(last(a)).toContain('rewa rewrite note --skip "GET /tax" --why "<reason>"');
    expect(a.json).toMatchObject({ decision: "incomplete" });
    expect(JSON.parse(at.read(`${HOME}/report.json`)).offers).toMatchObject([{ name: "GET /price", at: "server.js:5", reached: true }, { name: "GET /tax", reached: false }, { name: "POST /orders", reached: false }]);
  });

  it("fails as soon as they are recorded, because the port has them wrong", async () => {
    at.write("requests.jsonl", '{"path":"/price"}\n{"path":"/tax"}\n{"method":"POST","path":"/orders","json":{}}\n');
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(1);
    expect(a.text).toContain("FAILED");
    expect(a.text).not.toContain("never compared");
  });

  it("passes when every route is right", async () => {
    at.write("typescript/src/server.ts", port(PRICE + TAX + ORDERS));
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("Compared by the requests: 3 of 3 routes");
  });

  it("lets a person take one out with a reason, which stays in the report", async () => {
    at.write("requests.jsonl", '{"path":"/price"}\n{"path":"/tax"}\n');
    expect((await all(at)).exitCode).toBe(3);
    expect(await at.rewa("note", { skip: "POST /orders" })).toMatchObject({ exitCode: 2, text: expect.stringContaining("say why") });
    expect(await at.rewa("note", { skip: "POST /order", why: "x" })).toMatchObject({ exitCode: 2, text: expect.stringContaining("Did you mean POST /orders?") });
    expect(await at.rewa("note", { skip: "POST /orders", why: "the shop takes\n no orders any more" })).toMatchObject({ exitCode: 0, text: expect.stringContaining("POST /orders") });
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("Taken out: POST /orders: the shop takes no orders any more");
    expect(at.read(`${HOME}/report.md`)).toContain("POST /orders: the shop takes no orders any more");
    // The status of a new session knows it too.
    expect((await at.rewa("status")).text).toContain("2 of 3 routes recorded, 1 taken out");
  });
});

describe("the commands and options of a finished program", () => {
  const CLI = `#!/usr/bin/env node
const [command, ...rest] = process.argv.slice(2);
const upper = rest.includes("--upper");
if (command === "hello") console.log(upper ? "HELLO" : "hello");
else if (command === "bye") console.log("bye");
else console.log(\`Usage: greet <command> [options]

Commands:
  hello  Say hello
  bye    Say goodbye

Options:
  -u, --upper  In large letters
  -h, --help   This text\`);
`;
  const port = (bye: string): string => CLI.replace("#!/usr/bin/env node\n", "declare const process: { argv: string[] };\n").replace('console.log("bye")', bye);
  const APP = JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "greet.js"] }, candidate: { build: ["node", TSC, "-p", "typescript"], run: ["node", "typescript/dist/greet.js"] }, fresh: [], cases: "cases.jsonl" });
  const cases = (...all: string[][]): string => all.map((args, i) => `${JSON.stringify({ name: `c${i}`, args, stdin: "" })}\n`).join("");
  let at: Place;

  it("names a command and an option that no case uses, by the help text and the source", async () => {
    at = place({ "package.json": '{"name":"greet","bin":"greet.js"}', "greet.js": CLI, "rewa.app.json": APP, "cases.jsonl": cases(["hello"], ["--help"]) });
    await at.rewa("start", { to: "typescript" });
    // Nobody wrote the second command.
    at.write("typescript/src/greet.ts", port('console.log("not there")'));
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(3);
    expect(a.text).toContain("INCOMPLETE   nothing differs, but 1 of 2 commands and 1 of 2 options were never compared");
    expect(a.text).toMatch(/\n {6}--upper, -u +greet\.js:3\n {6}bye +greet\.js:5\n/);
    expect(last(a)).toContain("Next: add a case for each to cases.jsonl, then run rewa rewrite check --all --approve again");
    expect((await at.rewa("status")).text).toContain("greet (command): rewa.app.json, compared by rewa rewrite check --all --approve\n    1 of 2 commands, 1 of 2 options recorded\n    Not recorded: --upper, bye\n");
  });

  it("fails when a case shows that the command is wrong, and passes when all of them are used", async () => {
    at.write("cases.jsonl", cases(["hello", "-u"], ["hello"], ["--help"], ["bye"]));
    // `-u` is in the help, and the program does not know it: that is how the original answers.
    expect((await all(at)).exitCode).toBe(1);
    at.write("typescript/src/greet.ts", port('console.log("bye")'));
    const a = await all(at);
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("Compared by the cases: 2 of 2 commands, 2 of 2 options");
  });
});

describe.skipIf(!pythonAvailable())("a script beside the command", () => {
  it("has options of its own, which no case of the command can reach", async () => {
    // tabulate: a benchmark beside the package.
    const parse = (option: string): string => `import argparse\ndef main():\n    p = argparse.ArgumentParser()\n    p.add_argument("${option}")\n    p.parse_args()\nif __name__ == "__main__":\n    main()\n`;
    const at = await opened({ "pyproject.toml": '[project]\nname = "tab"\n[project.scripts]\ntab = "tab:main"\n', "tab/__init__.py": parse("--grid"), "bench.py": parse("--onlyself"), "cases.jsonl": '{"name":"grid","args":["--grid","x"]}\n' });
    at.write("rewa.app.tab.json", JSON.stringify({ schema: "rewa.app/1", source: { run: ["python", "-m", "tab"] }, candidate: { run: ["rust/target/release/tab"] }, fresh: [], cases: "cases.jsonl" }));
    const said = async (): Promise<string> => (await at.rewa("status")).text;
    expect(await said()).toContain("rewa.app.bench.json is missing");
    expect(await said()).not.toContain("--onlyself");
    // Once there is a file for its check, it is asked for.
    at.write("bench.jsonl", '{"name":"none","args":[]}\n');
    at.write("rewa.app.bench.json", JSON.stringify({ schema: "rewa.app/1", source: { run: ["python", "bench.py"] }, candidate: { run: ["rust/target/release/bench"] }, fresh: [], cases: "bench.jsonl" }));
    expect(await said()).toContain("--onlyself");
  });
});
