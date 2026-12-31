// Right ports in the shapes that Rust programmers choose, and wrong ones in the same shapes.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { rustStyle } from "../../src/adapters/pairs/style.js";
import { type Gated, first, work } from "../helpers/class-gate.js";
import { rustLinks } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const LANGUAGE: Record<string, string> = { ts: "typescript", js: "javascript", py: "python" };
let n = 0;

/** The gate of an original in one file against a Rust port in one or more, with one piece of the port written in another way. */
function gate(file: string, original: string, port: string | Record<string, string>, change?: [from: string, to: string]): { status: number | null; verdicts: Record<string, string>; reasons: Record<string, string>; r: Gated } {
  const dir = join(work, `shape-${++n}`);
  const files: Record<string, string> = { ...(typeof port === "string" ? { "port.rs": port } : port) };
  if (change !== undefined) {
    const [name] = Object.entries(files).find(([, text]) => text.includes(change[0]))!;
    files[name] = files[name]!.replace(...change);
  }
  for (const [name, text] of [[`original/${file}`, original], ...Object.entries(files).map(([f, t]) => [`port/${f}`, t])] as [string, string][]) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  const run = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", `${LANGUAGE[file.split(".").at(-1)!]}->rust`, "--repo", join(dir, "original"), "--port-dir", join(dir, "port"), "--approve", "--json"], { cwd: work, encoding: "utf8" });
  if (run.stdout === "") throw new Error(`the gate printed nothing: ${run.stderr.slice(-1_000)}`);
  const r = JSON.parse(run.stdout) as Gated;
  return { status: run.status, verdicts: Object.fromEntries(r.units.map((u) => [u.api, u.verdict])), reasons: Object.fromEntries(r.notChecked.map((x) => [x.api, x.reason])), r };
}

describe.runIf(rustLinks())("a function of the port that nothing can call", () => {
  const STORE = `export class Store {
  private items: string[] = [];
  constructor(readonly name: string) {}
  get size(): number { return this.items.length; }
  add(item: string): this { this.items.push(item); return this; }
  label(): string { return \`\${this.name}:\${this.items.join(",")}\`; }
  pick(start: string): string[] { return this.items.filter((x) => x.startsWith(start)); }
}
export function twice(n: number): number { return n * 2; }
export function select(names: string[], start: string): string[] { return names.filter((x) => x.startsWith(start)); }
export function lost(n: number): number { return n + 1; }
`;
  const PORT = `use std::cell::RefCell;
use std::rc::Rc;
pub struct Rule { test: Box<dyn Fn(&str) -> bool> }
pub struct Store { name: String, items: Rc<RefCell<Vec<String>>> }
impl Store {
    pub fn new(name: &str) -> Self { Store { name: name.into(), items: Rc::new(RefCell::new(Vec::new())) } }
    pub fn name(&self) -> &str { &self.name }
    pub fn size(&self) -> usize { self.items.borrow().len() }
    pub fn add(&mut self, item: &str) -> &mut Self { self.items.borrow_mut().push(item.into()); self }
    pub fn label(&self) -> String { format!("{}:{}", self.name, self.items.borrow().join(",")) }
    pub fn pick(&self, rule: &Rule) -> Vec<String> { self.items.borrow().iter().filter(|x| (rule.test)(x)).cloned().collect() }
}
pub fn twice(n: f64) -> f64 { n * 2.0 }
pub fn select(names: &[String], keep: impl Fn(&str) -> bool) -> Vec<String> { names.iter().filter(|x| keep(x)).cloned().collect() }
pub fn lost(n: f64) -> f64 { n + 1.0 }
`;

  it("is named with the type that has no plain value and keeps nothing else from being compared", () => {
    const { status, verdicts, reasons } = gate("store.ts", STORE, PORT);
    expect([status, verdicts]).toEqual([3, { "Store.add": "parity", "Store.label": "parity", twice: "parity", lost: "parity" }]);
    expect(reasons).toEqual({
      "Store.pick": "REWA cannot call it in the port: its parameter rule holds a function, which has no plain value (Rule.test). Compare a small program that calls it, once in each language: rewa app replay --help",
      select: "REWA cannot call it in the port: its parameter keep is a function, which has no plain value. Compare a small program that calls it, once in each language: rewa app replay --help",
    });
  }, 120_000);

  it("hides no mistake beside it, and a function that is missing still fails", () => {
    const { status, verdicts } = gate("store.ts", STORE, PORT.replace("pub fn lost", "fn lost"), ['"{}:{}"', '"{}-{}"']);
    expect([status, verdicts]).toEqual([1, { "Store.add": "parity", "Store.label": "failed", twice: "parity", lost: "failed" }]);
  }, 120_000);
});

describe.runIf(rustLinks())("what belongs to a type of the port", () => {
  const PARSED = `export class URLName {
  constructor(readonly text: string) { if (text === "") throw new RangeError("empty"); }
  toString(): string { return this.text.toLowerCase(); }
  join(other: string): string { return \`\${this.toString()}/\${other}\`; }
}
`;
  const PORT = {
    "Cargo.toml": '[package]\nname = "names"\nversion = "0.1.0"\nedition = "2021"\n',
    "src/lib.rs": "mod show;\nmod join;\npub mod parts { #[derive(Debug)] pub struct UrlName { pub(crate) text: String }\nimpl UrlName {\n  pub fn new(text: &str) -> Result<Self, (&'static str, String)> { if text.is_empty() { return Err((\"RangeError\", \"empty\".into())); } Ok(UrlName { text: text.into() }) }\n  pub fn text(&self) -> &str { &self.text }\n} }\n",
    "src/show.rs": "impl std::fmt::Display for super::parts::UrlName { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.text.to_lowercase()) } }\n",
    "src/join.rs": "impl crate::parts::UrlName { pub fn join(&self, other: &str) -> String { format!(\"{self}/{other}\") } }\n",
  };

  it("is also what other files and Display add to it, whatever the capitals of its name", () => {
    const { status, verdicts } = gate("name.ts", PARSED, PORT);
    expect([status, verdicts]).toEqual([0, { "URLName.toString": "parity", "URLName.join": "parity" }]);
  }, 120_000);

  it("differs when Display writes something else", () => {
    const { status, verdicts, r } = gate("name.ts", PARSED, PORT, ["&self.text.to_lowercase()", "&self.text"]);
    expect([status, verdicts]).toEqual([1, { "URLName.toString": "failed", "URLName.join": "failed" }]);
    expect(first(r, "URLName.toString").call).toMatch(/^new URLName\(".*[A-Z].*"\)\.toString\(\)$/);
  }, 120_000);

  const TAG = `class Tag:
    def __init__(self, name: str, level: int = 1) -> None:
        self.name = name
        self.level = level

    def __str__(self) -> str:
        return "<" + self.name + ">"

    def deeper(self) -> int:
        self.level += 1
        return self.level
`;
  const WRITTEN = `pub struct Tag { pub name: String, pub level: i64 }
impl Default for Tag { fn default() -> Self { Tag { name: String::new(), level: 1 } } }
impl Tag { pub fn deeper(&mut self) -> i64 { self.level += 1; self.level } }
impl std::fmt::Display for Tag { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "<{}>", self.name) } }
`;

  it("may be a struct without new whose fields are public, with the default for what a call leaves out", () => {
    const { status, verdicts } = gate("tag.py", TAG, WRITTEN);
    expect([status, verdicts]).toEqual([0, { "Tag.deeper": "parity", "Tag.__str__": "parity" }]);
    const bad = gate("tag.py", TAG, WRITTEN, ["level: 1 }", "level: 2 }"]);
    expect([bad.status, bad.verdicts]).toEqual([1, { "Tag.deeper": "failed", "Tag.__str__": "failed" }]);
    expect(first(bad.r, "Tag.deeper").call).toMatch(/^new Tag\("[^"]*"\)\.deeper\(\)$/);
  }, 120_000);
});

describe.runIf(rustLinks())("a static method of a Python class", () => {
  const SHAPES = `class Point:
    @staticmethod
    def parse(text: str) -> str:
        return text


class Color:
    @staticmethod
    def parse(text: str) -> str:
        return "color:" + text
`;
  const PORT = `pub struct Color;
impl Color {
    pub fn parse(text: &str) -> String { format!("color:{text}") }
}
`;

  it("is never compared with the method of another class", () => {
    const { status, verdicts, r } = gate("shapes.py", SHAPES, PORT);
    expect([status, verdicts]).toEqual([1, { "Point.parse": "failed", "Color.parse": "parity" }]);
    expect(JSON.stringify(r.units.find((u) => u.api === "Point.parse"))).toContain("the Rust port has no public function for Point.parse");
  }, 120_000);

  it("passes when the port has the same class, and a wrong one fails", () => {
    const right = PORT.replace("pub struct Color;", "pub struct Point;\nimpl Point {\n    pub fn parse(text: &str) -> String { text.to_string() }\n}\npub struct Color;");
    const good = gate("shapes.py", SHAPES, right);
    expect([good.status, good.verdicts]).toEqual([0, { "Point.parse": "parity", "Color.parse": "parity" }]);
    const bad = gate("shapes.py", SHAPES, right, ['pub fn parse(text: &str) -> String { text.to_string() }', 'pub fn parse(text: &str) -> String { format!("point:{text}") }']);
    expect([bad.status, bad.verdicts]).toEqual([1, { "Point.parse": "failed", "Color.parse": "parity" }]);
  }, 120_000);
});

describe.runIf(rustLinks())("a method of a plain dataclass that gives a new object", () => {
  const POINT = `from dataclasses import dataclass


@dataclass
class Point:
    x: int
    y: int

    def shifted(self, dx: int) -> "Point":
        return Point(self.x + dx, self.y)
`;
  const PORT = `pub struct Point { pub x: i64, pub y: i64 }
impl Point {
    pub fn shifted(&self, dx: i64) -> Point { Point { x: self.x + dx, y: self.y } }
}
`;

  it("is compared by what the new object holds, without Clone", () => {
    const good = gate("point.py", POINT, PORT);
    expect([good.status, good.verdicts]).toEqual([0, { "Point.shifted": "parity" }]);
    const bad = gate("point.py", POINT, PORT, ["y: self.y }", "y: self.y + 1 }"]);
    expect([bad.status, bad.verdicts]).toEqual([1, { "Point.shifted": "failed" }]);
  }, 240_000);
});

describe.runIf(rustLinks())("the text form of a Python class", () => {
  const TAG = `class Tag:
    def __init__(self, name: str) -> None:
        self.name = name

    def __str__(self) -> str:
        return "<" + self.name + ">"

    def shout(self) -> str:
        return self.name.upper()
`;
  const PORT = `pub struct Tag { pub name: String }
impl Tag {
    pub fn new(name: &str) -> Self { Tag { name: name.to_string() } }
    pub fn shout(&self) -> String { self.name.to_uppercase() }
}
impl std::fmt::Display for Tag {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "<{}>", self.name) }
}
`;

  it("is compared with Display, and a wrong text fails", () => {
    const good = gate("tag.py", TAG, PORT);
    expect([good.status, good.verdicts]).toEqual([0, { "Tag.__str__": "parity", "Tag.shout": "parity" }]);
    const bad = gate("tag.py", TAG, PORT, ['write!(f, "<{}>", self.name)', 'write!(f, "[{}]", self.name)']);
    expect([bad.status, bad.verdicts]).toEqual([1, { "Tag.__str__": "failed", "Tag.shout": "parity" }]);
    expect(first(bad.r, "Tag.__str__")).toMatchObject({ original: 'returns "<>"', port: 'returns "[]"' });
  }, 120_000);

  it("names the other operators as not compared", () => {
    const OPS = `class Box:
    def __init__(self, n: int) -> None:
        self.n = n

    def __eq__(self, other: "Box") -> bool:
        return self.n == other.n

    def __add__(self, other: "Box") -> "Box":
        return Box(self.n + other.n)

    def __len__(self) -> int:
        return self.n

    def twice(self) -> int:
        return self.n * 2
`;
    const port = `pub struct Box { pub n: i64 }
impl Box {
    pub fn new(n: i64) -> Self { Box { n } }
    pub fn twice(&self) -> i64 { self.n * 2 }
}
`;
    const { status, verdicts, reasons } = gate("box.py", OPS, port);
    expect([status, verdicts]).toEqual([3, { "Box.twice": "parity" }]);
    expect(Object.keys(reasons).sort()).toEqual(["Box.__add__", "Box.__eq__", "Box.__len__"]);
    for (const name of ["Box.__eq__", "Box.__add__", "Box.__len__"]) expect(reasons[name]).toMatch(/^__\w+__ is an operator of the class\. REWA compares methods and __str__, but not operators\. Compare it through a small program that calls it, once in each language: rewa app replay --help$/);
  }, 120_000);
});

describe("what the plan says about many parameters", () => {
  it("names both forms, but only for more than four", async () => {
    const num = { t: "float" as const };
    const says = (count: number, calls?: number): string => rustStyle.signatures()({ unit: { file: "a.ts", symbol: calls === undefined ? "f" : "Box.f" }, params: Array.from({ length: count }, (_, i) => ({ name: i === calls ? "calls" : `p${i}`, type: num })), returns: num, ...(calls === undefined ? {} : { calls }) }, false, false);
    const both = "\n// Several of these parameters may also be the fields of one struct, under the same names. A Default gives what a call leaves out.";
    expect(says(5)).toBe(`pub fn f(p0: f64, p1: f64, p2: f64, p3: f64, p4: f64) -> f64${both}`);
    expect(says(4)).not.toContain("//");
    expect(says(7, 5)).toContain(both);
    expect(says(6, 1)).not.toContain("//");
  });
});

describe.runIf(rustLinks())("one struct in the place of many parameters", () => {
  const LINES = `def frame(text: str, width: int = 10, fill: str = " ", left: str = "[", right: str = "]", upper: bool = False) -> str:
    if width < 0 or width > 200:
        raise ValueError("no such width")
    body = text.upper() if upper else text
    return left + body + fill * (width - len(body)) + right


class Framer:
    def __init__(self, width: int = 10, fill: str = " ", left: str = "[", right: str = "]", upper: bool = False) -> None:
        self.width = width
        self.fill = fill
        self.left = left
        self.right = right
        self.upper = upper
        self.count = 0

    def add(self, text: str, times: int = 1) -> str:
        self.count += 1
        return frame(text, self.width, self.fill, self.left, self.right, self.upper) * min(times, 3)
`;
  const PORT = `use std::fmt;
#[derive(Debug, Clone)]
pub struct Options { pub width: i64, pub fill: String, pub left: String, pub right: String, pub upper: bool, pub trace: Option<fn(&str)> }
impl Default for Options { fn default() -> Self { Options { width: 10, fill: " ".into(), left: "[".into(), right: "]".into(), upper: false, trace: None } } }
#[derive(Debug)]
pub struct ValueError(String);
impl fmt::Display for ValueError { fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str(&self.0) } }
pub fn frame(text: &str, options: &Options) -> Result<String, ValueError> {
    if options.width < 0 || options.width > 200 { return Err(ValueError("no such width".into())); }
    if let Some(trace) = options.trace { trace(text); }
    let body = if options.upper { text.to_uppercase() } else { text.to_string() };
    let left = (options.width - body.chars().count() as i64).max(0) as usize;
    Ok(format!("{}{}{}{}", options.left, body, options.fill.repeat(left), options.right))
}
pub struct Framer { options: Options, count: i64 }
impl Framer {
    pub fn new(options: Options) -> Self { Framer { options, count: 0 } }
    pub fn count(&self) -> i64 { self.count }
    pub fn width(&self) -> i64 { self.options.width }
    pub fn fill(&self) -> &str { &self.options.fill }
    pub fn left(&self) -> &str { &self.options.left }
    pub fn right(&self) -> &str { &self.options.right }
    pub fn upper(&self) -> bool { self.options.upper }
    pub fn add(&mut self, text: &str, times: Option<i64>) -> Result<String, ValueError> { self.count += 1; Ok(frame(text, &self.options)?.repeat(times.unwrap_or(1).clamp(0, 3) as usize)) }
}
`;

  it("is filled from them, for a function and for a constructor", () => {
    const { status, verdicts, reasons } = gate("lines.py", LINES, PORT);
    expect([status, verdicts, reasons]).toEqual([0, { frame: "parity", "Framer.add": "parity" }, {}]);
  }, 120_000);

  it("shows a wrong default, a mixed up field and a field that is missing", () => {
    const wrong = gate("lines.py", LINES, PORT, ["width: 10,", "width: 8,"]);
    expect([wrong.status, wrong.verdicts]).toEqual([1, { frame: "failed", "Framer.add": "failed" }]);
    const mixed = gate("lines.py", LINES, PORT, ["options.left, body", "options.right, body"]);
    expect([mixed.status, mixed.verdicts]).toEqual([1, { frame: "failed", "Framer.add": "failed" }]);
    const missing = gate("lines.py", LINES, PORT.replace("pub upper: bool, ", "").replace("upper: false, ", "").replace(/(?:self\.)?options\.upper/g, "false"));
    expect(missing.status).toBe(1);
    expect(JSON.stringify(missing.r)).toContain("the Rust port takes several parameters of frame in one struct, which has no field for upper");
  }, 240_000);
});

describe.runIf(rustLinks())("a generic type of the port", () => {
  const CACHE = `export class Cache {
  private items = new Map<string, number | string>();
  constructor(private readonly max: number) {}
  get(key: string): number | string | undefined {
    const value = this.items.get(key);
    if (value !== undefined) { this.items.delete(key); this.items.set(key, value); }
    return value;
  }
  set(key: string, value: number | string): this {
    this.items.delete(key);
    this.items.set(key, value);
    if (this.items.size > this.max) this.items.delete(this.items.keys().next().value!);
    return this;
  }
  keys(): string[] { return [...this.items.keys()]; }
}
`;
  const PORT = `pub struct Cache<K, V> { max: f64, items: Vec<(K, V)> }
impl<K: PartialEq + Clone, V> Cache<K, V> where V: Clone {
    pub fn new(max: f64) -> Self { Cache { max, items: Vec::new() } }
    pub fn get(&mut self, key: &K) -> Option<V> {
        let at = self.items.iter().position(|e| e.0 == *key)?;
        let entry = self.items.remove(at);
        let value = entry.1.clone();
        self.items.push(entry);
        Some(value)
    }
    pub fn set(&mut self, key: K, value: V) -> &mut Self {
        self.items.retain(|e| e.0 != key);
        self.items.push((key, value));
        if self.items.len() as f64 > self.max { self.items.remove(0); }
        self
    }
    pub fn keys(&self) -> Vec<K> { self.items.iter().map(|e| e.0.clone()).collect() }
}
`;
  const ALL = { "Cache.get": "parity", "Cache.set": "parity", "Cache.keys": "parity" };

  it("is called with the values of the original", () => {
    const { status, verdicts } = gate("cache.ts", CACHE, PORT);
    expect([status, verdicts]).toEqual([0, ALL]);
    const { status: other, verdicts: found, r } = gate("cache.ts", CACHE, PORT, ["self.items.push(entry);", "self.items.insert(at, entry);"]);
    expect([other, found]).toEqual([1, { ...ALL, "Cache.keys": "failed" }]);
    expect(first(r, "Cache.keys").call).toMatch(/\.get\(.*\)\.keys\(\)$/);
  }, 240_000);

  it("may take and give back the object itself, and another object in its place is a difference", () => {
    const COUNTER = `export class Counter {
  n = 0;
  constructor(readonly step: number) {}
  up(): this { this.n += this.step; return this; }
  read(): number { return this.n; }
}
`;
    const builder = `#[derive(Clone)]
pub struct Counter { pub n: f64, pub step: f64 }
impl Counter {
    pub fn new(step: f64) -> Self { Counter { n: 0.0, step } }
    pub fn up(mut self) -> Self { self.n += self.step; self }
    pub fn read(&self) -> f64 { self.n }
}
`;
    const good = gate("counter.ts", COUNTER, builder);
    expect([good.status, good.verdicts]).toEqual([0, { "Counter.up": "parity", "Counter.read": "parity" }]);
    const bad = gate("counter.ts", COUNTER, builder, ["self.n += self.step; self }", "self.n += self.step; Counter::new(self.step) }"]);
    expect([bad.status, bad.verdicts["Counter.up"]]).toEqual([1, "failed"]);
    const lent = builder.replace("pub fn up(mut self) -> Self { self.n += self.step; self }", "pub fn up(&mut self) -> &Self { self.n += self.step; Box::leak(Box::new(Counter { n: self.n, step: self.step })) }");
    const another = gate("counter.ts", COUNTER, lent);
    expect([another.status, another.verdicts["Counter.up"]]).toEqual([1, "failed"]);
    expect(first(another.r, "Counter.up").port).toContain('returns "another Counter"');
  }, 240_000);
});

describe.runIf(rustLinks())("a value that the types of the port cannot hold", () => {
  const FIND = `/** @param {string} text @param {{ from?: number, word?: string }} [options] @returns {number} */
exports.find = function find (text, options) {
  var o = options || {};
  return text.indexOf(o.word || "a", o.from || 0);
};
/** @param {string} name @returns {string} */
exports.hello = function hello (name) { return "hello " + name; };
`;
  const PORT = `pub struct Word(Box<dyn Fn(&str) -> Option<usize>>);
#[derive(Default)]
pub struct Options { pub from: Option<f64>, pub word: Option<Word> }
pub fn find(text: &str, options: Option<&Options>) -> i64 {
    let from = options.and_then(|o| o.from).unwrap_or(0.0).clamp(0.0, 1e9) as usize;
    let units: Vec<u16> = text.encode_utf16().collect();
    if let Some(Word(find)) = options.and_then(|o| o.word.as_ref()) { return find(text).map_or(-1, |at| at as i64); }
    units.iter().skip(from.min(units.len())).position(|u| *u == 97).map_or(-1, |at| (at + from) as i64)
}
pub fn hello(name: &str) -> String { format!("hello {name}") }
`;

  it("is left out and named, and the calls without it are compared", () => {
    const { status, verdicts, reasons, r } = gate("find.js", FIND, PORT);
    const said = JSON.stringify([reasons, r.notes]);
    expect(said).toContain("REWA cannot make a value for Options.word");
    expect([status, verdicts.hello, verdicts.find ?? "parity"]).toEqual([verdicts.find === undefined ? 3 : 0, "parity", "parity"]);
    expect(gate("find.js", FIND, PORT, ["*u == 97", "*u == 98"]).verdicts.find).toBe("failed");
  }, 180_000);
});

describe.runIf(rustLinks())("a method of the port that makes another object", () => {
  const POINT = `export class Point {
  constructor(readonly x: number, readonly y: number) {}
  move(dx: number, dy: number): Point { return new Point(this.x + dx, this.y + dy); }
  scale(k: number): Point { return new Point(this.x * k, this.y * k); }
  sum(): number { return this.x + this.y; }
}
`;
  const PORT = `#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Point { pub x: f64, pub y: f64 }
impl Point {
    pub fn new(x: f64, y: f64) -> Self { Point { x, y } }
    pub fn move_(&self, dx: f64, dy: f64) -> Point { Point::new(self.x + dx, self.y + dy) }
    pub fn scale(self, k: f64) -> Self { Point { x: self.x * k, y: self.y * k } }
    pub fn sum(&self) -> f64 { self.x + self.y }
}
`;
  const ALL = { "Point.move": "parity", "Point.scale": "parity", "Point.sum": "parity" };

  it("leaves the first one as it is, and what the new one holds is compared", () => {
    const { status, verdicts } = gate("point.ts", POINT, PORT);
    expect([status, verdicts]).toEqual([0, ALL]);
    const wrong = gate("point.ts", POINT, PORT, ["y: self.y * k }", "y: self.y }"]);
    expect([wrong.status, wrong.verdicts]).toEqual([1, { ...ALL, "Point.scale": "failed" }]);
    const changed = gate("point.ts", POINT, PORT, ["(&self, dx: f64, dy: f64) -> Point { Point::new(self.x + dx, self.y + dy) }", "(&mut self, dx: f64, dy: f64) -> Point { self.x += dx; self.y += dy; *self }"]);
    expect([changed.status, changed.verdicts["Point.move"]]).toEqual([1, "failed"]);
  }, 240_000);
});

describe.runIf(rustLinks())("another object with names in the style of Rust", () => {
  const MONEY = `export class Money {
  readonly unitName: string;
  constructor(private readonly cents: number, unitName: string) { this.unitName = unitName; }
  plus(cents: number): Money { return new Money(this.cents + cents, this.unitName); }
  text(): string { return \`\${this.unitName}:\${this.cents > 0}\`; }
}
`;
  const PORT = `#[derive(Debug, Clone)]
pub struct Money { cents: f64, unit_name: String }
impl Money {
    pub fn new(cents: f64, unit_name: &str) -> Self { Money { cents, unit_name: unit_name.to_string() } }
    pub fn unit_name(&self) -> &str { &self.unit_name }
    pub fn plus(&self, cents: f64) -> Self { Money { cents: self.cents + cents, ..self.clone() } }
    pub fn text(&self) -> String { format!("{}:{}", self.unit_name, self.cents > 0.0) }
}
`;

  it("is compared with all its fields, also those that nobody can read", () => {
    const { status, verdicts } = gate("money.ts", MONEY, PORT);
    expect([status, verdicts]).toEqual([0, { "Money.plus": "parity", "Money.text": "parity" }]);
    const wrong = gate("money.ts", MONEY, PORT, ["self.cents + cents", "self.cents - cents"]);
    expect([wrong.status, wrong.verdicts]).toEqual([1, { "Money.plus": "failed", "Money.text": "parity" }]);
  }, 240_000);
});

describe.runIf(rustLinks())("a public field that the constructor declares", () => {
  const COUNTER = `export class Counter {
  constructor(public count: number, readonly step: number) {}
  up(): void { this.count += this.step; }
}
`;
  const PORT = `pub struct Counter { pub count: f64, pub step: f64 }
impl Counter {
    pub fn new(count: f64, step: f64) -> Self { Counter { count, step } }
    pub fn up(&mut self) { self.count += self.step; }
}
`;

  it("is part of what the object shows, so a method that forgets to change it differs", () => {
    const { status, verdicts } = gate("count.ts", COUNTER, PORT);
    expect([status, verdicts]).toEqual([0, { "Counter.up": "parity" }]);
    const wrong = gate("count.ts", COUNTER, PORT, ["self.count += self.step;", ""]);
    expect([wrong.status, wrong.verdicts]).toEqual([1, { "Counter.up": "failed" }]);
  }, 240_000);
});

describe.runIf(rustLinks())("a port without a parameter of the original", () => {
  const CUT = `exports.cut = function cut (text, from, mark) {
  var s = String(text).slice(from ? 1 : 0);
  return mark ? s + mark : s;
};
exports.twice = function twice (text) { return String(text) + text; };
`;
  const PORT = `pub fn cut(text: &str, from: Option<bool>) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    String::from_utf16_lossy(&units[(from.unwrap_or(false) as usize).min(units.len())..])
}
pub fn twice(text: &str) -> String { format!("{text}{text}") }
`;

  it("never passes, however many calls do without it", () => {
    const calls = Array.from({ length: 400 }, (_, i) => `  expect(cut("text ${i}", ${i % 2 === 0})).toBe("");`).join("\n");
    const { status, verdicts, reasons } = gate("cut.js", CUT, { "port.rs": PORT, "../original/test/cut.test.js": `const { cut, twice } = require("../cut.js");\ntest("cut", () => {\n${calls}\n  expect(twice("a")).toBe("aa");\n});\n` });
    expect([status, verdicts]).toEqual([3, { twice: "parity" }]);
    expect(reasons.cut).toMatch(/^the port has no parameter mark, so REWA cannot give it \d+ of \d+ inputs\. Give the port this parameter, or compare a small program that calls it, once in each language: rewa app replay --help$/);
  }, 120_000);
});

describe.runIf(rustLinks())("what an object of the port shows after a call", () => {
  const LOG = `export class Log {
  private lines: string[] = [];
  constructor(readonly name: string) {}
  add(line: string): number { this.lines.push(line); return this.lines.length; }
  report(): number { console.log(\`\${this.name}: \${this.lines.length} lines\`); return this.lines.length; }
}
`;
  const PORT = `pub struct Log { name: String, lines: Vec<String> }
impl Log {
    pub fn new(name: &str) -> Self { Log { name: name.to_string(), lines: Vec::new() } }
    pub fn name(&self) -> &str { &self.name }
    pub fn newest(&self) -> &str { &self.lines[self.lines.len() - 1] }
    pub fn add(&mut self, line: &str) -> usize { self.lines.push(line.to_string()); self.lines.len() }
    pub fn report(&self) -> usize { println!("{}: {} lines", self.name, self.lines.len()); self.lines.len() }
}
`;

  it("is no part of what the call prints, and a getter that panics hides only itself", () => {
    const { status, verdicts } = gate("log.ts", LOG, PORT);
    expect([status, verdicts]).toEqual([0, { "Log.add": "parity", "Log.report": "parity" }]);
    const wrong = gate("log.ts", LOG, PORT, ['"{}: {} lines"', '"{}: {} line"']);
    expect([wrong.status, wrong.verdicts["Log.report"]]).toEqual([1, "failed"]);
    const loud = gate("log.ts", LOG, PORT, ["self.lines.push(line.to_string());", 'self.lines.push(line.to_string()); println!("added");']);
    expect([loud.status, loud.verdicts["Log.add"]]).toEqual([1, "failed"]);
  }, 240_000);
});

describe.runIf(rustLinks())("a method that gives an iterator of the standard library", () => {
  const BAG = `export class Bag {
  private items: string[] = [];
  add(item: string): number { this.items.push(item); return this.items.length; }
  all(): string[] { return this.items; }
  sizes(): number[] { return this.items.map(() => 1); }
}
`;
  const PORT = `#[derive(Default)]
pub struct Bag { items: Vec<String> }
impl Bag {
    pub fn add(&mut self, item: impl Into<String>) -> usize { self.items.push(item.into()); self.items.len() }
    pub fn all(&self) -> std::slice::Iter<'_, String> { self.items.iter() }
    pub fn sizes(&self) -> std::iter::StepBy<std::vec::IntoIter<f64>> { vec![1.0; self.items.len()].into_iter().step_by(1) }
}
`;

  it("is compared as a list, and one that has no plain value is named without words of REWA's own code", () => {
    const { status, verdicts, reasons } = gate("bag.ts", BAG, PORT);
    expect([status, verdicts]).toEqual([3, { "Bag.add": "parity", "Bag.all": "parity" }]);
    expect(reasons["Bag.sizes"]).toBe("REWA cannot call it in the port: what it returns is a StepBy, which has no plain value. Compare a small program that calls it, once in each language: rewa app replay --help");
    const wrong = gate("bag.ts", BAG, PORT, ["{ self.items.iter() }", "{ self.items[self.items.len().min(1)..].iter() }"]);
    expect([wrong.status, wrong.verdicts]).toEqual([1, { "Bag.add": "parity", "Bag.all": "failed" }]);
  }, 180_000);
});

describe.runIf(rustLinks())("a generic type of the port with Display", () => {
  const STACK = `export class Stack {
  private items: number[] = [];
  push(item: number): number { this.items.push(item); return this.items.length; }
  toString(): string { return this.items.map((x) => (x < 0 ? "-" : "+")).join("|"); }
}
export function wrap(value: boolean): string { return \`<\${value}>\`; }
`;
  const PORT = `use std::fmt::{self, Display};
#[derive(Debug, Default)]
pub struct Stack<T> { items: Vec<T> }
impl<T> Stack<T> {
    pub fn new() -> Self { Stack { items: Vec::new() } }
    pub fn push(&mut self, item: T) -> usize { self.items.push(item); self.items.len() }
}
impl<T: Copy + Into<f64>> Display for Stack<T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let signs: Vec<&str> = self.items.iter().map(|x| if (*x).into() < 0.0 { "-" } else { "+" }).collect();
        f.write_str(&signs.join("|"))
    }
}
pub fn wrap<T: Display>(value: T) -> String { format!("<{value}>") }
`;
  const ALL = { "Stack.push": "parity", "Stack.toString": "parity", wrap: "parity" };

  it("holds what Display asks for, and anything with Display is more than a text", () => {
    const { status, verdicts, reasons } = gate("stack.ts", STACK, PORT);
    expect([status, verdicts, reasons]).toEqual([0, ALL, {}]);
    const wrong = gate("stack.ts", STACK, PORT, ['.join("|")', '.join(",")']);
    expect([wrong.status, wrong.verdicts]).toEqual([1, { ...ALL, "Stack.toString": "failed" }]);
  }, 240_000);
});
