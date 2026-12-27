// JSON as a client may read it. Numbers keep their text (`JSON.parse` rounds
// 9007199254740993 and drops the `.0` of `10.0`), and an object remembers a
// key that stands in it twice, because each JSON reader picks another one of
// the two values.

import { MAX_EXACT_DEPTH, canonicalNumber } from "../exact-json.js";

export class JsonNumber {
  constructor(readonly token: string) {}
}

export class JsonObject {
  /** Keys in the order written; the last value of a repeated key. */
  readonly map = new Map<string, Json>();
  /** Keys that stand here more than once. */
  repeated: string[] = [];
}

export type Json = null | boolean | string | JsonNumber | Json[] | JsonObject;

export type JsonType = "null" | "boolean" | "text" | "number" | "list" | "object";

export function jsonType(v: Json): JsonType {
  if (v === null) return "null";
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "string") return "text";
  if (v instanceof JsonNumber) return "number";
  return Array.isArray(v) ? "list" : "object";
}

/** `at` is the position in the text where it stops being JSON. */
export class JsonError extends Error {
  constructor(message: string, readonly at: number) {
    super(message);
    this.name = "JsonError";
  }
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const SPACE = /[ \t\n\r]*/y;

/** Parses JSON by the same grammar as `JSON.parse`. Throws JsonError. */
export function parseJson(text: string): Json {
  let at = 0;
  const fail = (what: string): never => {
    throw new JsonError(what, at);
  };
  const skip = (): void => {
    const c = text.charCodeAt(at);
    if (c > 0x20 || Number.isNaN(c)) return;
    SPACE.lastIndex = at;
    SPACE.test(text);
    at = SPACE.lastIndex;
  };
  const string = (): string => {
    const from = ++at;
    let plain = true;
    for (; ; at++) {
      const c = text.charCodeAt(at);
      if (c === 0x22) break;
      if (c === 0x5c) {
        plain = false;
        at++;
      } else if (Number.isNaN(c)) fail("the text ends inside a string");
      else if (c < 0x20) fail("a string holds a control character");
    }
    const raw = text.slice(from, at++);
    if (plain) return raw;
    try {
      return JSON.parse(`"${raw}"`) as string;
    } catch {
      at = from;
      return fail("a string holds an escape that JSON does not know");
    }
  };
  const word = (w: string, v: Json): Json => (text.startsWith(w, at) ? ((at += w.length), v) : fail(what()));
  const what = (): string => (at >= text.length ? "the text ends early" : `unexpected ${JSON.stringify(text.slice(at, at + 12))}`);
  const value = (depth: number): Json => {
    if (depth > MAX_EXACT_DEPTH) fail(`it nests deeper than ${MAX_EXACT_DEPTH} levels`);
    skip();
    switch (text[at]) {
      case "{": {
        const o = new JsonObject();
        at++;
        skip();
        if (text[at] === "}") return at++, o;
        for (;;) {
          skip();
          if (text[at] !== '"') fail(what());
          const key = string();
          skip();
          if (text[at] !== ":") fail(what());
          at++;
          if (o.map.has(key) && !o.repeated.includes(key)) o.repeated.push(key);
          o.map.set(key, value(depth + 1));
          skip();
          if (text[at] === ",") at++;
          else if (text[at] === "}") return at++, o;
          else fail(what());
        }
      }
      case "[": {
        const list: Json[] = [];
        at++;
        skip();
        if (text[at] === "]") return at++, list;
        for (;;) {
          list.push(value(depth + 1));
          skip();
          if (text[at] === ",") at++;
          else if (text[at] === "]") return at++, list;
          else fail(what());
        }
      }
      case '"':
        return string();
      case "t":
        return word("true", true);
      case "f":
        return word("false", false);
      case "n":
        return word("null", null);
      default: {
        NUMBER.lastIndex = at;
        const m = NUMBER.exec(text);
        if (m === null) return fail(what());
        at = NUMBER.lastIndex;
        return new JsonNumber(m[0]);
      }
    }
  };
  const v = value(1);
  skip();
  if (at < text.length) fail(`${what()} after the value`);
  return v;
}

const WHOLE = /^-?\d+$/;

/**
 * True when every client reads the same number: the same decimal value, and no
 * whole number that now has a fraction part or an exponent, which a client
 * with whole-number fields refuses (`5` sent as `5.0`). The other way round,
 * `5.0` sent as `5`, every client reads the same.
 */
export function sameNumber(original: string, port: string): boolean {
  if (original === port) return true;
  if (WHOLE.test(original) && !WHOLE.test(port)) return false;
  return canonicalNumber(original) === canonicalNumber(port);
}

/** Equality as a client sees it; the order of keys does not count. */
export function sameJson(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (a instanceof JsonNumber || b instanceof JsonNumber) return a instanceof JsonNumber && b instanceof JsonNumber && sameNumber(a.token, b.token);
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameJson(x, b[i]!));
  if (a.map.size !== b.map.size || a.repeated.length !== b.repeated.length || a.repeated.some((k) => !b.repeated.includes(k))) return false;
  for (const [k, v] of a.map) {
    const w = b.map.get(k);
    if (w === undefined || !sameJson(v, w)) return false;
  }
  return true;
}

/** JSON text with sorted keys. Equal values have equal text, apart from numbers written in another form. */
export function jsonText(v: Json, sorted = true): string {
  if (v instanceof JsonNumber) return v.token;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map((x) => jsonText(x, sorted)).join(",")}]`;
  const keys = [...v.map.keys()];
  if (sorted) keys.sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${jsonText(v.map.get(k)!, sorted)}`).join(",")}}`;
}

/** One step of a JSON path, escaped as RFC 6901 says. */
export const pathStep = (key: string | number): string => `/${String(key).replaceAll("~", "~0").replaceAll("/", "~1")}`;

/** The value at a JSON path such as `/items/0/id`; undefined when there is none. */
export function atPath(v: Json, path: string): Json | undefined {
  let at: Json | undefined = v;
  for (const step of path === "" ? [] : path.slice(1).split("/")) {
    const key = step.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(at)) at = /^\d+$/.test(key) ? at[Number(key)] : undefined;
    else if (at instanceof JsonObject) at = at.map.get(key);
    else return undefined;
    if (at === undefined) return undefined;
  }
  return at;
}

/** Whether a path matches a pattern in which `*` stands for one key or index and `**` for any number of them. */
export function pathMatches(path: string, pattern: string): boolean {
  const p = path.split("/").slice(1);
  const q = pattern.split("/").slice(1);
  const from = (i: number, j: number): boolean => {
    if (j === q.length) return i === p.length;
    if (q[j] === "**") return Array.from({ length: p.length - i + 1 }, (_, n) => i + n).some((n) => from(n, j + 1));
    return i < p.length && (q[j] === "*" || q[j] === p[i]) && from(i + 1, j + 1);
  };
  return from(0, 0);
}
