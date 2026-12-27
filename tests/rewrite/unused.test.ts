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

  it("are not named when only users of a library call them, or when they are handed on", () => {
    expect(unusedInPort(["open"], map({ "api.go": "func Open(x []int64) int64 {\n\treturn 0\n}\n" }), ORIGINAL)).toEqual([]);
    expect(unusedInPort(["deepQuery"], map({ "m.py": "def deep_query(value, q):\n    return value\n", "s.py": "from m import deep_query\n\nROUTES = {'q': deep_query}\n" }), ORIGINAL)).toEqual([]);
  });
});
