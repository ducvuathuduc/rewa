// What the check of a finished program tells besides its result: how many
// cases or requests REWA made itself, what it saw and did not compare, and a
// line that the port copied from the runtime of the original.

import { basename } from "node:path";
import type { ReplayOutcome } from "../rewa/app/replay.js";
import type { HttpCheckResult } from "../rewa/http/check.js";
import { TRACE, nearTexts } from "../rewa/http/compare.js";
import { count, few } from "./answer.js";

/** Cases or requests that REWA made from the recorded ones. One without a steady answer of the original does not count. */
export interface Extra {
  made: number;
  notCounted: number;
  differing: number;
}

export interface ProgramNotes {
  /** Missing when none ran. */
  extra?: Extra;
  /** One line each. The first one says how much was compared. */
  notes: string[];
}

/** Longest value of an answer in a note. */
const VALUE = 60;
const oneLine = (text: string): string => text.replace(/\s*\p{Cc}+\s*/gu, " ");
/** `body /user/id` */
const placeOf = (x: { part: string; place: string }): string => oneLine(`${x.part} ${x.place}`.trim());
const listed = (what: string, names: readonly string[]): string[] => (names.length === 0 ? [] : [`${what}${names.length === 1 ? "" : "s"} ${names.join(", ")}`]);

/** How much was compared. `none`: why REWA made no cases or requests of its own. */
function howMuch(recorded: string, one: boolean, extra: Extra | undefined, why: string, none: string): string {
  if (extra === undefined) return `${recorded} compared.${none === "" ? "" : ` ${none}`}`;
  const { made, notCounted } = extra;
  const without = notCounted === 0 ? "" : ` ${made === 1 ? "It" : `${notCounted} of these`} did not count: ${why}.`;
  return `${recorded} compared, and ${count(made, "extra one")} that REWA made from ${one ? "it" : "them"}.${without}`;
}

const NONE_YET = "REWA tries extra ones when most of these match.";
const NONE_FOUND = "REWA found no extra ones to make from them.";

const traces = (names: readonly string[]): string[] => (names.length === 0 ? [] : [`Not compared in ${few(names)}: the stack ${names.length === 1 ? "trace" : "traces"}. The error and its message were compared.`]);
const leftOut = (config: string | undefined, parts: readonly string[]): string[] => (parts.length === 0 ? [] : [`Left out by ${basename(config ?? "the configuration")}: ${parts.join(", ")}.`]);

/** The result of `rewa app replay`. */
export function aboutApp(r: Partial<ReplayOutcome>): ProgramNotes {
  const { cases = [], total = 0, failed = 0, extra: e, borrowed, traced = [], ignore } = r;
  if (cases.length === 0) return { notes: [] };
  const extra = e === undefined || e.asked === 0 ? undefined : { made: e.asked, notCounted: e.leftOut.length, differing: e.differing };
  const inExtra = (names: readonly string[], what: string): string[] => (names.length === 0 ? [] : [`Not compared in ${count(names.length, "extra case")}: ${what}`]);
  return {
    ...(extra === undefined ? {} : { extra }),
    notes: [
      howMuch(count(total, "recorded case"), total === 1, extra, "the original did not end, printed too much, or changed its answer", failed > 0 ? NONE_YET : NONE_FOUND),
      ...(borrowed === undefined ? [] : [`Warning: in ${borrowed.case} the port prints a line of the original's runtime: ${oneLine(borrowed.line)}. Remove such lines: no user needs an imitated stack trace.`]),
      ...inExtra(e?.words ?? [], "the words of an error. They count when a recorded case has that error."),
      ...inExtra(e?.bytes ?? [], "the sign for a byte that is no text. Each language writes its own."),
      ...traces(traced),
      ...leftOut(r.config, (ignore?.extra ?? []).length === 0 ? [] : [`extra cases with ${ignore!.extra.join(", ")}`]),
    ],
  };
}

/** The result of `rewa http check`. */
export function aboutHttp(r: Partial<HttpCheckResult>): ProgramNotes {
  const { counts, changing = [], notCompared = [], borrowed, ignore } = r;
  if (counts === undefined || counts.compared === 0) return { notes: [] };
  const made = counts.extra + counts.leftOut;
  const extra = made === 0 ? undefined : { made, notCounted: counts.leftOut, differing: counts.differingExtra };
  const byKind = changing.filter((c) => c.seen === undefined && c.kind !== TRACE);
  return {
    ...(extra === undefined ? {} : { extra }),
    notes: [
      howMuch(count(counts.compared, "recorded request"), counts.compared === 1, extra, "the original has no steady answer to them", r.decision === "failed" ? NONE_YET : r.decision === "passed" ? NONE_FOUND : ""),
      ...(borrowed === undefined ? [] : [`Warning: in ${borrowed.request} the port sends a line of the original's runtime: ${oneLine(borrowed.line)}. Remove such lines: no client needs an imitated stack trace.`]),
      ...changing.flatMap((c) => {
        if (c.seen === undefined) return [];
        const [original, port] = nearTexts(oneLine(c.seen.original), oneLine(c.seen.port), VALUE);
        return [`Seen and not compared in ${few(c.requests, 1)}: ${placeOf(c)}: original ${original}, port ${port} (${c.kind})`];
      }),
      // The reason of an incomplete check names the first one already.
      ...notCompared.filter((n) => r.reason?.includes(n.what) !== true).map((n) => `Not compared in ${n.request}: ${n.what}`),
      ...traces([...new Set(changing.filter((c) => c.kind === TRACE).flatMap((c) => c.requests))]),
      ...(byKind.length === 0 ? [] : [`Compared by kind and not by value, because the original changes them too: ${few([...new Set(byKind.map(placeOf))])}`]),
      ...(r.calls === undefined || extra === undefined ? [] : ["The calls to other services were compared for the recorded requests only."]),
      ...leftOut(r.config, ignore === undefined ? [] : [...listed("the header", ignore.headers), ...ignore.json.map((j) => `${j} in JSON`), ...listed("the file", ignore.files), ...(ignore.bodies.length === 0 ? [] : [`the ${ignore.bodies.length === 1 ? "body" : "bodies"} of ${ignore.bodies.join(", ")}`]), ...(ignore.extra.length === 0 ? [] : [`extra requests with ${ignore.extra.join(", ")}`])]),
    ],
  };
}
