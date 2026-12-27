// What a language itself cannot do. An input with a value that one of the two
// languages has no place for compares nothing: the original or the port could
// never receive it.

import { type Canonical, compareCanonical } from "../engine/canonical.js";
import type { CanonicalType, ObservedError } from "../engine/types.js";

/** How deep the stack goes, how much memory there is and how large a length may be are facts of the computer and the language, so a port says nothing about them. */
export const isRuntimeLimit = (e: ObservedError): boolean =>
  /^(?:RecursionError|StackOverflowError|SystemStackError|MemoryError|NoMemoryError|OutOfMemoryError|OutOfMemoryException)$/.test(e.kind) ||
  /^(?:Maximum call stack size exceeded|Invalid string length$|bignum too big to convert into|Python int too large to convert to C |cannot fit 'int' into an index-sized integer)/.test(e.message);

type Limit = (value: Canonical) => string | undefined;

const YEAR_1 = -62_135_596_800_000n;
const YEAR_10000 = 253_402_300_800_000n;

const fourDigitYears = (title: string): Limit => (v) => (v.t === "datetime" && (BigInt(v.v.ms) < YEAR_1 || BigInt(v.v.ms) >= YEAR_10000) ? `${title} has no dates outside the years 1 to 9999` : undefined);

const wholeCharacters = (title: string): Limit => (v) => (v.t === "str" && /\p{Cs}/u.test(v.v) ? `${title} text is UTF-8, which has no place for half of a surrogate pair` : undefined);

/** Limits of a language, whether it holds the original or the port. */
const EITHER: Readonly<Record<string, Limit>> = {
  python: fourDigitYears("Python"),
  csharp: fourDigitYears("C#"),
  ...Object.fromEntries([["go", "Go"], ["rust", "Rust"], ["cpp", "C++"], ["php", "PHP"], ["ruby", "Ruby"], ["rattle", "Rattle"]].map(([id, title]) => [id, wholeCharacters(title!)])),
};
/** Limits that change what the original itself receives. */
const ORIGINAL: Readonly<Record<string, Limit>> = {
  php: (v) => (v.t === "map" && v.v.some(([k]) => k.t === "str" && /^(?:0|-?[1-9]\d{0,17})$/.test(k.v)) ? "PHP turns an array key such as \"3\" into a number" : undefined),
};

const inside = (v: Canonical): Canonical[] => (v.t === "list" || v.t === "set" ? v.v : v.t === "map" ? v.v.flat() : []);

/** Why the original or the port of a pair cannot take a value, or undefined. */
export function cannotHold(pair: string): Limit | undefined {
  const [source = "", target = ""] = pair.split("->");
  const limits = [EITHER[source], EITHER[target], ORIGINAL[source]].filter((l): l is Limit => l !== undefined);
  if (limits.length === 0) return undefined;
  const why: Limit = (v) => {
    for (const limit of limits) {
      const reason = limit(v);
      if (reason !== undefined) return reason;
    }
    for (const member of inside(v)) {
      const reason = why(member);
      if (reason !== undefined) return reason;
    }
    return undefined;
  };
  return why;
}

/** The value with its tables and sets in sorted order. An object keeps the order of its declaration, which a port in any language has too. */
export function sortedTables(value: Canonical, type: CanonicalType | undefined): Canonical {
  const of = type?.t === "union" ? (type.of.find((m) => m.t === value.t && (m.t !== "map" || m.fields === undefined || value.t !== "map" || value.v.every(([k]) => k.t === "str" && m.fields!.some((f) => f.name === k.v)))) ?? undefined) : type;
  if (value.t === "list") return { ...value, v: value.v.map((x, i) => sortedTables(x, of?.t === "list" ? (of.items?.[i] ?? of.of) : undefined)) };
  if (value.t === "set") return { ...value, v: [...value.v].sort(compareCanonical) };
  if (value.t !== "map") return value;
  const fields = of?.t === "map" ? of.fields : undefined;
  if (fields !== undefined) return { ...value, v: value.v.map(([k, x]): [Canonical, Canonical] => [k, sortedTables(x, fields.find((f) => k.t === "str" && f.name === k.v)?.type)]) };
  return { ...value, v: value.v.map(([k, x]): [Canonical, Canonical] => [k, sortedTables(x, of?.t === "map" ? of.value : undefined)]).sort((a, b) => compareCanonical(a[0], b[0])) };
}
