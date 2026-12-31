import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { nameOfFile } from "../../src/adapters/lang/kit.js";
import { NodeSourceAdapter, NodeTargetAdapter } from "../../src/adapters/lang/node.js";
import { scanNodeUnit } from "../../src/adapters/scan/node.js";
import type { Canonical } from "../../src/engine/canonical.js";
import type { CaseEnv } from "../../src/adapters/types.js";
import { removeTemp } from "../../src/temp.js";

const made: string[] = [];
const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), "rewa-cjs-"));
  made.push(dir);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  return dir;
};
afterAll(() => made.forEach((dir) => removeTemp(dir)));

const source = new NodeSourceAdapter();
afterAll(() => source.dispose());
const env: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const num = (v: number): Canonical => ({ t: "float", v: String(v) });
const str = (v: string): Canonical => ({ t: "str", v });

/** What a call of a function returns, read from its own file. */
async function call(root: string, file: string, symbol: string, args: Canonical[]): Promise<unknown> {
  const signature = await source.readSignature(root, { file, symbol });
  const seen = await source.runCase(root, signature, { origin: "real", args }, env);
  return seen.kind === "return" ? seen.value : seen;
}

describe("CommonJS files as originals", () => {
  const forms: [string, string, string[]][] = [
    ["exports.name = and module.exports.name =", "exports.add = function (a, b) { return a * b }\nmodule.exports.sub = sub\nfunction sub(a, b) { return a - b }\nexports.LIMIT = 3\n", ["add", "sub"]],
    ["module.exports = { ... }", "const mul = (a, b) => a * b\nfunction div(a, b) { return a / b }\nmodule.exports = { mul, over: div, neg: function (a) { return -a }, abs(a) { return Math.abs(a) }, LIMIT: 4 }\n", ["abs", "mul", "neg", "over"]],
    ["module.exports = function name", "module.exports = function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)) }\n", ["clamp"]],
    ["module.exports = name with members", "function parse(s) { return s.split(',') }\nfunction join(xs) { return xs.join(',') }\nmodule.exports = parse\nmodule.exports.join = join\n", ["join", "parse"]],
    ["exports = module.exports = name", "exports = module.exports = trim\nfunction trim(s) { return s.trim() }\n", ["trim"]],
    ["a function without a name", "module.exports = (s) => s.trim()\n", ["default"]],
    ["an object filled first", "const api = {}\napi.first = function (xs) { return xs[0] }\napi.last = (xs) => xs[xs.length - 1]\nmodule.exports = api\n", ["first", "last"]],
    ["the output of a compiler", 'Object.defineProperty(exports, "__esModule", { value: true });\nexports.round = void 0;\nconst round = (x) => Math.round(x);\nexports.round = round;\nexports.default = round;\n', ["default", "round"]],
    ["a file that reads a JSON file beside it", "const limits = require('./limits.json')\nexports.cap = (n) => { const most = limits.most; return Math.min(n, most) }\n", ["cap"]],
    ["a list, a class and another module", "class Box { get() { return 1 } }\nmodule.exports = { Box, list: [1, 2], other: require('./other') }\n", []],
  ];
  it.each(forms)("finds the functions of %s", async (_, code, names) => {
    const root = project({ "a.js": code, "other.js": "module.exports = 1\n", "limits.json": '{"most": 9}\n' });
    expect((await source.discoverUnits(root)).map((u) => u.symbol)).toEqual(names);
    for (const symbol of names) expect(() => scanNodeUnit(root, { file: "a.js", symbol })).not.toThrow();
  });

  it("calls each form, also a function that uses its neighbour through this", async () => {
    const root = project({
      "table.js": "module.exports = { half(n) { return n / 2 }, quarter(n) { return this.half(n * 1) / 2 } }\n",
      "clamp.js": forms[2]![1],
      "trim.js": forms[5]![1],
      "built.js": forms[7]![1],
    });
    expect(await call(root, "table.js", "quarter", [num(8)])).toEqual(num(2));
    expect(await call(root, "clamp.js", "clamp", [num(9), num(1), num(5)])).toEqual(num(5));
    expect(await call(root, "trim.js", "default", [str(" a ")])).toEqual(str("a"));
    expect(await call(root, "built.js", "default", [num(1.6)])).toEqual(num(2));
    expect(await call(root, "built.js", "round", [num(1.6)])).toEqual(num(2));
  });

  it("names a class it cannot call", async () => {
    const root = project({ "a.js": "class Box { get() { return 1 } }\nmodule.exports = Box\n", "b.js": "exports.Bag = class { put(x) { return x } }\n" });
    expect((await source.leftOut(root)).map((u) => `${u.file}#${u.symbol}`)).toEqual(["a.js#Box", "b.js#Bag"]);
  });

  it("treats a class that is exported under two names the same way", async () => {
    const root = project({
      "a.js": "exports.HttpServer = exports.HTTPServer = HttpServer\nexports.createServer = function (options) { return new HttpServer(options) }\nfunction HttpServer(options) { this.root = options && options.root }\nHttpServer.prototype.listen = function () { this.server.listen.apply(this.server, arguments) }\nHttpServer.prototype.close = function () { return this.server.close() }\n",
    });
    expect((await source.discoverUnits(root)).map((u) => u.symbol)).toEqual(["createServer"]);
    expect((await source.leftOut(root)).map((u) => u.symbol).sort()).toEqual(["HTTPServer", "HttpServer"]);
    const withMethods = new NodeSourceAdapter({ methods: true });
    try {
      expect((await withMethods.discoverUnits(root)).map((u) => u.symbol)).toEqual(["createServer", "HttpServer.listen", "HttpServer.close", "HTTPServer.listen", "HTTPServer.close"]);
    } finally {
      withMethods.dispose();
    }
  });

  it("takes real inputs from tests that load the function in any of the usual ways", async () => {
    const root = project({
      "lib/half.js": "module.exports = function half(n) { return n / 2 }\n",
      "lib/more.js": "exports.twice = (n) => n * 2\n",
      "index.js": "const more = require('./lib/more')\nmodule.exports = { half: require('./lib/half'), ...more, double: more.twice }\n",
      "test/a.test.js": "const lib = require('..')\nconst half = require('../lib/half')\nconst { twice } = require('../lib/more')\nconst again = require('../lib/more').twice\nit('x', () => { lib.half(1); half(2); lib.twice(3); twice(4); again(5); lib.double(6) })\n",
    });
    const inputs = async (file: string, symbol: string): Promise<unknown[]> => (await source.harvestRealInputs(root, await source.readSignature(root, { file, symbol }))).cases.map((c) => Number((c.args[0] as { v: string }).v));
    expect(await inputs("lib/half.js", "half")).toEqual([1, 2]);
    expect(await inputs("lib/more.js", "twice")).toEqual([3, 4, 5, 6]);
  });
});

describe("JavaScript without types", () => {
  const types = async (code: string, tests = ""): Promise<Record<string, unknown>> => {
    const root = project({ "a.js": code, "a.test.js": tests });
    const out: Record<string, unknown> = {};
    for (const u of await source.discoverUnits(root)) {
      const s = await source.readSignature(root, u).catch((e: Error) => e.message);
      out[u.symbol] = typeof s === "string" ? s : s.params.map((p) => p.type);
    }
    return out;
  };

  it("reads the types of parameters from what the code does with them", async () => {
    const read = await types(`
exports.words = (s) => s.split(' ')
exports.area = (w, h) => w * h
exports.page = (d) => d.getFullYear() + '-' + d.getMonth()
exports.total = (items) => items.reduce((sum, it) => sum + it.price * it.qty, 0)
exports.keys = (o) => Object.keys(o).sort()
exports.table = { }
`);
    expect(read.words).toEqual([{ t: "str" }]);
    expect(read.area).toEqual([{ t: "float" }, { t: "float" }]);
    expect(read.page).toEqual([{ t: "datetime" }]);
    expect(read.total).toMatchObject([{ t: "list" }]);
    expect(read.keys).toMatchObject([{ t: "map", key: { t: "str" } }]);
  });

  it("goes by what the tests pass when they say more", async () => {
    const read = await types("exports.count = (xs) => xs.length\n", "const { count } = require('./a')\ncount(['a', 'b'])\n");
    expect(read.count).toEqual([{ t: "list", of: { t: "str" } }]);
  });

  it("says so when nothing shows what a parameter is, and never calls such a function without it", async () => {
    expect((await types("exports.same = (a, b) => a === b\n")).same).toBe("a.js#same: nothing in the code or its tests shows what a is; give it a type with a JSDoc @param comment");
  });
});

describe("where a TypeScript port keeps a function", () => {
  it("finds it in another file than the original's", async () => {
    const root = project({ "src/clamp.js": "module.exports = function clamp(x, lo, hi) { return Math.min(hi, Math.max(lo, x)) }\n" });
    const port = project({ "src/math/index.ts": "export default function clamp(x: number, lo: number, hi: number): number { return Math.min(hi, Math.max(lo, x)); }\n" });
    const target = new NodeTargetAdapter();
    try {
      const signature = await source.readSignature(root, { file: "src/clamp.js", symbol: "clamp" });
      expect(await target.build(port, signature)).toMatchObject({ exitCode: 0 });
      expect(await target.runCase(port, signature, { origin: "real", args: [num(9), num(1), num(5)] }, env)).toMatchObject({ kind: "return", value: num(5) });
    } finally {
      target.dispose();
    }
  }, 60_000);

  it("names a function that has no name of its own like its file", () => {
    expect(["src/rewriter.js", "src/get-full-url.js", "src/router/index.js", "2d.js"].map(nameOfFile)).toEqual(["rewriter", "getFullUrl", "router", "_2d"]);
  });
});
