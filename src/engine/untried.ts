// Forms of input that no recorded case has. REWA makes values of every form a
// parameter declares; when the original cannot take one form at all, a port
// that is wrong for just that form would pass without a word.

import type { Canonical } from "./canonical.js";
import type { TraceEntry } from "./types.js";

export interface Untried {
  /** `s`, `items[]` or `options.size`. */
  place: string;
  /** `null`, `text`, `{r}`. */
  form: string;
  /** How many inputs of this form were made. */
  inputs: number;
  /** Why the first one could not be recorded. */
  reason: string;
}

const WORDS: Partial<Record<Canonical["t"], string>> = { undefined: "left out", str: "text", bool: "true or false", int: "a whole number", float: "a number", decimal: "a decimal number", datetime: "a date", list: "a list", set: "a set" };
/** Fewer inputs than this may miss a form by chance. */
const ENOUGH = 3;
const MOST = 3;

const formOf = (v: Canonical): string => (v.t === "map" ? (v.object === true ? `{${v.v.map(([k]) => (k.t === "str" ? k.v : "?")).sort().join(", ")}}` : "a map") : (WORDS[v.t] ?? v.t));

function visit(v: Canonical, place: string, see: (place: string, form: string) => void): void {
  see(place, formOf(v));
  if (v.t === "list" || v.t === "set") for (const x of v.v) visit(x, `${place}[]`, see);
  else if (v.t === "map") for (const [k, x] of v.v) visit(x, v.object === true && k.t === "str" ? `${place}.${k.v}` : `${place}{}`, see);
}

/** The forms that were made and never recorded, the outermost first. */
export function untriedForms(names: readonly string[], entries: readonly TraceEntry[]): Untried[] {
  const recorded = new Set<string>();
  const failed = new Map<string, Untried>();
  for (const e of entries) {
    e.args.forEach((a, i) =>
      visit(a, names[i] ?? `argument ${i + 1}`, (place, form) => {
        const key = `${place}\0${form}`;
        if (!("unrecordable" in e)) recorded.add(key);
        else failed.set(key, { place, form, reason: e.unrecordable.reason, ...failed.get(key), inputs: (failed.get(key)?.inputs ?? 0) + 1 });
      }),
    );
  }
  const alone = [...failed].filter(([key, f]) => !recorded.has(key) && f.inputs >= ENOUGH).map(([, f]) => f);
  // A value inside a form that is itself untried says nothing more.
  return alone.filter((f) => !alone.some((o) => o !== f && f.place.startsWith(o.place) && f.place !== o.place)).slice(0, MOST);
}
