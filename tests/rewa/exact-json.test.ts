import { expect, it } from "vitest";
import { canonicalNumber, jsRepresentable, parseExact, sameExact, unrepresentable } from "../../src/rewa/exact-json.js";

it("keeps 2^53+1, 1.0000000000000001 and 1e-400 distinct and flags them unrepresentable", () => {
  for (const [a, b] of [["9007199254740992", "9007199254740993"], ["1", "1.0000000000000001"], ["0", "1e-400"], ["0", "-0"]]) {
    expect(sameExact(parseExact(a), parseExact(b)), a + " vs " + b).toBe(false);
    expect(sameExact(parseExact(`{"v":[${a}]}`), parseExact(`{"v":[${b}]}`))).toBe(false);
  }
  for (const t of ["9007199254740993", "1.0000000000000001", "1e-400", "1e400", "-1e400"]) expect(jsRepresentable(t), t).toBe(false);
  for (const t of ["9007199254740992", "1", "0", "-0", "0.1", "1e21", "5e-324", "1.7976931348623157e308"]) expect(jsRepresentable(t), t).toBe(true);
  expect(unrepresentable(parseExact('{"a":[1,{"b":9007199254740993}]}'))).toBe("9007199254740993");
  expect(unrepresentable(parseExact('{"a":[1,{"b":2}]}'))).toBeUndefined();
});

it("compares equal decimal values written differently, keys in any order, and round-trips tokens", () => {
  expect(sameExact(parseExact("100"), parseExact("1e2"))).toBe(true);
  expect(sameExact(parseExact("1.50"), parseExact("15e-1"))).toBe(true);
  expect(sameExact(parseExact('{"a":1,"b":[2,"x",null,true]}'), parseExact('{"b":[2.0,"x",null,true],"a":1}'))).toBe(true);
  expect(sameExact(parseExact('{"a":1}'), parseExact('{"a":1,"b":null}'))).toBe(false);
  expect(sameExact(parseExact("[1]"), [1])).toBe(true);
  expect(sameExact(parseExact("[9007199254740993]"), [2 ** 53])).toBe(false);
  expect(canonicalNumber("-0.000")).toBe("-0");
  const text = '{"big":9007199254740993,"tiny":1e-400,"list":[1.0000000000000001]}';
  expect(JSON.stringify(parseExact(text))).toBe(text);
});
