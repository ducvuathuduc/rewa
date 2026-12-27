// Inputs for a parameter that the program reads as a regular expression. Every
// port to another language gets another engine, and engines agree on simple
// patterns only: each pattern here comes with short texts on which they differ.
//
// Where the engine of the original refuses a pattern, the class and the words of
// that error belong to a library. So a pattern of another language is never
// given, and an invalid one only where the program itself answers the error.

import type { InputDictionary } from "../types.js";
import type { UnitSignature } from "../../engine/types.js";
import { definitionIn } from "./learn.js";
import { useOf } from "./uses.js";

type Engine = "python" | "script";

/** `only`: the engine that knows the pattern, when the other one does not. */
const PATTERNS: readonly (readonly [pattern: string, texts: readonly string[], only?: Engine])[] = [
  // Where a line and a text begin and end.
  ["^b", ["a\nb", "b"]],
  ["a$", ["a\n", "a\nb"]],
  ["^", ["a\nb"]],
  ["a\\Z", ["a\n", "ba"], "python"],
  ["(?m)^b$", ["a\nb\nc"], "python"],
  ["(?m)^", ["a\nb\n"], "python"],
  // What a class of characters holds.
  ["a.c", ["a\nc", "a\rc", "a\u2028c"]],
  ["(?s)a.c", ["a\nc"], "python"],
  ["\\d+", ["7 \u0663\u0664"]],
  ["\\w+", ["\u00e9t\u00e9 _1", "\u65e5\u672c-a"]],
  ["\\s", ["a\u00a0b", "a\ufeffb", "a\u001cb"]],
  ["\\b\\w", ["\u00e9a \u00fc"]],
  ["(?a)\\w+", ["\u00e9ab"], "python"],
  ["[^a]", ["a\nb"]],
  ["[a\\]]+", ["b]a"]],
  ["[\\w-]+", ["a-b c"]],
  ["[^]", ["\n"], "script"],
  // How often.
  ["a{,3}", ["aaaa", "a{,3}"]],
  ["a{2}", ["aaaaa"]],
  ["a+?", ["aaa"]],
  ["x*", ["axb", ""]],
  ["(a*)*", ["b", "aab"]],
  // Groups, also those that take no part.
  ["(a)|b", ["b", "ab"]],
  ["(a)?b", ["b ab"]],
  ["(a|ab)(c|bcd)", ["abcd"]],
  ["(\\w)\\1", ["hello"]],
  ["(?:a|b)+c", ["ababc"]],
  ["(?P<y>\\d+)-(?P=y)", ["12-12 1-2"], "python"],
  ["(?<y>\\d+)-\\k<y>", ["12-12 1-2"], "script"],
  ["(a)?(?(1)b|c)", ["ab c"], "python"],
  // What stands before and behind.
  ["\\w(?=b)", ["ab cb"]],
  ["a(?!b)", ["ab ac"]],
  ["(?<=a)b", ["ab b"]],
  ["(?<!a)b", ["ab b"]],
  // Upper and lower case.
  ["(?i)i", ["\u0130", "I\u0131"], "python"],
  ["(?i)k", ["\u212a"], "python"],
  ["(?i)stra\u00dfe", ["STRASSE", "STRA\u1e9eE"], "python"],
  ["(?i:a)b", ["Ab AB"], "python"],
  // Other ways to write.
  ["(?x) a b  # both", ["ab a b"], "python"],
  ["\\101", ["A101"], "python"],
  ["\\x41\\t", ["A\t"]],
  ["\\u0041", ["A"]],
  ["\\.", ["a.b"]],
  // Nothing at all.
  ["", ["ab", ""]],
  ["(?!)", ["ab"]],
];
const INVALID = ["(", "a)", "[a", "[b-a]", "*a", "a{2,1}", "a\\"];

/** Where a program answers an invalid pattern in its own way. */
const HANDLES: Record<Engine, RegExp> = { python: /\bexcept\b\s*(?::|[^\n]*\b(?:re\.error|PatternError|Exception)\b)/, script: /\bcatch\b/ };

/** The patterns for each parameter that goes into a regular expression. `text`: the function and what it uses, the function first. */
export function patternPairs(signature: UnitSignature, text: string, engine: Engine): NonNullable<InputDictionary["pairs"]> {
  const name = signature.unit.symbol.split(".").at(-1)!;
  const program = { text, script: engine === "script" };
  const own = signature.calls === undefined ? 0 : signature.calls + 1;
  const { body } = definitionIn(text, name);
  const known = [...PATTERNS.filter(([, , only]) => only === undefined || only === engine), ...(HANDLES[engine].test(text) ? INVALID.map((p) => [p, ["a"]] as const) : [])];
  return signature.params.flatMap((p, param) => (param >= own && useOf({ expr: p.name, scope: body }, program).pattern === true ? known.map(([pattern, others]) => ({ param, text: pattern, others })) : []));
}
