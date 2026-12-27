// What a client can see of an answer, compared: status, headers, cookies and
// body. The original's answers come from two or more runs; the port gives one.
//
// Nothing is dropped in silence. A place whose value changes between the runs
// of the original is compared by kind and listed, and a place that cannot be
// compared at all is listed as such.

import { isUtf8 } from "node:buffer";
import { STATUS_CODES } from "node:http";
import { withoutTraces } from "../app/traces.js";
import { type Kind, Links, type Moment, MOST_ASKS, aligned, asksFor, compareLines, compareText, endOf, isClock, maskText, numberKind, sameBag, sameRow } from "./changing.js";
import type { Answer } from "./client.js";
import type { HttpIgnore, HttpRequest } from "./config.js";
import { type Json, JsonError, JsonNumber, JsonObject, jsonText, jsonType, parseJson, pathMatches, pathStep, sameJson, sameNumber } from "./json.js";

export interface Difference {
  /** "status", "header location", "cookie sid", "body", "answer" or "file data/posts.json". */
  part: string;
  /** Where in it: a JSON path, "line 4" or "byte 120"; "" for the whole. */
  place: string;
  original: string;
  port: string;
  /** What is wrong, when the two values do not say it. */
  why?: string;
  /** Differences of one cause have the same text here. */
  cause: string;
  /** How often the original is asked again before this stands, when once is not enough: an open order comes out the same by chance. */
  asks?: number;
}

/** A place where only the kind of the value is compared. */
export interface Changing {
  part: string;
  place: string;
  kind: string;
  /** Both values, when the original sent the same one in every run: REWA saw another one of the port and does not count it. */
  seen?: { original: string; port: string };
}

export interface Result {
  differences: Difference[];
  changing: Changing[];
  /** Parts that were not compared, with the reason. */
  notCompared: string[];
}

export const MISSING = "(missing)";
/** What is said of a place that holds a trace: the trace is left out on both sides. */
export const TRACE = "a stack trace of the original";
const LANGUAGE = "a message of the original's own language";
const EMPTY = "(empty)";
/** Differences of one answer beyond this number say nothing new. */
const MOST = 50;
/** Longest value kept for a report. */
const SHOWN = 2_000;

/** Two texts cut to `max` characters each, so that their first difference stays in view. */
export function nearTexts(a: string, b: string, max: number): [string, string] {
  if (a.length <= max && b.length <= max) return [a, b];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  const from = same < max - 40 ? 0 : Math.max(0, same - 40);
  // Half of a surrogate pair at an edge would print as a broken sign.
  const part = (s: string): string => s.slice(from, from + max).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");
  return [a, b].map((s) => `${from === 0 ? "" : "..."}${part(s)}${s.length > from + max ? "..." : ""}`) as [string, string];
}

/** One value in one run of the original. */
export interface Sample {
  v: Json;
  m: Moment;
}

export interface Frame {
  portMoment: Moment;
  links: Links;
  /** Name of the request, or of the run for files. */
  name: string;
  ignore: HttpIgnore;
}

/** Collects what one comparison finds. */
export class Comparison implements Result {
  readonly differences: Difference[] = [];
  readonly changing: Changing[] = [];
  readonly notCompared: string[] = [];
  /** The answer reports an error. */
  error = false;
  /** A list in it holds other items in each run. */
  open = false;
  /** Values that change follow from such a list, so none of them has to come back. */
  loose = false;

  constructor(readonly o: Frame, public part = "body") {}

  /** `at`: the place whose fault it is, when that is not `place` itself. */
  differ(place: string, original: string, port: string, more: { why?: string; cause?: string; asks?: number; at?: string } = {}): void {
    const { why, cause = "value", asks, at = place } = more;
    // One key has one cause wherever it stands, but each error text is a line of code of its own.
    const where = at.replace(/^(?:\/.*)?\/(?=[^/]*$)/, "").replace(/^\d+$/, "*");
    const own = this.error && cause === "value" ? ` ${original.slice(0, 80)}` : "";
    const [theirs, ours] = nearTexts(original, port, SHOWN);
    this.differences.push({ part: this.part, place, original: theirs, port: ours, ...(why ? { why } : {}), ...(asks === undefined ? {} : { asks }), cause: `${this.part} ${where} ${cause}${own}` });
  }

  changes(place: string, kind: string): void {
    this.changing.push({ part: this.part, place, kind });
  }

  /** A value of the port that is another one and does not count. `steady`: the original sent the same one each time, so both are shown. */
  sees(place: string, kind: string, steady: boolean, original: string, port: string): void {
    if (!steady) this.changes(place, kind);
    else if (original !== port) {
      const [theirs, ours] = nearTexts(original, port, SHOWN);
      this.changing.push({ part: this.part, place, kind, seen: { original: theirs, port: ours } });
    }
  }

  /** What values that come back are held to. */
  get links(): Links {
    return this.loose ? new Links() : this.o.links;
  }

  get full(): boolean {
    return this.differences.length >= MOST;
  }

  /** Keeps what `f` finds, unless it finds a difference that `other` explains better. */
  attempt(f: (c: Comparison) => void, other: (c: Comparison) => boolean): boolean {
    const c = Object.assign(new Comparison(this.o, this.part), { error: this.error, loose: this.loose });
    const kept = this.o.links.attempt(() => (f(c), c.differences.length === 0 || !other(c)));
    if (kept) this.take(c);
    this.open ||= kept && c.open;
    return kept;
  }

  take(r: Result): void {
    this.differences.push(...r.differences);
    this.changing.push(...r.changing);
    this.notCompared.push(...r.notCompared);
  }
}

// ---------------------------------------------------------------------------
// JSON

/** Keys whose values name one thing. */
const NAMES = /^(?:_?(?:id|uuid|guid|key|slug)|.*(?:_id|Id|ID|_uuid|Uuid|UUID))$/;

/** Texts of a JSON reader or a language runtime. Another language words them in its own way, and no client reads them. */
const ENGINE = new RegExp(
  [
    // JavaScript, Python, Go, then Rust, Java and PHP reading JSON.
    "(?:in|after) JSON at position \\d+|is not valid JSON|Unexpected end of JSON input",
    ": line \\d+ column \\d+ \\(char \\d+\\)",
    "invalid character .{1,12} (?:looking for|after|in |at )|unexpected end of JSON input|json: cannot unmarshal|^unexpected EOF$",
    "at line \\d+ column \\d+|Unexpected character \\(|Unrecognized token .* was expecting|Unexpected end-of-input|^Syntax error$",
    // Errors that the language itself raises.
    "Cannot (?:read|set) propert(?:y|ies) |^\\S+ is not (?:a function|defined|iterable)|Cannot destructure property",
    "object has no attribute|object is not (?:subscriptable|callable|iterable)|unsupported operand type|missing \\d+ required positional|NoneType",
    "invalid memory address|nil pointer dereference|^(?:runtime error: |list |string |tuple )?index out of range|NullPointerException|ClassCastException",
  ].join("|"),
);
const STACK = /\bat (?:[^()\n]{1,120} \()?(?:node:|file:|[A-Za-z]:[\\/]|[\\/])[^\s()]*:\d+:\d+|Traceback \(most recent call last\)|\bFile "[^"]+", line \d+|\bgoroutine \d+ \[running\]|\bat [\w$.<>]+\([\w$]+\.(?:java|kt|scala):\d+\)|\bat .{1,200} in .{1,200}\.cs:line \d+/;

/** Error pages that a web framework writes when the program has no answer of its own. */
const FRAMEWORK_PAGE = new RegExp(
  [
    "<title>Error</title>\\s*</head>\\s*<body>\\s*<pre>", // Express
    "<title>[45]\\d\\d [\\w' -]+</title>\\s*<h1>[\\w' -]+</h1>", // Flask
    "<h1>(?:Not Found|Bad Request \\(400\\)|Server Error \\(500\\)|403 Forbidden)</h1>", // Django and Sinatra
    "<title>(?:Page not found at |HTTP Status [45]\\d\\d|The page you were looking for doesn't exist|We're sorry, but something went wrong|Whitelabel Error Page|[45]\\d\\d Not Found)",
    "^(?:[45]\\d\\d page not found|[45]\\d\\d (?:Not Found|Method Not Allowed|Bad Request|Internal Server Error)|Not Found|Method Not Allowed|Bad Request|Internal Server Error)\\s*$", // Go, Koa, Hono and others
  ].join("|"),
);

/** Whether a library wrote this error and not the program: one of its pages, or no words at all. */
export const isLibraryError = (a: Answer): boolean => a.status >= 400 && (a.body.length === 0 || FRAMEWORK_PAGE.test(bodyText(a) ?? ""));

/** What an error page says, without its title, its tags and the trace behind the first line. */
const pageText = (a: Answer): string => seen(oneSpelling((bodyText(a) ?? "").replace(/<head>.*?<\/head>|<title>.*?<\/title>/gs, " ").split(/<br>|\n\s+at /)[0]!).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());

/** An answer that sends the client on, with no text or with the few words that every framework writes in its own way. */
function isRedirect(a: Answer): boolean {
  if (a.status < 300 || a.status > 399 || header(a, "location") === undefined || "json" in readBody(a)) return false;
  const text = bodyText(a);
  return text !== undefined && (text.trim() === "" || (text.length < 2_000 && /redirect|<a href=|\b(?:moved permanently|found|see other)\b/i.test(text)));
}

const SPECIAL: Record<string, string> = { "39": "&#39;", "34": "&quot;", "38": "&amp;", "60": "&lt;", "62": "&gt;" };
const NAMED: Record<string, string> = { apos: "&#39;", quot: "&quot;", amp: "&amp;", lt: "&lt;", gt: "&gt;" };

/** A script or a style of an HTML page: its tag, and the text in it. A browser reads that text as it is. */
const AS_IT_IS = /(<(script|style)\b[^>]*>)(.*?)(?=<\/\2\b|$)/gis;

/** `oneSpelling` for a page of HTML, where a script and a style keep each sign. */
function onePage(page: string): string {
  let out = "";
  let end = 0;
  for (const m of page.matchAll(AS_IT_IS)) {
    out += oneSpelling(page.slice(end, m.index) + m[1]!) + m[3]!;
    end = m.index + m[0].length;
  }
  return out + oneSpelling(page.slice(end));
}

/**
 * One spelling for the signs of a page: `&#039;`, `&#39;` and `&apos;` are one
 * to a browser. An unescaped sign stays another text, since that is how a page
 * gets broken into.
 */
export const oneSpelling = (page: string): string =>
  page.replace(/&(?:#0*(\d{2,7})|#x0*([0-9a-f]{2,6})|(apos|quot|amp|lt|gt));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? all;
    const code = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
    return SPECIAL[code] ?? (code >= 32 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : all);
  });

const item = (v: Json): string => {
  const t = jsonText(v, false);
  return t.length > 160 ? `${t.slice(0, 160)}...` : t;
};
const items = (n: number, word = "item"): string => `${n} ${word}${n === 1 ? "" : "s"}`;
const ignored = (path: string, c: Comparison): boolean => c.o.ignore.json.some((p) => pathMatches(path, p));
const article = (t: string): string => (t === "null" ? t : t === "object" ? `an ${t}` : `a ${t}`);

/** Compares one JSON value of the port with the values of all runs of the original. */
export function compareJson(samples: readonly Sample[], port: Json, path: string, c: Comparison): void {
  if (c.full || ignored(path, c)) return;
  const first = samples[0]!.v;
  const types = [...new Set(samples.map((s) => jsonType(s.v)))];
  const type = jsonType(port);
  if (types.length > 1) {
    c.changes(path, `sometimes ${types.map(article).join(", sometimes ")}`);
    if (!types.includes(type)) c.differ(path, jsonText(first, false), jsonText(port, false), { why: `the original sends ${types.map(article).join(" or ")} here`, cause: `type ${type}` });
    return;
  }
  if (types[0] !== type) {
    c.differ(path, jsonText(first, false), jsonText(port, false), { why: `the port sends ${article(type)}, the original ${article(types[0]!)}`, cause: `type ${types[0]} ${type}` });
    return;
  }
  if (typeof first === "string") jsonString(samples, port as string, path, c);
  else if (first instanceof JsonNumber) jsonNumber(samples, port as JsonNumber, path, c);
  else if (typeof first === "boolean") {
    if (samples.some((s) => s.v !== first)) c.changes(path, "true or false");
    else if (first !== port) c.differ(path, String(first), String(port));
  } else if (Array.isArray(first)) jsonList(samples, port as Json[], path, c);
  else if (first !== null) jsonObject(samples, port as JsonObject, path, c);
}

/** `createdAt`, `created_at` and `CreatedAt` are one name in three languages. */
const plainKey = (k: string): string => k.toLowerCase().replace(/[-_]/g, "");
const lastKey = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

function jsonString(samples: readonly Sample[], port: string, path: string, c: Comparison): void {
  const texts = samples.map((s) => s.v as string);
  const first = texts[0]!;
  const place = `${path || "the text"} of ${c.o.name}`;
  const naming = NAMES.test(lastKey(path));
  if (first === port && texts.every((t) => t === first)) {
    if (naming) c.o.links.steady(first, place);
    return;
  }
  const own = STACK.test(first) || withoutTraces(first) !== first ? TRACE : ENGINE.test(first) ? LANGUAGE : undefined;
  if (own !== undefined && port !== "") {
    c.sees(path, own, own === LANGUAGE && texts.every((t) => t === first), first, port);
    return;
  }
  const r = compareText({ samples: texts, moments: samples.map((s) => s.m), port, portMoment: c.o.portMoment, links: c.links, place, naming });
  for (const k of r.changing) c.changes(path, k);
  if (r.mismatch !== undefined) c.differ(path, JSON.stringify(first), JSON.stringify(port), { why: r.mismatch });
}

function jsonNumber(samples: readonly Sample[], port: JsonNumber, path: string, c: Comparison): void {
  const tokens = samples.map((s) => (s.v as JsonNumber).token);
  const first = tokens[0]!;
  const steady = tokens.every((t) => sameNumber(first, t));
  const place = `${path || "the number"} of ${c.o.name}`;
  const naming = NAMES.test(lastKey(path));
  if (steady && sameNumber(first, port.token)) {
    if (naming) c.o.links.steady(first, place);
    return;
  }
  if (steady && !samples.every((s) => isClock(first, s.m))) {
    const whole = !/[.eE]/.test(first) && /[.eE]/.test(port.token);
    c.differ(path, first, port.token, whole && Number(first) === Number(port.token) ? { why: "a client with whole numbers refuses this form", cause: "form" } : {});
    return;
  }
  const kind = numberKind(tokens, samples.map((s) => s.m));
  c.changes(path, kind.words);
  const why = kind.wrong(port.token, c.o.portMoment) ?? c.links.check(kind, tokens, port.token, { place, moments: samples.map((s) => s.m), portMoment: c.o.portMoment, naming });
  if (why !== undefined) c.differ(path, first, port.token, { why });
}

function jsonObject(samples: readonly Sample[], port: JsonObject, path: string, c: Comparison): void {
  const things = samples.map((s) => thingOf(s.v, c.o.links.known()));
  if (things.every((t) => t !== undefined)) {
    // `GET /posts/random`: the original itself sends another one each time.
    if (things.some((t) => t !== things[0])) {
      c.open = true;
      return c.changes(path, "another item in each run");
    }
    if (otherItem(samples, port, c.o.links.known()) > 0) return c.differ(path, item(samples[0]!.v), item(port), { why: "another item stands here", cause: "items", asks: MOST_ASKS });
  }
  const maps = samples.map((s) => (s.v as JsonObject).map);
  const at = (k: string): Sample[] => samples.flatMap((s, i) => (maps[i]!.has(k) ? [{ v: maps[i]!.get(k)!, m: s.m }] : []));
  const repeated = (samples[0]!.v as JsonObject).repeated;
  for (const k of port.repeated) if (!repeated.includes(k)) c.differ(path + pathStep(k), "once", "twice", { why: "the port sends this key twice in one object", cause: "repeated key" });
  for (const k of repeated) if (!port.repeated.includes(k)) c.differ(path + pathStep(k), "twice", "once", { why: "the original sends this key twice in one object", cause: "repeated key" });

  const always = [...maps[0]!.keys()].filter((k) => maps.every((m) => m.has(k)));
  const others = maps.map((m) => [...m.keys()].filter((k) => !always.includes(k)));
  let rest = [...port.map.keys()].filter((k) => !always.includes(k));
  for (const k of always) {
    const v = port.map.get(k);
    const theirs = maps[0]!.get(k)!;
    if (v !== undefined) compareJson(at(k), v, path + pathStep(k), c);
    else if (typeof theirs === "string" && (STACK.test(theirs) || withoutTraces(theirs) !== theirs)) c.changes(path + pathStep(k), TRACE);
    else if (!ignored(path + pathStep(k), c)) {
      const other = rest.find((r) => !others.some((o) => o.includes(r)) && (plainKey(r) === plainKey(k) || (jsonType(theirs) === "text" && sameJson(theirs, port.map.get(r)!))));
      if (other === undefined) c.differ(path + pathStep(k), jsonText(theirs, false), MISSING, { cause: "missing" });
      else c.differ(path + pathStep(k), JSON.stringify(k), JSON.stringify(other), { why: "the key has another name", cause: "name" });
      rest = rest.filter((r) => r !== other);
    }
  }
  const n = others[0]!.length;
  if (n > 0 && others.every((o) => o.length === n && !o.some((k) => others.some((p) => p !== o && p.includes(k))))) {
    // An object whose keys are ids. Go and others write the keys in order, so its entries come in another one each time.
    c.changes(path, "changing keys");
    if (rest.length !== n) {
      c.differ(path, items(always.length + n, "key"), items(port.map.size, "key"), { cause: "keys" });
      return;
    }
    const placeOf = c.o.links.known();
    const masks = (keys: readonly string[], map: ReadonlyMap<string, Json>, m: Moment): string[] => keys.map((k) => `${maskText(k, m, placeOf)} ${maskOf(map.get(k)!, m, placeOf)}`);
    const theirs = others.map((o, j) => masks(o, maps[j]!, samples[j]!.m));
    const own = masks(rest, port.map, c.o.portMoment);
    const mixed = theirs.every((m) => sameBag(m, theirs[0]!));
    const keys = mixed ? others.map((o, j) => aligned(o, theirs[j]!, theirs[0]!)) : others;
    for (const [i, k] of (mixed ? aligned(rest, own, theirs[0]!) : rest).entries()) {
      jsonString(samples.map((s, j) => ({ v: keys[j]![i]!, m: s.m })), k, `${path}/*`, c);
      compareJson(samples.map((s, j) => ({ v: maps[j]!.get(keys[j]![i]!)!, m: s.m })), port.map.get(k)!, `${path}/*`, c);
    }
    return;
  }
  const sometimes = new Set(others.flat());
  for (const k of sometimes) {
    c.changes(path + pathStep(k), "sometimes missing");
    const v = port.map.get(k);
    if (v !== undefined) compareJson(at(k), v, path + pathStep(k), c);
  }
  for (const k of rest) if (!sometimes.has(k) && !ignored(path + pathStep(k), c)) c.differ(path + pathStep(k), MISSING, jsonText(port.map.get(k)!, false), { cause: "extra" });
}

/** Tells where an id was seen first; undefined for a new one and for every other text. */
type PlaceOf = ReturnType<Links["known"]>;

/** A value with its ids and times taken out, so that one item is found again in another run. */
function maskOf(v: Json, m: Moment, placeOf: PlaceOf): string {
  const mask = (x: Json): string => maskOf(x, m, placeOf);
  if (typeof v === "string") return JSON.stringify(maskText(v, m, placeOf));
  if (v instanceof JsonNumber) return isClock(v.token, m) ? "<time>" : placeOf(v.token) === undefined ? v.token : `<${placeOf(v.token)}>`;
  if (Array.isArray(v)) return `[${v.map(mask).join(",")}]`;
  if (v instanceof JsonObject) return `{${[...v.map.keys()].sort().map((k) => `${JSON.stringify(k)}:${mask(v.map.get(k)!)}`).join(",")}}`;
  return String(v);
}

function jsonList(samples: readonly Sample[], port: Json[], path: string, c: Comparison): void {
  const placeOf = c.o.links.known();
  const mask = (v: Json, m: Moment): string => maskOf(v, m, placeOf);
  let lists = samples.map((s) => s.v as Json[]);
  const n = lists[0]!.length;
  if (lists.some((l) => l.length !== n)) {
    c.changes(path, `a list of ${Math.min(...lists.map((l) => l.length))} to ${Math.max(...lists.map((l) => l.length))} items`);
    // Every item of the port has to look like the items of the original.
    const all = samples.flatMap((s, i) => lists[i]!.map((v) => ({ v, m: s.m })));
    for (const x of port) compareJson(all, x, `${path}/*`, c);
    return;
  }
  const masks = samples.map((s, i) => (lists[i]!.every((x, k) => x === lists[0]![k] || sameJson(x, lists[0]![k]!)) ? undefined : lists[i]!.map((x) => mask(x, s.m))));
  let own = port;
  if (masks.some((m) => m !== undefined)) {
    const all = masks.map((m, i) => m ?? lists[i]!.map((x) => mask(x, samples[i]!.m)));
    // The first page of an open order: which things it holds is chance too.
    const things = lists.map((l) => l.map((x) => thingOf(x, placeOf) ?? ""));
    if (things.some((t) => !sameBag(t, things[0]!))) {
      c.changes(path, "other items in each run");
      c.open = true;
      if (own.length !== n) c.differ(path, items(n), items(own.length), { cause: "items" });
      return;
    }
    if (all.some((m) => !sameRow(m, all[0]!)) && all.every((m) => sameBag(m, all[0]!))) {
      c.changes(path, "the order of the items");
      lists = lists.map((l, i) => aligned(l, all[i]!, all[0]!));
      if (port.length === n) own = aligned(port, port.map((x) => mask(x, c.o.portMoment)), all[0]!);
    }
  }
  if (own.length !== n) {
    const [theirs, ours] = [lists[0]!.map((x) => mask(x, samples[0]!.m)), own.map((x) => mask(x, c.o.portMoment))];
    const [n1, n2] = [tally(theirs), tally(ours)];
    const lost = lists[0]!.find((_, i) => n1.get(theirs[i]!)! > (n2.get(theirs[i]!) ?? 0));
    const more = own.find((_, i) => n2.get(ours[i]!)! > (n1.get(ours[i]!) ?? 0));
    const why = lost !== undefined && more === undefined ? `this item is missing: ${item(lost)}` : more !== undefined && lost === undefined ? `this item is new: ${item(more)}` : undefined;
    c.differ(path, items(n), items(own.length), { ...(why === undefined ? {} : { why }), cause: "items" });
    return;
  }
  const each = (to: Comparison): void =>
    own.forEach((x, i) => {
      const theirs = samples.map((s, k) => ({ v: lists[k]![i]!, m: s.m }));
      const asks = otherItem(theirs, x, placeOf);
      // Another id is another item: its other values are no differences of their own.
      if (asks > 0) to.differ(path + pathStep(i), item(theirs[0]!.v), item(x), { why: "another item stands here", cause: "items", at: path, asks });
      else compareJson(theirs, x, path + pathStep(i), to);
    });
  if (n < 2) return each(c);
  let asks = 0;
  const reordered = (): boolean => {
    const [theirs, ours] = [lists[0]!.map((x) => mask(x, samples[0]!.m)), own.map((x) => mask(x, c.o.portMoment))];
    asks = asksFor(theirs, ours);
    return !sameRow(theirs, ours) && sameBag(theirs, ours);
  };
  if (!c.attempt(each, reordered)) c.differ(path, jsonText(lists[0]!, false), jsonText(own, false), { why: `the same ${items(n)} in another order`, cause: "order", asks });
}

const ID_KEYS = ["id", "_id", "uuid", "key", "slug", "name"];

const idOf = (v: Json): Json | undefined => (v instanceof JsonObject ? v.map.get(ID_KEYS.find((k) => v.map.has(k)) ?? "") : v);

/** Which thing an object or an id stands for: the place where the id was seen first. */
function thingOf(v: Json, placeOf: PlaceOf): string | undefined {
  const id = idOf(v);
  return typeof id === "string" ? placeOf(id) : id instanceof JsonNumber ? placeOf(id.token) : undefined;
}

/** Above 0 when the id says that two objects are not the same thing: how often to ask the original before that stands. */
function otherItem(samples: readonly Sample[], port: Json, placeOf: PlaceOf): number {
  const first = samples[0]!.v;
  if (!(first instanceof JsonObject) || !(port instanceof JsonObject)) return 0;
  const [thing, ours] = [thingOf(first, placeOf), thingOf(port, placeOf)];
  const changes = !samples.every((s) => sameJson(idOf(s.v) ?? null, idOf(first) ?? null));
  if (changes && thing !== undefined && ours !== undefined && samples.every((s) => thingOf(s.v, placeOf) === thing)) return thing === ours ? 0 : MOST_ASKS;
  const key = ID_KEYS.find((k) => first.map.has(k));
  if (key === undefined || first.map.size < 3) return 0;
  const [theirs, own] = [first.map.get(key)!, port.map.get(key)];
  return own !== undefined && jsonType(theirs) === jsonType(own) && !sameJson(theirs, own) && samples.every((s) => s.v instanceof JsonObject && s.v.map.has(key) && sameJson(s.v.map.get(key)!, theirs)) ? 1 : 0;
}

/** How often each text stands in a list. */
export function tally(list: readonly string[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const x of list) out.set(x, (out.get(x) ?? 0) + 1);
  return out;
}

// ---------------------------------------------------------------------------
// Bodies

type Body = { json: Json } | { text: string } | { bytes: Buffer };

const typeOf = (a: Answer): string => (header(a, "content-type") ?? "").split(";")[0]!.trim().toLowerCase();
export const header = (a: Answer, name: string): string | undefined => a.headers.find(([n]) => n === name)?.[1];

function bodyText(a: Answer): string | undefined {
  return isUtf8(a.body) && !a.body.includes(0) ? a.body.toString("utf8") : undefined;
}

/** A body as a client reads it: JSON when it says so or looks like it, then text, then bytes. */
export function readBody(a: Answer): Body {
  const text = bodyText(a);
  if (text === undefined) return { bytes: a.body };
  const type = typeOf(a);
  if (/^application\/(?:x-)?(?:nd-?json|json-?lines|jsonl|json-seq)$/.test(type)) {
    try {
      return { json: text.split(/\r?\n/).filter((l) => l.trim() !== "").map(parseJson) };
    } catch {
      return { text };
    }
  }
  if (/[/+]json$/.test(type) || /^\s*[[{]/.test(text)) {
    try {
      return { json: parseJson(text) };
    } catch {
      return { text };
    }
  }
  return { text };
}

const seen = (text: string): string => (text === "" ? EMPTY : text);
const bytesText = (b: Buffer): string => (b.length === 0 ? EMPTY : `${b.length} bytes`);

function compareBody(samples: readonly Answer[], moments: readonly Moment[], port: Answer, c: Comparison): void {
  c.part = "body";
  const bodies = samples.map(readBody);
  const isPage = samples.every((s) => /\b(?:html|xml)\b/.test(typeOf(s)));
  const isHtml = samples.every((s) => typeOf(s) === "text/html");
  const read = (a: Answer): string | undefined => {
    const t = bodyText(a);
    return t === undefined || !isPage ? t : isHtml ? onePage(t) : oneSpelling(t);
  };
  const text = read(port);
  if (bodies.every((b) => "json" in b)) {
    if (text === undefined || (text === "" && samples[0]!.body.length > 0)) {
      c.differ("", bodyText(samples[0]!)!, text === undefined ? bytesText(port.body) : EMPTY, { cause: "not JSON" });
      return;
    }
    // Read as the original's content type says; another type of the port is a difference of its headers.
    const ours = readBody({ ...port, headers: samples[0]!.headers });
    if ("json" in ours) {
      const whole = (to: Comparison): void => compareJson(bodies.map((b, i) => ({ v: (b as { json: Json }).json, m: moments[i]! })), ours.json, "", to);
      // The link to the next page follows from the items of this one.
      if (!c.attempt(whole, (to) => to.open)) {
        c.loose = true;
        whole(c);
        c.loose = false;
      }
    } else c.differ("", bodyText(samples[0]!)!, text, { why: `the port's body is not JSON: ${notJson(text)}`, cause: "not JSON" });
    return;
  }
  const texts = samples.map(read);
  if (texts.every((t) => t !== undefined)) {
    if (text === undefined) {
      c.differ("", seen(texts[0]!), bytesText(port.body), { why: "the original sends text, the port bytes that are not UTF-8", cause: "not text" });
      return;
    }
    // The error with its message stays, when it is one that the program wrote itself.
    const errors = texts.map((t) => withoutTraces(t).trim());
    const traced = texts.some((t, i) => t.trim() !== errors[i]);
    if (traced && errors.every((e) => e !== "") && !errors.some((e) => ENGINE.test(e) || STACK.test(e))) {
      c.changes("", TRACE);
      return compareTexts(errors, withoutTraces(text).trim(), moments, c);
    }
    if ((traced || texts.every((t) => STACK.test(t))) && text !== "") return c.changes("", TRACE);
    compareTexts(texts, text, moments, c);
    return;
  }
  const [a, b] = [samples[0]!.body, port.body];
  if (samples.some((s) => !s.body.equals(a))) {
    c.changes("", "bytes that change");
    if (b.length === 0 && samples.every((s) => s.body.length > 0)) c.differ("", bytesText(a), EMPTY);
    else if (!b.subarray(0, 4).equals(a.subarray(0, 4)) && samples.every((s) => s.body.subarray(0, 4).equals(a.subarray(0, 4)))) c.differ("byte 0", hexAt(a, 0), hexAt(b, 0));
    return;
  }
  if (a.equals(b)) return;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  c.differ(`byte ${i}`, `${hexAt(a, i)} (${bytesText(a)})`, `${hexAt(b, i)} (${bytesText(b)})`, { cause: "bytes" });
}

function compareTexts(texts: readonly string[], text: string, moments: readonly Moment[], c: Comparison): void {
  const r = compareLines({ samples: texts, moments, port: text, portMoment: c.o.portMoment, links: c.o.links, place: `the body of ${c.o.name}` });
  for (const k of r.changing) c.changes("", k);
  if (r.mismatch === undefined) return;
  const one = !texts[0]!.trimEnd().includes("\n") && !text.trimEnd().includes("\n");
  const why = r.mismatch || lineEnd(texts[0]!, text);
  if (one || r.line === undefined) c.differ("", seen(texts[0]!), seen(text), { why });
  else c.differ(`line ${r.line}`, r.original ?? MISSING, r.portLine ?? MISSING, { why, cause: r.asks === undefined ? `line ${r.original} ${r.portLine}` : "order", at: "", ...(r.asks === undefined ? {} : { asks: r.asks }) });
}

/** Names what no eye sees: texts that part only in the ends of their lines. */
function lineEnd(original: string, port: string): string | undefined {
  const plain = (s: string): string => s.replaceAll("\r\n", "\n");
  if (plain(original) === plain(port)) return `the ${original.length < port.length ? "port" : "original"} ends its lines with CR LF, the ${original.length < port.length ? "original" : "port"} with LF alone`;
  if (original.trimEnd() !== port.trimEnd()) return undefined;
  if (port.startsWith(original) && port.endsWith("\n")) return "the port sends one more line end behind the text";
  return original.startsWith(port) && original.endsWith("\n") ? "the original sends one more line end behind the text" : undefined;
}

const hexAt = (b: Buffer, i: number): string => (i >= b.length ? "the end" : b.subarray(i, i + 8).toString("hex").replace(/..(?=.)/g, "$& "));

function notJson(text: string): string {
  try {
    parseJson(text);
    return "it is a single value";
  } catch (e) {
    return e instanceof JsonError ? `${e.message}, at character ${e.at + 1}` : String(e);
  }
}

// ---------------------------------------------------------------------------
// Headers

/** Headers that belong to the connection or name the server's software. */
const NOT_COMPARED = new Set(["date", "connection", "keep-alive", "proxy-connection", "transfer-encoding", "server", "x-powered-by", "content-length", "set-cookie", "trailer"]);
/** Headers whose value is a list in any order. */
const LISTS = new Set(["vary", "allow", "cache-control", "pragma", "accept-post", "accept-patch", "access-control-allow-methods", "access-control-allow-headers", "access-control-expose-headers"]);
/** Header values that count seconds down. */
const COUNTDOWN = /^(?:retry-after|age)$|reset$/;

function headerMap(a: Answer): Map<string, string> {
  const out = new Map<string, string>();
  for (const [n, v] of a.headers) if (!NOT_COMPARED.has(n)) out.set(n, out.has(n) ? `${out.get(n)}, ${v}` : v);
  return out;
}

/** A header value as every client reads it. */
function plain(name: string, value: string): string {
  if (LISTS.has(name)) return [...new Set(value.split(",").map((s) => s.trim()).filter((s) => s !== "").map((s) => (/methods$|^allow$/.test(name) ? s.toUpperCase() : s.toLowerCase())))].sort().join(", ");
  if (name !== "content-type") return value.trim();
  const [type, ...params] = value.split(";").map((s) => s.trim()).filter((s) => s !== "");
  return [(type ?? "").toLowerCase(), ...params.map((p) => {
    const [k, v = ""] = p.split(/=(.*)/s);
    const bare = v.replace(/^"(.*)"$/, "$1");
    return `${k!.toLowerCase()}=${k!.toLowerCase() === "charset" ? bare.toLowerCase() : bare}`;
  })].join("; ");
}

/** Headers that a framework sends with an error page of its own. */
const PAGE_HEADERS = new Set(["content-type", "content-security-policy", "x-content-type-options"]);

/**
 * `page`: the body is an error page of a framework, so its headers may be
 * missing and the port's own may be there. `bare`: there is no body whose type
 * could matter. `length`: an answer to HEAD tells the length of a body that
 * never changes.
 */
function compareHeaders(samples: readonly Answer[], moments: readonly Moment[], port: Answer, c: Comparison, { page = false, bare = false, length = false } = {}): void {
  const maps = samples.map(headerMap);
  const ours = headerMap(port);
  // Without a body to compare, its length is all that a client learns about it. An original without one needs none, and no two programs pack a body to the same one.
  if (length && !/json$/.test(typeOf(samples[0]!)) && samples.every((s) => header(s, "content-length") !== undefined && header(s, "content-encoding") === undefined))
    for (const [m, a] of [...maps.map((m, i) => [m, samples[i]!] as const), [ours, port] as const]) {
      const told = header(a, "content-length");
      if (told !== undefined) m.set("content-length", told);
    }
  const names = new Set([...maps.flatMap((m) => [...m.keys()]), ...(page ? [] : ours.keys())]);
  for (const name of names) {
    if (c.o.ignore.headers.includes(name) || (page && PAGE_HEADERS.has(name)) || (bare && name === "content-type")) continue;
    c.part = `header ${name}`;
    const values = maps.map((m) => m.get(name));
    const given = values.filter((v) => v !== undefined);
    const own = ours.get(name);
    if (given.length === 0) c.differ("", MISSING, own!, { cause: "extra" });
    else if (own === undefined) {
      if (given.length === values.length) c.differ("", given[0]!, MISSING, { cause: "missing" });
      else c.changes("", "sometimes missing");
    } else compareHeader(name, given, moments.filter((_, i) => values[i] !== undefined), own, c);
  }
}

function compareHeader(name: string, values: readonly string[], moments: readonly Moment[], own: string, c: Comparison): void {
  const theirs = values.map((v) => plain(name, v));
  const mine = plain(name, own);
  if (theirs.every((v) => v === mine)) return;
  if (name === "etag") {
    // The value names a version of the body in the way of one server.
    c.sees("", "a version mark", values.every((v) => v === values[0]), values[0]!, own);
    const weak = (v: string): boolean => /^w\//i.test(v);
    if (theirs.every((v) => weak(v) === weak(theirs[0]!)) && weak(mine) !== weak(theirs[0]!)) c.differ("", values[0]!, own, { why: weak(mine) ? "the port marks it as weak (W/)" : "the original marks it as weak (W/)", cause: "weak" });
    return;
  }
  if (COUNTDOWN.test(name) && [...theirs, mine].every((v) => /^\d+$/.test(v))) {
    const numbers = theirs.map(Number);
    const slack = 5 + Math.ceil(Math.max(...[...moments, c.o.portMoment].map((m) => endOf(m) - m.start)) / 1000);
    if (Number(mine) >= Math.min(...numbers) - slack && Number(mine) <= Math.max(...numbers) + slack) {
      c.changes("", "a number of seconds");
      return;
    }
  }
  const r = compareText({ samples: theirs, moments, port: mine, portMoment: c.o.portMoment, links: c.o.links, place: `the header ${name} of ${c.o.name}`, naming: name === "location" });
  for (const k of r.changing) c.changes("", k);
  const numbers = /^\d+$/.test(theirs[0]!) && /^\d+$/.test(mine);
  if (r.mismatch !== undefined) c.differ("", values[0]!, own, { why: r.mismatch, cause: `text${r.changing.length > 0 || numbers ? "" : ` ${theirs[0]} ${mine}`}` });
}

// ---------------------------------------------------------------------------
// Cookies

interface Cookie {
  value: string;
  /** Path, domain and flags as set. */
  marks: Map<string, string>;
  /** Milliseconds until it ends; absent for a cookie of the browser session. */
  lifetime?: number;
}

function cookies(a: Answer): Map<string, Cookie> {
  const out = new Map<string, Cookie>();
  for (const [n, line] of a.headers) {
    if (n !== "set-cookie") continue;
    const [pair, ...attributes] = line.split(";").map((s) => s.trim());
    const [name, value = ""] = pair!.includes("=") ? pair!.split(/=(.*)/s) : ["", pair];
    const marks = new Map<string, string>();
    let lifetime: number | undefined;
    for (const at of attributes) {
      const [k, v = ""] = at.split(/=(.*)/s).map((s) => s.trim());
      const key = k!.toLowerCase();
      if (key === "max-age" && /^-?\d+$/.test(v)) lifetime = Number(v) * 1000;
      else if (key === "expires") lifetime ??= attributes.some((x) => /^max-age=/i.test(x)) ? undefined : Date.parse(v) - a.at;
      else if (key !== "") marks.set(key, key === "path" ? v : v.toLowerCase());
    }
    // Of two lines for one cookie the browser keeps the last. With another path or domain it is another cookie.
    const same = (k: Cookie | undefined): boolean => k === undefined || (k.marks.get("path") === marks.get("path") && k.marks.get("domain") === marks.get("domain"));
    const key = same(out.get(name!)) ? name! : `${name} for ${marks.get("domain") ?? ""}${marks.get("path") ?? ""}`;
    out.set(key, { value, marks, ...(lifetime === undefined || Number.isNaN(lifetime) ? {} : { lifetime }) });
  }
  return out;
}

const lasting = (ms: number | undefined): string => (ms === undefined ? "until the browser closes" : ms <= 0 ? "deleted at once" : ms < 120_000 ? `${Math.round(ms / 1000)} seconds` : ms < 7_200_000 ? `${Math.round(ms / 60_000)} minutes` : ms < 172_800_000 ? `${Math.round(ms / 3_600_000)} hours` : `${Math.round(ms / 86_400_000)} days`);
const MARKS: Record<string, string> = { httponly: "HttpOnly", samesite: "SameSite" };

function compareCookies(samples: readonly Answer[], moments: readonly Moment[], port: Answer, c: Comparison): void {
  if (c.o.ignore.headers.includes("set-cookie")) return;
  const maps = samples.map(cookies);
  const ours = cookies(port);
  for (const name of new Set([...maps.flatMap((m) => [...m.keys()]), ...ours.keys()])) {
    c.part = `cookie ${name}`;
    const theirs = maps.flatMap((m) => m.get(name) ?? []);
    const own = ours.get(name);
    const first = theirs[0];
    if (first === undefined || own === undefined) {
      if (first === undefined) c.differ("", MISSING, cookieText(own!), { cause: "extra" });
      else if (theirs.length === maps.length) c.differ("", cookieText(first), MISSING, { cause: "missing" });
      else c.changes("", "sometimes missing");
      continue;
    }
    for (const mark of new Set([...first.marks.keys(), ...own.marks.keys()])) {
      const [a, b] = [first.marks.get(mark), own.marks.get(mark)];
      const word = MARKS[mark] ?? mark[0]!.toUpperCase() + mark.slice(1);
      const text = (v: string | undefined): string => (v === undefined ? `no ${word}` : v === "" ? word : `${word}=${v}`);
      if (a !== b) c.differ("", text(a), text(b), { cause: `mark ${mark}` });
    }
    const slack = 60_000 + c.o.portMoment.at - c.o.portMoment.start;
    const [a, b] = [first.lifetime, own.lifetime];
    if ((a === undefined) !== (b === undefined) || (a !== undefined && b !== undefined && ((a <= 0) !== (b <= 0) || (a > 0 && Math.abs(a - b) > slack)))) c.differ("", `it lasts: ${lasting(a)}`, `it lasts: ${lasting(b)}`, { cause: "lifetime" });
    // A deleted cookie has no value, whatever stands there.
    if ((a !== undefined && a <= 0 && b !== undefined && b <= 0) || (first.value === own.value && theirs.every((t) => t.value === first.value))) continue;
    if ((first.value === "") !== (own.value === "")) c.differ("", seen(first.value), seen(own.value));
    // No page can read an HttpOnly cookie; only its own server does.
    else if (first.marks.has("httponly")) c.sees("", "a value that only the server reads", theirs.every((t) => t.value === first.value), first.value, own.value);
    else {
      const r = compareText({ samples: theirs.map((t) => t.value), moments: moments.filter((_, i) => maps[i]!.has(name)), port: own.value, portMoment: c.o.portMoment, links: c.o.links, place: `the cookie ${name} of ${c.o.name}` });
      for (const k of r.changing) c.changes("", k);
      if (r.mismatch !== undefined) c.differ("", first.value, own.value, { why: r.mismatch });
    }
  }
}

const cookieText = (k: Cookie): string => seen(k.value);

// ---------------------------------------------------------------------------
// The whole answer

/** The answer in one line: `404 {"error":"not found"}`. */
export function answerText(a: Answer): string {
  if (a.status === 0) return a.failure?.text ?? "the server closed the connection without an answer";
  const text = bodyText(a);
  const to = header(a, "location");
  const body = a.events ? "(server-sent events)" : text === undefined ? `(${bytesText(a.body)})` : text.trim().replace(/\s*\n\s*/g, " ");
  return `${a.status}${to === undefined ? "" : ` to ${to}`}${body === "" ? "" : ` ${body}`}`;
}

export interface AnswerInput {
  request: HttpRequest;
  /** What messages call it: its own name, and what REWA changed. */
  name?: string;
  /** The original's answers, one per run. */
  samples: readonly Answer[];
  moments: readonly Moment[];
  port: Answer;
  portMoment: Moment;
  links: Links;
  ignore: HttpIgnore;
  /** False when the body changes, and with it the length that HEAD tells. */
  length?: boolean;
}

/** Other names of a status, from another year of the standard or a well-known server. */
const OTHER_NAMES: Readonly<Record<number, readonly string[]>> = {
  302: ["Moved Temporarily"],
  413: ["Content Too Large", "Request Entity Too Large"],
  414: ["Request-URI Too Long"],
  416: ["Requested Range Not Satisfiable"],
  422: ["Unprocessable Content"],
  503: ["Service Temporarily Unavailable"],
};
/** Words behind a status that nobody chose: each language has its own list of them. */
function isUsual(status: number, text: string): boolean {
  const letters = (s: string): string => s.toLowerCase().replace(/[^a-z]/g, "");
  return /^(?:unknown|status code \d+)?$/i.test(text) || [STATUS_CODES[status] ?? "", ...(OTHER_NAMES[status] ?? [])].some((n) => letters(n) === letters(text));
}

/** Compares all that a client can see of one answer. */
export function compareAnswer(i: AnswerInput): Result {
  const c = new Comparison({ portMoment: i.portMoment, links: i.links, name: i.name ?? i.request.name, ignore: i.ignore }, "answer");
  const [first] = i.samples as [Answer];
  const { port } = i;
  if (first.failure?.kind === "invalid" && first.status === 0) {
    c.notCompared.push(first.failure.text);
    return c;
  }
  if (port.failure !== undefined && first.failure?.kind !== port.failure.kind) {
    c.differ("", answerText(first), port.failure.text, { cause: `failure ${port.failure.kind}` });
    return c;
  }
  const states = new Set(i.samples.map((s) => s.status));
  if (states.size > 1) c.changing.push({ part: "status", place: "", kind: `${[...states].join(" or ")}` });
  if (!states.has(port.status)) {
    c.part = "status";
    c.differ("", answerText(first), answerText(port), { cause: `${first.status} ${port.status}` });
    return c;
  }
  const same = i.samples.flatMap((s, k) => (s.status === port.status ? [k] : []));
  const samples = same.map((k) => i.samples[k]!);
  const moments = same.map((k) => i.moments[k]!);
  const length = i.request.method === "HEAD" && i.length !== false;
  // Only for these the client neither asked to close nor used the connection again.
  const { closed } = samples[0]!;
  if (i.request.raw !== undefined && port.closed !== closed && samples.every((s) => s.closed === closed)) {
    const words = (yes: boolean | undefined): string => (yes === true ? "closed behind the answer" : "left open");
    c.part = "connection";
    c.differ("", words(closed), words(port.closed));
  }
  // The words of such a page belong to the framework; a client acts on the status.
  if (port.status >= 400 && samples.every((s) => FRAMEWORK_PAGE.test(bodyText(s) ?? "") && !("json" in readBody(s)))) {
    compareHeaders(samples, moments, port, c, { page: true, length });
    compareCookies(samples, moments, port, c);
    c.part = "body";
    const pages = samples.map(pageText);
    c.sees("", "an error page that the original's framework writes", pages.every((p) => p === pages[0]), pages[0]!, pageText(port));
    return c;
  }
  const own = samples[0]!.statusText;
  if (!isUsual(port.status, own) && samples.every((s) => s.statusText === own) && port.statusText !== own && !i.ignore.headers.includes("status text")) {
    c.part = "status text";
    c.differ("", own, port.statusText || EMPTY);
  }
  c.error = port.status >= 400;
  const moved = [...samples, port].every(isRedirect);
  compareHeaders(samples, moments, port, c, { bare: moved || port.status === 204 || port.status === 304, length });
  compareCookies(samples, moments, port, c);
  if (i.ignore.bodies.includes(i.request.name)) return c;
  if (moved) {
    c.part = "body";
    c.sees("", "the text of a redirect, which the framework writes", samples.every((s) => s.body.equals(samples[0]!.body)), seen(bodyText(samples[0]!)!), seen(bodyText(port)!));
    return c;
  }
  if (samples.some((s) => s.events)) c.notCompared.push("the body: server-sent events do not end");
  else if (port.status === 101) c.notCompared.push("the messages of its WebSocket");
  else if (samples.some((s) => s.failure !== undefined)) c.notCompared.push(`the body: ${samples.find((s) => s.failure !== undefined)!.failure!.text}`);
  else compareBody(samples, moments, port, c);
  return c;
}

export type { Kind };
