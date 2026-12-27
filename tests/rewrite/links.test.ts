// Links between parts of a project that no import shows: each has a place on both sides.

import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { type Link, findLinks } from "../../src/rewrite/links.js";
import { scanProject } from "../../src/rewrite/scan.js";
import { FIVE } from "./five.js";
import { project } from "./project.js";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

async function links(files: Record<string, string>): Promise<string[]> {
  const root = project(files);
  made.push(root);
  return findLinks(await scanProject(root)).map((l: Link) => `${l.from} -> ${l.to} ${l.kind} ${l.name}`);
}

describe("links between the parts of a project", () => {
  it("are found in a system of five languages, each from both sides, and no other one", async () => {
    expect((await links(FIVE)).sort()).toEqual([
      "batch/CLOSE.cbl:5 -> db/schema.sql:1 table orders",
      "batch/CLOSE.jcl:2 -> batch/CLOSE.cbl:2 start CLOSE-DAY",
      "batch/nightly.sh:2 -> db/close.sql start db/close.sql",
      "batch/nightly.sh:2 -> pricing/app.py start pricing/app.py",
      "gateway/src/server.ts:3 -> pricing/app.py service PRICING_URL",
      "gateway/src/server.ts:6 -> pricing/app.py:5 request GET /quote",
      "gateway/src/server.ts:7 -> stock/main.go:6 file orders.jsonl",
      "pricing/native.py:5 -> native/round.c:3 function round_half",
    ]);
  });

  it("puts a COBOL program after the ones it calls and the text it copies", async () => {
    const root = project({ "A.cbl": "       PROGRAM-ID. A.\n           CALL 'B'.\n      *    CALL 'C'.\n           COPY ORDREC.\n", "B.cbl": "       PROGRAM-ID. B.\n", "C.cbl": "       PROGRAM-ID. C.\n", "copy/ORDREC.cpy": "       01 ORD PIC X.\n" });
    made.push(root);
    expect((await scanProject(root)).files.map((f) => [f.path, f.uses])).toEqual([["A.cbl", ["B.cbl", "copy/ORDREC.cpy"]], ["B.cbl", []], ["C.cbl", []], ["copy/ORDREC.cpy", []]]);
  });

  const server = (path: string) => `const app = require("express")();\napp.get("${path}", (req, res) => res.json({}));\napp.listen(1);\n`;
  it.each([
    ["another host answers there", { "a/package.json": "{}", "a/x.js": 'fetch("https://api.example.org/quote");', "b/package.json": "{}", "b/s.js": server("/quote") }],
    ["two services have the route and nothing says which one is meant", { "a/package.json": "{}", "a/x.js": "fetch(`${BASE}/health`);", "b/package.json": "{}", "b/s.js": server("/health"), "c/package.json": "{}", "c/s.js": server("/health") }],
    ["the service calls its own route", { "a/package.json": "{}", "a/x.js": 'fetch("/quote");', "a/s.js": server("/quote") }],
    ["the text is a folder", { "a/package.json": "{}", "a/x.js": "readFile(`${dir}/quote`);", "b/package.json": "{}", "b/s.js": server("/quote") }],
    ["the method is another one", { "a/package.json": "{}", "a/x.js": 'axios.post(BASE + "/quote", {});', "b/package.json": "{}", "b/s.js": server("/quote") }],
    ["both only read the file", { "a/package.json": "{}", "a/x.js": 'readFileSync("prices.csv");', "b/requirements.txt": "", "b/y.py": 'open("prices.csv")\n' }],
    ["each has settings of its own", { "a/package.json": "{}", "a/x.js": 'writeFileSync("config.json", "");', "b/requirements.txt": "", "b/y.py": 'open("config.json")\n' }],
    ["two tools name a file in the usual way", { "a/package.json": "{}", "a/x.js": 'writeFileSync(join(dir, "summary.json"), "");', "b/requirements.txt": "", "b/y.py": 'open("summary.json")\n' }],
    ["a comment speaks of a table", { "db/schema.sql": "CREATE TABLE orders (id INT);\n", "a/x.js": "// update orders from the list\nconst a = 1;\n" }],
    ["a script only copies a program", { "a/x.py": "x = 1\n", "tools/ship.sh": "cp ../a/x.py /srv && chmod +x ../a/x.py\n", "Dockerfile": "COPY a/x.py /srv/\n" }],
    ["the name in front could be any service", { "a/package.json": "{}", "a/x.js": 'apiClient.get("/items/7");', "api/package.json": "{}", "api/s.js": server("/items/:id"), "stock/package.json": "{}", "stock/s.js": server("/items/:id") }],
    ["a method has the name of a C function", { "native/r.c": "int round_half(int x) {\n  return x;\n}\n", "p/x.py": "tool.round_half(1)\n" }],
  ] as [string, Record<string, string>][])("are not made up when %s", async (_, files) => expect(await links(files)).toEqual([]));

  it("read a banner of stars and a long line in no time", async () => {
    const stars = `/*\n ${"*".repeat(4000)}\n${"word ".repeat(2000)}\n*/\nint half(int x) {\n  return x / 2;\n}\n`;
    const from = Date.now();
    expect(await links({ "native/r.c": stars, "p/x.py": 'import ctypes\nlib = ctypes.CDLL("r")\nlib.half(2)\n' })).toEqual(["p/x.py:3 -> native/r.c:5 function half"]);
    expect(Date.now() - from).toBeLessThan(3000);
  });

  it("finds the service by the name in the address or in the variable, and paths that are put together", async () => {
    const two = { "b/package.json": "{}", "b/s.js": server("/items/:id"), "stock/package.json": "{}", "stock/s.js": server("/items/:id") };
    expect(await links({ ...two, "a/package.json": "{}", "a/x.js": "fetch(`${STOCK_URL}/items/${id}`);" })).toEqual(["a/x.js:1 -> stock/s.js:2 request GET /items/:id"]);
    expect(await links({ ...two, "a/x.py": 'requests.get("http://stock:80/items/" + sku)\n' })).toEqual(["a/x.py:1 -> stock/s.js:2 request GET /items/:id"]);
    expect(await links({ ...two, "a/main.go": 'package main\n\nfunc f() { http.NewRequest("GET", stockURL+"/items/7", nil) }\n' })).toEqual(["a/main.go:3 -> stock/s.js:2 request GET /items/:id"]);
  });
});
