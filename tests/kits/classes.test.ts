// Methods of a class are compared on an object: what makes it, the calls before,
// the call that counts, and what the object shows after it.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { gateUnits } from "../../src/port-project/package-gate.js";
import { portBrief } from "../../src/port-project/brief.js";
import { FIXTURES, first, gated, work } from "../helpers/class-gate.js";
import { rustLinks } from "../helpers/toolchains.js";

describe.runIf(rustLinks())("a class of a TypeScript original in Rust", () => {
  it("passes when every method does the same after any calls", () => {
    expect(gated("lru").slice(0, 2)).toEqual([0, { "LruCache.get": "parity", "LruCache.set": "parity", "LruCache.delete": "parity", "LruCache.keys": "parity" }]);
  }, 180_000);

  it("fails for a mistake that shows only after some calls, and gives the shortest ones", () => {
    const [status, verdicts, r] = gated("lru", ["let e = self.items.remove(i);\n        let v = e.1;\n        self.items.push(e);\n        Some(v)", "Some(self.items[i].1)"]);
    expect([status, verdicts["LruCache.get"], verdicts["LruCache.keys"]]).toEqual([1, "parity", "failed"]);
    expect(first(r, "LruCache.keys")).toEqual({ call: 'new LruCache(2).set("", 0).set("a", 0).get("").keys()', original: 'returns ["a", ""]', port: 'returns ["", "a"]' });
  }, 180_000);

  it("compares what the object shows, also after a call that throws, and the default of the constructor", () => {
    const [, verdicts, r] = gated("cart", ["{ return Err(CartError::OutOfStock(item.id)); }", "{ if self.lines[at].count == 0.0 { self.lines.remove(at); } return Err(CartError::OutOfStock(item.id)); }"]);
    expect(verdicts["Cart.add"]).toBe("failed");
    expect(first(r, "Cart.add")).toMatchObject({ original: 'leaves the object with {"count": 1, "coupon": null, "total": 0}', port: 'leaves the object with {"count": 0, "coupon": null, "total": 0}' });
    const [status, , other] = gated("cart", ["limit.unwrap_or(3.0)", "limit.unwrap_or(1.0)"]);
    expect(status).toBe(1);
    expect(first(other, "Cart.add").call).toMatch(/^new Cart\(\)\.add\(/);
  }, 240_000);
});

describe.runIf(rustLinks())("what an object of a Rust port shows", () => {
  it("counts a public field like a method", () => {
    const [status, verdicts] = gated("price");
    expect([status, verdicts]).toEqual([0, { "Price.take": "parity" }]);
    const [, , r] = gated("price", ["self.cents -= part;\n", ""]);
    expect(first(r, "Price.take")).toMatchObject({ original: expect.stringMatching(/^leaves the object with \{"cents": 0, /), port: expect.stringMatching(/^leaves the object with \{"cents": [1-9]/) });
  }, 180_000);

  it("makes the objects that the tests of the original make, where a constructor takes hardly any other text", () => {
    const [status, , r] = gated("price", ["if cents.is_nan() || cents.trunc() == 0.0", "if cents.trunc() == 0.0"]);
    expect(status).toBe(1);
    expect(first(r, "Price.take").call).toMatch(/^new Price\("[A-Z]{3} [\d.]+"\).*\.take\(NaN\)$/);
  }, 180_000);

  it("names both forms for a property that nothing shows", () => {
    const [status, , r] = gated("price", ["pub struct Price { pub cents: f64,", "pub struct Price { cents: f64,"]);
    expect(status).toBe(1);
    expect(first(r, "Price.take").port).toMatch(/^does not show cents \(add a method cents\(&self\) or a public field cents with a plain value\), leaves the object with \{"currency": "EUR", /);
  }, 180_000);
});

describe("what is said about classes", () => {
  let n = 0;
  const put = (files: Record<string, string>): string => {
    const root = join(work, `said-${++n}`);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return root;
  };
  const SHOP = `export class Shop {
  open = false;
  constructor(readonly name: string) {}
  static of(name: string): Shop { return new Shop(name); }
  rename(to: string): string { return this.name + to; }
  each(f: (n: string) => void): void { f(this.name); }
  private hide(): void {}
}
`;

  it("names the methods that no call can reach one by one, and in a language without objects the whole class", async () => {
    const registry = createDefaultRegistry();
    try {
      const root = put({ "src/shop.ts": SHOP });
      const units = async (pair: string) => {
        const p = registry.get(pair);
        const found = await gateUnits(p, p.source(), root, undefined);
        return [found.units.map((u) => u.api), found.notChecked.map((x) => x.api)];
      };
      expect(await units("typescript->rust")).toEqual([["Shop.of", "Shop.rename"], ["Shop.each"]]);
      expect(await units("typescript->go")).toEqual([[], ["Shop"]]);
      const packed = put({ "package.json": JSON.stringify({ name: "shop", main: "src/index.ts" }), "src/index.ts": 'export { Shop as Store } from "./shop.js";\nexport const one = (): number => 1;\n', "src/shop.ts": SHOP });
      const p = registry.get("typescript->rust");
      expect((await gateUnits(p, p.source(), packed, undefined)).units.map((u) => u.api)).toEqual(["one", "Store.of", "Store.rename"]);
    } finally {
      registry.disposeAll();
    }
  });

  it("says that making an object can fail when the constructor throws, itself or in the class above it", async () => {
    const making = async (pair: string, root: string): Promise<Record<string, string>> => {
      const registry = createDefaultRegistry();
      try {
        const { units } = await portBrief(registry.get(pair), root);
        return Object.fromEntries([...units.map((u) => u.port).join("\n").matchAll(/impl (\w+) \{ (pub fn new\([^;]*)/g)].map((m) => [m[1], m[2]]));
      } finally {
        registry.disposeAll();
      }
    };
    expect(await making("typescript->rust", join(FIXTURES, "price"))).toEqual({ Price: "pub fn new(text: &str) -> Result<Price, (&'static str, String)>" });
    const users = `export class User {
  constructor(protected name: string) {
    if (name === "") throw new Error("no name");
  }
  greet(): string { return this.name; }
}
export class Admin extends User {
  constructor(name: string) { super(name); }
  hello(): string { return this.name; }
}
export class Guest {
  constructor(protected name: string) {}
  hello(): string {
    if (this.name === "") throw new Error("no name");
    return this.name;
  }
}
`;
    expect(await making("typescript->rust", put({ "users.ts": users }))).toEqual({
      User: "pub fn new(name: &str) -> Result<User, (&'static str, String)>",
      Admin: "pub fn new(name: &str) -> Result<Admin, (&'static str, String)>",
      Guest: "pub fn new(name: &str) -> Guest",
    });
    const python = "from dataclasses import dataclass\n\n\n@dataclass\nclass Size:\n    width: int\n\n    def __post_init__(self) -> None:\n        if self.width < 0:\n            raise ValueError('too small')\n\n    def twice(self) -> int:\n        return self.width * 2\n";
    expect(await making("python->rust", put({ "size.py": python }))).toEqual({ Size: "pub fn new(width: i64) -> Result<Size, (&'static str, String)>" });
    expect(await making("python->rust", join(FIXTURES, "shop"))).toEqual({ LruCache: "pub fn new(most: Option<i64>) -> Result<LruCache, (&'static str, String)>", Stock: expect.stringMatching(/ -> Stock$/) });
  });

  it("prints what the port of a class has to offer", async () => {
    const registry = createDefaultRegistry();
    try {
      const { units, rules } = await portBrief(registry.get("typescript->rust"), join(FIXTURES, "cart"));
      expect(units[0]!.original).toBe("Cart.add(item: { id: string; price: number; note?: string }, count?: number): null");
      expect(units[0]!.port).toBe(`pub struct Item { pub id: String, pub price: f64, pub note: Option<String> }
impl Cart { pub fn new(limit: Option<f64>) -> Cart; pub fn coupon(&self) -> Option<String>; pub fn total(&self) -> f64; pub fn count(&self) -> f64; pub fn add(&mut self, item: &Item, count: Option<f64>) -> Result<(), (&'static str, String)> }`);
      expect(units[1]!.port).toBe("impl Cart { pub fn remove(&mut self, id: &str) -> Option<Item> }");
      expect(rules.join("\n")).toContain("is a method with `&self`, or a public field of the struct");
    } finally {
      registry.disposeAll();
    }
  });
});
