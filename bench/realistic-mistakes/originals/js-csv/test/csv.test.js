import { test } from "node:test";
import assert from "node:assert/strict";
import { toCsv } from "../src/csv.js";

test("toCsv", () => {
  assert.equal(toCsv([{ id: "1", name: "Ann" }, { id: "2", name: "Bob, jr" }], ["id", "name"]), 'id,name\n1,Ann\n2,"Bob, jr"');
  assert.equal(toCsv([], ["id"]), "id");
  assert.equal(toCsv([{ id: "3", name: null }], ["id", "name"]), "id,name\n3,");
});
