// Requests that nobody recorded, made from the recorded ones: a missing field,
// a text for a number, an unknown id, broken JSON. A port that only answers
// the recorded requests well is not finished.
//
// Each one goes to both servers right after the request it comes from, where
// its data exists. Some recorded requests go out once more behind the last
// one: a login that has ended, an id that is gone. The same seed gives the
// same requests. REWA never invents a DELETE: the original may be connected
// to more than the fresh folders.

import { Prng } from "../../engine/prng.js";
import { ExactNumber } from "../exact-json.js";
import { type Answer, isGood } from "./client.js";
import { header, readBody } from "./compare.js";
import { type HttpRequest, HttpUsageError, PLACEHOLDER, isSafe, routeOf } from "./config.js";
import { type Json, JsonNumber, JsonObject } from "./json.js";
import { oddFilePaths } from "./odd-paths.js";
import { type SideRun, type Step, pick } from "./run.js";

/** Kinds in the order of their weight. The first ones try every field and value; each server checks those with code of its own. */
export const EXTRA_KINDS = [
  "a missing field",
  "a field of another type",
  "an unknown id",
  "an empty text",
  "null in a field",
  "a long text",
  "special letters",
  "a text of spaces",
  "a negative number",
  "a huge number",
  "a number out of range",
  "a number at the edge",
  "half of an emoji",
  "200 nested lists",
  "a field with a special name",
  "a missing query parameter",
  "an empty query value",
  "a query value of another type",
  "a file outside of the folder",
  "broken JSON",
  "without the login",
  "a wrong login",
  "a changed login",
  "a read at the end",
  "a write at the end",
  "another method",
  "an unknown path",
  "an id of another type",
  "a nested query parameter",
  "a pattern in the query",
  "a broken percent sign",
  "special letters in the path",
  "a doubled slash",
  "a parent folder in the path",
  "a name that no file can have",
  "a stream of a file",
  "a dot at the end of the path",
  "signs in the query that nobody escaped",
  "a request from another site",
  "a preflight request",
  "HEAD",
  "an unknown field",
  "a repeated query parameter",
  "an unknown query parameter",
  "an empty object",
  "a body that is no object",
  "no body",
  "a number with a fraction",
  "a date that does not exist",
  "the same version again",
  "a part of the body",
  "JSON sent as text",
  "a slash at the end",
  "a header outside ASCII",
  "a broken content type",
  "the same header twice",
  "a standard header with an edge value",
  "a long list of mixed values",
  "an error many times",
  "several requests at once",
  "a raw request",
] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];
/** So many of the kinds get two requests before the others get one more. */
const FIRST_KINDS = EXTRA_KINDS.indexOf("broken JSON");

export interface Extra extends Step {
  extra: string;
  kind: ExtraKind;
  /** Position of the request it follows. */
  from: number;
  /** Route of the recorded request it was made from. */
  route: string;
  /** The lowest goes first in its kind: a request that the original refuses anyway shows little. */
  rank: 0 | 1 | 2;
  /** A value that the request before it has to save. */
  save?: Record<string, string>;
}

type Path = (string | number)[];
const LEAVES = 24;
const MISSING_FIELD = Symbol("missing");

/** The places of a JSON body that can be changed: fields of objects, and the first item of a list. */
function places(v: unknown, at: Path = [], out: Path[] = []): Path[] {
  if (out.length >= LEAVES || at.length > 3) return out;
  if (Array.isArray(v)) {
    if (v.length > 0) places(v[0], [...at, 0], out);
  } else if (isObject(v)) {
    for (const [k, x] of Object.entries(v)) {
      out.push([...at, k]);
      places(x, [...at, k], out);
    }
  }
  return out;
}

const isNumber = (v: unknown): boolean => typeof v === "number" || v instanceof ExactNumber || v instanceof JsonNumber;
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) && !isNumber(v);

function valueAt(v: unknown, path: Path): unknown {
  return path.reduce((x, k) => (x as Record<string | number, unknown>)[k], v);
}

/** A copy of `v` with another value at `path`. */
function withValue(v: unknown, path: Path, to: unknown): unknown {
  const [k, ...rest] = path;
  if (k === undefined) return to;
  if (Array.isArray(v)) return v.map((x, i) => (i === k ? withValue(x, rest, to) : x));
  const entries = Object.entries(v as object);
  return Object.fromEntries(rest.length === 0 && to === MISSING_FIELD ? entries.filter(([key]) => key !== k) : entries.map(([key, x]) => [key, key === k ? withValue(x, rest, to) : x]));
}

const shown = (path: Path): string => path.map((k, i) => (typeof k === "number" ? `[${k}]` : i === 0 ? k : `.${k}`)).join("");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id that no server has, in the form of the one given; undefined for a word of the path itself. */
function unknownId(id: string): string | undefined {
  if (/^\d+$/.test(id)) return "999999";
  if (UUID.test(id)) return "00000000-0000-4000-8000-000000000000";
  if (/^[0-9a-f]{12,}$/i.test(id)) return "f".repeat(id.length);
  return /\d/.test(id) && id.length >= 6 ? "no-such-id" : undefined;
}

const NUMBER = (token: string): ExactNumber => new ExactNumber(token);
const NESTED: unknown = Array.from({ length: 200 }).reduce((inner) => [inner], []);

/** Numbers where one language stops to count, rounds, or writes and reads another form. */
const EDGES: readonly (readonly [words: string, value: string])[] = [
  ...["0", "65536", "2147483648", "9007199254740993", "9223372036854775808", "99999999999999999999", "1e21", "1e-7", "1e999", "3.7"].map((x) => [x, x] as const),
  ["٣, the 3 of another script", "٣"],
  ["a number of 400 digits", "7".repeat(400)],
  ["a number of 4301 digits", "7".repeat(4_301)],
];
/** Texts in which languages take other letters for a blank, an end of a line or the same letter in capitals. */
const RARE: readonly (readonly [words: string, value: string])[] = [
  ["İßǅ", "İßǅ"],
  ["😀 and an é of two signs", "😀e\u0301"],
  ["the signs U+0085, U+2028 and U+FEFF", "x\u0085y\u2028z\ufeffx"],
];
const IS_NUMBER = /^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$|^\p{Nd}+$/u;
/** The first number of a text that is no part of a word, a date or a version. */
const NUMBER_IN_TEXT = /(?<![\p{L}\p{N}_.:/+-])-?\d+(?:\.\d+)?(?![\p{L}\p{N}_:/-]|\.\d)/u;

/** `text` with its number replaced by each edge value; the whole text when it is a number. */
function edgeTexts(text: string): [words: string, text: string][] {
  const m = IS_NUMBER.test(text) ? ({ index: 0, 0: text } as RegExpExecArray) : NUMBER_IN_TEXT.exec(text);
  if (m === null) return [];
  const to = m.index + m[0].length;
  return EDGES.filter(([, x]) => x !== m[0]).map(([words, x]) => [words, `${text.slice(0, m.index)}${x}${text.slice(to)}`]);
}

function jsonExtras(r: HttpRequest, body: unknown, add: Add): void {
  const send = (kind: ExtraKind, words: string, json: unknown): void => add(kind, words, { ...r, body: { json } });
  for (const at of places(body)) {
    const v = valueAt(body, at);
    const name = shown(at);
    const set = (kind: ExtraKind, words: string, to: unknown): void => send(kind, `with ${name} ${words}`, withValue(body, at, to));
    send("a missing field", `without ${name}`, withValue(body, at, MISSING_FIELD));
    if (v !== null) add("null in a field", `with ${name} null`, { ...r, body: { json: withValue(body, at, null) } }, REFERENCE.test(name) ? { first: true } : {});
    if (typeof v === "string") {
      set("a field of another type", "as a number", NUMBER("12345"));
      if (v !== "") set("an empty text", "empty", "");
      set("a text of spaces", "of spaces", "   ");
      set("special letters", "in special letters", "é😀 \"<b>&'\\ \t");
      for (const [words, x] of RARE) set("special letters", `in ${words}`, x);
      set("half of an emoji", "as half of an emoji", "a\ud83d");
      set("200 nested lists", "as 200 nested lists", NESTED);
      set("a long text", "of 1001 letters", "a".repeat(1_001));
      // A length in bytes, in UTF-16 units or in letters: three languages, three answers.
      // Each length finds the wrong way for limits from there to twice as much.
      for (const n of [30, 60, 120, 240]) set("a long text", `of ${n} letters é`, "é".repeat(n));
      const date = /^\d{4}-\d{2}-\d{2}(?!\d)/.exec(v);
      if (date !== null) set("a date that does not exist", "as February 30", `${v.slice(0, 5)}02-30${v.slice(10)}`);
    } else if (isNumber(v)) {
      const token = v instanceof ExactNumber || v instanceof JsonNumber ? v.token : String(v);
      set("a field of another type", "as a text", "abc");
      set("a field of another type", "as a text of digits", token);
      set("a negative number", "negative", NUMBER("-1"));
      set("a huge number", "huge", NUMBER("123456789012345678901234567890"));
      set("a number out of range", "as 1e999", NUMBER("1e999"));
      set("a number with a fraction", "with a fraction", NUMBER("1.5"));
      for (const [words, x] of EDGES) {
        if (x === token) continue;
        // A JSON number in another script, which only some parsers take.
        if (x === "٣") add("a number at the edge", `with ${name} as ${words}`, { ...r, body: { text: JSON.stringify(withValue(body, at, "__rewa_edge__")).replace('"__rewa_edge__"', x) } });
        else set("a number at the edge", `as ${words}`, NUMBER(x));
      }
    } else if (typeof v === "boolean") set("a field of another type", "as a text", "yes");
    else if (Array.isArray(v)) set("a field of another type", "as a text", "abc");
    else if (v !== null) set("a field of another type", "as a list", []);
  }
  const text = JSON.stringify(body);
  if (isObject(body)) {
    send("an unknown field", "with an unknown field", { ...body, unexpected: true });
    // Names that every object of some languages has already. A computed name makes a field of its own even for __proto__.
    for (const [name, v] of [["length", 4], ["constructor", "a"], ["__proto__", { a: 1 }], ["toString", "a"]] as const) send("a field with a special name", `with a field ${name}`, { ...body, [name]: v });
    send("an empty object", "with {}", {});
    send("a body that is no object", "with a list as body", []);
    send("a body that is no object", "with null as body", null);
    send("a body that is no object", "with a text as body", "text");
  }
  const type = { "content-type": r.headers["content-type"] ?? "application/json" };
  add("broken JSON", "with broken JSON", { ...r, headers: { ...r.headers, ...type }, body: { text: text.length > 2 ? text.slice(0, -1) : "{" } });
  add("no body", "without a body", { ...r, headers: { ...r.headers, ...type }, body: { text: "" } });
  add("JSON sent as text", "with the type text/plain", { ...r, headers: { ...r.headers, "content-type": "text/plain" } });
  for (const broken of ["application/json;", "application/json; foo"]) add("a broken content type", `with the type ${broken}`, { ...r, headers: { ...r.headers, "content-type": broken } });
}

/** Things that an answer holds: itself, or the items of its list. */
function thingsIn(a: Answer | undefined): JsonObject[] {
  const body = a === undefined ? {} : readBody(a);
  const v = "json" in body ? body.json : undefined;
  return (Array.isArray(v) ? v : [v]).filter((x) => x instanceof JsonObject);
}

/** `author[name]=ada` and `author.name=ada`, for things that have another one inside. A value that they do not share comes first: as a filter it shows most. */
function nestedPairs(things: readonly JsonObject[]): { pairs: string[]; parts: boolean } {
  const plain = (v: Json): string | undefined => (typeof v === "string" ? encodeURIComponent(v.replace(/\p{Surrogate}/gu, "")) : v instanceof JsonNumber ? v.token : typeof v === "boolean" ? String(v) : undefined);
  const values = things.map((t) => new Map([...t.map].flatMap(([key, inner]) => (inner instanceof JsonObject ? [...inner.map].flatMap(([k, v]): [string, string][] => (plain(v) === undefined ? [] : [[JSON.stringify([key, k]), plain(v)!]])) : []))));
  const all = values.flatMap((m) => [...m]);
  const apart = all.find(([place, v]) => values.some((m) => m.get(place) !== v));
  const [place, value] = apart ?? all[0] ?? [];
  if (place === undefined) return { pairs: [], parts: false };
  const [key, k] = JSON.parse(place) as [string, string];
  return { pairs: [`${key}[${k}]=${value}`, `${key}.${k}=${value}`], parts: apart !== undefined };
}

/** Names of the fields with which one thing points to another one. */
const REFERENCE = /.(?:_id|Id|ID)$/;

/** Changes of `a=1&b=2`, in a query or in the body of a form. */
function pairExtras(text: string, add: (kind: ExtraKind, words: string, text: string) => void): void {
  const pairs = text.split("&").filter((p) => p !== "");
  const join = (change: (p: string, i: number) => string[]): string => pairs.flatMap(change).join("&");
  for (const [i, pair] of pairs.entries()) {
    const [name, value = ""] = pair.split(/=(.*)/s) as [string, string?];
    const only = (to: string[]): string => join((p, k) => (k === i ? to : [p]));
    add("a missing query parameter", `without ${name}`, only([]));
    add("an empty query value", `with ${name} empty`, only([`${name}=`]));
    add("a repeated query parameter", `with ${name} twice`, only([pair, `${name}=${/^\d+$/.test(value) ? "1" : "b"}`]));
    add("a nested query parameter", `with ${name}[a]`, only([`${name}[a]=${value}`]));
    add("a broken percent sign", `with a broken percent sign in ${name}`, only([`${name}=%zz`]));
    // A search that takes a pattern takes the one of its own language: the first form is right in some and wrong in others.
    add("a pattern in the query", `with ${name} as the pattern (?=${/^[a-z]/i.exec(value)?.[0] ?? "a"})`, only([`${name}=(?=${/^[a-z]/i.exec(value)?.[0] ?? "a"})`]));
    add("a pattern in the query", `with ${name} as the broken pattern [`, only([`${name}=%5B`]));
    if (/^-?\d+$/.test(value)) {
      add("a query value of another type", `with ${name}=abc`, only([`${name}=abc`]));
      add("a negative number", `with ${name}=-1`, only([`${name}=-1`]));
      add("a huge number", `with a huge ${name}`, only([`${name}=99999999999999999999`]));
      add("a number out of range", `with ${name}=1e999`, only([`${name}=1e999`]));
    } else add("special letters", `with special letters in ${name}`, only([`${name}=%C3%A9%F0%9F%98%80%20%22%3Cb%3E%26%27`]));
    for (const [words, x] of edgeTexts(value)) add("a number at the edge", `with ${name} as ${words}`, only([`${name}=${encodeURIComponent(x)}`]));
    if (/\p{L}/u.test(value)) for (const [words, x] of RARE) add("special letters", `with ${name} as ${words}`, only([`${name}=${encodeURIComponent(x)}`]));
  }
}

/** `first`: the request is tried before all others of its kind. */
type Add = (kind: ExtraKind, words: string, request: HttpRequest, more?: { save?: Record<string, string>; first?: true }) => void;

/** Everything that one recorded request can be changed into. `file`: see `makeExtras`. */
function changes(r: HttpRequest, from: number, requests: readonly HttpRequest[], run: SideRun, file: string | undefined, add: Add): void {
  const a = run.answers[from];
  const [path, query] = r.path.split(/\?(.*)/s) as [string, string?];
  const at = (p: string, q = query): HttpRequest => ({ ...r, path: q === undefined || q === "" ? p : `${p}?${q}` });
  const bare: HttpRequest = { ...r, method: "GET", body: undefined, headers: Object.fromEntries(Object.entries(r.headers).filter(([n]) => !n.startsWith("content-"))) };

  const type = r.headers["content-type"] ?? "";
  if (r.body !== undefined && "json" in r.body) {
    jsonExtras(r, r.body.json, add);
    if (isObject(r.body.json)) dataExtras(r, r.body.json, [a, ...requests.flatMap((q, i) => (q.method === "GET" && q.session === r.session && q.path.split("?")[0] === path ? [run.answers[i]] : []))], add);
  }
  else if (r.body !== undefined && "text" in r.body && type.startsWith("application/x-www-form-urlencoded")) {
    const { text } = r.body;
    pairExtras(text, (kind, words, t) => add(kind === "a missing query parameter" ? "a missing field" : kind === "an empty query value" ? "an empty text" : kind, words, { ...r, body: { text: t } }));
  } else if (r.body !== undefined && "text" in r.body && /json/.test(type)) add("broken JSON", "with broken JSON", { ...r, body: { text: r.body.text.slice(0, -1) } });
  else if (r.body !== undefined && "text" in r.body) {
    const { text } = r.body;
    for (const [words, x] of edgeTexts(text)) add("a number at the edge", `with the body as ${words}`, { ...r, body: { text: x } });
    const middle = Math.ceil(text.length / 2);
    if (/\p{L}/u.test(text)) for (const [words, x] of RARE) add("special letters", `with ${words} in the body`, { ...r, body: { text: `${text.slice(0, middle)}${x}${text.slice(middle)}` } });
  }
  if (r.body !== undefined && !("json" in r.body)) add("no body", "without a body", { ...r, body: "text" in r.body ? { text: "" } : { base64: "" } });

  // An id of the path, as it was sent when the original was recorded.
  const segments = path.split("/");
  for (const [i, s] of segments.entries()) {
    const name = new RegExp(`^${PLACEHOLDER.source}$`).exec(s)?.[1];
    const by = name === undefined ? -1 : requests.slice(0, from).map((x) => x.save[name] !== undefined).lastIndexOf(true);
    const answer = by === -1 ? undefined : run.answers[by];
    const saved = answer === undefined ? undefined : pick(requests[by]!.save[name!]!, answer);
    const id = name === undefined ? s : saved instanceof JsonNumber ? saved.token : typeof saved === "string" ? saved : "";
    const none = unknownId(id) ?? (name === undefined ? undefined : "no-such-id");
    const other = (to: string): HttpRequest => at(segments.map((x, k) => (k === i ? to : x)).join("/"));
    if (i > 0 && id !== "") {
      for (const [words, x] of edgeTexts(id)) add("a number at the edge", `with the id as ${words}`, other(encodeURIComponent(x)));
      if (/\p{L}/u.test(id)) for (const [words, x] of RARE) add("special letters in the path", `with the id ${words}`, other(encodeURIComponent(x)));
    }
    if (none === undefined || i === 0) continue;
    add("an unknown id", `with the unknown id ${none}`, other(none));
    add("special letters in the path", "with the id a%20b%C3%A9", other("a%20b%C3%A9"), { first: true });
    add("special letters in the path", "with the id a%2Fb", other("a%2Fb"), { first: true });
    add("a broken percent sign", "with the id %zz", other("%zz"), { first: true });
    if (/^\d+$/.test(id)) {
      add("an id of another type", "with the id abc", other("abc"));
      add("a negative number", "with the id -1", other("-1"));
    } else if (UUID.test(id)) add("an id of another type", "with the id abc", other("abc"));
  }

  if (query !== undefined && query !== "") pairExtras(query, (kind, words, q) => add(kind, words, at(path, q)));
  if (r.method === "GET") {
    const { pairs, parts } = nestedPairs(thingsIn(a));
    for (const pair of pairs) add("a nested query parameter", `with ${pair}`, at(path, query ? `${query}&${pair}` : pair), parts ? { first: true } : {});
    if (path.length > 1) add("a doubled slash", "with a doubled slash", at(path.replace(/\/(?=[^/]*\/?$)/, "//")), segments.length > 2 ? { first: true } : {});
    add("a broken percent sign", "with /%zz at the end", at(`${path.replace(/\/$/, "")}/%zz`));
    add("special letters in the path", "with /a%20b%C3%A9 at the end", at(`${path.replace(/\/$/, "")}/a%20b%C3%A9`));
    if (/\p{L}/u.test(path)) for (const [words, x] of RARE) add("special letters in the path", `with /${words} at the end`, at(`${path.replace(/\/$/, "")}/${encodeURIComponent(x)}`));
    if (a?.status === 200 && isFile(path, a)) for (const up of ["/..", "/rewa/..", "/%2e%2e", "/rewa/..%2f"]) add("a parent folder in the path", `with ${up}`, at(`${up}${up.endsWith("f") ? path.slice(1) : path}`));
    if (a?.status === 200 && isFile(path, a)) for (const odd of oddFilePaths(path, file)) add(odd.kind, odd.words, at(odd.path, ""));
    if (a?.status === 200 && path.endsWith("/")) for (const dot of [".", "%2e"]) add("a dot at the end of the path", `with ${dot} at the end`, at(`${path}${dot}`));
    if (a?.status === 200 && (isFile(path, a) || path.endsWith("/"))) for (const raw of ["x=<b>", 'x="y"']) add("signs in the query that nobody escaped", `with ?${raw}`, at(path, query ? `${query}&${raw}` : raw));
    add("an unknown query parameter", "with an unknown query parameter", at(path, query ? `${query}&unexpected=1` : "unexpected=1"));
    if (query === undefined) add("a repeated query parameter", "with an unknown query parameter twice", at(path, "unexpected=1&unexpected=2"));
    for (const name of ["length", "constructor", "__proto__", "toString"]) add("a field with a special name", `with a query parameter ${name}`, at(path, query ? `${query}&${name}=1` : `${name}=1`));
    for (const name of ["x-note", "user-agent"]) add("a header outside ASCII", `with ${name}: café`, { ...r, headers: { ...r.headers, [name]: "café" } });
    for (const [name, value] of a === undefined ? [] : edgeHeaders(a)) add("a standard header with an edge value", `with ${name}: ${value}`, { ...r, headers: { ...r.headers, [name]: value } });
    add("HEAD", "as HEAD", { ...r, method: "HEAD" });
    add("a request from another site", "from another site", { ...r, headers: { ...r.headers, origin: r.headers.origin ?? "https://example.com" } });
    if (a !== undefined && a.status === 200 && header(a, "etag") !== undefined) {
      const name = `rewa_version_${from}`;
      add("the same version again", "again with If-None-Match", { ...r, headers: { ...r.headers, "if-none-match": `{{${name}}}` } }, { save: { [name]: "header:etag" } });
    }
    if (a !== undefined && a.status === 200 && header(a, "accept-ranges") === "bytes" && a.body.length > 10) add("a part of the body", "with a Range", { ...r, headers: { ...r.headers, range: "bytes=2-6" } });
  }
  for (const [name, value] of Object.entries(r.headers)) if (!isLogin(name) && !ONCE.test(name) && !value.includes("{{")) add("the same header twice", `with ${name} twice`, { ...r, twice: { ...r.twice, [name]: secondValue(value) } });
  add("an unknown path", "with /unknown at the end", { ...bare, path: `${path.replace(/\/$/, "")}/unknown` });
  if (path !== "/" && !path.endsWith("/")) add("a slash at the end", "with a slash at the end", at(`${path}/`));
  const used = new Set(requests.filter((x) => x.path.split("?")[0] === path).map((x) => x.method));
  for (const method of ["PATCH", "PUT", "POST"]) if (!used.has(method)) add("another method", `as ${method}`, { ...bare, method, path, body: { json: {} } });
  if (used.size > 0) add("a preflight request", `as a preflight for ${r.method}`, { ...bare, method: "OPTIONS", headers: { origin: r.headers.origin ?? "https://example.com", "access-control-request-method": r.method, "access-control-request-headers": "content-type,authorization" } });

  if (hasLogin(r)) {
    const other = (change: (secret: string) => string): HttpRequest => ({ ...r, headers: Object.fromEntries(Object.entries(r.headers).map(([n, v]) => [n, isLogin(n) ? otherLogin(n, v, change) : v])) });
    add("without the login", "without the login", { ...r, twice: undefined, headers: Object.fromEntries(Object.entries(r.headers).filter(([n]) => !isLogin(n))) });
    add("a wrong login", "with a wrong login", other(() => "wrong"));
    // The readable part of a token stays, and only its signature says that it was changed.
    add("a changed login", "with a changed end of the login", other((secret) => `${secret}0000`));
  }
}

/** Headers of which HTTP allows one line only, and those that REWA sets itself. */
const ONCE = /^(?:host|content-.*|transfer-encoding|connection|upgrade|expect|sec-.*)$/;

/** Another value of the same form for a header that stands there twice. */
const secondValue = (value: string): string => (/^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/i.test(value) ? (/^PUT$/i.test(value) ? "PATCH" : "PUT") : /^\d+$/.test(value) ? "1" : /^https?:/.test(value) ? "https://example.org" : "b");

/** Values at the edge of the standard, for the headers that the answer of the original shows to be in use. */
function edgeHeaders(a: Answer): [string, string][] {
  const packs = header(a, "content-encoding") !== undefined || /accept-encoding/i.test(header(a, "vary") ?? "");
  const cuts = header(a, "accept-ranges") === "bytes" || header(a, "content-range") !== undefined;
  return [
    ...(packs ? [["accept-encoding", "*;q=0"], ["accept-encoding", "gzip;q=0, br;q=0, identity"]] as const : []),
    ...(cuts ? [["range", "bytes=-99999999"], ["range", "bytes=99999999-"], ["range", "bytes=6-2"], ["range", "bytes=abc"]] as const : []),
    ...(header(a, "last-modified") === undefined ? [] : [["if-modified-since", "yesterday"]] as const),
    ...(header(a, "etag") === undefined ? [] : [["if-none-match", "*"], ["if-none-match", "\""]] as const),
  ].map(([n, v]) => [n, v]);
}

/** An answer that comes from a file, as a server for static files gives it. */
const isFile = (path: string, a: Answer): boolean => header(a, "last-modified") !== undefined || header(a, "accept-ranges") !== undefined || /\.[a-z0-9]{1,5}$/i.test(path);

/** What the data may hold although no recorded request wrote it: a reference to nothing, and an id that is not only letters. */
function dataExtras(r: HttpRequest, body: Record<string, unknown>, answers: readonly (Answer | undefined)[], add: Add): void {
  const things = answers.flatMap(thingsIn);
  const send = (kind: ExtraKind, words: string, json: object): void => add(kind, words, { ...r, body: { json } }, { first: true });
  const pointers = [...new Set(things.flatMap((t) => [...t.map.keys()]))].filter((k) => REFERENCE.test(k) && !Object.hasOwn(body, k));
  for (const k of pointers) send("null in a field", `with ${k} null`, { ...body, [k]: null });
  if (r.method === "POST" && answers[0]?.status === 201 && things.some((t) => t.map.has("id"))) send("special letters in the path", "with the id a bé/c", { ...body, id: "a bé/c" });
}

/** `x-api-key`, `apikey`, `x-access-token` or `ocp-apim-subscription-key`; the `idempotency-key` of a write is none. */
const isLogin = (name: string): boolean => /^(?:authorization|cookie)$|(?:api|access|auth|session|service|subscription|functions?|secret|client)[-_]?(?:key|token|secret)$/.test(name);
const hasLogin = (r: HttpRequest): boolean => Object.keys(r.headers).some(isLogin);

/** A header with another secret in it; `Bearer` and the names of cookies stay. */
function otherLogin(name: string, value: string, change: (secret: string) => string): string {
  if (name === "cookie") {
    // A saved value is the login. A cookie such as `theme=dark` next to it is none.
    const own = value.includes("{{");
    return value.split(/;\s*/).map((c) => c.replace(/=(.+)$/s, (all, v: string) => (own && !v.includes("{{") ? all : `=${change(v)}`))).join("; ");
  }
  const basic = /^basic\s+([A-Za-z0-9+/]+=*)$/i.exec(value);
  if (basic !== null) return `Basic ${Buffer.from(Buffer.from(basic[1]!, "base64").toString("utf8").replace(/:(.*)$/s, (_, password: string) => `:${change(password)}`)).toString("base64")}`;
  return value.replace(/(?:\{\{[^}]*\}\}|\S+)$/, change);
}

function shuffled<T>(list: readonly T[], random: Prng): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const k = random.intIn(0, i);
    [out[i], out[k]] = [out[k]!, out[i]!];
  }
  return out;
}

/** The same change of the same field of one route comes last, and the routes take turns: few requests have to try much. */
function spread(list: readonly Extra[]): Extra[] {
  const count = new Map<string, number>();
  const next = (key: string): number => count.set(key, (count.get(key) ?? 0) + 1).get(key)!;
  const places = list.map((e) => {
    const same = next(`${e.route} ${e.extra}`);
    return { e, same, turn: next(`${same} ${e.route}`) };
  });
  return places.sort((a, b) => a.e.rank - b.e.rank || a.same - b.same || a.turn - b.turn).map(({ e }) => e);
}

/**
 * Recorded requests once more behind the last one, where every log out,
 * delete and change has happened. A restart ends the logins that a server
 * keeps in memory, so the same is done right before one.
 */
function repeats(requests: readonly HttpRequest[], worked: (i: number) => boolean): Extra[] {
  const seen = new Set<string>();
  return requests.flatMap((r, i) => {
    const kind = isSafe(r.method) ? "a read at the end" : "a write at the end";
    // Behind the last request to the same server: another session has other data.
    const last = requests.map((x) => x.session === r.session).lastIndexOf(true);
    const restart = requests.map((x) => x.restart && x.session === r.session).lastIndexOf(true) - 1;
    return [...new Set([restart, last])].flatMap((from): Extra[] => {
      const known = `${from} ${key(r)}`;
      if (i >= from || seen.has(known) || r.raw !== undefined) return [];
      seen.add(known);
      const best = worked(i) && (isSafe(r.method) ? hasLogin(r) && from === (restart > 0 ? restart : last) : r.method === "POST" && from === last);
      return [{ request: { ...r, save: {}, restart: false }, extra: from === last ? "again at the end" : "again before the restart", kind, from, route: routeOf(r), rank: best ? 0 : worked(i) ? 1 : 2 }];
    });
  });
}

const LONG_LIST = "a long list of mixed values";
/** More items than any sort takes in its simple way for short lists. */
const LONG = 80;
/** Longest time of one write for which so many of them are sent. */
const LONG_MS = 40;
/** Values that no order fits next to texts and numbers. */
const MIXED = ["N/A", null, NUMBER("2.5"), "10", true, "", NUMBER("-1"), "é", MISSING_FIELD] as const;
const MOST_READS = 8;

/** Item `i` of a long list: most values are of the usual type, and some are not. */
function mixedItem(body: Record<string, unknown>, i: number): object {
  const usual = (v: unknown): unknown => (isNumber(v) ? NUMBER(String((i * 37) % LONG)) : typeof v === "string" && !/\{\{|@|\d{4}-\d\d/.test(v) ? `${v.slice(0, 20)} ${(i * 37) % LONG}` : v);
  return Object.fromEntries(Object.entries(body).filter(([k]) => !/^_?id$/i.test(k)).flatMap(([k, v], n): [string, unknown][] => {
    const to = i % 10 < 7 || REFERENCE.test(k) ? usual(v) : MIXED[(i + n) % MIXED.length];
    return to === MISSING_FIELD ? [] : [[k, to]];
  }));
}

/**
 * A recorded request that adds to a list, sent again and again with values of
 * several types, and then the recorded ones that read this list. A sort that
 * works for five clean rows may fail on such a list, and take the server with
 * it.
 */
export function longList(requests: readonly HttpRequest[], run: SideRun, ignore: readonly string[] = []): Extra[] {
  if (ignore.includes(LONG_LIST)) return [];
  for (const [i, r] of requests.entries()) {
    const a = run.answers[i];
    const body = r.body !== undefined && "json" in r.body ? r.body.json : undefined;
    if (r.method !== "POST" || !isObject(body) || a === undefined || !isGood(a.status) || a.ms > LONG_MS || thingsIn(a).length !== 1) continue;
    const pathOf = (q: HttpRequest): string => q.path.split("?")[0]!;
    const isList = (q: HttpRequest, k: number): boolean => {
      const read = run.answers[k] === undefined ? {} : readBody(run.answers[k]);
      return q.method === "GET" && q.session === r.session && pathOf(q) === pathOf(r) && "json" in read && Array.isArray(read.json);
    };
    const reads = requests.filter(isList);
    if (reads.length === 0) continue;
    const from = requests.map((q) => q.session === r.session).lastIndexOf(true);
    const extra = (request: HttpRequest, words: string, more: { sorted?: true } = {}): Extra => ({ request: { ...request, save: {}, restart: false }, extra: words, kind: LONG_LIST, from, route: routeOf(request), rank: 1, ...more });
    /** `_sort=views` with each other field in its place. */
    const orders = (q: HttpRequest): HttpRequest[] => {
      const [path, query = ""] = q.path.split(/\?(.*)/s) as [string, string?];
      const by = query.split("&").map((p) => p.split(/=(.*)/s) as [string, string?]).find(([, v = ""]) => v.split(",").some((f) => Object.hasOwn(body, f)));
      return by === undefined ? [] : [q, ...Object.keys(body).filter((f) => f !== by[1]).slice(0, 2).map((f) => ({ ...q, path: `${path}?${query.replace(`${by[0]}=${by[1]}`, `${by[0]}=${f}`)}` }))];
    };
    const sorted = reads.flatMap(orders);
    return [
      ...Array.from({ length: LONG }, (_, n) => extra({ ...r, body: { json: mixedItem(body, n) } }, `as item ${n + 1} of a long list`)),
      ...sorted.slice(0, MOST_READS).map((q) => extra(q, `with ${LONG} more items${reads.includes(q) ? "" : ` as ${q.path.split("?")[1]}`}`, { sorted: true })),
      ...reads.filter((q) => !sorted.includes(q)).slice(0, MOST_READS / 2).map((q) => extra(q, `with ${LONG} more items`)),
    ];
  }
  return [];
}

/** Up to `n` extra requests, chosen evenly over their kinds. `file`: the whole path of a file that no server gives away. */
export function makeExtras(requests: readonly HttpRequest[], run: SideRun, n: number, seed: number, ignore: readonly string[] = [], file?: string): Extra[] {
  const wrong = ignore.find((k) => !(EXTRA_KINDS as readonly string[]).includes(k));
  if (wrong !== undefined) throw new HttpUsageError(`ignore.extra: ${JSON.stringify(wrong)} is no kind of extra request. The kinds: ${EXTRA_KINDS.join(", ")}`);
  const byKind = new Map<ExtraKind, Extra[]>(EXTRA_KINDS.filter((k) => !ignore.includes(k)).map((k) => [k, []]));
  const seen = new Set(requests.map((r) => key(r)));
  const worked = (i: number): boolean => (run.answers[i]?.status ?? 500) < 400;
  // Two requests may lead to the same one: then it follows the one that worked.
  const order = [...requests.entries()].filter(([, r]) => r.raw === undefined).sort(([a], [b]) => Number(worked(b)) - Number(worked(a)));
  for (const [from, r] of order) {
    changes(r, from, requests, run, file, (kind, words, request, { save, first } = {}) => {
      const made = { ...request, name: r.name, save: {}, restart: false };
      if (!byKind.has(kind) || seen.has(key(made))) return;
      seen.add(key(made));
      byKind.get(kind)!.push({ request: made, extra: words, kind, from, route: routeOf(r), rank: !worked(from) ? 2 : first ? 0 : 1, ...(save === undefined ? {} : { save }) });
    });
  }
  for (const e of repeats(requests, worked)) byKind.get(e.kind)?.push(e);
  const random = new Prng(seed);
  const queues = [...byKind].map(([kind, list]) => ({ turn: EXTRA_KINDS.indexOf(kind) < FIRST_KINDS ? 2 : 1, list: spread(shuffled(list, random)) }));
  const out: Extra[] = [];
  while (out.length < n && queues.some((q) => q.list.length > 0)) for (const q of queues) out.push(...q.list.splice(0, Math.min(q.turn, n - out.length)));
  return out;
}

const key = (r: HttpRequest): string => JSON.stringify([r.session, r.method, r.path, r.headers, r.body, r.twice, r.raw]);

/** The recorded requests with each extra behind the request it comes from: the ones that only read first, then the plainest. */
export function withExtras(requests: readonly HttpRequest[], extras: readonly Extra[]): Step[] {
  return requests.flatMap((r, i) => {
    const own = extras.filter((e) => e.from === i && e.kind !== LONG_LIST).sort((a, b) => Number(isSafe(b.request.method)) - Number(isSafe(a.request.method)) || EXTRA_KINDS.indexOf(a.kind) - EXTRA_KINDS.indexOf(b.kind));
    const save = Object.assign({}, r.save, ...own.map((e) => e.save ?? {})) as Record<string, string>;
    return [{ request: { ...r, save } }, ...own, ...extras.filter((e) => e.from === i && e.kind === LONG_LIST)];
  });
}
