import { test } from "node:test";
import assert from "node:assert/strict";
import { orderTotal } from "../src/order.ts";

test("orderTotal", () => {
  assert.equal(orderTotal([{ price: 1999, quantity: 2 }], 0.1), 4398);
  assert.equal(orderTotal([{ price: 500, quantity: 3, discount: 0.1 }, { price: 250, quantity: 1 }], 0.05), 1680);
  assert.equal(orderTotal([], 0.1), 0);
});
