// Values that change from run to run: ids, dates, tokens, durations.
//
// REWA runs the original more than once. Text that is not the same in all runs
// is cut into parts; the parts that stay must be in the port as they are, and
// a part that changes must be of the same kind: a UUID for a UUID, a date in
// the same form for a date. So "Post 8f3a21 created at 10:00:01" still checks
// the words, and no id of the port is ever called a difference.

import { type Json, JsonNumber, JsonObject, jsonText, jsonType, parseJson } from "./json.js";

/** When a run began and when the request left, in epoch milliseconds. */
export interface Moment {
  start: number;
  at: number;
  /** When the answer was there, if that is known: a slow server reads its clock at any time until then. */
  end?: number;
}
export const endOf = (m: Moment): number => m.end ?? m.at;

export interface Kind {
  /** What the summary calls it: "a UUID". */
  words: string;
  /** Undefined when a client would take `v` for a value of this kind, otherwise what is wrong with it. */
  wrong(v: string, m: Moment): string | undefined;
  /** The value names one thing, so a repeated value has to be repeated. Absent when two equal values may be chance. */
  names?: true;
  /** The value is a time of the clock, so its place in the run tells which request it belongs to. */
  clock?: Clock;
}

/** How times of one kind are read, to tell two of them apart. */
interface Clock {
  /** Smallest step that the values show, in milliseconds. */
  step: number;
  /** Epoch milliseconds. */
  read(v: string): number | undefined;
}

const instead = (words: string): string => `the original sends ${words} here`;
const kind = (words: string, fits: (v: string) => boolean, names?: true): Kind => ({ words, wrong: (v) => (fits(v) ? undefined : instead(words)), ...(names === undefined ? {} : { names }) });

// ---------------------------------------------------------------------------
// Times

const MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
const DAYS = "Mon|Tue|Wed|Thu|Fri|Sat|Sun";
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:([T ])(\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const CLOCK = /^\d{1,2}:\d{2}:\d{2}(?:[.,](\d+))?( ?[AP]M)?$/;
const NAMED_DATE = new RegExp(`^(?:${DAYS}),? .*\\d{2}:\\d{2}:\\d{2}|^\\d{1,2}/\\d{1,2}/\\d{4}`);
const DAY = 86_400_000;

interface Time {
  /** The way it is written; another form is another text to a client that reads it. */
  form: string;
  /** Epoch milliseconds, read as UTC when the text names no zone; absent for a time without a date. */
  ms?: number;
  /** The text names no zone, so it may be local time. */
  zoneless?: true;
  /** Smallest step of the form, in milliseconds. */
  step: number;
}

/** Fractions of a second drop their last zeros in some languages, so only thousandths and finer count as two forms. */
const fraction = (digits: string | undefined): string => (digits === undefined ? "" : digits.length <= 3 ? ".mmm" : ".mmmmmm");

function timeOf(s: string): Time | undefined {
  if (s.length > 80 || !/\d/.test(s)) return undefined;
  const iso = ISO_TIME.exec(s);
  if (iso !== null) {
    const [, year, month, day, sep, hour, minute, second, part, zone] = iso;
    if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31 || Number(hour ?? 0) > 24) return undefined;
    const offset = zone === undefined || zone === "Z" ? 0 : (zone[0] === "-" ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)));
    const ms = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour ?? 0), Number(minute ?? 0) - offset, Number(second ?? 0), Number((part ?? "0").slice(0, 3).padEnd(3, "0")));
    if (sep === undefined) return { form: "yyyy-mm-dd", ms, step: DAY };
    const zoneForm = zone === undefined || zone === "Z" ? (zone ?? "") : zone.includes(":") ? "+hh:mm" : "+hhmm";
    return { form: `yyyy-mm-dd${sep}hh:mm${second === undefined ? "" : ":ss"}${fraction(part)}${zoneForm}`, ms, step: second === undefined ? 60_000 : part === undefined ? 1_000 : 1, ...(zone === undefined ? { zoneless: true } : {}) };
  }
  const clock = CLOCK.exec(s);
  if (clock !== null) return { form: `hh:mm:ss${fraction(clock[1])}${clock[2] === undefined ? "" : " AM/PM"}`, step: 1_000 };
  if (!NAMED_DATE.test(s)) return undefined;
  const zoneless = !/\b(?:GMT|UTC|Z)\b|[+-]\d{2}:?\d{2}\b/.test(s);
  const ms = Date.parse(`${s.replace(/^(\w{3}, \d{2})-(\w{3})-/, "$1 $2 ").replace(/^(\w{3} \w{3} [ \d]\d) (\d{2}:\d{2}:\d{2})(?: [A-Z]+)? (\d{4})$/, "$1 $3 $2")}${zoneless ? " UTC" : ""}`);
  if (Number.isNaN(ms)) return undefined;
  // The form is the text without its own names and digits; 1/2/2026 and 12/27/2026 are one form.
  const form = s.replace(new RegExp(`\\b(?:${DAYS})\\b`, "g"), "Day").replace(new RegExp(`\\b(?:${MONTHS})\\b`, "g"), "Mon").replace(/\(.*\)/, "(zone)").replace(/[+-]\d{4}/, "+hhmm").replace(/\d+/g, (d) => (d.length > 2 ? "9999" : "9"));
  return { form, ms, step: 1_000, ...(zoneless ? { zoneless } : {}) };
}

/** How far the clock on the wall is ahead of UTC on this computer. */
const localOffset = (at: number): number => -new Date(at).getTimezoneOffset() * 60_000;

const UNITS: readonly [string, number][] = [["seconds", 1e3], ["milliseconds", 1], ["microseconds", 1e-3], ["nanoseconds", 1e-6]];

/** A number that is a time around now: its unit, and epoch milliseconds. */
function epochOf(s: string, at: number): Time | undefined {
  if (!/^\d{10,19}(?:\.\d+)?$/.test(s)) return undefined;
  for (const [unit, factor] of UNITS) {
    const ms = Number(s) * factor;
    if (Math.abs(ms - at) < 3 * 365 * DAY) return { form: `${unit}${s.includes(".") ? " with a fraction" : ""}`, ms, step: Math.max(1, factor) };
  }
  return undefined;
}

/** What a slower or a faster computer may add to a time. */
const SLACK_MS = 5_000;

const span = (ms: number): string => {
  const s = Math.abs(ms) / 1000;
  const n = (v: number, word: string): string => `${v} ${word}${v === 1 ? "" : "s"}`;
  return s < 90 ? n(Math.round(s), "second") : s < 5_400 ? n(Math.round(s / 60), "minute") : s < 129_600 ? n(Math.round(s / 360) / 10, "hour") : n(Math.round(s / 86_400), "day");
};
const fromRequest = (ms: number, near: number): string => (Math.abs(ms) <= near ? "at the time of the request" : `${span(ms)} ${ms < 0 ? "before" : "after"} the request`);

/** How far a time lies from its request, when all runs agree on it: "1 hour later" is checked, a random date is not. */
function timeKind(times: readonly Time[], samples: readonly string[], moments: readonly Moment[], read: (v: string, m: Moment) => Time | undefined, epoch: boolean): Kind | undefined {
  const forms = new Set(times.map((t) => t.form));
  const dated = times.flatMap((t, i) => (t.ms === undefined ? [] : [{ ms: t.ms, m: moments[i]! }]));
  // The clock was read between the request and the end of its answer, so the distance lies between these two.
  const [atMost, atLeast] = [Math.min(...dated.map((t) => t.ms - t.m.at)), Math.max(...dated.map((t) => t.ms - endOf(t.m)))];
  const [low, high] = [Math.min(atMost, atLeast), Math.max(atMost, atLeast)];
  const spent = Math.max(...moments.map((m) => m.at - m.start));
  const step = Math.max(...times.map((t) => t.step));
  const near = spent + step + SLACK_MS;
  const tied = dated.length > 0 && atLeast - atMost <= near;
  const wall = times.every((t) => t.zoneless) ? localOffset(moments[0]!.at) : 0;
  // An id that grows with the time runs at a speed of its own.
  if (epoch && !tied) return undefined;
  const far = !tied || Math.abs(low) <= near ? "" : wall !== 0 && Math.abs(low - wall) <= near ? " in local time" : `, ${fromRequest(low, near)}`;
  const words = `${epoch ? `a time in ${times[0]!.form}` : `a ${times[0]!.ms === undefined ? "time" : "date"} such as ${samples[0]}`}${far}`;
  // `10:00:01.000` in every run: a database that keeps whole seconds.
  const whole = times.every((t) => t.ms !== undefined && t.ms % 1_000 === 0);
  const ahead = wall !== 0 && Math.abs(low - wall) <= near ? wall : 0;
  const clock: Clock = {
    step: whole ? Math.max(step, 1_000) : step,
    read: (v) => {
      const ms = read(v, moments[0]!)?.ms;
      return ms === undefined ? undefined : ms - ahead;
    },
  };
  return {
    words,
    ...(times[0]!.ms === undefined ? {} : { clock }),
    wrong: (v, m) => {
      const t = read(v, m);
      if (t === undefined || !forms.has(t.form)) return instead(words);
      if (!tied || t.ms === undefined) return undefined;
      const off = t.ms - m.at;
      if (off >= low - (m.at - m.start) - step - SLACK_MS && t.ms - endOf(m) <= high + near) return undefined;
      const local = wall === 0 || Math.abs(Math.abs(off - low) - Math.abs(wall)) > near ? "" : off - low > 0 === wall > 0 ? ": the port writes local time, the original UTC" : ": the original writes local time, the port UTC";
      return `the time is ${fromRequest(off, near)}, in the original it is ${fromRequest(low, near)}${local}`;
    },
  };
}

/** True for a time that lies inside its own run: the original read its clock, even when two quick runs show the same second. */
export function isClock(s: string, m: Moment): boolean {
  const t = timeOf(s) ?? epochOf(s, m.at);
  if (t?.ms === undefined || t.step > 1_000) return false;
  const { ms } = t;
  return [0, ...(t.zoneless ? [localOffset(m.at)] : [])].some((ahead) => ms - ahead >= m.start - 2_000 && ms - ahead <= endOf(m) + 10_000);
}

/** The coarsest step of the times that a server has just read from its clock, in milliseconds; undefined when the text holds none. */
export function clockStep(text: string, m: Moment): number | undefined {
  const steps = partsOf(text).flatMap((p) => (isClock(p, m) ? [(timeOf(p) ?? epochOf(p, m.at))!.ms! % 1_000 === 0 ? 1_000 : 1] : []));
  return steps.length === 0 ? undefined : Math.max(...steps);
}

// ---------------------------------------------------------------------------
// Kinds of one part

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX = /^[0-9a-f]+$/i;
const BCRYPT = /^\$2[abxy]?\$(\d\d)\$[./A-Za-z0-9]{53}$/;
/** Lengths of random bytes, object ids and digests written in hex; such text never changes its length. */
const HEX_SIZES = new Set([16, 20, 24, 32, 40, 48, 56, 64, 96, 128]);
const AMOUNT = /^\d+(?:\.\d+)?(\p{L}*|%)$/u;
const WHOLE = /^-?\d+$/;

const range = (samples: readonly string[]): string => {
  const sizes = samples.map((s) => s.length);
  const [low, high] = [Math.min(...sizes), Math.max(...sizes)];
  return low === high ? String(low) : `${low} to ${high}`;
};

type Around = Pick<TextInput, "moments" | "links" | "place">;

/** Hex digits of an id. `A1` and `a1` are two ids to a database and to most clients, so the port writes them as the original does. */
function hexKind(words: string, samples: readonly string[], fits: (v: string) => boolean): Kind {
  const small = samples.every((s) => s === s.toLowerCase());
  const large = samples.every((s) => s === s.toUpperCase());
  const [theirs, other] = small ? ["small", "capital"] : ["capital", "small"];
  return {
    words,
    names: true,
    wrong: (v) => {
      if (!fits(v)) return instead(words);
      return small !== large && v !== (small ? v.toLowerCase() : v.toUpperCase()) ? `the original writes it with ${theirs} letters, the port with ${other} ones` : undefined;
    },
  };
}

/** The kind of a part that is one word, number, date or token in every run. */
function kindOf(samples: readonly string[], o: Around): Kind {
  const { moments } = o;
  const claims = samples.map(claimsOf);
  if (claims.every((c) => c !== undefined)) return { words: "a JSON web token", wrong: (v, m) => wrongToken(claims, v, { ...o, samples, port: v, portMoment: m }) };
  const times = samples.map(timeOf);
  if (times.every((t) => t !== undefined)) return timeKind(times, samples, moments, timeOf, false)!;
  const time = epochKind(samples, moments);
  if (time !== undefined) return time;
  if (samples.every((s) => UUID.test(s))) return hexKind("a UUID", samples, (v) => UUID.test(v));
  // PHP writes $2y$, most others $2a$ or $2b$: one algorithm, and each one reads the others.
  const cost = BCRYPT.exec(samples[0]!)?.[1];
  if (cost !== undefined && samples.every((s) => BCRYPT.exec(s)?.[1] === cost)) return kind(`a bcrypt hash of cost ${Number(cost)}`, (v) => BCRYPT.exec(v)?.[1] === cost);

  const unit = AMOUNT.exec(samples[0]!)?.[1];
  if (unit !== undefined && samples.every((s) => AMOUNT.exec(s)?.[1] === unit)) {
    if (unit === "" && samples.every((s) => s.length >= 6 && WHOLE.test(s))) return kind("a whole number", (v) => WHOLE.test(v), true);
    return kind(unit === "" ? "a number" : `a number of ${unit}`, (v) => AMOUNT.exec(v)?.[1] === unit);
  }
  const size = samples[0]!.length;
  if (HEX_SIZES.has(size) && samples.every((s) => s.length === size && HEX.test(s))) return hexKind(`${size} hex digits`, samples, (v) => v.length === size && HEX.test(v));
  return joinedKind(samples, o) ?? tokenKind(samples);
}

/** Random text: about as long, and with the letters and signs that the original uses. */
function tokenKind(samples: readonly string[]): Kind {
  const all = samples.join("");
  if (samples.every((s) => s.length < 16 && !(/\d/.test(s) && /\p{L}/u.test(s)))) return kind("a word", (v) => v !== "" && !/\s/.test(v));
  const sizes = samples.map((s) => s.length);
  const [low, high] = [Math.min(...sizes), Math.max(...sizes)];
  const slack = 2 + 2 * (high - low);
  // Base64 for URLs has - and _ where the common form has + and /. Two short samples may show neither.
  const mixed = /[A-Z]/.test(all) && /[a-z]/.test(all);
  const forUrl = !/[^\w.~-]/.test(all) && (/[-_]/.test(all) || (!mixed && all.length >= 20));
  const plain = /[+/]/.test(all) && !/[-_]/.test(all);
  const words = `text of ${range(samples)} characters`;
  return {
    words,
    ...(low >= 6 ? { names: true } : {}),
    wrong: (v) => {
      if (v.length < Math.max(1, low - slack) || v.length > high + slack || /\s/.test(v)) return instead(words);
      if (forUrl && /[^\w.~-]/.test(v)) return "the original sends only letters, digits and signs here that a URL can hold as they are";
      return plain && /[-_]/.test(v) ? "the original sends plain base64 with + and / here, not the form for URLs" : undefined;
    },
  };
}

/** `post-8f3a`, `cus_9s6X` or `item42`: what stays the same around the changing part is still checked. */
function joinedKind(samples: readonly string[], o: Around): Kind | undefined {
  const split = (s: string): string[] => s.split(/([-_.])/);
  const parts = samples.map(split);
  const first = parts[0]!;
  const n = first.length;
  const same = first.map((x, i) => parts.every((p) => p.length === n && p[i] === x));
  // Two random texts share one letter by chance, and two of them hardly ever.
  if (n > 1 && same.every((s, i) => i % 2 === 0 || s) && same.some((s, i) => i % 2 === 0 && s && first[i]!.length > 1)) {
    const kinds = first.map((_, i) => (same[i] ? undefined : kindOf(parts.map((p) => p[i]!), o)));
    return around(first.map((x, i) => (same[i] ? x : "...")).join(""), kinds.flatMap((k) => k ?? []), (v, m) => {
      const p = split(v);
      if (p.length !== n || p.some((x, i) => same[i] && x !== first[i])) return "";
      return p.map((x, i) => kinds[i]?.wrong(x, m)).find((w) => w !== undefined);
    });
  }
  // The changing part holds such signs itself: only the words before and after it stay.
  const words = (s: string): string => (/[\p{L}\p{N}]{2}/u.test(s) ? s : "");
  const head = words(commonStart(samples).match(/^(?:.*[-_.]|\p{L}{3,}(?=\d*$))/u)?.[0] ?? "");
  const rest = samples.map((s) => s.slice(head.length));
  const tail = words(reverse(commonStart(rest.map(reverse)).match(/^.*[-_.]/)?.[0] ?? ""));
  const middle = rest.map((s) => s.slice(0, s.length - tail.length));
  if (head + tail === "" || middle.includes("")) return undefined;
  const inner = kindOf(middle, o);
  return around(`${head}...${tail}`, [inner], (v, m) => (v.length > head.length + tail.length && v.startsWith(head) && v.endsWith(tail) ? inner.wrong(v.slice(head.length, v.length - tail.length), m) : ""));
}

function around(form: string, inner: readonly Kind[], wrong: (v: string, m: Moment) => string | undefined): Kind {
  const words = `${form} with ${[...new Set(inner.map((k) => k.words))].join(" and ")}`;
  return { words, ...(inner.some((k) => k.names) ? { names: true } : {}), wrong: (v, m) => (wrong(v, m) === undefined ? undefined : wrong(v, m) || instead(words)) };
}

const reverse = (s: string): string => [...s].reverse().join("");

function commonStart(samples: readonly string[]): string {
  const [a, ...rest] = samples as [string];
  let n = 0;
  while (n < a.length && rest.every((s: string) => s[n] === a[n])) n++;
  return a.slice(0, n);
}

function epochKind(samples: readonly string[], moments: readonly Moment[]): Kind | undefined {
  const epochs = samples.map((s, i) => epochOf(s, moments[i]!.at));
  return epochs.every((t) => t !== undefined) ? timeKind(epochs, samples, moments, (v, m) => epochOf(v, m.at), true) : undefined;
}

/** The kind of a JSON number; values that are whole in every run stay whole. */
export function numberKind(samples: readonly string[], moments: readonly Moment[]): Kind {
  const time = epochKind(samples, moments);
  if (time !== undefined) return time;
  if (!samples.every((s) => WHOLE.test(s))) return kind("a number", () => true);
  return kind("a whole number", (v) => WHOLE.test(v), samples.every((s) => s.length >= 6) ? true : undefined);
}

// ---------------------------------------------------------------------------
// JSON web tokens

const JWT = /^eyJ[\w-]*\.[\w-]+\.[\w-]*$/;

/** The readable parts of a token, `header.alg` and `sub` as they stand in it. */
function claimsOf(token: string): Map<string, Json> | undefined {
  if (!JWT.test(token)) return undefined;
  const out = new Map<string, Json>();
  try {
    for (const [i, part] of token.split(".").slice(0, 2).entries()) {
      const v = parseJson(Buffer.from(part, "base64url").toString("utf8"));
      if (!(v instanceof JsonObject)) return undefined;
      for (const [k, x] of v.map) out.set(i === 0 ? `header.${k}` : k, x);
    }
  } catch {
    return undefined;
  }
  return out;
}

/** Compares what a client can read in a token; the signature only has to be there. */
function wrongToken(samples: readonly Map<string, Json>[], port: string, o: TextInput): string | undefined {
  const claims = claimsOf(port);
  if (claims === undefined) return instead("a JSON web token");
  for (const k of new Set(samples.flatMap((s) => [...s.keys()]))) {
    const values = samples.map((s) => s.get(k));
    if (!values.every((v) => v !== undefined)) continue;
    const v = claims.get(k);
    if (v === undefined) return `the token has no ${k}`;
    if (jsonType(v) !== jsonType(values[0]!)) return `${k} in the token is ${jsonText(v)}, in the original it is ${jsonText(values[0]!)}`;
    const texts = values.map((x) => (typeof x === "string" ? x : jsonText(x)));
    const text = typeof v === "string" ? v : jsonText(v);
    const place = `${k} in the token`;
    const steady = texts.every((x) => x === texts[0]);
    let why: string | undefined;
    if (v instanceof JsonNumber && (!steady || texts.every((x, i) => isClock(x, o.moments[i]!)))) why = numberKind(texts, o.moments).wrong(text, o.portMoment);
    else if (typeof v === "string") why = compareText({ ...o, samples: texts, port: text, place }).mismatch;
    else if (steady && text !== texts[0]) why = "";
    if (why !== undefined) return why === "" ? `${place} is ${text}, in the original it is ${texts[0]}` : `${place}: ${why}`;
  }
  const extra = [...claims.keys()].find((k) => !samples.some((s) => s.has(k)));
  return extra === undefined ? undefined : `the token has ${extra}, which the original does not send`;
}

// ---------------------------------------------------------------------------
// Parts of a text

const PART = new RegExp(
  [
    "eyJ[\\w-]*\\.[\\w-]+\\.[\\w-]*",
    "[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}(?![\\p{L}\\p{N}_])",
    "\\$2[abxy]?\\$\\d\\d\\$[./A-Za-z0-9]{53}",
    `(?:${DAYS}), \\d{1,2}[ -](?:${MONTHS})[ -]\\d{2,4} \\d{2}:\\d{2}:\\d{2}(?: (?:GMT|UTC|[+-]\\d{4}))?`,
    `(?:${DAYS}) (?:${MONTHS}) [ \\d]\\d (?:\\d{4} \\d{2}:\\d{2}:\\d{2}(?: GMT[+-]\\d{4}(?: \\([^)\\n]*\\))?)?|\\d{2}:\\d{2}:\\d{2}(?: [A-Z]{2,5})? \\d{4})`,
    "\\d{4}-\\d{2}-\\d{2}(?:[T ]\\d{2}:\\d{2}(?::\\d{2}(?:[.,]\\d+)?)?(?:Z|[+-]\\d{2}:?\\d{2})?)?(?![\\w-])",
    "\\d{1,2}/\\d{1,2}/\\d{4}(?:,? \\d{1,2}:\\d{2}(?::\\d{2})?(?: ?[AP]M)?)?(?![\\w-])",
    "\\d{1,2}:\\d{2}:\\d{2}(?:[.,]\\d+)?(?: ?[AP]M)?(?![\\w-])",
    "[\\p{L}\\p{N}_]+(?:[-.][\\p{L}\\p{N}_]+)*",
    "\\s+",
    "[^]",
  ].join("|"),
  "gu",
);

const partsOf = (s: string): string[] => s.match(PART) ?? [];
const isWord = (p: string): boolean => /[\p{L}\p{N}]/u.test(p);

/** One changing part in every run, or a stretch whose number of parts changes too. */
interface Slot {
  samples: string[];
  open: boolean;
}
type Piece = string | Slot;

const MAX_EDITS = 1_500;

/** For each unit of `a` the unit of `b` it stands for, or -1: Myers' shortest edit script. */
export function matchUnits(a: readonly string[], b: readonly string[]): Int32Array {
  const to = new Int32Array(a.length).fill(-1);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) to[head] = head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) {
    to[a.length - 1 - tail] = b.length - 1 - tail;
    tail++;
  }
  const n = a.length - head - tail;
  const m = b.length - head - tail;
  if (n === 0 || m === 0) return to;
  const max = Math.min(n + m, MAX_EDITS);
  const reach: Int32Array[] = [];
  const at = new Int32Array(2 * max + 3);
  const mid = max + 1;
  for (let d = 0; d <= max; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && at[mid + k - 1]! < at[mid + k + 1]!) ? at[mid + k + 1]! : at[mid + k - 1]! + 1;
      while (x < n && x - k < m && a[head + x] === b[head + x - k]) x++;
      at[mid + k] = x;
      if (x < n || x - k < m) continue;
      for (let [i, j, e] = [n, m, d]; i > 0 || j > 0; e--) {
        // Row e - 1 holds diagonals -e to e, the one of k at index k + e.
        const row = e === 0 ? undefined : reach[e - 1];
        const kk = i - j;
        const down = row !== undefined && (kk === -e || (kk !== e && row[kk - 1 + e]! < row[kk + 1 + e]!));
        const from = row === undefined ? 0 : down ? row[kk + 1 + e]! : row[kk - 1 + e]! + 1;
        while (i > from) to[head + --i] = head + --j;
        if (row === undefined) break;
        if (down) j--;
        else i--;
      }
      return to;
    }
    reach.push(at.slice(mid - d - 1, mid + d + 2));
  }
  return to; // Too different: only the common start and end stay.
}

/** Units that stay in all runs, and the stretches between them. */
function pieces(runs: readonly (readonly string[])[], join: string): Piece[] {
  const base = runs[0]!;
  const n = base.length;
  if (runs.every((r) => r.length === n)) {
    const same = base.map((u, i) => runs.every((r) => r[i] === u));
    if (same.filter((s) => !s).length <= Math.max(8, n / 2)) return base.map((u, i) => (same[i] ? u : { samples: runs.map((r) => r[i]!), open: false }));
  }
  const maps = runs.slice(1).map((r) => matchUnits(base, r));
  const out: Piece[] = [];
  let from = runs.map(() => 0);
  const gap = (to: number[]): void => {
    const cut = runs.map((r, i) => r.slice(from[i], to[i]));
    if (cut.every((c) => c.length === 0)) return;
    // The same number of units: each one changes for itself.
    if (cut.every((c) => c.length === cut[0]!.length)) for (let k = 0; k < cut[0]!.length; k++) out.push(cut.every((c) => c[k] === cut[0]![k]) ? cut[0]![k]! : { samples: cut.map((c) => c[k]!), open: false });
    else out.push({ samples: cut.map((c) => c.join(join)), open: true });
  };
  for (let i = 0; i < n; i++) {
    if (maps.some((m) => m[i] === -1)) continue;
    const here = [i, ...maps.map((m) => m[i]!)];
    gap(here);
    out.push(base[i]!);
    from = here.map((x) => x + 1);
  }
  gap(runs.map((r) => r.length));
  return out;
}

/** Random bytes in base64: whole groups of four, or the lengths of 16, 20, 32 and 64 bytes without the `=` behind them. */
const isWholeBase64 = (s: string): boolean => s.length >= 16 && (s.length % 4 === 0 || [22, 27, 43, 86].includes(s.length));

/** Whether changing texts of several parts are random letters, digits and signs, as base64 is. */
function areTokens(samples: readonly string[]): boolean {
  const all = samples.join("");
  return samples.every((s) => s.length >= 12 && /^[\w+/-]+$/.test(s)) && /[A-Z]/.test(all) && /[a-z]/.test(all) && (/\d/.test(all) || (/[+/]/.test(all) && samples.every(isWholeBase64)));
}

/** Base64 text falls apart at its + and /: changing parts with nothing but such signs between them are one token. */
function joinTokens(list: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  const isSlot = (p: Piece | undefined): p is Slot => p !== undefined && typeof p !== "string";
  // Two tokens may have a letter at the same place by chance: it stands beside a changing part, and the length fits.
  const byChance = (at: number): boolean => /^[^\W_]$/.test(list[at] as string) && (isSlot(list[at - 1]) || isSlot(list[at + 1]));
  const token = (from: number, letters: boolean): [token: Slot, end: number] | undefined => {
    const inside = (at: number): boolean => at < list.length && (isSlot(list[at]) || /^[+/]$/.test(list[at] as string) || (letters && byChance(at)));
    // A slash that never changes in front or behind belongs to the address around it: `/posts/` and then an id.
    if (list[from] === "/") return undefined;
    let end = from;
    while (inside(end)) end++;
    while (list[end - 1] === "/") end--;
    const stretch = list.slice(from, end);
    const slot = stretch.find(isSlot);
    if (slot === undefined || (stretch.length === 1 && !slot.open)) return undefined;
    const samples = slot.samples.map((_, k) => stretch.map((p) => (typeof p === "string" ? p : p.samples[k]!)).join(""));
    return areTokens(samples) && (!letters || samples.every(isWholeBase64)) ? [{ samples, open: false }, end] : undefined;
  };
  let last = 0;
  for (let i = 0; i < list.length; ) {
    // Each stretch is tried from its start only.
    const found = i < last ? undefined : (token(i, true) ?? token(i, false));
    if (found !== undefined) {
      out.push(found[0]);
      i = last = found[1];
      continue;
    }
    if (i >= last) while (last < list.length && (isSlot(list[last]) || /^[+/]$/.test(list[last] as string))) last++;
    out.push(list[i++]!);
  }
  return out;
}

/**
 * A text with its ids and times taken out: what two runs of the original have
 * in common when nothing else changes. `placeOf` gives an id that the run has
 * sent before the name of that place, so that two copies of one thing stay two.
 */
export function maskText(s: string, m: Moment, placeOf: (id: string) => string | undefined = () => undefined): string {
  if (s.length > 2_000) return s;
  const mask = (p: string): string | undefined => {
    const place = placeOf(p);
    if (place !== undefined) return `<${place}>`;
    if (UUID.test(p)) return "<uuid>";
    if (JWT.test(p)) return "<token>";
    if (HEX_SIZES.has(p.length) && HEX.test(p) && /\d/.test(p)) return "<hex>";
    if (isClock(p, m)) return `<${(timeOf(p) ?? epochOf(p, m.at))!.form}>`;
    return p.length >= 16 && /\d/.test(p) && /[A-Za-z]/.test(p) && !/[.\s]/.test(p) ? "<text>" : undefined;
  };
  // `1766800000000-photo.png`: a time, a sign and words.
  return partsOf(s).map((p) => mask(p) ?? p.split(/([-_.])/).map((x) => mask(x) ?? x).join("")).join("");
}

// ---------------------------------------------------------------------------
// The comparison of a text

/** When a request left, and when its answer was there. */
export interface Span {
  at: number;
  end: number;
}

/** The requests of all runs, for the question which of them a time belongs to. */
export interface Timeline {
  /** One span for each request, by the start of the run. */
  runs: ReadonlyMap<number, readonly Span[]>;
  /** Positions of the requests that may have changed something. */
  writes: readonly number[];
}

/** A clock may stand still for one tick of Windows, 16 ms, and two readings in one request lie a moment apart. */
const TICK_MS = 20;

interface Seen {
  port: string;
  samples: readonly string[];
  place: string;
  moments: readonly Moment[];
  portMoment: Moment;
  /** Position of the request; the number of requests stands for the files. */
  step: number;
}

/** Two times of one run, and when the requests left that showed them. */
interface TwoTimes {
  a: number | undefined;
  b: number | undefined;
  left: Moment | undefined;
  after: Moment | undefined;
}
type Whole = { [K in keyof TwoTimes]-?: NonNullable<TwoTimes[K]> };
const isWhole = (r: TwoTimes): r is Whole => r.a !== undefined && r.b !== undefined && r.left !== undefined && r.left.start === r.after?.start;

/** So many of the last writes before a time are looked at as the one that stored it. */
const MOST_WRITES = 40;

/** Values seen so far in one run of the port: which one of the port stands for which one of the original. */
export class Links {
  /** One value of each run of the original -> the value of the port in the same place. */
  private readonly toPort = new Map<string, Seen>();
  /** Ids of the port -> where each one was seen first. */
  private readonly ids = new Map<string, string>();
  /** Times of the port -> where each one was seen first. */
  private readonly times = new Map<string, Seen>();
  /** Every value that the original has sent in any run: only one that no run has sent before is a new one. */
  private readonly sent = new Set<string>();
  /** Ids of all runs -> the request and the place where each one was seen first, and as which. */
  private readonly places = new Map<string, { place: string; n: number }>();
  private count = 0;
  private undo: (() => void)[] = [];
  /** Position of the request that is compared now. */
  step = 0;

  constructor(private readonly timeline: Timeline = { runs: new Map(), writes: [] }) {}

  /** Tells where an id was seen first, the same words for the original and for the port. Ids seen from now on stay unknown to it. */
  known(): (id: string) => string | undefined {
    const now = this.count;
    return (id) => {
      const p = this.places.get(id);
      return p === undefined || p.n >= now ? undefined : p.place;
    };
  }

  /** Remembers an id that never changes, for lists that hold other things in each run. */
  steady(id: string, place: string): void {
    if (!this.places.has(id)) this.remember(this.places, id, { place: `${place} #${this.step}`, n: this.count++ });
  }

  /** A sentence when the port breaks a link of the original; remembers the value otherwise. */
  check(k: Kind, samples: readonly string[], port: string, o: Pick<TextInput, "place" | "moments" | "portMoment" | "naming">): string | undefined {
    if (k.names === undefined && k.clock === undefined) return undefined;
    const key = JSON.stringify(samples);
    const here: Seen = { port, samples, place: o.place, moments: o.moments, portMoment: o.portMoment, step: this.step };
    const known = this.toPort.get(key);
    if (known !== undefined) return known.port === port || (k.clock !== undefined && this.explained(k.clock, known, here)) ? undefined : `the original sends the value of ${known.place} again, the port sends another one`;
    const isNew = !samples.some((s) => this.sent.has(s));
    if (k.clock !== undefined) {
      const before = this.times.get(port);
      const later = (s: string, i: number): boolean => (k.clock!.read(s) ?? 0) > (k.clock!.read(before!.samples[i] ?? "") ?? Infinity);
      if (before !== undefined && isNew && samples.every(later) && !this.explained(k.clock, before, here)) return `the original sends a new time here, the port repeats the one of ${before.place}`;
      if (before === undefined) this.remember(this.times, port, here);
    } else {
      const other = this.ids.get(port);
      if (o.naming && other !== undefined && isNew) return `the original sends a new value here, the port repeats the one of ${other}`;
      if (o.naming && other === undefined) this.remember(this.ids, port, o.place);
      for (const id of [...samples, port]) this.steady(id, o.place);
    }
    this.remember(this.toPort, key, here);
    for (const s of samples.filter((x) => !this.sent.has(x))) {
      this.sent.add(s);
      this.undo.push(() => this.sent.delete(s));
    }
    return undefined;
  }

  private remember<T>(map: Map<string, T>, key: string, value: T): void {
    map.set(key, value);
    this.undo.push(() => map.delete(key));
  }

  /**
   * Whether two times that are equal on one side only may still be right: when
   * in every run, the port's included, one request each may have read the
   * clock for them. Two quick writes get one time in one run and two in
   * another.
   */
  private explained(clock: Clock, from: Seen, to: Seen): boolean {
    const runOf = (first: string, then: string | undefined, left: Moment | undefined, after: Moment | undefined): TwoTimes => ({ a: clock.read(first), b: clock.read(then ?? ""), left, after });
    const runs = [...from.samples.map((s, i) => runOf(s, to.samples[i], from.moments[i], to.moments[i])), runOf(from.port, to.port, from.portMoment, to.portMoment)];
    // A value that is no time, or runs that are not the same ones, tell nothing.
    if (!runs.every(isWhole)) return true;
    const originals = runs.slice(0, -1);
    const port = runs.at(-1)!;
    /** How far the times of a server lie ahead of its clock, if it read `value` during that request. */
    const ahead = (value: number, m: Moment, step: number): readonly [number, number] => {
      const s = this.timeline.runs.get(m.start)?.[step] ?? { at: m.at, end: m.at };
      return [value - s.end - 2, value - s.at + clock.step + TICK_MS];
    };
    const near = (list: readonly number[]): readonly number[] => list.slice(-MOST_WRITES);
    const firsts = [from.step, ...near(this.timeline.writes.filter((w) => w < from.step))];
    const thens = [to.step, ...near(this.timeline.writes.filter((w) => w < to.step))];
    let plain = false;
    // Most times are the clock's own, cut to its step. Some databases round to the nearest second.
    for (const d of clock.step < 1_000 ? [0] : [0, clock.step / 2]) {
      const has = ([low, high]: readonly [number, number]): boolean => d >= low && d < high;
      const a = (step: number) => (r: Whole): boolean => has(ahead(r.a, r.left, step));
      const b = (step: number) => (r: Whole): boolean => has(ahead(r.b, r.after, step));
      const pairs = firsts.filter((x) => originals.every(a(x))).flatMap((x) => [x, ...thens.filter((y) => y > x)].filter((y) => originals.every(b(y))).map((y) => [x, y] as const));
      if (pairs.some(([x, y]) => a(x)(port) && b(y)(port))) return true;
      plain ||= pairs.length > 0;
    }
    if (plain) return false;
    // Any other distance from the clock, such as an end in one hour, only has to be the same in all runs.
    return firsts.some((x) => [x, ...thens.filter((y) => y > x)].some((y) => {
      const bounds = runs.flatMap((r) => [ahead(r.a, r.left, x), ahead(r.b, r.after, y)]);
      return Math.max(...bounds.map(([low]) => low)) < Math.min(...bounds.map(([, high]) => high));
    }));
  }

  /** Runs an attempt; what it remembered is forgotten again when it fails. */
  attempt(works: () => boolean): boolean {
    const before = this.undo;
    this.undo = [];
    const ok = works();
    if (!ok) this.undo.reverse().forEach((f) => f());
    this.undo = ok ? before.concat(this.undo) : before;
    return ok;
  }
}

export interface TextResult {
  /** Kinds of the changing parts, for the summary. */
  changing: string[];
  /** Why the port's text does not fit; "" when it is simply another text. */
  mismatch?: string;
}

export interface TextInput {
  /** The text in each run of the original. */
  samples: readonly string[];
  moments: readonly Moment[];
  port: string;
  portMoment: Moment;
  links: Links;
  /** Where the text stands, for messages about repeated values: "/id of create". */
  place: string;
  /** The text is the id of something: two things never share one. */
  naming?: boolean;
}

/** Compares one text without looking at its lines. */
export function compareText(o: TextInput): TextResult {
  const [first] = o.samples as [string];
  const steady = o.samples.every((s) => s === first);
  if (steady && first === o.port) return { changing: [] };
  const runs = o.samples.map(partsOf);
  let list: Piece[];
  if (steady) {
    // Two runs in the same second show the same clock, and tokens with it.
    const clock = runs[0]!.map((p) => JWT.test(p) || o.moments.every((m) => isClock(p, m)));
    if (!clock.includes(true)) return { changing: [], mismatch: "" };
    list = runs[0]!.map((p, i) => (clock[i] ? { samples: o.samples.map(() => p), open: false } : p));
  } else {
    list = joinTokens(pieces(runs, ""));
    // Nothing but signs and spaces in common: the text as a whole changes.
    if (list.length > 1 && !list.some((p) => typeof p === "string" && isWord(p))) return wholeText(o);
  }
  const kinds = list.map((p) => (typeof p === "string" || p.open ? undefined : kindOf(p.samples, o)));
  const changing = [...new Set([...kinds.flatMap((k) => (k === undefined ? [] : [k.words])), ...(list.some((p) => typeof p !== "string" && p.open) ? ["text of changing length"] : [])])];
  const mismatch = fitPieces(list, kinds, partsOf(o.port), o);
  return { changing, ...(mismatch === undefined ? {} : { mismatch }) };
}

/** Text of which no word stays, such as a random name or a sentence of random words. */
function wholeText(o: TextInput): TextResult {
  const words = `changing text of ${range(o.samples)} characters`;
  return { changing: [words], ...(o.port === "" && o.samples.every((s) => s !== "") ? { mismatch: "the original always sends some text here" } : {}) };
}

/** Why the parts of the port do not fit the pieces; undefined when they do. */
function fitPieces(list: readonly Piece[], kinds: readonly (Kind | undefined)[], port: readonly string[], o: TextInput): string | undefined {
  const isOpen = (i: number): boolean => typeof list[i] === "object" && (list[i] as Slot).open;
  /** Whether piece `i` may begin at part `at`. */
  const begins = (i: number, at: number): boolean => (i === list.length ? at === port.length : typeof list[i] === "string" ? port[at] === list[i] : isOpen(i) || at < port.length);
  /** Fits the pieces from `i` to the next open one: the part after them, or a reason. */
  const run = (i: number, at: number, found: [Kind, readonly string[], string][]): number | string => {
    for (; i < list.length && !isOpen(i); i++) {
      const p = list[i]!;
      if (typeof p === "string") {
        if (port[at++] !== p) return "";
        continue;
      }
      // One part as a rule; a token with signs in it is several.
      let text = "";
      let why: string | undefined = at < port.length ? undefined : "";
      let n = 0;
      while (at + n < port.length && n < 64) {
        text += port[at + n++]!;
        if (!begins(i + 1, at + n)) continue;
        const wrong = kinds[i]!.wrong(text, o.portMoment);
        if (wrong === undefined) {
          why = undefined;
          found.push([kinds[i]!, p.samples, text]);
          break;
        }
        why ??= wrong;
      }
      if (why !== undefined || !begins(i + 1, at + n)) return why ?? "";
      at += n;
    }
    return i === list.length && at !== port.length ? "" : at;
  };
  const found: [Kind, readonly string[], string][] = [];
  let i = 0;
  let at = 0;
  while (i < list.length) {
    let end = isOpen(i) ? i + 1 : i;
    if (end > i) {
      // Any number of parts, up to the first place where the next pieces fit.
      let from = at + ((list[i] as Slot).samples.every((s) => s !== "") ? 1 : 0);
      let next: number | string = "";
      for (; from <= port.length; from++) {
        const here: [Kind, readonly string[], string][] = [];
        if (!begins(end, from) || typeof (next = run(end, from, here)) !== "number") continue;
        found.push(...here);
        break;
      }
      if (typeof next !== "number") return "";
      at = next;
    } else {
      const next = run(i, at, found);
      if (typeof next === "string") return next;
      at = next;
    }
    while (end < list.length && !isOpen(end)) end++;
    i = end;
  }
  for (const [k, samples, text] of found) {
    const broken = o.links.check(k, samples, text, o);
    if (broken !== undefined) return broken;
  }
  return undefined;
}

/** The items of a list in the order of another one of the same length: each where its key stands there, and the others in the places that are left. */
export function aligned<T>(list: readonly T[], keys: readonly string[], order: readonly string[]): T[] {
  const at = new Map<string, number[]>();
  for (const [i, k] of keys.entries()) at.set(k, [...(at.get(k) ?? []), i]);
  const found = order.map((k) => at.get(k)?.shift());
  const used = new Set(found);
  const left = keys.flatMap((_, i) => (used.has(i) ? [] : [i]));
  return found.map((i) => list[i ?? left.shift()!]!);
}
export const sameRow = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
export const sameBag = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && sameRow([...a].sort(), [...b].sort());
/** One in so many checks may call an open order a difference by chance. */
const CHANCE = 1_000_000;
const asksForOrders = (orders: number): number => Math.max(1, Math.ceil(Math.log(CHANCE) / Math.log(orders)) - 1);
/** For a choice of two things, the one that takes the most runs. */
export const MOST_ASKS = asksForOrders(2);
/**
 * How often the original is asked again when only the order of two lists
 * differs. An open order, such as that of a hash map or of random ids, comes
 * out the same by chance: one of two items in half of all runs, one of four
 * in one of 24. Stretches that are mixed within themselves count each.
 */
export function asksFor(a: readonly string[], b: readonly string[]): number {
  const at = new Map<string, number[]>();
  for (const [i, x] of a.entries()) at.set(x, at.get(x) ?? []).get(x)!.push(i);
  let orders = 1;
  let from = 0;
  let top = 0;
  for (const [i, x] of b.entries()) {
    top = Math.max(top, at.get(x)?.shift() ?? i);
    if (top > i) continue;
    for (let n = 2; n <= i + 1 - from && orders < CHANCE; n++) orders *= n;
    from = i + 1;
  }
  return asksForOrders(Math.max(2, orders));
}

export interface LineResult extends TextResult {
  /** Line of the first difference, from 1, with both texts; an absent line is undefined. */
  line?: number;
  original?: string;
  portLine?: string;
  /** Only the order differs: how often the original is asked again before that stands. */
  asks?: number;
}

/** Compares a text line by line, so that a difference in a page names its line. */
export function compareLines(o: TextInput): LineResult {
  const [first] = o.samples as [string];
  if (first === o.port && o.samples.every((s) => s === first)) return { changing: [] };
  const split = (s: string): string[] => s.split("\n");
  const placeOf = o.links.known();
  const masked = (lines: readonly string[], m: Moment): string[] => lines.map((l) => maskText(l, m, placeOf));
  const runs = o.samples.map(split);
  const port = split(o.port);
  const masks = runs.map((r, i) => masked(r, o.moments[i]!));
  const [theirs, own] = [masks[0]!, masked(port, o.portMoment)];
  if (masks.some((m) => !sameRow(m, theirs)) && masks.every((m) => sameBag(m, theirs))) return mixedLines(o, runs, masks, port, own);
  if (runs[0]!.length > 1 && !sameRow(own, theirs) && sameBag(own, theirs)) return { changing: [], mismatch: `the same ${port.length - (port.at(-1) === "" ? 1 : 0)} lines in another order`, asks: asksFor(theirs, own), ...firstLine(runs[0]!, port, theirs, own) };
  const list = pieces(runs, "\n");
  if (list.some((p) => typeof p !== "string" && p.open)) {
    const r = compareText(o);
    return r.mismatch === undefined ? r : { ...r, ...firstLine(runs[0]!, port, theirs, own) };
  }
  const changing = new Set<string>();
  const at = (i: number): LineResult => {
    const p = list[i];
    const original = typeof p === "object" ? p.samples[0] : p;
    return { changing: [...changing], mismatch: "", line: i + 1, ...(original === undefined ? {} : { original }), ...(port[i] === undefined ? {} : { portLine: port[i] }) };
  };
  for (let i = 0; i < Math.max(list.length, port.length); i++) {
    const p = list[i];
    const line = port[i];
    if (p === line) continue;
    if (p === undefined || line === undefined) return at(i);
    const r = compareText({ ...o, samples: typeof p === "string" ? o.samples.map(() => p) : p.samples, port: line });
    r.changing.forEach((c) => changing.add(c));
    if (r.mismatch !== undefined) return { ...at(i), mismatch: r.mismatch };
  }
  return { changing: [...changing] };
}

/** Lines that come out of a hash map: the original itself sends them in another order each time. */
function mixedLines(o: TextInput, runs: readonly string[][], masks: readonly string[][], port: readonly string[], own: readonly string[]): LineResult {
  const changing = ["the order of the lines"];
  /** The first line that the other side has less often. */
  const alone = (a: readonly string[], b: readonly string[]): number => {
    const left = [...b];
    return a.findIndex((x) => {
      const at = left.indexOf(x);
      if (at !== -1) left.splice(at, 1);
      return at === -1;
    });
  };
  const [lost, more] = [alone(masks[0]!, own), alone(own, masks[0]!)];
  if (lost !== -1 || more !== -1) return { changing, mismatch: "", line: (lost === -1 ? more : lost) + 1, ...(lost === -1 ? {} : { original: runs[0]![lost]! }), ...(more === -1 ? {} : { portLine: port[more]! }) };
  const ordered = runs.map((r, i) => aligned(r, masks[i]!, masks[0]!));
  for (const [i, line] of aligned(port, own, masks[0]!).entries()) {
    const samples = ordered.map((r) => r[i]!);
    const r = compareText({ ...o, samples, port: line });
    changing.push(...r.changing.filter((c) => !changing.includes(c)));
    if (r.mismatch !== undefined) return { changing, mismatch: r.mismatch, line: i + 1, original: samples[0]!, portLine: line };
  }
  return { changing };
}

/** The first line whose words differ; one where only an id or a time does comes second. */
function firstLine(a: readonly string[], b: readonly string[], maskA: readonly string[], maskB: readonly string[]): Pick<LineResult, "line" | "original" | "portLine"> {
  const n = Math.max(a.length, b.length);
  const differs = (x: readonly string[], y: readonly string[]): number => Array.from({ length: n }, (_, i) => i).findIndex((i) => x[i] !== y[i]);
  const i = Math.max(0, differs(maskA, maskB) === -1 ? differs(a, b) : differs(maskA, maskB));
  return { line: i + 1, ...(a[i] === undefined ? {} : { original: a[i] }), ...(b[i] === undefined ? {} : { portLine: b[i] }) };
}
