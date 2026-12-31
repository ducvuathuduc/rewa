import { describe, expect, it } from "vitest";
import { unusedInPort } from "../../src/rewrite/unused.js";

const map = (files: Record<string, string>): Map<string, string> => new Map(Object.entries(files));
const ORIGINAL = map({
  "mixins.js": "module.exports = {\n  deepQuery,\n  createId\n};\n// deepQuery(value) is called below\nfunction deepQuery(value, q) {\n  return value.some((v) => deepQuery(v, q));\n}\nfunction createId(all) {\n  return all.length;\n}\n",
  "plural.js": 'const { deepQuery } = require("./mixins");\nconst find = (db, q) => db.filter((x) => _.deepQuery(x, q));\n',
  "api.js": "export function open(x) {\n  return createId(x);\n}\n",
});

describe("functions that REWA compared and the port does not use", () => {
  it("are named when other code of the original calls them", () => {
    const port = (server: string) => map({
      "src/lib.rs": "pub mod mixins;\npub use mixins::deep_query;\n",
      "src/mixins.rs": "/// Like deep_query of the original.\npub fn deep_query(value: bool, q: bool) -> bool {\n    value && deep_query(q, q)\n}\npub fn create_id(all: &[i64]) -> f64 {\n    all.len() as f64\n}\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn a() { deep_query(true, true); }\n}\n",
      "src/server.rs": server,
      "tests/all.rs": "fn b() { deep_query(true, false); }\n",
    });
    const names = ["deepQuery", "createId", "open"];
    expect(unusedInPort(names, port("use crate::mixins::create_id;\nfn matches_query() -> f64 {\n    deep_query::other(create_id(&[]))\n}\n"), ORIGINAL)).toEqual(["deepQuery"]);
    expect(unusedInPort(names, port("fn all() -> (bool, f64) {\n    (crate::mixins::deep_query(true, true), crate::mixins::create_id(&[]))\n}\n"), ORIGINAL)).toEqual([]);
  });

  it("are named although a built-in function has the same name", () => {
    expect(unusedInPort(["round"], map({ "round.ts": "export function round(x: number): number {\n  return Math.round(x);\n}\n", "sum.ts": "const own = (x: number): number => Math.round(x);\n" }), map({ "a.js": "exports.total = (x) => round(x);\n", "round.js": "function round(x) {\n  return x;\n}\n" }))).toEqual(["round"]);
  });

  it("are not named when a text in the code looks like a comment, or when tests stand in front of the code", () => {
    // httpbin: `"image/*"` in one function and `"*/*"` in another one.
    const before = map({ "a.py": "def parse(x):\n    return x\n", "b.py": "from a import parse\ndef view(x):\n    return parse(x)\n" });
    const helpers = "const ALL: &str = \"image/*\";\npub fn parse(x: &str) -> String {\n    x.into()\n}\n";
    expect(unusedInPort(["parse"], map({ "src/a.rs": helpers, "src/b.rs": 'fn any(x: &str) -> bool {\n    x.contains("image/*")\n}\npub fn view(x: &str) -> App {\n    App { name: parse(x) }\n}\nfn all(x: &str) -> bool {\n    x == "*/*"\n}\n' }), before)).toEqual([]);
    expect(unusedInPort(["parse"], map({ "src/a.rs": helpers, "src/b.rs": "#[cfg(test)]\nmod tests {\n    fn a() {}\n}\n\npub fn view(x: &str) -> String {\n    match parse(x) { y => y }\n}\n" }), before)).toEqual([]);
    // A call that stands only in a comment or in tests is none.
    expect(unusedInPort(["parse"], map({ "src/a.rs": helpers, "src/b.rs": "/* parse(x) */\n// parse(x)\npub fn view(x: &'static str) -> &'static str {\n    x\n}\n#[cfg(test)]\nmod tests {\n    fn a() { super::parse(\"\"); }\n}\n" }), before)).toEqual(["parse"]);
  });

  it("are named when the name stands only in a comment at the end of a line, also beside a text that holds //", () => {
    const before = map({ "a.py": "def parse(x):\n    return x\n", "b.py": "from a import parse\ndef view(x):\n    return parse(x)\n" });
    const of = (files: Record<string, string>) => unusedInPort(["parse"], map(files), before);
    const rust = "pub fn parse(x: &str) -> String {\n    x.into()\n}\n";
    expect(of({ "src/a.rs": rust, "src/b.rs": "pub fn view(x: &str) -> String {\n    x.to_string() // parse(x)\n}\n" })).toEqual(["parse"]);
    expect(of({ "a.ts": "export const parse = (x: string) => x;\n", "b.ts": "export const view = (x: string) => x; // parse(x)\n" })).toEqual(["parse"]);
    expect(of({ "a.py": "def parse(x):\n    return x\n", "b.py": "def view(x):\n    return x  # parse(x)\n" })).toEqual(["parse"]);
    // A text with // is no comment: the call after it still counts, and // in Python is floor division.
    expect(of({ "a.ts": "export const parse = (x: string) => x;\n", "b.ts": 'const url = "http://x";\nexport const view = (x: string) => parse(url + x);\n' })).toEqual([]);
    expect(of({ "a.py": "def parse(x):\n    return x\n", "b.py": "def view(x):\n    return parse(x) // 2\n" })).toEqual([]);
  });

  it("are not named when the port calls them with types, under another name, or beside a text in single quotes", () => {
    const before = map({ "a.py": "def parse(x):\n    return x\n", "b.py": "from a import parse\ndef view(x):\n    return parse(x)\n" });
    const of = (files: Record<string, string>) => unusedInPort(["parse"], map(files), before);
    const rust = "pub fn parse<T: AsRef<str>>(x: T) -> String {\n    x.as_ref().into()\n}\n";
    expect(of({ "src/a.rs": rust, "src/b.rs": "pub fn view(x: &str) -> String {\n    crate::a::parse::<&str>(x)\n}\n" })).toEqual([]);
    expect(of({ "src/a.rs": rust, "src/b.rs": "use crate::a::parse as read;\npub fn view(x: &str) -> String {\n    read(x)\n}\n" })).toEqual([]);
    expect(of({ "a.ts": "export const parse = (x: string) => x;\n", "b.ts": "import { parse } from './a';\nconst ANY = 'image/*';\nexport const view = (x: string) => parse(x);\nconst ALL = '*/*';\n" })).toEqual([]);
    expect(of({ "a.py": "def parse(x):\n    return x\n", "b.py": "from a import parse\nANY = 'image/*'\ndef view(x):\n    return parse(x)\nALL = '*/*'\n" })).toEqual([]);
    // Another name that nothing uses says nothing, and a module of that name is no call.
    expect(of({ "src/a.rs": rust, "src/b.rs": "use crate::a::parse as read;\npub fn view<'a>(x: &'a str) -> &'a str {\n    parse::other(x)\n}\n" })).toEqual(["parse"]);
  });

  it("are not named when only users of a library call them, or when they are handed on", () => {
    expect(unusedInPort(["open"], map({ "api.go": "func Open(x []int64) int64 {\n\treturn 0\n}\n" }), ORIGINAL)).toEqual([]);
    expect(unusedInPort(["deepQuery"], map({ "m.py": "def deep_query(value, q):\n    return value\n", "s.py": "from m import deep_query\n\nROUTES = {'q': deep_query}\n" }), ORIGINAL)).toEqual([]);
  });
});
