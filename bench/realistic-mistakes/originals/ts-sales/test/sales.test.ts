import { test } from "node:test";
import assert from "node:assert/strict";
import { salesByProduct } from "../src/sales.ts";

test("salesByProduct", () => {
  assert.deepEqual(salesByProduct([{ product: "book", amount: 12 }, { product: "pen", amount: 3 }, { product: "book", amount: 8 }]), [
    { product: "book", count: 2, total: 20 },
    { product: "pen", count: 1, total: 3 },
  ]);
  assert.deepEqual(salesByProduct([]), []);
});
