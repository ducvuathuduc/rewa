import { expect, it } from "vitest";
import { Price } from "../price.js";

it("takes a part", () => {
  const price = new Price("EUR 20.50");
  expect(price.take(50)).toBe(50);
  expect(price.label).toBe("EUR 20.00");
  expect(() => new Price("20.50")).toThrow(RangeError);
});
