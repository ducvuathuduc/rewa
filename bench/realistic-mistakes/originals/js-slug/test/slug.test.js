import { test } from "node:test";
import assert from "node:assert/strict";
import { slugify } from "../src/slug.js";

test("slugify", () => {
  assert.equal(slugify("Hello, World!", { separator: "-" }), "hello-world");
  assert.equal(slugify("Ten tips for 2024", { separator: "_", maxLength: 8 }), "ten_tips");
  assert.equal(slugify("News", { separator: "-", maxLength: 20 }), "news");
});
