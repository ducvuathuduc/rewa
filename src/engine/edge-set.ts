// Edge_Set: the fixed edge inputs per Canonical_Value type (task 9.1;
// Requirements 7.2-7.6; design "Edge_Set").
//
// The lists are exact and ordered; the Fuzzer emits them in this order. The
// same values reach both adapters because the Fuzzer builds Canonical_Values
// once and the Recorder and Replayer send the recorded values.
//
// Types without an Edge_Set (bool, null, undefined, bytes, list, map, set,
// decimal) get random values only (Requirement 7.6). A `union` parameter gets
// the Edge_Sets of its member types, in member order, without repeats; this is
// this module's reading of 7.6 for optional and nullable parameters.
//
// Language-neutral by rule (Requirement 2.2): nothing here names a language.

import { type Canonical, bool, canonicalEquals, datetime, float, int, parseFloatText, str } from "./canonical.js";
import { allowed } from "./patterns.js";
import type { CanonicalType } from "./types.js";

/** Requirement 7.2: integers. */
export const INT_EDGES: readonly Canonical[] = [
  "0",
  "1",
  "-1",
  "-2147483648",
  "2147483647",
  "-9223372036854775808",
  "9223372036854775807",
  "9007199254740991",
  "9007199254740992",
  "9007199254740993",
].map((v) => int(v));

/** Requirement 7.2: tuples for the first two integer parameters, when there are at least two. */
export const INT_TUPLES: readonly (readonly [Canonical, Canonical])[] = [
  [int(-5), int(3)],
  [int(5), int(-3)],
  [int(-5), int(-3)],
  [int(5), int(0)],
];

/** Requirement 7.3: floats. */
export const FLOAT_EDGES: readonly Canonical[] = [
  0,
  -0,
  NaN,
  Infinity,
  -Infinity,
  5e-324,
  1.7976931348623157e308,
  0.1,
  0.5,
  1.5,
  2.5,
  -0.5,
  2.675,
  1e21,
  // Plain numbers, halves below zero, both sides of the 32-bit and 53-bit limits, and where the printed form changes.
  1,
  -1,
  2,
  10,
  100,
  -2.5,
  1.005,
  1e-7,
  123456789.125,
  2147483648,
  4294967295,
  9007199254740991,
  1e16,
].map((n) => float(n));

/** Decomposed "Việt": "e" followed by U+0323 (dot below) and U+0302 (circumflex). */
export const VIET_DECOMPOSED = "Vie\u0323\u0302t";

/** Requirement 7.4: strings. */
export const STRING_EDGES: readonly Canonical[] = [
  "",
  " ",
  VIET_DECOMPOSED,
  "\u{1F600}",
  "\u05e9\u05dc\u05d5\u05dd",
  "a".repeat(10_000),
  // Words and line breaks.
  "a",
  "abc",
  "ABC",
  "Hello, World",
  "a b",
  "a\nb",
  "a\u0000b",
  "\u00df",
  // Numbers in the notations languages read differently, and text that only looks like a number.
  "0",
  "1",
  "-1",
  "+5",
  "-0",
  "1.5",
  ".5",
  "1.0",
  "1.2.3",
  "1e3",
  "0x10",
  "1_000",
  " 12 ",
  "\u00a012",
  "12px",
  "Infinity",
  "inf",
  "NaN",
  "true",
  "null",
  // Where patterns and character classes disagree: a line break after digits and before them, digits of other scripts, and space at the ends.
  "12\n",
  "a\n12",
  "\u0661\u0662",
  "\uff11\uff12",
  "\u00b2",
  "\ufeffab\u0085",
  // Combining vowel signs and marks, which `is_alphabetic()` rejects one code point at a time.
  "कि",
  "स्त्री",
  "สรุป",
  "น้ำ",
  "e\u0301",
].map((s) => str(s));

/** Requirement 7.5: date-time instants, as milliseconds since the epoch. */
export const DATETIME_EDGES: readonly Canonical[] = [
  datetime("0"),
  datetime("1709164800000"), // 2024-02-29T00:00:00Z
  datetime("-1"), // 1969-12-31T23:59:59.999Z
  datetime("1772953200000", "America/New_York"), // 2026-03-08T07:00:00Z, spring forward
  datetime("1793512800000", "America/New_York"), // 2026-11-01T06:00:00Z, fall back
  datetime("1774746000000", "Europe/Berlin"), // 2026-03-29T01:00:00Z, spring forward
  datetime("1792890000000", "Europe/Berlin"), // 2026-10-25T01:00:00Z, fall back
  datetime("253402300800000"), // 10000-01-01T00:00:00Z
];

/** Edge_Set by Canonical_Value tag; tags absent here have none. */
export const EDGE_SET: Readonly<Partial<Record<CanonicalType["t"], readonly Canonical[]>>> = {
  int: INT_EDGES,
  float: FLOAT_EDGES,
  str: STRING_EDGES,
  datetime: DATETIME_EDGES,
};

/** Edge_Set values for a parameter type, in order; empty when the type has none. */
export function edgeValues(type: CanonicalType): Canonical[] {
  if (type.t === "union") {
    const out: Canonical[] = [];
    for (const member of type.of) {
      for (const v of edgeValues(member)) if (!out.some((o) => canonicalEquals(o, v))) out.push(v);
    }
    return out;
  }
  if (type.t === "bool") return (type.values ?? []).map((v) => bool(v === "true"));
  const values = allowed(type);
  if (values !== undefined) return values.map((v): Canonical => ({ t: type.t, v }) as Canonical);
  const edges = [...(EDGE_SET[type.t] ?? [])];
  if (type.t === "int" && type.range !== undefined) {
    const { min, max } = type.range;
    const inside = edges.filter((e) => e.t === "int" && BigInt(e.v) >= BigInt(min) && BigInt(e.v) <= BigInt(max));
    for (const v of [min, max]) if (!inside.some((e) => e.t === "int" && e.v === v)) inside.push(int(v));
    return inside;
  }
  if (type.t === "float" && type.single) {
    const out: Canonical[] = [];
    for (const e of edges) {
      const v = float(Math.fround(parseFloatText((e as { v: string }).v)!));
      if (!out.some((o) => canonicalEquals(o, v))) out.push(v);
    }
    return out;
  }
  return edges;
}

/** Positions of the first two parameters declared exactly `int`, when there are at least two. */
export function tupleParams(params: readonly { type: CanonicalType }[]): [number, number] | undefined {
  const ints: number[] = [];
  params.forEach((p, i) => {
    if (p.type.t === "int") ints.push(i);
  });
  return ints.length >= 2 ? [ints[0], ints[1]] : undefined;
}
