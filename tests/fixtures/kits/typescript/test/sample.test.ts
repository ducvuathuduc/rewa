import { expect, test } from "vitest";
import { chunk, digitSum, initials, median, parseRange, slug, total, wordCount } from "../src/sample.js";

test("sample", () => {
  expect(slug("Hello, World!")).toBe("hello-world");
  expect(slug("Port to Any Language", 9)).toBe("port-to-a");
  expect(median([3, 1, 2])).toBe(2);
  expect(median([4, 1, 3, 2])).toBe(2.5);
  expect(wordCount("to be or not to be")).toEqual({ to: 2, be: 2, or: 1, not: 1 });
  expect(parseRange("10-20")).toEqual({ start: 10, end: 20 });
  expect(() => parseRange("20-10")).toThrow(RangeError);
  expect(() => parseRange("ten")).toThrow("invalid range: ten");
  expect(total([{ name: "pen", quantity: 2, price: 1.5 }], 0.1)).toBe(2.7);
  expect(chunk(["a", "b", "c"], 2)).toEqual([["a", "b"], ["c"]]);
  expect(initials("Ada Lovelace")).toBe("AL");
  expect(digitSum(-1234n)).toBe(10n);
});
