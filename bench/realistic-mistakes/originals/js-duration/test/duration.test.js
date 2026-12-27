import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDuration } from "../src/duration.js";

test("parseDuration", () => {
  assert.equal(parseDuration("90s"), 90000);
  assert.equal(parseDuration("1h30m"), 5400000);
  assert.equal(parseDuration("2d"), 172800000);
  assert.throws(() => parseDuration("soon"), SyntaxError);
});
