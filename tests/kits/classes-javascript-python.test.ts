// Methods of Python classes and of JavaScript classes without types, compared with Rust ports like those in classes.test.ts.

import { describe, expect, it } from "vitest";
import { first, gated } from "../helpers/class-gate.js";
import { rustLinks } from "../helpers/toolchains.js";

describe.runIf(rustLinks())("a class of a Python original in Rust", () => {
  const shop = (change?: [from: string, to: string]) => gated("shop", change, "python->rust");

  it("agrees with a right port and says what it could not compare", () => {
    const [status, verdicts, r] = shop();
    expect(verdicts).toEqual({ "LruCache.get": "parity", "LruCache.put": "parity", "LruCache.keys": "parity", "Stock.take": "parity" });
    expect([status, r.notChecked]).toEqual([3, [expect.objectContaining({ api: "Stock.each", reason: expect.stringMatching(/^nothing declares what f is, /) })]]);
    // The count of the original can go below what 64 bits hold. The canary notes of the gate stand beside it.
    expect(r.notes.filter((n: string) => !n.includes(": canary: "))).toEqual([expect.stringMatching(/^whole numbers of Python have no limit, those of the port end at 64 bits\. Beyond that /)]);
  }, 180_000);

  it("fails for a mistake that shows only after some calls, and for another default", () => {
    const [status, verdicts, r] = shop(["let e = self.items.remove(self.at(key)?);\n        let value = e.1;\n        self.items.push(e);\n        Some(value)", "Some(self.items[self.at(key)?].1)"]);
    expect([status, verdicts["LruCache.put"], verdicts["LruCache.keys"]]).toEqual([1, "parity", "failed"]);
    expect(first(r, "LruCache.keys").call).toMatch(/^new LruCache\(2?\)\.put\("", 0\.0\)\.put\("a", [01]\.0\)\.get\(""\)\.keys\((?:true)?\)$/);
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
