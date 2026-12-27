import { test } from "node:test";
import assert from "node:assert/strict";
import { applyPatch } from "../src/profile.js";

test("applyPatch", () => {
  assert.deepEqual(applyPatch({ name: "Ann", email: "ann@example.com", age: 30 }, { name: "Anna", email: "anna@example.com", age: 31 }), { name: "Anna", email: "anna@example.com", age: 31 });
  assert.deepEqual(applyPatch({ name: "Bob", email: null, age: null }, { name: "Bob B.", email: "bob@example.com", age: 44 }), { name: "Bob B.", email: "bob@example.com", age: 44 });
});
