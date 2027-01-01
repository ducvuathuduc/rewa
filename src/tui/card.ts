// The result of a check as one framed picture: what passed, what differs, what
// was not checked, and for each difference the call with the answers of the
// original and of the port under each other, the part that differs marked.

import type { PackageGateResult } from "../port-project/package-gate.js";
import { languageName } from "../toolkit-cli/languages.js";
import { type Style, paint } from "../ui.js";
import { type Look, box, duration } from "./parts.js";
import type { Terminal } from "./terminal.js";
import { clean, clip, signWidth, signs, widthOf, wrap } from "./text.js";

export interface CardCall {
  /** What was called: a function, a command, a request. */
  name: string;
  /** "227 of 576 calls differ", "1 of 576 calls differs" */
  said?: string;
  /** `discount(333, 50)` */
  call: string;
  original: string;
  port: string;
}

export interface Card {
  style: "good" | "bad" | "warn";
  title: string;
  /** Behind the title: languages, number of calls, time. A narrow card leaves out the first ones. */
  about?: readonly string[];
  passed: number;
  differs: number;
  unchecked: number;
  calls?: readonly CardCall[];
  /** What the calls do not show: other names, reasons, the output of a compiler. */
  more?: readonly string[];
}

const WIDEST = 100;
/** Signs before the difference that stay when a value is too long. */
const LEAD = 24;

/**
 * Two texts under each other. The part in which they differ is marked, and it
 * stays in sight when they are too long. `under`: a line that points at it, for
 * a terminal without colours.
 */
export function differing(t: Look, a: string, b: string, width: number): { original: string; port: string; under?: string } {
  const [x, y] = [signs(clean(a)), signs(clean(b))];
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let end = 0;
  while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  // Words are marked as a whole: "true" and "false" share an e, but nobody reads them so.
  const letter = (s: string | undefined): boolean => s !== undefined && signWidth(s) === 1 && /\p{L}/u.test(s);
  const inside = (all: readonly string[]): readonly string[] => all.slice(start, all.length - end);
  if ([x, y].some((all) => letter(inside(all)[0]))) while (start > 0 && letter(x[start - 1])) start--;
  if ([x, y].some((all) => letter(inside(all).at(-1)))) while (end > 0 && letter(x[x.length - end])) end--;
  // "returns" or "throws" stays at the start when the text before the difference is cut.
  const verb = /^\S+ /.exec(x.slice(0, start).join(""))?.[0] ?? "";
  const long = Math.max(widthOf(a), widthOf(b)) > width && start > verb.length + LEAD;
  const before = long ? verb + t.signs.more + x.slice(start - LEAD, start).join("") : x.slice(0, start).join("");
  const line = (all: readonly string[], style: Style): string => {
    const part = paint(style, paint("mark", inside(all).join(""), t.depth), t.depth);
    return clip(before + part + all.slice(all.length - end).join(""), width, t.signs.more);
  };
  const longest = Math.max(...[x, y].map((all) => inside(all).reduce((n, s) => n + signWidth(s), 0)));
  const room = width - widthOf(before);
  return {
    original: line(x, "good"),
    port: line(y, "bad"),
    ...(t.depth === 0 && longest > 0 && room > 0 ? { under: " ".repeat(widthOf(before)) + "^".repeat(Math.min(longest, room)) } : {}),
  };
}

const count = (n: number, one: string, many: string): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Parts next to each other, as many in one line as fit. */
function flowed(parts: readonly string[], width: number): string[] {
  const lines: string[] = [];
  for (const part of parts) {
    const longer = lines.length === 0 ? undefined : `${lines.at(-1)}   ${part}`;
    if (longer !== undefined && widthOf(longer) <= width) lines[lines.length - 1] = longer;
    else lines.push(part);
  }
  return lines;
}

/** The card as lines. It is as wide as the terminal allows, at most 100 columns. */
export function resultCard(t: Terminal, card: Card): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  const inner = Math.max(1, width - 4);
  const { good, bad, warn } = t.signs;
  const sign = { good, bad, warn }[card.style];
  const parts = [
    { n: card.passed, style: "good", text: `${good} ${count(card.passed, "matches", "match")}` },
    { n: card.differs, style: "bad", text: `${bad} ${count(card.differs, "differs", "differ")}` },
    { n: card.unchecked, style: "warn", text: `${warn} ${card.unchecked.toLocaleString("en-US")} not checked` },
  ] as const;
  const some = parts.filter((p) => p.n > 0);
  const counts = widthOf(parts.map((p) => p.text).join("   ")) <= inner ? parts : some;
  const lines = some.length === 0 ? ["Nothing was compared."] : flowed(counts.map((p) => (p.n === 0 ? paint("dim", p.text, t.depth) : paint("bold", paint(p.style, p.text, t.depth), t.depth))), inner);
  for (const c of card.calls ?? []) {
    const label = inner >= 30 ? ["  original  ", "  port      "] : ["  ", "  "];
    const d = differing(t, c.original, c.port, inner - label[0]!.length);
    lines.push(
      "",
      `${paint("bold", clean(c.name), t.depth)}${c.said === undefined ? "" : `   ${paint("dim", c.said, t.depth)}`}`,
      `  ${clip(clean(c.call), inner - 2, t.signs.more)}`,
      paint("dim", paint("good", label[0]!, t.depth), t.depth) + d.original,
      paint("dim", paint("bad", label[1]!, t.depth), t.depth) + d.port,
      ...(d.under === undefined ? [] : [" ".repeat(label[0]!.length) + d.under]),
    );
  }
  if (card.more !== undefined && card.more.length > 0) lines.push("", ...card.more);
  const notes = (card.about ?? []).map((_, i, all) => paint("dim", all.slice(i).join(", "), t.depth));
  return box(t, lines, width, { title: paint(card.style, paint("bold", `${sign} ${card.title}`, t.depth), t.depth), notes, style: card.style });
}

const ended = (s: string): string => `${s}${/[.!?]$/.test(s) ? "" : "."}`;
const sentence = (s: string): string => ended(`${s.charAt(0).toUpperCase()}${s.slice(1)}`);
const linesOf = (s: string | undefined): string[] => (s === undefined ? [] : s.trimEnd().split(/\r?\n/));

/** Differing functions shown with a call; the others are named. Also reasons and notes; of the others there is only the number. */
const SHOWN = 5;
/** Matching functions are named up to this many; more of them say no more than their number. */
const NAMED = 12;
const COMPILER_LINES = 12;

/** Names that share what is said about them. */
function grouped(rows: readonly (readonly [name: string, said: string])[]): [said: string, names: string[]][] {
  const groups = new Map<string, string[]>();
  for (const [name, said] of rows) groups.set(said, [...(groups.get(said) ?? []), name]);
  return [...groups];
}

/** What the calls do not show, one block of lines for each kind: other functions that are not right, what was not checked, what no call reached, what matches. */
function below(t: Terminal, r: PackageGateResult, others: PackageGateResult["units"], matching: PackageGateResult["units"], width: number): string[][] {
  const output = (lines: readonly string[]): string[] => lines.slice(0, COMPILER_LINES).map((l) => clip(clean(l), width, t.signs.more));
  const block = (texts: readonly string[], lines: readonly string[] = []): string[] => [...texts.flatMap((text) => wrap(clean(text), width)), ...output(lines)];
  const [why, ...details] = linesOf(r.reason);
  const told = grouped(others.filter((u) => u.examples?.[0] === undefined).map((u) => [u.api, u.build !== undefined ? "cannot be built" : linesOf(u.reason || "fails")[0]!])).slice(0, SHOWN);
  const untold = others.map((u) => u.api).filter((api) => !told.some(([, names]) => names.includes(api)));
  const reasons = grouped(r.notChecked.map((n) => [n.api, linesOf(n.reason)[0]!]));
  const left = reasons.slice(SHOWN).flatMap(([, names]) => names).length;
  const notes = r.notes ?? [];
  return [
    output(linesOf(r.build)),
    block(why === undefined ? [] : [sentence(why)], details),
    block([...told.map(([said, names]) => `${names.join(", ")}: ${ended(said)}`), ...(untold.length === 0 ? [] : [`Also not right: ${untold.join(", ")}`])], linesOf(others.find((u) => u.build !== undefined)?.build)),
    block([...reasons.slice(0, SHOWN).map(([said, names]) => `Not checked: ${names.join(", ")}. ${sentence(said)}`), ...(left === 0 ? [] : [`and ${count(left, "more function", "more functions")} for other reasons`])]),
    block([
      ...notes.slice(0, SHOWN).map((note) => `${t.signs.warn} ${note}`),
      ...(notes.length > SHOWN ? [`and ${notes.length - SHOWN} more`] : []),
      ...(notes.length > 0 && r.decision === "passed" ? ["Test these places yourself, or report them as unchecked."] : []),
    ]),
    block(matching.length === 0 || matching.length > NAMED ? [] : [`Matching: ${matching.map((u) => u.api).join(", ")}`]),
    block(r.decision === "passed" ? ["Generated and test inputs only: this is strong evidence, not a proof."] : []),
  ];
}

/** The card of a function gate. */
export function gateCard(t: Terminal, r: PackageGateResult, f: { pair: string; ms: number }): string[] {
  const matching = r.units.filter((u) => u.verdict === "parity");
  const failing = r.units.filter((u) => u.verdict !== "parity");
  const calls = [...r.units, ...r.notChecked].reduce((n, u) => n + (u.cases ?? 0), 0);
  const shown = failing.filter((u) => u.examples?.[0] !== undefined).slice(0, SHOWN);
  // Without a build no function was compared, so there is nothing to say about a single one.
  const others = r.build === undefined ? failing.filter((u) => !shown.includes(u)) : [];
  const blocks = below(t, r, others, matching, Math.min(t.columns - 1, WIDEST) - 4).filter((lines) => lines.length > 0);
  const [style, title]: readonly [Card["style"], string] =
    r.decision === "passed" ? ["good", "Passed"]
    : r.decision === "incomplete" ? ["warn", matching.length === 0 ? "Nothing was compared" : "Not everything was checked"]
    : ["bad", r.build !== undefined ? "The port does not build" : failing.length === 0 ? "The port cannot be checked" : "Not passed"];
  return resultCard(t, {
    style,
    title,
    about: [f.pair.split("->").map(languageName).join(" to "), ...(calls === 0 ? [] : [count(calls, "call", "calls")]), duration(f.ms)],
    passed: matching.length,
    differs: failing.length,
    unchecked: r.notChecked.length,
    calls: shown.map((u) => ({ name: u.api, ...(u.differences === undefined ? {} : { said: `${u.differences.toLocaleString("en-US")} of ${count(u.cases, "call", "calls")} ${u.differences === 1 ? "differs" : "differ"}` }), ...u.examples![0]! })),
    more: blocks.flatMap((lines, i) => (i === 0 ? lines : ["", ...lines])),
  });
}
