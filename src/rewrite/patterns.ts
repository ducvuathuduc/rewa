// The same mistake in several packages is no accident: their writers follow
// the same wrong rule, and the next ones will too. A failed check keeps in
// which way an answer was wrong. When several packages were wrong in the same
// way, one rule for all writers is worth more than one more repair.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { trapsFor } from "../catalog/traps.js";
import { type PackageState, type PlannedPackage, type Rewrite, type State, readNotes, steady } from "./state.js";

/** The ways in which an answer can be wrong, as a report says them. */
const KINDS = {
  rounding: "a number is rounded another way",
  "last digits": "the last digits of a number differ",
  "sign of zero": "a zero has another sign",
  "number format": "a number is written another way",
  "missing error": "the original fails and the port answers",
  "error name": "the port fails with another kind of error",
  "error text": "an error has another text",
  "empty value": "nothing and an empty value are mixed up",
  order: "the same values come in another order",
  "letter case": "large and small letters differ",
  "white space": "white space differs",
} as const;
export type Kind = keyof typeof KINDS;

const NUMBER = /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi;
const EMPTY = /^(?:null|undefined|None|nil|""|\[\]|\{\}|0|false)$/;
const same = (a: string, b: string, plain: (s: string) => string): boolean => plain(a) === plain(b);

/** In which way `port` is wrong. Undefined for a difference that says nothing about others. */
export function kindOf(original: string, port: string): Kind | undefined {
  const [failed, fails] = [original, port].map((s) => /^throws ([\w.$:]+)/.exec(s)?.[1]) as [string | undefined, string | undefined];
  // A port that crashes has a mistake of its own.
  if (failed === undefined && fails !== undefined) return undefined;
  if (failed !== undefined) return fails === undefined ? "missing error" : failed === fails ? "error text" : "error name";
  const [a, b] = [original, port].map((s) => s.replace(/^(?:returns|prints|leaves \S+ as) /, "")) as [string, string];
  if (EMPTY.test(a) && EMPTY.test(b) && !(Number.isFinite(Number(a)) && Number.isFinite(Number(b)))) return "empty value";
  const numbers = [a, b].map((s): string[] => s.match(NUMBER) ?? []) as [string[], string[]];
  if (numbers[0].length > 0 && numbers[0].length === numbers[1].length && same(a, b, (s) => s.replace(NUMBER, "#"))) {
    const i = numbers[0].findIndex((n, i) => n !== numbers[1][i]);
    const [x, y] = [numbers[0][i]!, numbers[1][i]!];
    const [m, n] = [Number(x), Number(y)];
    if (m === 0 && n === 0 && x.startsWith("-") !== y.startsWith("-")) return "sign of zero";
    if (m === n) return "number format";
    const decimals = (s: string): number => (s.split(/e/i)[0]!.split(".")[1] ?? "").length;
    const step = Math.abs(m - n);
    // One unit of the last place, for numbers that do not show every digit they have.
    if (decimals(x) === decimals(y) && decimals(x) < 12 && Math.abs(step - 10 ** -decimals(x)) < 1e-9) return "rounding";
    return step <= Math.abs(m) * 1e-9 ? "last digits" : undefined;
  }
  if (same(a, b, (s) => s.replace(/\s+/g, ""))) return "white space";
  if (same(a, b, (s) => s.toLowerCase())) return "letter case";
  return /[[{,]/.test(a) && same(a, b, (s) => (s.match(/"(?:\\.|[^"\\])*"|[^\s,[\]{}:]+/g) ?? []).sort().join()) ? "order" : undefined;
}

/** Every way in which these calls were wrong. */
export const kindsOf = (examples: readonly { original: string; port: string }[]): Kind[] => [...new Set(examples.map((e) => kindOf(e.original, e.port)).filter((k) => k !== undefined))];

export interface Repeated {
  kind: Kind;
  /** The packages that were wrong in this way. */
  packages: string[];
  /** The call that explains it, as the briefs say it: what it gives in both languages and what to write. */
  trap?: string;
  /** The rule for all writers, as a text that a command line takes. */
  rule: string;
  /** Finished packages with the same call that never were wrong in this way. */
  finished: string[];
  /** There may be more of them: this project is too large to read all of it for one answer. */
  cut?: true;
}

/** Time to look for them. */
const LOOK_MS = 2_000;

/** So many packages with one kind of mistake make a rule; fewer when the same call explains all of them. */
const SEVERAL = 3;
const WITH_CALL = 2;

/** The calls in a package that are known to go wrong in this way in the new language. */
function calls(r: Rewrite, p: PlannedPackage, kind: Kind): string[] {
  const code = p.files.map((f) => steady(() => readFileSync(join(r.root, f.path), "utf8"))).join("\n");
  return trapsFor(p.language, r.plan.to, code).filter((line) => ((m) => m !== null && kindOf(m[1]!, m[2]!) === kind)(/^`.+?` gives (.+?)\. In the port, `.+?` gives (.+?)\.(?: |$)/.exec(line)));
}

/** Quotes, backticks and dollar signs mean something to a shell. */
const plain = (text: string): string => text.replaceAll("`", "").replaceAll('"', "'").replace(/\$(?=\w)/g, "");
/** What a note about this rule names: the call, or the way in which answers were wrong. */
const topic = (trap: string | undefined, kind: Kind): string => (trap === undefined ? kind : /^`([A-Za-z][\w.$]*|[^`]+)/.exec(trap)![1]!);

/** Mistakes that several packages share and that no note mentions yet. */
export function repeated(r: Rewrite, state: State): Repeated[] {
  const code = r.plan.packages.filter((p) => p.part === "code");
  const kinds = [...new Set(code.flatMap((p) => state[p.id]!.kinds ?? []))];
  if (kinds.length === 0) return [];
  const notes = readNotes(r).join("\n").toLowerCase();
  return kinds.flatMap((kind): Repeated[] => {
    const wrong = code.filter((p) => state[p.id]!.kinds?.includes(kind) === true);
    if (wrong.length < WITH_CALL) return [];
    const [first, ...others] = wrong.map((p) => calls(r, p, kind));
    const trap = first!.find((line) => others.every((lines) => lines.includes(line)));
    if ((trap === undefined && wrong.length < SEVERAL) || notes.includes(topic(trap, kind).toLowerCase())) return [];
    const done = (s: PackageState): boolean => s.status === "passed" || s.status === "built";
    const end = Date.now() + LOOK_MS;
    const candidates = trap === undefined ? [] : code.filter((p) => !wrong.includes(p) && done(state[p.id]!));
    const finished = candidates.filter((p) => Date.now() < end && calls(r, p, kind).includes(trap!)).map((p) => p.id);
    return [{
      kind,
      packages: wrong.map((p) => p.id),
      ...(trap === undefined ? {} : { trap }),
      rule: trap === undefined ? `${kind}: <what every port does>` : plain(trap),
      finished,
      ...(Date.now() < end ? {} : { cut: true as const }),
    }];
  });
}

export const saysKind = (kind: Kind): string => KINDS[kind];
