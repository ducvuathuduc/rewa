// Inputs that both sides get in the same form, whatever the languages do with the order and the kind of numbers.

import { expect, it } from "vitest";
import { retag } from "../../src/adapters/lang/node.js";
import { type Canonical, float, int, list, map, object, str } from "../../src/engine/canonical.js";
import { numbersFirst } from "../../src/engine/recorder.js";
import type { CanonicalType } from "../../src/engine/types.js";

const names = (v: Canonical): string[] => (v.t === "map" ? v.v.map(([k]) => (k as { v: string }).v) : []);

it("lists the properties of an object whose names are whole numbers first, in ascending order", () => {
  const one = float(1);
  expect(names(numbersFirst(object([["b", one], ["10", one], ["9", one], ["01", one], ["-1", one], ["4294967295", one]])))).toEqual(["9", "10", "b", "01", "-1", "4294967295"]);
  // Inside of a list too, and never in a map, whose order is its own.
  expect(names((numbersFirst(list([object([["b", one], ["1", one]])])) as { v: Canonical[] }).v[0]!)).toEqual(["1", "b"]);
  expect(names(numbersFirst(map([[str("b"), one], [str("1"), one]])))).toEqual(["b", "1"]);
});

it("takes a number for one in every level of a type that contains itself", () => {
  const leaf: CanonicalType = { t: "union", of: [{ t: "float" }, { t: "list", of: { t: "null" }, items: [] }] };
  const tree: CanonicalType = { t: "union", of: [{ t: "float" }, { t: "list", of: leaf }] };
  expect(retag(list([int(1), list([int(2), list([int(3)])])]), tree)).toEqual(list([float(1), list([float(2), list([float(3)])])]));
});
