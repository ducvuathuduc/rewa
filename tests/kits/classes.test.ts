// Methods of a class are compared on an object: what makes it, the calls before,
// the call that counts, and what the object shows after it.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { gateUnits } from "../../src/port-project/package-gate.js";
import { portBrief } from "../../src/port-project/brief.js";
import { removeTemp } from "../../src/temp.js";
import { rustLinks } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const FIXTURES = join(ROOT, "tests", "fixtures", "classes");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const work = mkdtempSync(join(tmpdir(), "rewa-classes-"));
afterAll(() => removeTemp(work));

interface Gated {
  units: { api: string; verdict: string; examples?: { call: string; original: string; port: string }[] }[];
  notChecked: { api: string; reason: string }[];
  notes?: string[];
}
let n = 0;
/** The gate of a class against its port, with one piece of the port written in another way. */
function gated(name: string, change?: [from: string, to: string], pair = "typescript->rust"): [number | null, Record<string, string>, Gated] {
  const port = join(work, `${name}-${++n}`);
  cpSync(join(FIXTURES, `${name}-rust`), port, { recursive: true });
  if (change !== undefined) {
    const text = readFileSync(join(port, "port.rs"), "utf8").replaceAll("\r\n", "\n");
    expect(text.split(change[0])).toHaveLength(2);
    writeFileSync(join(port, "port.rs"), text.replace(...change));
  }
  const r = spawnSync(process.execPath, ["--import", TSX, join(ROOT, "src", "rewa-cli.ts"), "gate", "--pair", pair, "--repo", join(FIXTURES, name), "--port-dir", port, "--approve", "--json"], { cwd: work, encoding: "utf8" });
  const answer = JSON.parse(r.stdout) as Gated;
  return [r.status, Object.fromEntries(answer.units.map((u) => [u.api, u.verdict])), answer];
}
const first = (r: Gated, api: string) => r.units.find((u) => u.api === api)!.examples![0]!;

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

describe.runIf(rustLinks())("a class of a Python original in Rust", () => {
  const shop = (change?: [from: string, to: string]) => gated("shop", change, "python->rust");

  it("agrees with a right port and says what it could not compare", () => {
    const [status, verdicts, r] = shop();
    expect(verdicts).toEqual({ "LruCache.get": "parity", "LruCache.put": "parity", "LruCache.keys": "parity", "Stock.take": "parity" });
    expect([status, r.notChecked]).toEqual([3, [expect.objectContaining({ api: "Stock.each", reason: expect.stringMatching(/^nothing declares what f is, /) })]]);
    // The count of the original can go below what 64 bits hold.
    expect(r.notes).toEqual([expect.stringMatching(/^whole numbers of Python have no limit, those of the port end at 64 bits\. Beyond that /)]);
  }, 180_000);

  it("fails for a mistake that shows only after some calls, and for another default", () => {
    const [status, verdicts, r] = shop(["let e = self.items.remove(self.at(key)?);\n        let value = e.1;\n        self.items.push(e);\n        Some(value)", "Some(self.items[self.at(key)?].1)"]);
    expect([status, verdicts["LruCache.put"], verdicts["LruCache.keys"]]).toEqual([1, "parity", "failed"]);
    expect(first(r, "LruCache.keys").call).toMatch(/^new LruCache\(\)\.put\("", 0\.0\)\.put\("a", 1\.0\)\.get\(""\)\.keys\((?:true)?\)$/);
    const [, , other] = shop(["most.unwrap_or(2)", "most.unwrap_or(3)"]);
    expect(first(other, "LruCache.get")).toMatchObject({ call: 'new LruCache().get("")', original: 'leaves the object with {"most": 2, "size": 0}', port: 'leaves the object with {"most": 3, "size": 0}' });
  }, 240_000);
});

describe.runIf(rustLinks())("classes of a JavaScript original without types in Rust", () => {
  const plain = (change?: [from: string, to: string]) => gated("plain", change, "javascript->rust");
  const RIGHT = { "Version.bump": "parity", "Version.compare": "parity", "Basket.add": "parity", "Basket.drop": "parity", "Basket.count": "parity" };

  it("agrees with a right port, for `class` and for methods on a prototype, and names what it could not compare", () => {
    const [status, verdicts, r] = plain();
    expect(verdicts).toEqual(RIGHT);
    expect([status, Object.fromEntries(r.notChecked.map((n) => [n.api, n.reason]))]).toEqual([3, {
      "Version.meets": expect.stringMatching(/^nothing declares what range is, .* Declare the types in version\.d\.ts, or call Version\.meets with a real value in a test\./),
      "Version.copy": "it gives back an object of the class Version, and REWA compares only plain values. Compare it in a test of the port",
      "Version.each": expect.stringContaining("a rest parameter has no fixed arity"),
    }]);
  }, 300_000);

  it("fails for a mistake in what the object shows, and for one that shows only after some calls", () => {
    const [status, verdicts, r] = plain(["let step = self.tags.is_empty() || (part == \"major\" && self.minor != 0.0);", "let step = self.tags.is_empty();"]);
    expect([status, verdicts["Version.bump"], verdicts["Basket.drop"]]).toEqual([1, "failed", "parity"]);
    expect(first(r, "Version.bump").original).toMatch(/^leaves the object with \{"label": "\d+\.0", "major": \d+,/);
    const [, other, o] = plain(["self.items.pop().map(|i| i.0)", "if self.items.is_empty() { None } else { Some(self.items.remove(0).0) }"]);
    expect(other).toEqual({ ...RIGHT, "Basket.drop": "failed", "Basket.count": "failed" });
    expect(first(o, "Basket.drop").call).toMatch(/^new Basket\(\w*\)\.add\(.*\)\.add\(.*\)\.drop\(\)$/);
  }, 600_000);
});

describe.runIf(rustLinks())("classes of a Python original without hints in Rust", () => {
  const plain = (change?: [from: string, to: string]) => gated("plain-py", change, "python->rust");
  const RIGHT = { "Money.take": "parity", "Money.history": "parity", "Queue.push": "parity", "Queue.pull": "parity", "Queue.find": "parity" };

  it("agrees with a right port, also for a class that no test makes, and names what it could not compare", () => {
    const [status, verdicts, r] = plain();
    expect(verdicts).toEqual(RIGHT);
    expect([status, Object.fromEntries(r.notChecked.map((n) => [n.api, n.reason]))]).toEqual([3, {
      "Money.same": "it takes an object of the class Money as other, and REWA passes only plain values. Compare it in a test of the port",
      "Money.copy": "it gives back an object of the class Money, and REWA compares only plain values. Compare it in a test of the port",
    }]);
  }, 300_000);

  it("fails for a mistake that shows only after some calls", () => {
    const [status, verdicts, r] = plain(["if self.names.is_empty() { None } else { Some(self.names.remove(0)) }", "self.names.pop()"]);
    expect([status, verdicts["Queue.pull"], verdicts["Money.take"]]).toEqual([1, "failed", "parity"]);
    expect(first(r, "Queue.pull").call).toMatch(/^new Queue\(\d+\)\.push\(.*\)\.push\(.*\)\.pull\(\)$/);
    const [, , other] = plain(["self.log.iter().rev().cloned().collect()", "self.log.clone()"]);
    expect(first(other, "Money.history").call).toMatch(/^new Money\(.*\)\.take\(.*\)\.take\(.*\)\.history\(true\)$/);
  }, 600_000);
});

describe("what is said about classes", () => {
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
      expect(await units("typescript->rust")).toEqual([["Shop.rename"], ["Shop.of", "Shop.each"]]);
      expect(await units("typescript->go")).toEqual([[], ["Shop"]]);
      const packed = put({ "package.json": JSON.stringify({ name: "shop", main: "src/index.ts" }), "src/index.ts": 'export { Shop as Store } from "./shop.js";\nexport const one = (): number => 1;\n', "src/shop.ts": SHOP });
      const p = registry.get("typescript->rust");
      expect((await gateUnits(p, p.source(), packed, undefined)).units.map((u) => u.api)).toEqual(["one", "Store.rename"]);
    } finally {
      registry.disposeAll();
    }
  });

  it("prints what the port of a class has to offer", async () => {
    const registry = createDefaultRegistry();
    try {
      const { units, rules } = await portBrief(registry.get("typescript->rust"), join(FIXTURES, "cart"));
      expect(units[0]!.original).toBe("Cart.add(item: { id: string; price: number; note?: string }, count?: number): null");
      expect(units[0]!.port).toBe(`pub struct Item { pub id: String, pub price: f64, pub note: Option<String> }
impl Cart { pub fn new(limit: Option<f64>) -> Cart; pub fn coupon(&self) -> Option<String>; pub fn total(&self) -> f64; pub fn count(&self) -> f64; pub fn add(&mut self, item: &Item, count: Option<f64>) }`);
      expect(units[1]!.port).toBe("impl Cart { pub fn remove(&mut self, id: &str) -> Option<Item> }");
      expect(rules.join("\n")).toContain("A class is a struct with private fields");
    } finally {
      registry.disposeAll();
    }
  });
});
