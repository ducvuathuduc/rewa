// The Rust language kit: what a port may look like, and what the runner answers.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKitSource, createKitTarget } from "../../src/adapters/lang/kit.js";
import { rustLinkProbe } from "../../src/adapters/lang/rust.js";
import { rust } from "../../src/adapters/lang/rust-kit.js";
import { bool, bytes, type Canonical, float, int, list, map, nul, object, set, str, undef } from "../../src/engine/canonical.js";
import type { CanonicalType, ObservationView, ParamSignature, UnitSignature } from "../../src/engine/types.js";

const links = (await rustLinkProbe()) === undefined;
const env = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
const STR: CanonicalType = { t: "str" };
const NUM: CanonicalType = { t: "float" };
const INT: CanonicalType = { t: "int" };
const listOf = (of: CanonicalType): CanonicalType => ({ t: "list", of });
const maybe = (of: CanonicalType): CanonicalType => ({ t: "union", of: [of, { t: "null" }] });
const record = (fields: Record<string, CanonicalType>): CanonicalType => ({ t: "map", key: STR, value: NUM, object: true, fields: Object.entries(fields).map(([name, type]) => ({ name, type })) });

const PORT = `
#![forbid(unsafe_code)]
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;

mod inner {
    pub mod deep {
        pub fn twice(n: i64) -> i64 { n * 2 }
    }
    pub fn hidden(n: i64) -> i64 { n }
}
pub use inner::deep::twice;
pub mod text;

#[derive(Debug, Clone, Default)]
pub struct Options<'a> { trim: Option<bool>, sep: Option<&'a str>, max_length: Option<usize> }
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Order { Ascending, Descending }
#[derive(Debug, Clone)]
pub enum Value { Null, Number(f64), Text(String), Many(Vec<Value>) }
#[derive(Debug)]
pub enum Shape { Circle { radius: f64 }, Square { side: f64 } }
#[derive(Debug)]
pub enum Failure { Range(String), Kind { message: String }, Other }
#[derive(Default)]
pub struct Counter { from: i64 }
pub struct Money(pub f64);
pub struct Named { pub name: &'static str, pub message: String }
impl fmt::Display for Named { fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str(&self.message) } }
type Answer<T> = Result<T, Failure>;

pub fn join(parts: &[&str], options: Option<&Options>) -> String {
    let o = options.cloned().unwrap_or_default();
    let mut s = parts.iter().map(|p| if o.trim == Some(true) { p.trim() } else { p }).collect::<Vec<_>>().join(o.sep.unwrap_or(","));
    if let Some(n) = o.max_length { s = s.chars().take(n).collect(); }
    s
}
pub fn sorted(mut xs: Vec<f64>, order: Order) -> Vec<f64> {
    xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    if order == Order::Descending { xs.reverse(); }
    xs
}
pub fn flip(order: Order) -> Order { if order == Order::Ascending { Order::Descending } else { Order::Ascending } }
pub fn describe(v: &Value) -> String { match v { Value::Null => "null".into(), Value::Number(n) => format!("n{n}"), Value::Text(t) => format!("t{t}"), Value::Many(xs) => xs.iter().map(describe).collect() } }
pub fn wrap(v: Value) -> Value { Value::Many(vec![v, Value::Null]) }
pub fn area(shape: &Shape) -> f64 { match shape { Shape::Circle { radius } => radius * radius * 3.0, Shape::Square { side } => side * side } }
pub fn grow(shape: Shape) -> Shape { match shape { Shape::Circle { radius } => Shape::Square { side: radius }, Shape::Square { side } => Shape::Circle { radius: side } } }
pub fn push(xs: &mut Vec<i64>, x: i64) { println!("push {x}"); xs.push(x); }
pub fn negate(xs: &mut [f64]) -> usize { for x in xs.iter_mut() { *x = -*x; } xs.len() }
pub fn upper(s: impl AsRef<str>) -> String { s.as_ref().to_uppercase() }
pub fn largest<T: PartialOrd + Clone>(xs: &[T]) -> Option<T> { let mut best: Option<&T> = None; for x in xs { if best.map_or(true, |b| x > b) { best = Some(x); } } best.cloned() }
pub fn total<I>(xs: I) -> f64 where I: IntoIterator<Item = f64> { xs.into_iter().sum() }
pub enum Input { Count(f64), Text(String) }
impl From<f64> for Input { fn from(n: f64) -> Input { Input::Count(n) } }
impl From<&str> for Input { fn from(s: &str) -> Input { Input::Text(s.to_string()) } }
pub fn size<T: Into<Input>>(v: T) -> f64 { match v.into() { Input::Count(n) => n, Input::Text(s) => s.len() as f64 } }
pub fn evens(n: u32) -> impl Iterator<Item = u32> { (0..n).filter(|x| x % 2 == 0) }
pub fn counts(words: Vec<String>) -> BTreeMap<String, u32> { let mut m = BTreeMap::new(); for w in words { *m.entry(w).or_insert(0) += 1; } m }
pub fn keys(m: &HashMap<String, i64>) -> HashSet<String> { m.keys().cloned().collect() }
pub fn pair(p: (String, f64)) -> (f64, String) { (p.1, p.0) }
pub fn reversed(b: &[u8]) -> Vec<u8> { b.iter().rev().copied().collect() }
pub fn compare(a: &str, b: &str) -> std::cmp::Ordering { a.cmp(b) }
pub fn price(m: Money) -> Money { Money(m.0 * 2.0) }
pub fn fail(how: i64) -> Answer<i64> {
    match how { 0 => Err(Failure::Range("too low".into())), 1 => Err(Failure::Kind { message: "wrong kind".into() }), 2 => Err(Failure::Other), n => Ok(n) }
}
pub fn named(bad: bool) -> Result<(), Named> { if bad { Err(Named { name: "RangeError", message: "out of range".into() }) } else { Ok(()) } }
pub fn told(bad: bool) -> Result<String, (&'static str, String)> { if bad { Err(("TypeError", "bad".into())) } else { Ok("ok".into()) } }
pub fn plain(bad: bool) -> Result<String, String> { if bad { Err("bad".into()) } else { Ok("ok".into()) } }
pub fn boxed(s: &str) -> Result<i64, Box<dyn std::error::Error>> { if s.is_empty() { return Err("empty".into()); } Ok(s.parse()?) }
pub fn boom(xs: &[i64]) -> i64 { xs[3] }
pub fn apply(f: impl Fn(i64) -> i64) -> i64 { f(1) }
pub fn sized(d: std::time::Duration) -> u64 { d.as_secs() }
impl Counter { pub fn next(&mut self) -> i64 { self.from += 1; self.from } }
impl Money { pub fn of(x: f64) -> Money { Money(x) } }
`;

describe.skipIf(!links)("Rust kit", () => {
  let dir = "";
  const target = createKitTarget(rust);
  const write = (root: string, files: Record<string, string>): string => {
    for (const [name, code] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), code);
    }
    return root;
  };
  const call = async (symbol: string, types: CanonicalType[], returns: CanonicalType, args: Canonical[], mutable = false): Promise<ObservationView> => {
    const params = types.map((type, i): ParamSignature => ({ name: `p${i}`, type, ...(mutable ? { mutable: true } : {}) }));
    const signature: UnitSignature = { unit: { file: "src/a.ts", symbol }, params, returns };
    return (await target.runCases!(dir, signature, [{ origin: "generated", args }], env))[0]!;
  };
  const value = async (...a: Parameters<typeof call>): Promise<Canonical | string> => {
    const o = await call(...a);
    return o.kind === "return" ? o.value : o.kind === "throw" ? `${o.error.kind}: ${o.error.message}` : `missing: ${o.reason}`;
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-rust-kit-test-"));
    write(dir, { "Cargo.toml": '[package]\nname = "sample"\nversion = "0.1.0"\nedition = "2021"\n', "src/lib.rs": PORT, "src/text.rs": "pub fn shout(s: &str) -> String { format!(\"{s}!\") }\nfn private() {}\n" });
    expect(await target.build(dir)).toEqual({ exitCode: 0, output: "" });
  }, 60_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("fills structs by property name, with Option for what is missing", async () => {
    const options = record({ trim: maybe({ t: "bool" }), sep: maybe(STR), maxLength: maybe(NUM) });
    expect(await value("join", [listOf(STR), maybe(options)], STR, [list([str(" a"), str("b ")]), object([["trim", bool(true)], ["maxLength", float(2)]])])).toEqual(str("a,"));
    expect(await value("join", [listOf(STR), maybe(options)], STR, [list([str("a"), str("b")]), undef])).toEqual(str("a,b"));
    expect(await value("join", [listOf(STR), maybe(options)], STR, [list([]), object([["unknown", bool(true)]])])).toContain("no field for the property unknown");
  });

  it("maps texts to enum variants and back to the spelling of the original", async () => {
    const order: CanonicalType = { t: "str", values: ["ascending", "descending"] };
    expect(await value("sorted", [listOf(NUM), order], listOf(NUM), [list([float(1), float(2)]), str("descending")])).toEqual(list([float(2), float(1)]));
    expect(await value("flip", [order], order, [str("ascending")])).toEqual(str("descending"));
    expect(await value("flip", [order], order, [str("sideways")])).toContain("names no variant of Order");
  });

  it("passes values to a type that only a bound names", async () => {
    const any: CanonicalType = { t: "union", of: [NUM, STR] };
    expect(await value("size", [any], NUM, [float(2.5)])).toEqual(float(2.5));
    expect(await value("size", [any], NUM, [str("abc")])).toEqual(float(3));
  });

  it("passes a value of several types as an enum and an object with a tag as a variant", async () => {
    const any: CanonicalType = { t: "union", of: [{ t: "null" }, NUM, STR, listOf({ t: "union", of: [{ t: "null" }, NUM, STR] })] };
    expect(await value("describe", [any], STR, [list([float(1.5), str("x"), nul])])).toEqual(str("n1.5txnull"));
    expect(await value("wrap", [any], any, [str("x")])).toEqual(list([str("x"), nul]));
    const shape: CanonicalType = { t: "union", of: [record({ kind: { t: "str", values: ["circle"] }, radius: NUM }), record({ kind: { t: "str", values: ["square"] }, side: NUM })] };
    expect(await value("area", [shape], NUM, [object([["kind", str("circle")], ["radius", float(2)]])])).toEqual(float(12));
    expect(await value("grow", [shape], shape, [object([["kind", str("circle")], ["radius", float(2)]])])).toEqual(object([["kind", str("square")], ["side", float(2)]]));
  });

  it("reports what a call did to &mut arguments and what it printed", async () => {
    expect(await call("push", [listOf(INT), INT], { t: "null" }, [list([int(1)]), int(2)], true)).toMatchObject({ kind: "return", value: nul, stdout: "push 2\n", mutated: [{ position: 0, value: list([int(1), int(2)]) }, { position: 1, value: int(2) }] });
    expect(await call("negate", [listOf(NUM)], NUM, [list([float(1)])], true)).toMatchObject({ value: float(1), mutated: [{ position: 0, value: list([float(-1)]) }] });
  });

  it("chooses types for generic parameters", async () => {
    expect(await value("upper", [STR], STR, [str("a")])).toEqual(str("A"));
    expect(await value("largest", [listOf(NUM)], maybe(NUM), [list([float(1.5), float(3)])])).toEqual(float(3));
    expect(await value("largest", [listOf(STR)], maybe(STR), [list([str("b"), str("a")])])).toEqual(str("b"));
    expect(await value("total", [listOf(NUM)], NUM, [list([float(1), float(2)])])).toEqual(float(3));
    expect(await value("evens", [NUM], listOf(NUM), [float(5)])).toEqual(list([float(0), float(2), float(4)]));
  });

  it("converts maps, sets, tuples, bytes, orderings and single-field structs", async () => {
    const dictionary: CanonicalType = { t: "map", key: STR, value: NUM };
    expect(await value("counts", [listOf(STR)], dictionary, [list([str("a"), str("a")])])).toEqual(map([[str("a"), float(2)]]));
    expect(await value("keys", [dictionary], { t: "set", of: STR }, [map([[str("k"), int(1)]])])).toEqual(set([str("k")]));
    expect(await value("pair", [{ t: "list", of: STR, items: [STR, NUM] }], { t: "list", of: STR, items: [NUM, STR] }, [list([str("a"), float(1)])])).toEqual(list([float(1), str("a")]));
    expect(await value("reversed", [{ t: "bytes" }], { t: "bytes" }, [bytes(Uint8Array.from([1, 2, 255]))])).toEqual(bytes(Uint8Array.from([255, 2, 1])));
    expect(await value("reversed", [listOf(NUM)], listOf(NUM), [list([float(1), float(2)])])).toEqual(list([float(2), float(1)]));
    expect(await value("compare", [STR, STR], NUM, [str("a"), str("b")])).toEqual(float(-1));
    expect(await value("price", [NUM], NUM, [float(2.5)])).toEqual(float(5));
  });

  it("reads the name and message of every usual form of error, and keeps a panic apart", async () => {
    expect(await value("fail", [NUM], NUM, [float(0)])).toBe("RangeError: too low");
    expect(await value("fail", [NUM], NUM, [float(1)])).toBe("KindError: wrong kind");
    expect(await value("fail", [NUM], NUM, [float(2)])).toBe("OtherError: Other");
    expect(await value("fail", [NUM], NUM, [float(3)])).toEqual(float(3));
    expect(await value("named", [{ t: "bool" }], { t: "null" }, [bool(true)])).toBe("RangeError: out of range");
    expect(await value("told", [{ t: "bool" }], STR, [bool(true)])).toBe("TypeError: bad");
    expect(await value("plain", [{ t: "bool" }], STR, [bool(true)])).toBe("Error: bad");
    expect(await value("boxed", [STR], NUM, [str("")])).toBe("Error: empty");
    expect(await value("boxed", [STR], NUM, [str("x")])).toBe("ParseIntError: invalid digit found in string");
    expect(await value("boom", [listOf(NUM)], NUM, [list([float(1)])])).toMatch(/^panic: index out of bounds: the len is 1 but the index is 3 at src\/lib\.rs:\d+$/);
  });

  it("finds functions in modules, in impl blocks and behind pub use", async () => {
    expect(await value("twice", [NUM], NUM, [float(4)])).toEqual(float(8));
    expect(await value("shout", [STR], STR, [str("a")])).toEqual(str("a!"));
    expect(await value("Counter.next", [], NUM, [])).toEqual(float(1));
    expect(await value("Money.of", [NUM], NUM, [float(1.5)])).toEqual(float(1.5));
    expect(await value("hidden", [NUM], NUM, [float(4)])).toContain("no public function for hidden");
  });

  it("keeps a function it cannot call out of the way of the others and says why", async () => {
    expect(await value("apply", [NUM], NUM, [float(1)])).toContain("its parameter f is a function, which has no plain value");
    expect(await value("sized", [NUM], NUM, [float(1)])).toContain("its parameter d is a Duration, which has no plain value");
  });

  it("does not round a number the declared type cannot hold", async () => {
    expect(await value("twice", [NUM], NUM, [float(1.5)])).toBe("missing: input cannot be built: parameter n: 1.5 does not fit i64");
    expect(await value("twice", [NUM], NUM, [float(-0)])).toContain("-0 does not fit i64");
    expect(await value("evens", [NUM], NUM, [float(-1)])).toContain("-1 does not fit u32");
  });

  it("builds a port that embeds files which lie beside its code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rewa-embed-"));
    mkdirSync(join(dir, "src", "data"), { recursive: true });
    mkdirSync(join(dir, "fonts"));
    writeFileSync(join(dir, "Cargo.toml"), '[package]\nname = "embed"\nversion = "0.1.0"\nedition = "2021"\n');
    writeFileSync(join(dir, "src", "data", "hello.txt"), "hello");
    writeFileSync(join(dir, "fonts", "big.txt"), "BIG");
    writeFileSync(join(dir, "src", "lib.rs"), 'mod data;\npub fn word(big: bool) -> String { if big { include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/fonts/big.txt")).into() } else { data::hello() } }\n');
    writeFileSync(join(dir, "src", "data", "mod.rs"), 'pub fn hello() -> String { String::from_utf8(include_bytes!("hello.txt").to_vec()).unwrap() }\n');
    const t = createKitTarget(rust);
    try {
      expect(await t.build(dir)).toMatchObject({ exitCode: 0 });
      const sig: UnitSignature = { unit: { file: "embed.ts", symbol: "word" }, params: [{ name: "big", type: { t: "bool" } }], returns: STR };
      const seen = await t.runCases!(dir, sig, [true, false].map((b) => ({ origin: "generated" as const, args: [bool(b)] })), env);
      expect(seen.map((o) => (o?.kind === "return" ? o.value : o))).toEqual([str("BIG"), str("hello")]);
    } finally {
      t.dispose?.();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reaches a type in a module that only the module above it may see", async () => {
    const files = { "Cargo.toml": '[package]\nname = "deep"\nversion = "0.1.0"\nedition = "2021"\n', "src/lib.rs": "mod deep;\npub use deep::{Link, count};\n", "src/deep/mod.rs": "mod extras;\npub use extras::{Link, count};\n", "src/deep/extras/mod.rs": "pub(super) mod links;\npub use links::Link;\npub fn count(links: &[Link]) -> usize { links.len() }\n", "src/deep/extras/links.rs": "pub struct Link { pub from: String }\n" };
    const root = write(mkdtempSync(join(dir, "deep-")), files);
    expect(await target.build(root)).toEqual({ exitCode: 0, output: "" });
    const sig: UnitSignature = { unit: { file: "a.ts", symbol: "count" }, params: [{ name: "links", type: listOf(record({ from: STR })) }], returns: NUM };
    expect((await target.runCases!(root, sig, [{ origin: "generated", args: [list([object([["from", str("a")]])])] }], env))[0]).toMatchObject({ kind: "return", value: float(1) });
  });

  describe("a value of any kind", () => {
    const ANY: CanonicalType = { t: "union", of: [NUM, STR, listOf(NUM), { t: "map", key: STR, value: NUM, object: true }] };
    /** What the function `same` of a port gives back for {}, [], {"b": 1, "a": 2} and [[1, 2]]. */
    const same = async (files: Record<string, string>): Promise<(Canonical | string)[]> => {
      const root = write(mkdtempSync(join(dir, "any-")), files);
      expect(await target.build(root)).toEqual({ exitCode: 0, output: "" });
      const sig: UnitSignature = { unit: { file: "a.ts", symbol: "same" }, params: [{ name: "v", type: ANY }], returns: ANY };
      const seen = await target.runCases!(root, sig, [object([]), list([]), object([["b", float(1)], ["a", float(2)]]), list([list([float(1), float(2)])])].map((v) => ({ origin: "generated" as const, args: [v] })), env);
      return seen.map((o) => (o?.kind === "return" ? o.value : JSON.stringify(o)));
    };
    const pair = (k: string, v: number): [Canonical, Canonical] => [str(k), float(v)];
    const RIGHT = [map([]), list([]), map([pair("b", 1), pair("a", 2)]), list([list([float(1), float(2)])])];

    it("is an object or a list, in whatever order the variants stand", async () => {
      const port = (variants: string): Record<string, string> => ({ "port.rs": `use std::collections::BTreeMap;\n#[derive(Clone)]\npub enum Any { ${variants} }\npub fn same(v: &Any) -> Any { v.clone() }\n` });
      const sorted = [RIGHT[0], RIGHT[1], map([pair("a", 2), pair("b", 1)]), RIGHT[3]];
      expect(await same(port("Number(f64), List(Vec<Any>), Map(BTreeMap<String, Any>)"))).toEqual(sorted);
      expect(await same(port("Map(BTreeMap<String, Any>), List(Vec<Any>), Number(f64)"))).toEqual(sorted);
      // Pairs keep the order of an object.
      expect(await same(port("Number(f64), List(Vec<Any>), Object(Vec<(String, Any)>)"))).toEqual(RIGHT);
      expect(await same(port("Object(Vec<(String, Any)>), List(Vec<Any>), Number(f64)"))).toEqual(RIGHT);
      // Also behind the names of aliases.
      const aliased = port("Number(f64), List(Row), Object(Pairs)")["port.rs"]!;
      expect(await same({ "port.rs": `pub type Row = Vec<Any>;\npub type Pairs = Vec<(String, Any)>;\n${aliased}` })).toEqual(RIGHT);
    }, 60_000);

    it("may be the one of serde_json or hold a map of indexmap", async (test) => {
      const manifest = '[package]\nname = "any"\nversion = "0.1.0"\nedition = "2021"\n[dependencies]\nindexmap = "2"\nserde_json = "1"\n';
      const root = write(mkdtempSync(join(dir, "crates-")), { "Cargo.toml": manifest, "src/lib.rs": "" });
      if (spawnSync("cargo", ["fetch", "--quiet"], { cwd: root, windowsHide: true, timeout: 60_000 }).status !== 0) return test.skip();
      const lib = (type: string, code = ""): Record<string, string> => ({ "Cargo.toml": manifest, "src/lib.rs": `${code}pub fn same(v: &${type}) -> ${type} { v.clone() }\n` });
      expect(await same(lib("Any", "use indexmap::IndexMap;\n#[derive(Clone)]\npub enum Any { Number(f64), List(Vec<Any>), Map(IndexMap<String, Any>) }\n"))).toEqual(RIGHT);
      expect((await same(lib("serde_json::Value"))).slice(0, 2)).toEqual(RIGHT.slice(0, 2));
      // The versions of the port's own lock file count, and not the newest ones.
      const old = lib("indexmap::IndexMap<String, f64>");
      const locked = write(mkdtempSync(join(dir, "locked-")), { ...old, "Cargo.toml": manifest.replace('serde_json = "1"\n', "") });
      spawnSync("cargo", ["update", "--quiet", "indexmap", "--precise", "2.2.0"], { cwd: locked, windowsHide: true, timeout: 60_000 });
      if (!/name = "indexmap"\nversion = "2\.2\.0"/.test(readFileSync(join(locked, "Cargo.lock"), "utf8").replaceAll("\r\n", "\n"))) return;
      expect(await target.build(locked)).toEqual({ exitCode: 0, output: "" });
    }, 180_000);
  });

  it("gives the compiler's own words for a port that does not compile", async () => {
    const broken = write(mkdtempSync(join(dir, "broken-")), { "port.rs": "pub fn f(x: i64) -> String { x }\npub fn g() {}\n" });
    const built = await target.build(broken);
    expect(built.exitCode).toBe(1);
    expect(built.output).toMatch(/error\[E0308\]: mismatched types[\s\S]*port\.rs:1:/);
    expect(built.output).not.toContain("__rewa");
  });

  it("reads an original in Rust: types, unit tests inside the file, panics", async () => {
    const root = write(mkdtempSync(join(dir, "source-")), { "Cargo.toml": '[package]\nname = "o"\nedition = "2021"\n', "src/lib.rs": 'pub fn cut(s: &str, n: Option<u8>) -> String { s.chars().take(n.unwrap_or(1).into()).collect() }\npub fn third(xs: &[i32]) -> i32 { xs[2] }\n#[cfg(test)]\nmod tests {\n    use super::*;\n    #[test]\n    fn cuts() { assert_eq!(cut("héllo", Some(2)), "hé"); assert_eq!(cut(&"x".to_string(), None), "x"); assert_eq!(third(&vec![1, 2, 3_i32]), 3); }\n}\n' });
    const source = createKitSource(rust);
    expect(await source.discoverUnits(root)).toEqual([{ file: "src/lib.rs", symbol: "cut" }, { file: "src/lib.rs", symbol: "third" }]);
    const cut = await source.readSignature(root, { file: "src/lib.rs", symbol: "cut" });
    expect(cut.params.map((p) => p.type)).toEqual([STR, maybe({ t: "int", range: { min: "0", max: "255" } })]);
    expect((await source.harvestRealInputs(root, cut)).cases.map((c) => c.args)).toEqual([[str("héllo"), int(2)], [str("x"), nul]]);
    const third = await source.readSignature(root, { file: "src/lib.rs", symbol: "third" });
    expect((await source.harvestRealInputs(root, third)).cases.map((c) => c.args)).toEqual([[list([int(1), int(2), int(3)])]]);
    expect(await source.runCase(root, third, { origin: "real", args: [list([])] }, env)).toMatchObject({ kind: "throw", error: { kind: "panic", message: "index out of bounds: the len is 0 but the index is 2" } });
  });
});
