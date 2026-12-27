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
import { header } from "./compare.js";
import { type HttpRequest, HttpUsageError, PLACEHOLDER, isSafe, routeOf } from "./config.js";
import { JsonNumber } from "./json.js";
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
  "a missing query parameter",
  "an empty query value",
  "a query value of another type",
  "broken JSON",
  "without the login",
  "a wrong login",
  "a changed login",
  "a read at the end",
  "a write at the end",
  "another method",
  "an unknown path",
  "an id of another type",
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

function jsonExtras(r: HttpRequest, body: unknown, add: Add): void {
  const send = (kind: ExtraKind, words: string, json: unknown): void => add(kind, words, { ...r, body: { json } });
  for (const at of places(body)) {
    const v = valueAt(body, at);
    const name = shown(at);
    const set = (kind: ExtraKind, words: string, to: unknown): void => send(kind, `with ${name} ${words}`, withValue(body, at, to));
    send("a missing field", `without ${name}`, withValue(body, at, MISSING_FIELD));
    if (v !== null) set("null in a field", "null", null);
    if (typeof v === "string") {
      set("a field of another type", "as a number", NUMBER("12345"));
      if (v !== "") set("an empty text", "empty", "");
      set("a text of spaces", "of spaces", "   ");
      set("special letters", "in special letters", "é😀 \"<b>&'\\ \t");
      set("a long text", "of 1001 letters", "a".repeat(1_001));
      // A length in bytes, in UTF-16 units or in letters: three languages, three answers.
      // Each length finds the wrong way for limits from there to twice as much.
      for (const n of [30, 60, 120, 240]) set("a long text", `of ${n} letters é`, "é".repeat(n));
      const date = /^\d{4}-\d{2}-\d{2}(?!\d)/.exec(v);
      if (date !== null) set("a date that does not exist", "as February 30", `${v.slice(0, 5)}02-30${v.slice(10)}`);
    } else if (isNumber(v)) {
      set("a field of another type", "as a text", "abc");
      set("a field of another type", "as a text of digits", String(v instanceof ExactNumber || v instanceof JsonNumber ? v.token : v));
      set("a negative number", "negative", NUMBER("-1"));
      set("a huge number", "huge", NUMBER("123456789012345678901234567890"));
      set("a number with a fraction", "with a fraction", NUMBER("1.5"));
    } else if (typeof v === "boolean") set("a field of another type", "as a text", "yes");
    else if (Array.isArray(v)) set("a field of another type", "as a text", "abc");
    else if (v !== null) set("a field of another type", "as a list", []);
  }
  const text = JSON.stringify(body);
  if (isObject(body)) {
    send("an unknown field", "with an unknown field", { ...body, unexpected: true });
    send("an empty object", "with {}", {});
    send("a body that is no object", "with a list as body", []);
    send("a body that is no object", "with null as body", null);
    send("a body that is no object", "with a text as body", "text");
  }
  const type = { "content-type": r.headers["content-type"] ?? "application/json" };
  add("broken JSON", "with broken JSON", { ...r, headers: { ...r.headers, ...type }, body: { text: text.length > 2 ? text.slice(0, -1) : "{" } });
  add("no body", "without a body", { ...r, headers: { ...r.headers, ...type }, body: { text: "" } });
  add("JSON sent as text", "with the type text/plain", { ...r, headers: { ...r.headers, "content-type": "text/plain" } });
}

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
    if (/^-?\d+$/.test(value)) {
      add("a query value of another type", `with ${name}=abc`, only([`${name}=abc`]));
      add("a negative number", `with ${name}=-1`, only([`${name}=-1`]));
      add("a huge number", `with a huge ${name}`, only([`${name}=99999999999999999999`]));
    } else add("special letters", `with special letters in ${name}`, only([`${name}=%C3%A9%F0%9F%98%80%20%22%3Cb%3E%26%27`]));
  }
}

type Add = (kind: ExtraKind, words: string, request: HttpRequest, save?: Record<string, string>) => void;

/** Everything that one recorded request can be changed into. */
function changes(r: HttpRequest, from: number, requests: readonly HttpRequest[], run: SideRun, add: Add): void {
  const a = run.answers[from];
  const [path, query] = r.path.split(/\?(.*)/s) as [string, string?];
  const at = (p: string, q = query): HttpRequest => ({ ...r, path: q === undefined || q === "" ? p : `${p}?${q}` });
  const bare: HttpRequest = { ...r, method: "GET", body: undefined, headers: Object.fromEntries(Object.entries(r.headers).filter(([n]) => !n.startsWith("content-"))) };

  const type = r.headers["content-type"] ?? "";
  if (r.body !== undefined && "json" in r.body) jsonExtras(r, r.body.json, add);
  else if (r.body !== undefined && "text" in r.body && type.startsWith("application/x-www-form-urlencoded")) {
    const { text } = r.body;
    pairExtras(text, (kind, words, t) => add(kind === "a missing query parameter" ? "a missing field" : kind === "an empty query value" ? "an empty text" : kind, words, { ...r, body: { text: t } }));
  } else if (r.body !== undefined && "text" in r.body && /json/.test(type)) add("broken JSON", "with broken JSON", { ...r, body: { text: r.body.text.slice(0, -1) } });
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
    if (none === undefined || i === 0) continue;
    const other = (to: string): HttpRequest => at(segments.map((x, k) => (k === i ? to : x)).join("/"));
    add("an unknown id", `with the unknown id ${none}`, other(none));
    if (/^\d+$/.test(id)) {
      add("an id of another type", "with the id abc", other("abc"));
      add("a negative number", "with the id -1", other("-1"));
    } else if (UUID.test(id)) add("an id of another type", "with the id abc", other("abc"));
  }

  if (query !== undefined && query !== "") pairExtras(query, (kind, words, q) => add(kind, words, at(path, q)));
  if (r.method === "GET") {
    add("an unknown query parameter", "with an unknown query parameter", at(path, query ? `${query}&unexpected=1` : "unexpected=1"));
    if (query === undefined) add("a repeated query parameter", "with an unknown query parameter twice", at(path, "unexpected=1&unexpected=2"));
    add("HEAD", "as HEAD", { ...r, method: "HEAD" });
    add("a request from another site", "from another site", { ...r, headers: { ...r.headers, origin: r.headers.origin ?? "https://example.com" } });
    if (a !== undefined && a.status === 200 && header(a, "etag") !== undefined) {
      const name = `rewa_version_${from}`;
      add("the same version again", "again with If-None-Match", { ...r, headers: { ...r.headers, "if-none-match": `{{${name}}}` } }, { [name]: "header:etag" });
    }
    if (a !== undefined && a.status === 200 && header(a, "accept-ranges") === "bytes" && a.body.length > 10) add("a part of the body", "with a Range", { ...r, headers: { ...r.headers, range: "bytes=2-6" } });
  }
  add("an unknown path", "with /unknown at the end", { ...bare, path: `${path.replace(/\/$/, "")}/unknown` });
  if (path !== "/" && !path.endsWith("/")) add("a slash at the end", "with a slash at the end", at(`${path}/`));
  const used = new Set(requests.filter((x) => x.path.split("?")[0] === path).map((x) => x.method));
  for (const method of ["PATCH", "PUT", "POST"]) if (!used.has(method)) add("another method", `as ${method}`, { ...bare, method, path, body: { json: {} } });
  if (used.size > 0) add("a preflight request", `as a preflight for ${r.method}`, { ...bare, method: "OPTIONS", headers: { origin: r.headers.origin ?? "https://example.com", "access-control-request-method": r.method, "access-control-request-headers": "content-type,authorization" } });

  if (hasLogin(r)) {
    const other = (change: (secret: string) => string): HttpRequest => ({ ...r, headers: Object.fromEntries(Object.entries(r.headers).map(([n, v]) => [n, isLogin(n) ? otherLogin(n, v, change) : v])) });
    add("without the login", "without the login", { ...r, headers: Object.fromEntries(Object.entries(r.headers).filter(([n]) => !isLogin(n))) });
    add("a wrong login", "with a wrong login", other(() => "wrong"));
    // The readable part of a token stays, and only its signature says that it was changed.
    add("a changed login", "with a changed end of the login", other((secret) => `${secret}0000`));
  }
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
  const last = requests.length - 1;
  const seen = new Set<string>();
  return requests.flatMap((r, i) => {
    const kind = isSafe(r.method) ? "a read at the end" : "a write at the end";
    const restart = requests.map((x) => x.restart && x.session === r.session).lastIndexOf(true) - 1;
    return [...new Set([restart, last])].flatMap((from): Extra[] => {
      const known = `${from} ${key(r)}`;
      if (i >= from || seen.has(known)) return [];
      seen.add(known);
      const best = worked(i) && (isSafe(r.method) ? hasLogin(r) && from === (restart > 0 ? restart : last) : r.method === "POST" && from === last);
      return [{ request: { ...r, save: {}, restart: false }, extra: from === last ? "again at the end" : "again before the restart", kind, from, route: routeOf(r), rank: best ? 0 : worked(i) ? 1 : 2 }];
    });
  });
}

/** Up to `n` extra requests, chosen evenly over their kinds. */
export function makeExtras(requests: readonly HttpRequest[], run: SideRun, n: number, seed: number, ignore: readonly string[] = []): Extra[] {
  const wrong = ignore.find((k) => !(EXTRA_KINDS as readonly string[]).includes(k));
  if (wrong !== undefined) throw new HttpUsageError(`ignore.extra: ${JSON.stringify(wrong)} is no kind of extra request. The kinds: ${EXTRA_KINDS.join(", ")}`);
  const byKind = new Map<ExtraKind, Extra[]>(EXTRA_KINDS.filter((k) => !ignore.includes(k)).map((k) => [k, []]));
  const seen = new Set(requests.map((r) => key(r)));
  const worked = (i: number): boolean => (run.answers[i]?.status ?? 500) < 400;
  // Two requests may lead to the same one: then it follows the one that worked.
  const order = [...requests.entries()].sort(([a], [b]) => Number(worked(b)) - Number(worked(a)));
  for (const [from, r] of order) {
    changes(r, from, requests, run, (kind, words, request, save) => {
      const made = { ...request, name: r.name, save: {}, restart: false };
      if (!byKind.has(kind) || seen.has(key(made))) return;
      seen.add(key(made));
      byKind.get(kind)!.push({ request: made, extra: words, kind, from, route: routeOf(r), rank: worked(from) ? 1 : 2, ...(save === undefined ? {} : { save }) });
    });
  }
  for (const e of repeats(requests, worked)) byKind.get(e.kind)?.push(e);
  const random = new Prng(seed);
  const queues = [...byKind].map(([kind, list]) => ({ turn: EXTRA_KINDS.indexOf(kind) < FIRST_KINDS ? 2 : 1, list: spread(shuffled(list, random)) }));
  const out: Extra[] = [];
  while (out.length < n && queues.some((q) => q.list.length > 0)) for (const q of queues) out.push(...q.list.splice(0, Math.min(q.turn, n - out.length)));
  return out;
}

const key = (r: HttpRequest): string => JSON.stringify([r.session, r.method, r.path, r.headers, r.body]);

/** The recorded requests with each extra behind the request it comes from: the ones that only read first, then the plainest. */
export function withExtras(requests: readonly HttpRequest[], extras: readonly Extra[]): Step[] {
  return requests.flatMap((r, i) => {
    const own = extras.filter((e) => e.from === i).sort((a, b) => Number(isSafe(b.request.method)) - Number(isSafe(a.request.method)) || EXTRA_KINDS.indexOf(a.kind) - EXTRA_KINDS.indexOf(b.kind));
    const save = Object.assign({}, r.save, ...own.map((e) => e.save ?? {})) as Record<string, string>;
    return [{ request: { ...r, save } }, ...own];
  });
}
