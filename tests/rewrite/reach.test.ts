// Functions that only the original itself can call: which ones they are, and what a check says when the port has none of them.

import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { onlyInside } from "../../src/rewrite/reach.js";
import type { Rewrite } from "../../src/rewrite/state.js";
import { rustLinks } from "../helpers/toolchains.js";
import { project } from "./project.js";
import { type Place, place } from "./run.js";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));

/** Those of these functions, as `file#name`, that only the program itself can call. `planned`: the files of the plan, when that is not every code file. */
function inside(files: Record<string, string>, functions: string[], o: { planned?: string[]; folders?: string[] } = {}): string[] {
  const root = project(files);
  made.push(root);
  const code = o.planned ?? Object.keys(files).filter((f) => /\.(?:[cm]?[jt]s|py|go)$/.test(f));
  const is = onlyInside({ root, plan: { packages: [{ files: code.map((path) => ({ path })) }], ...(o.folders === undefined ? {} : { folders: o.folders }) } } as unknown as Rewrite);
  return functions.filter((f) => is({ file: f.split("#")[0]!, symbol: f.split("#")[1]! }));
}
const manifest = (value: object): string => JSON.stringify({ name: "shop", ...value });

describe("what a package of npm gives out", () => {
  it("is what its entry hands on: whole files, single names, and nothing of what they use", () => {
    const files = {
      "package.json": manifest({ exports: { ".": { import: "./dist/shop.mjs", require: "./index.js" }, "./package.json": "./package.json" } }),
      "index.js": "'use strict';\nvar loader = require('./lib/loader');\nmodule.exports.Schema = require('./lib/schema');\nmodule.exports.load = loader.load;\nmodule.exports.types = {\n  int: require('./lib/int')\n};\nmodule.exports.old = renamed('repeat', loader.gone);\n",
      "lib/loader.js": "var common = require('./common');\nfunction load(a) { return common.repeat(a, 2); }\nmodule.exports.load = load;\nmodule.exports.inner = load;\n",
      "lib/schema.js": "var common = require('./common');\nfunction Schema() {}\nSchema.prototype.extend = function extend(a) { return common.extend(a); };\nmodule.exports = Schema;\n",
      "lib/int.js": "module.exports = function (a) { return a; };\n", "lib/common.js": "module.exports.repeat = 1;\nmodule.exports.extend = 2;\n",
    };
    const all = ["lib/loader.js#load", "lib/loader.js#inner", "lib/schema.js#Schema.extend", "lib/int.js#default", "lib/common.js#repeat", "lib/common.js#extend"];
    expect(inside(files, all)).toEqual(["lib/loader.js#inner", "lib/common.js#repeat", "lib/common.js#extend"]);
    // `./*` gives every file.
    expect(inside({ ...files, "package.json": manifest({ exports: { ".": "./index.js", "./*": "./*" } }) }, all)).toEqual([]);
  });

  it("follows names over index files, in TypeScript as well", () => {
    const files = {
      "package.json": manifest({ main: "dist/index.js", exports: { ".": "./dist/index.js", "./money": "./dist/money.js" } }),
      "src/index.ts": 'export { total as sum } from "./cart/index.js";\nexport * from "./text";\nimport { half } from "./half";\nexport const both = { half };\nexport function own() { return 1; }\n',
      "src/cart/index.ts": 'export * from "./total";\nexport { hidden } from "./hidden";\n', "src/cart/total.ts": "export function total() {}\nexport function more() {}\n", "src/cart/hidden.ts": "export function hidden() {}\n",
      "src/text.ts": 'import { pad } from "./pad";\nexport const text = (a: string) => pad(a);\n', "src/pad.ts": "export function pad(a: string) { return a; }\n", "src/half.ts": "export function half() {}\n", "src/money.ts": "export function cents() {}\n",
    };
    expect(inside(files, ["src/index.ts#own", "src/cart/total.ts#total", "src/cart/total.ts#more", "src/text.ts#text", "src/pad.ts#pad", "src/half.ts#half", "src/money.ts#cents"])).toEqual(["src/cart/total.ts#more", "src/pad.ts#pad"]);
  });

  it("counts what the manual names and what nothing uses when package.json has no exports", () => {
    const files = { "package.json": manifest({ main: "index.js" }), "README.md": 'Use `require("shop/functions/inc")`.\n', "index.js": 'module.exports = { valid: require("./functions/valid") };\n', "functions/valid.js": 'require("./inc"); require("../internal/re");\nmodule.exports = 1;\n', "functions/inc.js": "module.exports = 1;\n", "internal/re.js": "exports.parse = 1;\n", "alone.js": "exports.a = 1;\n" };
    const all = ["functions/valid.js#default", "functions/inc.js#default", "internal/re.js#parse", "alone.js#a"];
    expect(inside(files, all)).toEqual(["internal/re.js#parse"]);
    expect(inside({ ...files, "package.json": manifest({ exports: "./index.js" }) }, all)).toEqual(["functions/inc.js#default", "internal/re.js#parse", "alone.js#a"]);
  });

  it("counts as given out when nobody can tell", () => {
    const lib = { "lib/a.js": "exports.a = 1;\n" };
    const a = ["lib/a.js#a"];
    expect(inside(lib, a)).toEqual([]);
    expect(inside({ ...lib, "package.json": "{" }, a)).toEqual([]);
    // The entry is made by a build from something that is not here, or does its work without a word about it.
    expect(inside({ ...lib, "package.json": manifest({ main: "bundle/index.js" }) }, a)).toEqual([]);
    expect(inside({ ...lib, "package.json": manifest({ main: "index.js" }), "index.js": 'const { a } = require("./lib/a");\nstart(a);\n' }, a)).toEqual([]);
    expect(inside({ ...lib, "package.json": manifest({ main: "index.js" }), "index.js": 'export * from "@/lib/a";\n' }, a)).toEqual([]);
    // Written by a compiler.
    expect(inside({ ...lib, "package.json": manifest({ main: "index.js" }), "index.js": 'var a_1 = require("./lib/a");\nObject.defineProperty(exports, "a", { enumerable: true, get: function () { return a_1.a; } });\n' }, a)).toEqual([]);
    expect(inside({ ...lib, "package.json": manifest({ main: "index.js" }), "index.js": 'Object.assign(module.exports, require("./lib/a"));\n' }, a)).toEqual([]);
  });

  it("is also what its functions and classes hand out, and not what they only work with", () => {
    const ask = ["parser.js#Parser.parse"];
    const of = (index: string, more: Record<string, string> = {}) => inside({ "package.json": manifest({ main: "index.js" }), "index.js": `const { Parser } = require("./parser");\n${index}\n`, "parser.js": 'class Parser {\n  parse(t) { return t.split(","); }\n}\nmodule.exports = { Parser };\n', ...more }, ask);
    for (const index of [
      "module.exports = function create() { return new Parser(); };",
      "exports.create = async (o) => o.old ? undefined : new Parser(o);",
      "exports.create = () => { const p = new Parser(); p.x = 1; return p; };",
      "class Shop { constructor() { this.parser = new Parser(); } }\nmodule.exports = Shop;",
      "module.exports = class Shop { parser = new Parser(); };",
      "module.exports = class Shop extends Parser { one() { return 1; } };",
      'module.exports = { get Parser() { return require("./parser").Parser; } };',
      "const lib = {};\nlib.Parser = Parser;\nmodule.exports = lib;",
      'const lib = {};\nObject.assign(lib, require("./parser"));\nmodule.exports = lib;',
      'for (const n of ["parser"]) exports[n] = require("./" + n);',
    ]) expect(of(index), index).toEqual([]);
    expect(of('const { make } = require("./make");\nexports.create = (o) => make(o);', { "make.js": 'const { Parser } = require("./parser");\nexports.make = (o) => new Parser(o);\n' })).toEqual([]);
    for (const index of [
      "exports.first = (t) => new Parser().parse(t)[0];",
      "exports.all = (t) => { const p = new Parser(); return p.parse(t); };",
      "const cache = new Parser();\nmodule.exports = class Range { test(t) { return cache.parse(t).length; } };",
      "module.exports = class Shop { #parser = new Parser(); one(t) { return this.#parser.parse(t)[0]; } };",
    ]) expect(of(index), index).toEqual(ask);
  });

  it("is what the objects in a public field of a TypeScript class can do", () => {
    const of = (field: string, rest = ": Users;\n  constructor() { this.users = new Users(); }") => inside({ "package.json": manifest({ main: "dist/index.js" }), "src/index.ts": `import { Users } from "./users.js";\nexport class Client { ${field}${rest} }\n`, "src/users.ts": "export class Users { list(n: number) { return n; } }\n" }, ["src/users.ts#Users.list"]);
    expect(of("readonly users")).toEqual([]);
    expect(of("private readonly users")).toEqual(["src/users.ts#Users.list"]);
    expect(of("constructor(readonly users", " = new Users()) {}")).toEqual([]);
    expect(of("constructor(private users", " = new Users()) {}")).toEqual(["src/users.ts#Users.list"]);
  });

  it("is nothing when the package has only a command", () => {
    expect(inside({ "package.json": manifest({ bin: "cli.js" }), "cli.js": 'require("./lib/a");\n', "lib/a.js": "exports.a = 1;\n" }, ["lib/a.js#a"])).toEqual(["lib/a.js#a"]);
  });

  it("is read from the entry of the project also when only a folder is planned", () => {
    const files = { "package.json": manifest({ main: "index.js" }), "index.js": 'exports.a = require("./lib/a").a;\n', "lib/a.js": 'require("./b");\nexports.a = 1;\nexports.c = 1;\n', "lib/b.js": "exports.b = 1;\n" };
    expect(inside(files, ["lib/a.js#a", "lib/b.js#b"], { planned: ["lib/a.js", "lib/b.js"], folders: ["lib"] })).toEqual(["lib/b.js#b"]);
  });
});

describe("what a module of Python or Go gives out", () => {
  it("is what has no _ in front and stands in __all__", () => {
    const files = {
      "shop/__init__.py": "from .tax import (\n    rate,\n    _shown,\n)\n__all__ = ['rate']\ndef other(): pass\n", "shop/tax.py": "def rate(): pass\ndef more(): pass\ndef _shown(): pass\n",
      "shop/_deep.py": "def deep(): pass\n", "shop/text.py": '__all__: list = [\n    "pad",\n    "Label",\n]\ndef pad(): pass\ndef half(): pass\n', "shop/open.py": "__all__ = ['a']\n__all__ += more\ndef b(): pass\n",
    };
    expect(inside(files, ["shop/__init__.py#other", "shop/tax.py#rate", "shop/tax.py#more", "shop/tax.py#_shown", "shop/tax.py#Rate._own", "shop/tax.py#Rate.__len__", "shop/_deep.py#deep", "shop/text.py#pad", "shop/text.py#half", "shop/text.py#Label.show", "shop/open.py#b"])).toEqual(["shop/__init__.py#other", "shop/tax.py#Rate._own", "shop/_deep.py#deep", "shop/text.py#half"]);
  });

  it("is what a package hands on from a module with _ in front, in every way", () => {
    const of = (init: string, more: Record<string, string> = {}) => inside({ "shop/__init__.py": init, "shop/_impl.py": "def parse(t): pass\ndef other(t): pass\n", ...more }, ["shop/_impl.py#parse"]);
    for (const init of ["from ._impl import *\n", "from shop._impl import *\n", "from . import _impl\nparse = _impl.parse\n", "from ._impl import other, \\\n    parse\n", "LAZY = {'parse': '._impl'}\ndef __getattr__(name): pass\n"]) expect(of(init), init).toEqual([]);
    expect(of("", { "shop/api.py": "from ._impl import parse\n__all__ = ['parse']\n" })).toEqual([]);
    expect(of("", { "shop/api.py": "from ._impl import parse\ndef load(t): return parse(t)\n" })).toEqual(["shop/_impl.py#parse"]);
    expect(of("from ._impl import other\n")).toEqual(["shop/_impl.py#parse"]);
  });

  it("is what objects can do that a public function of Python gives back", () => {
    const of = (more: string) => inside({ "shop.py": `class _Conn:\n    def send(self, t):\n        return len(t)\n\n${more}` }, ["shop.py#_Conn.send"]);
    for (const more of [
      "def connect():\n    return _Conn()\n", "def connect(a):\n    c = _Conn(a, (1, 2))\n    c.x = 1\n    return c\n", "def connect() -> '_Conn':\n    return make()\n", "def each(a):\n    for x in a:\n        yield _Conn(x)\n",
      "class Shop:\n    def __init__(self):\n        self.conn = _Conn()\n", "class Conn(_Conn):\n    pass\n", "default = _Conn()\n",
    ]) expect(of(more), more).toEqual([]);
    for (const more of ["def size(t):\n    return _Conn().send(t)\n", "def _open():\n    return _Conn()\n\ndef size(t):\n    return _open().send(t)\n", "class Shop:\n    def __init__(self):\n        self._conn = _Conn()\n", "_default = _Conn()\n"]) expect(of(more), more).toEqual(["shop.py#_Conn.send"]);
  });

  it("is nothing in a folder called internal, for Go", () => {
    expect(inside({ "internal/a.go": "", "pkg/b.go": "" }, ["internal/a.go#A", "pkg/b.go#B"])).toEqual(["internal/a.go#A"]);
  });
});

describe.skipIf(!rustLinks())("a check of a port without the functions that only the original calls", () => {
  const FILES = {
    "package.json": manifest({ main: "index.js" }),
    "index.js": 'const { pad } = require("./lib/common");\n/** @param {string} a @returns {string} */\nexports.label = function label(a) { return pad(a, 6) + "|"; };\n/** @param {string} a @returns {string} */\nexports.twice = function twice(a) { return a + a; };\n',
    "lib/common.js": '/** @param {string} a @param {number} n @returns {string} */\nexports.pad = function pad(a, n) { return a.padEnd(n); };\n/** @param {string} a @returns {string} */\nexports.head = function head(a) { return a.slice(0, 1); };\n',
  };
  const LABEL = 'pub fn label(a: &str) -> String {\n    let wide = a.encode_utf16().count();\n    format!("{a}{}|", " ".repeat(6usize.saturating_sub(wide)))\n}\n';
  const TWICE = "pub fn twice(a: &str) -> String {\n    a.repeat(2)\n}\n";
  let at: Place;
  const all = () => at.rewa("check", { all: true, approve: true, fresh: true });

  it("passes, names them, and still compares one that is there", async () => {
    at = place(FILES);
    expect((await at.rewa("start", { to: "rust" })).exitCode).toBe(0);
    const brief = await at.rewa("brief", { package: "common" });
    expect(brief.text).toContain("Only the original itself calls head, pad. Leave them out when the port does not need them.");
    at.write("rust/src/lib.rs", LABEL + TWICE);
    at.write("rust/src/common.rs", "");
    const a = await all();
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toMatch(/✓ PASSED[\s\S]*2 of 2 packages done, 2 functions compared in [\d,]+ calls[\s\S]*! not compared: head, pad: internal: only the original itself calls this code, and the port has no such function/);
    // One that the port has is compared like every other.
    at.write("rust/src/common.rs", "pub fn head(a: &str) -> String {\n    a.chars().take(2).collect()\n}\n");
    const b = await all();
    expect(b.exitCode).toBe(1);
    expect(b.text).toMatch(/common: head differs/);
    expect(b.text).toContain("not compared: pad: internal");
    // Two that could be meant: the reason does not say that there is none.
    at.write("rust/src/common.rs", ["a", "b"].map((m) => `pub mod ${m} {\n    pub fn pad(a: &str, _n: f64) -> String {\n        a.into()\n    }\n}\n`).join(""));
    const c = await at.rewa("check", { package: "common", approve: true });
    expect(c.text).toContain("pad: internal: only the original itself calls this code, and the port has several functions with this name. Keep one of them public to compare it");
  }, 240_000);

  it("fails without a function that users can call", async () => {
    at.write("rust/src/common.rs", "");
    at.write("rust/src/lib.rs", LABEL);
    const a = await all();
    expect(a.exitCode).toBe(1);
    expect(a.text).toMatch(/index: twice differs/);
    const one = await at.rewa("check", { package: "index", approve: true });
    expect(one.exitCode).toBe(1);
    expect(one.text).toContain("no public function for twice");
    const own = await at.rewa("check", { package: "common", approve: true });
    expect(own.exitCode, own.text).toBe(0);
    expect(own.text).toContain("! not compared: head, pad: internal");
  }, 240_000);
});
