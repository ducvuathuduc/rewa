import { test } from "node:test";
import assert from "node:assert/strict";
import { addMonths } from "../src/dates.ts";

test("addMonths", () => {
  assert.equal(addMonths("2024-03-15", 1), "2024-04-15");
  assert.equal(addMonths("2024-05-20", 12), "2025-05-20");
  assert.throws(() => addMonths("15 March", 1), RangeError);
});
