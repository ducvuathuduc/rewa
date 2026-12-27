import { test } from "node:test";
import assert from "node:assert/strict";
import { initials } from "../src/avatar.ts";

test("initials", () => {
  assert.equal(initials("Ada Lovelace"), "AL");
  assert.equal(initials("grace hopper"), "GH");
  assert.equal(initials("Plato"), "P");
});
