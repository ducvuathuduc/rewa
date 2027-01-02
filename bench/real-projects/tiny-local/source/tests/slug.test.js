import { slugify } from "../src/slug.js";

const cases = [
  ["Hello World", "hello-world"],
  ["a_b.c", "a-b-c"],
];

for (const [input, expected] of cases) {
  if (slugify(input) !== expected) throw new Error(`slugify(${JSON.stringify(input)}) differs`);
}
