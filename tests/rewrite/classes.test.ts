// A project that is mostly classes: every method is planned, briefed and compared like a function.

import { cpSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOME } from "../../src/rewrite/state.js";
import { rustLinks } from "../helpers/toolchains.js";
import { type Place, QUICK, opened, place } from "./run.js";

const FIXTURES = join(import.meta.dirname, "../fixtures/classes");
const fixture = (file: string): string => readFileSync(join(FIXTURES, file), "utf8").replaceAll("\r\n", "\n");

const SHOP = {
  "package.json": JSON.stringify({ name: "shop", type: "module", main: "src/index.ts" }),
  "src/index.ts": 'export { LruCache } from "./lru.js";\nexport { Cart } from "./cart.js";\n/** How many different names a list has. */\nexport function names(list: string[]): number { return new Set(list).size; }\n',
  "src/cart.ts": fixture("cart/cart.ts"),
  "src/lru.ts": fixture("lru/lru.ts"),
};
/** The right port of `SHOP`. */
function ported(at: Place): void {
  at.write("rust/src/cart.rs", fixture("cart-rust/port.rs"));
  at.write("rust/src/lru.rs", fixture("lru-rust/port.rs"));
  at.write("rust/src/lib.rs", "pub fn names(list: &[String]) -> f64 {\n    list.iter().collect::<std::collections::HashSet<_>>().len() as f64\n}\n");
}

describe("the brief of a package with classes", () => {
  it("shows each class once, with what makes the object, what it shows and all of its methods", async () => {
    const at = await opened(SHOP);
    expect((await at.rewa("next", {}, QUICK)).text).toContain("3 files, 58 lines, 1 function and 8 methods");
    const { text } = await at.rewa("brief", { package: "lru" });
    expect(text).toContain("REWA calls 1 function and 8 methods and compares each with the original.");
    expect(text).toContain("For a method REWA makes an object, calls other methods first, and compares the answer and what the object shows after it.");
    expect(text).toContain(`
    impl Cart {
      pub fn new(limit: Option<f64>) -> Cart
      pub fn coupon(&self) -> Option<String>
      pub fn total(&self) -> f64
      pub fn count(&self) -> f64
      pub fn add(&mut self, item: &Item, count: Option<f64>) -> Result<(), (&'static str, String)>
      pub fn remove(&mut self, id: &str) -> Option<Item>
      pub fn r#use(&mut self, coupon: &str)
      pub fn list(&mut self) -> Vec<String>
    }
`);
    expect(text).toContain("impl LruCache {\n      pub fn new(max: f64) -> Result<LruCache, (&'static str, String)>\n");
    expect(text).toContain("(new LruCache throws for some values: return that error)");
    expect(text).not.toContain("(new Cart throws");
    expect(text.match(/pub struct Item \{/g)).toHaveLength(1);
  });

  it("names the methods of two classes in one file without a number, and leaves out a class that changes files", async () => {
    const at = await opened({
      "src/both.ts": `import { writeFileSync } from "node:fs";
export class A {
  get(x: string): string { return x; }
}
export class B {
  get(x: string): string { return x + x; }
}
export class Store {
  keep(x: string): void { this.write(x); }
  size(x: string): number { return x.length; }
  private write(x: string): void { writeFileSync("store.txt", x); }
}
`,
    });
    const { text } = await at.rewa("brief", { package: "both" });
    expect(text).toMatch(/impl A \{\n[^}]*pub fn get\(/);
    expect(text).toMatch(/impl B \{\n[^}]*pub fn get\(/);
    expect(text).toContain("Store.keep, Store.size: an object of its class changes files or a database, starts programs or uses the network, and REWA calls no such method");
  });
});

describe.skipIf(!rustLinks())("the methods of a TypeScript project in Rust", () => {
  let at: Place;

  it("pass when each one answers like the original", async () => {
    at = await opened(SHOP);
    ported(at);
    const a = await at.rewa("check", { package: "lru", approve: true });
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toMatch(/✓ lru passed: 9 of 9 functions and methods match the original in [\d,]+ calls/);
    const all = await at.rewa("check", { all: true, approve: true });
    expect(all.exitCode, all.text).toBe(0);
    expect(at.read(`${HOME}/report.md`)).toContain("- LruCache.get: matches in ");
  }, 300_000);

  it("fail with the calls that show the mistake, in the check of the package and in the final one", async () => {
    at.write("rust/src/lru.rs", fixture("lru-rust/port.rs").replace("let e = self.items.remove(i);\n        let v = e.1;\n        self.items.push(e);\n        Some(v)", "Some(self.items[i].1)"));
    const a = await at.rewa("check", { package: "lru", approve: true });
    expect(a.exitCode).toBe(1);
    expect(a.text).toContain('new LruCache(2).set("", 0).set("a", 0).get("").keys()');
    expect(a.text).toMatch(/Next: fix LruCache\.keys/);
    const all = await at.rewa("check", { all: true, approve: true });
    expect([all.exitCode, all.text]).toEqual([1, expect.stringContaining("LruCache.keys differs")]);
  }, 300_000);
});

describe.skipIf(!rustLinks())("the methods of a Python project in Rust", () => {
  it("are compared one by one, and what no call can reach is named", async () => {
    const at = place({ "shop/__init__.py": "" });
    cpSync(join(FIXTURES, "shop/shop.py"), join(at.root, "shop/stock.py"));
    await at.rewa("start", { to: "rust", approve: true });
    at.write("rust/src/stock.rs", fixture("shop-rust/port.rs"));
    const good = await at.rewa("check", { package: "stock", approve: true });
    expect(good.exitCode, good.text).toBe(0);
    expect(good.text).toContain("4 of 4 methods match the original");
    expect(good.text).toContain("not compared: Stock.each: nothing declares what f is");
    at.write("rust/src/stock.rs", fixture("shop-rust/port.rs").replace("self.count -= n;\n        Ok(self.count)", "Ok(self.count - n)"));
    const bad = await at.rewa("check", { package: "stock", approve: true });
    expect([bad.exitCode, bad.text]).toEqual([1, expect.stringMatching(/✗ (?:Stock\.)?take/)]);
  }, 300_000);
});
