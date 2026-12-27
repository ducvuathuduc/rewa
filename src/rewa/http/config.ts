// `rewa.http/1`: two servers and the requests both of them get.
//
// A file, not flags, for the same reason as `rewa.app/1`: Windows PowerShell
// 5.1 drops embedded double quotes from native arguments. Every path is
// relative to the folder of the configuration file and must stay inside it.
// The requests are data, one JSON object per line, so a person, a proxy or an
// agent can write them.

import { validateHeaderName, validateHeaderValue } from "node:http";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { z } from "zod";
import { insideRel, startOf } from "../app/config.js";
import { parseExact } from "../exact-json.js";

export const HTTP_SCHEMA = "rewa.http/1";

/** A mistake in the configuration or its requests: exit 2. */
export class HttpUsageError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = "HttpUsageError";
  }
}

export const DEFAULT_HTTP_LIMITS = {
  /** How long a server may take until it answers `ready`. */
  readyTimeoutMs: 60_000,
  /** How long one answer may take. */
  timeoutMs: 10_000,
  bodyBytes: 32 * 1_048_576,
  /** Files up to this size are compared by what they hold, larger ones as a whole. */
  fileBytes: 4 * 1_048_576,
} as const;
export type HttpLimits = { -readonly [K in keyof typeof DEFAULT_HTTP_LIMITS]: number };

export const MAX_REQUESTS = 5000;
const REQUESTS_FILE_MAX = 32 * 1_048_576;

export const EXAMPLE_REQUEST = '{"name":"create","method":"POST","path":"/posts","json":{"title":"a"},"save":{"id":"/id"}}';
export const EXAMPLE_HTTP_CONFIG = `{"schema":"${HTTP_SCHEMA}","source":{"run":["node","server.js"],"env":{"PORT":"{port}"}},"candidate":{"run":["./port/server"],"env":{"PORT":"{port}"}},"fresh":["data"],"requests":"requests.jsonl"}`;

/** The example with a start command that fits the project in `dir`. */
export const exampleHttpConfig = (dir: string): string => EXAMPLE_HTTP_CONFIG.replace('["node","server.js"]', () => JSON.stringify(startOf(dir, "server") ?? ["node", "server.js"]));

const argv = z.array(z.string().min(1)).min(1).max(64);
const names = z.array(z.string().min(1).max(200)).max(200);
const readyShape = z.string().regex(/^(?:\/|http:\/\/)/, "a path such as /health");
const envShape = z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_.]*$/, "letters, digits and '_'"), z.string().max(32_768));
const sideShape = z
  .object({
    run: argv,
    env: envShape.optional(),
    build: argv.optional(),
    cwd: z.string().min(1).optional(),
    ready: readyShape.optional(),
    port: z.number().int().min(1).max(65_535).optional(),
  })
  .strict();

const variantShape = z
  .object({
    name: z.string().regex(/^[\w][\w .=-]{0,59}$/, "a short name such as read-only"),
    args: z.array(z.string()).max(64).optional(),
    env: envShape.optional(),
    requests: z.string().min(1).optional(),
  })
  .strict()
  .refine((v) => v.args !== undefined || v.env !== undefined, 'give "args", "env" or both');

/** The keys of the file; schemas/rewa.http-1.json describes the same ones. */
export const configShape = z
  .object({
    $schema: z.string().optional(),
    schema: z.literal(HTTP_SCHEMA),
    source: sideShape,
    candidate: sideShape,
    ready: readyShape.optional(),
    passEnv: names.optional(),
    fresh: z.array(z.string().min(1)).max(32).optional(),
    reset: argv.optional(),
    outgoing: z.record(z.string().regex(/^[\w-]{1,64}$/, "a name of letters, digits, '_' and '-'"), z.string().regex(/^https?:\/\/[^\s?#]+$/, "an address such as http://127.0.0.1:5000")).optional(),
    requests: z.string().min(1),
    variants: z.array(variantShape).max(32).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    ignore: z
      .object({
        headers: names.optional(),
        json: z.array(z.string().regex(/^\//, "a JSON path starting with /, such as /createdAt or /items/*/id")).max(200).optional(),
        files: names.optional(),
        bodies: names.optional(),
        extra: names.optional(),
      })
      .strict()
      .optional(),
    limits: z
      .object({
        readyTimeoutMs: z.number().int().min(100).max(3_600_000).optional(),
        timeoutMs: z.number().int().min(100).max(600_000).optional(),
        bodyBytes: z.number().int().min(1).max(512 * 1_048_576).optional(),
        fileBytes: z.number().int().min(1).max(64 * 1_048_576).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const VARIABLE = /^[A-Za-z_][\w-]{0,63}$/;
const requestShape = z
  .object({
    name: z.string().min(1).max(100).regex(/^[^\u0000-\u001f]*$/, "one line of text").optional(),
    method: z.string().regex(/^[A-Za-z][A-Za-z-]{0,31}$/, "a method such as GET").optional(),
    path: z.string().min(1).max(65_536).optional(),
    headers: z.record(z.string(), z.union([z.string(), z.array(z.string()).min(1).max(100)])).optional(),
    raw: z.string().min(1).max(1_048_576).regex(/^[\u0000-\u00ff]*$/, "one character for each byte, up to \\u00ff").optional(),
    json: z.unknown().optional(),
    text: z.string().optional(),
    base64: z.string().optional(),
    save: z.record(z.string().regex(VARIABLE, "a name of letters, digits and '_'"), z.string().max(1_000).regex(/^(?:$|\/|header:.|cookie:.|match:.)/, "a JSON path such as /id, or header:<name>, cookie:<name> or match:<regular expression>")).optional(),
    restart: z.boolean().optional(),
    session: z.string().min(1).max(100).optional(),
  })
  .strict()
  .refine((r) => r.path !== undefined || r.raw !== undefined, { path: ["path"], message: "Required" });

/** The body of a request: a JSON value whose numbers keep their text, a text, or bytes. */
export type RequestBody = { json: unknown } | { text: string } | { base64: string };

export interface HttpRequest {
  name: string;
  method: string;
  path: string;
  headers: Record<string, string>;
  /** Headers that go out once more with each of these values. */
  twice?: Record<string, string | string[]>;
  /** The whole request, one character for each byte. Method and path are only its first line. */
  raw?: string;
  body?: RequestBody;
  /** Name -> where the answer holds the value: `/id`, `header:location`, `cookie:sid`, or `match:value="(.*?)"` for the first group in a text. */
  save: Record<string, string>;
  /** Stop the server and start it again on the same data before this request. */
  restart: boolean;
  /** Requests with the same name go to one server; another name starts another one with fresh data. */
  session: string;
  /** Name of the variant whose server gets it. */
  variant?: string;
}

/** Another way to start both servers: with more arguments or other variables. Its requests go to a server of its own. */
export interface HttpVariant {
  name: string;
  /** Stand behind the command of each side. */
  args: string[];
  env: Record<string, string>;
  requestsFile: string;
}

export interface HttpSide {
  run: string[];
  env: Record<string, string>;
  build?: string[];
  /** Folder inside a fresh folder where the server starts; "" is the folder that holds them. */
  cwd: string;
  /** Path that is asked until the server answers. */
  ready: string;
  /** A port the server cannot change; without it REWA picks a free one. */
  port?: number;
}

export interface HttpIgnore {
  headers: string[];
  json: string[];
  files: string[];
  /** Names of requests whose body is not compared. */
  bodies: string[];
  /** Kinds of extra requests that are not made, such as "another method". */
  extra: string[];
}

export interface HttpConfig {
  file: string;
  /** Folder of the configuration file; every relative path resolves here. */
  dir: string;
  bytes: Buffer;
  source: HttpSide;
  candidate: HttpSide;
  /** Variables of the calling shell that both servers get, by name. */
  passEnv: string[];
  /** Folders and files that are copied for each run, posix separators. */
  fresh: string[];
  /** Command that puts the data back before each run, for data in a database server. */
  reset?: string[];
  /** Name of another service that both servers ask -> its real address. */
  outgoing: Record<string, string>;
  requestsFile: string;
  variants: HttpVariant[];
  /** Headers of every request that does not name them itself, such as the key of an API. Names in lower case. */
  headers: Record<string, string>;
  ignore: HttpIgnore;
  limits: HttpLimits;
}

export type SideName = "source" | "candidate";

function insidePath(dir: string, given: string, field: string): string {
  if (isAbsolute(given)) throw new HttpUsageError(`${field}: use a path relative to the configuration folder, not ${given}`);
  const rel = insideRel(dir, given);
  if (rel === undefined) throw new HttpUsageError(`${field}: ${given} is outside the configuration folder`);
  return rel;
}

/** Throws unless `rel` exists below `dir` as a real folder or file, with no link on the way. */
function realPath(dir: string, rel: string, field: string): void {
  let at = dir;
  const parts = rel.split("/").filter((p) => p !== "");
  for (const [i, part] of parts.entries()) {
    at = resolve(at, part);
    let st;
    try {
      st = lstatSync(at);
    } catch {
      throw new HttpUsageError(`${field}: ${rel} does not exist`);
    }
    if (!st.isDirectory() && !(st.isFile() && i === parts.length - 1)) throw new HttpUsageError(`${field}: ${rel} must be a real folder or file, not a link`);
  }
}

/** The path that is asked until the server answers; a full address is accepted for its path. */
function readyPath(given: string, field: string): string {
  if (given.startsWith("/")) return requestPath(given, field);
  const m = /^http:\/\/[^/?#]+(\/[^#]*)?/.exec(given);
  if (m === null) throw new HttpUsageError(`${field}: use a path such as /health`);
  return requestPath(m[1] ?? "/", field);
}

function side(dir: string, s: z.infer<typeof sideShape>, field: SideName, ready: string, fresh: readonly string[]): HttpSide {
  const cwd = s.cwd === undefined ? "" : insidePath(dir, s.cwd, `${field}.cwd`);
  if (cwd !== "" && !fresh.some((f) => cwd === f || cwd.startsWith(f + "/")))
    throw new HttpUsageError(`${field}.cwd: name a folder inside one of the fresh folders, because the server runs in a copy of them`);
  const usesPort = [...s.run, ...Object.values(s.env ?? {})].some((w) => w.includes("{port}"));
  if (!usesPort && s.port === undefined)
    throw new HttpUsageError(`${field}: the server has to listen on the port that REWA picks. Write {port} where the server reads its port, for example "env": {"PORT": "{port}"} or "--port", "{port}" in run. When the port is written in the code, add "port": 3000 with that number`);
  return {
    run: s.run,
    env: s.env ?? {},
    ...(s.build ? { build: s.build } : {}),
    cwd,
    ready: readyPath(s.ready ?? ready, `${field}.ready`),
    ...(s.port === undefined ? {} : { port: s.port }),
  };
}

/** A side as a variant starts it; the side itself without one. */
export function startedAs(config: Pick<HttpConfig, "source" | "candidate" | "variants">, name: SideName, variant?: string): HttpSide {
  const v = config.variants.find((x) => x.name === variant);
  return v === undefined ? config[name] : { ...config[name], run: [...config[name].run, ...v.args], env: { ...config[name].env, ...v.env } };
}
/** The side itself and the side as each variant starts it. */
export const allStarts = (config: Pick<HttpConfig, "source" | "candidate" | "variants">, name: SideName): HttpSide[] => [undefined, ...config.variants.map((v) => v.name)].map((v) => startedAs(config, name, v));

/** Text of a JSON file without the byte order mark that Windows editors put in front. */
const withoutMark = (text: string): string => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

/** Reads and checks a `rewa.http/1` file. Throws HttpUsageError (exit 2). `newRequests`: the requests file is still to be written. */
export function loadHttpConfig(path: string, { newRequests = false } = {}): HttpConfig {
  const file = resolve(path);
  const dir = dirname(file);
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    throw new HttpUsageError(`cannot read the configuration ${file}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(withoutMark(bytes.toString("utf8")));
  } catch (e) {
    throw new HttpUsageError(`${file} is not JSON: ${(e as Error).message}`);
  }
  const parsed = configShape.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `/${i.path.join("/")}: ${i.message}`).join("; ");
    throw new HttpUsageError(`${file} is not a ${HTTP_SCHEMA} configuration: ${issues}. A complete one: ${exampleHttpConfig(dir)}`);
  }
  const c = parsed.data;
  const fresh: string[] = [];
  for (const [i, f] of (c.fresh ?? []).entries()) {
    const rel = insidePath(dir, f, `fresh[${i}]`);
    if (rel === "") throw new HttpUsageError(`fresh[${i}]: name a folder below the configuration folder, not the folder itself`);
    realPath(dir, rel, `fresh[${i}]`);
    if (fresh.some((x) => x === rel || x.startsWith(rel + "/") || rel.startsWith(x + "/"))) throw new HttpUsageError(`fresh[${i}]: ${rel} overlaps another entry`);
    fresh.push(rel);
  }
  const requestsAt = (given: string, field: string): string => {
    const at = resolve(dir, insidePath(dir, given, field));
    const st = lstatSync(at, { throwIfNoEntry: false });
    if (st === undefined && !newRequests) throw new HttpUsageError(`${field}: ${given} does not exist. Write one request per line, for example ${EXAMPLE_REQUEST}, or make the file with rewa http capture or rewa http import`);
    if (st !== undefined && !st.isFile()) throw new HttpUsageError(`${field}: ${given} must be a file, not a link or a folder`);
    if (st !== undefined && st.size > REQUESTS_FILE_MAX) throw new HttpUsageError(`${field}: ${given} is larger than 32 MiB`);
    return at;
  };
  const requestsFile = requestsAt(c.requests, "requests");
  const variants = (c.variants ?? []).map((v, i): HttpVariant => ({ name: v.name, args: v.args ?? [], env: v.env ?? {}, requestsFile: v.requests === undefined ? requestsFile : requestsAt(v.requests, `variants[${i}].requests`) }));
  const twice = variants.find((v, i) => variants.findIndex((x) => x.name === v.name) < i);
  if (twice !== undefined) throw new HttpUsageError(`variants: two of them have the name ${twice.name}. Give each one a name of its own`);
  const ready = c.ready ?? "/";
  const ignore = c.ignore ?? {};
  const outgoing = c.outgoing ?? {};
  for (const [field, s] of [["source", c.source], ["candidate", c.candidate]] as const) {
    const told = [...s.run, ...Object.values(s.env ?? {})].flatMap((w) => [...w.matchAll(/\{outgoing:([^}]*)\}/g)].map((m) => m[1]!));
    for (const name of told) if (!Object.hasOwn(outgoing, name)) throw new HttpUsageError(`${field}: {outgoing:${name}} names no service. Add its real address, such as "outgoing": {${JSON.stringify(name)}: "http://127.0.0.1:5000"}`);
    for (const name of Object.keys(outgoing)) if (!told.includes(name)) throw new HttpUsageError(`${field}: this server does not know the address that REWA uses for ${name}, so it would ask the real service. Write {outgoing:${name}} where the server reads that address, for example "env": {"${name.toUpperCase().replace(/-/g, "_")}_URL": "{outgoing:${name}}"}`);
  }
  return {
    file,
    dir,
    bytes,
    source: side(dir, c.source, "source", ready, fresh),
    candidate: side(dir, c.candidate, "candidate", ready, fresh),
    passEnv: [...new Set(c.passEnv ?? [])],
    fresh,
    ...(c.reset === undefined ? {} : { reset: c.reset }),
    outgoing,
    requestsFile,
    variants,
    headers: headersOf(c.headers ?? {}, "headers"),
    ignore: { headers: (ignore.headers ?? []).map((h) => h.toLowerCase()), json: ignore.json ?? [], files: ignore.files ?? [], bodies: ignore.bodies ?? [], extra: ignore.extra ?? [] },
    limits: { ...DEFAULT_HTTP_LIMITS, ...(c.limits ?? {}) },
  };
}

/** An id in a path, or a saved value. */
const ID = /\{\{[^}]*\}\}|(?<=\/)(?:\d+|[0-9a-f-]{12,})(?=\/|$)/gi;
/** `PUT /posts/*`: what the server's own table of routes holds. */
export const routeOf = (r: Pick<HttpRequest, "method" | "path">): string => `${r.method} ${r.path.split("?")[0]!.replace(ID, "*")}`;

/** Whether a method only reads. */
export const isSafe = (method: string): boolean => ["GET", "HEAD", "OPTIONS"].includes(method);

/** Percent-encoding for a path or a query; half of a surrogate pair becomes the replacement character. */
export const escapeText = (s: string): string => encodeURIComponent(s.replace(/\p{Surrogate}/gu, "\ufffd"));

export const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;

/** `path` as it goes over the wire: what the caller escaped stays, a space or a letter outside ASCII is escaped. */
export function requestPath(path: string, field: string): string {
  if (!/^(?:\/|\{\{)/.test(path) && path !== "*") throw new HttpUsageError(`${field}: the path must start with /, not ${JSON.stringify(path.slice(0, 80))}`);
  if (/[\u0000-\u001f\u007f]/.test(path)) throw new HttpUsageError(`${field}: the path holds a control character`);
  const [bare] = path.split("#");
  return bare!.replace(/\{\{.*?\}\}|[^\u0021-\u007e]+|["<>\\^`{|}]/gu, (m) => (m.startsWith("{{") ? m : escapeText(m)));
}

/** The name in `{etag}`, in a path or a header: such a text goes out as it is, and as a rule `{{etag}}` was meant. */
export function singleBraced(r: Pick<HttpRequest, "path" | "headers">): string | undefined {
  const path = r.path.replace(/%7b/gi, "{").replace(/%7d/gi, "}");
  return [path, ...Object.values(r.headers).flat()].flatMap((t) => /(?<!\{)\{([A-Za-z_][\w-]*)\}(?!\})/.exec(t)?.[1] ?? [])[0];
}

/** Every text of a request in which `{{name}}` may stand. */
function textsOf(r: HttpRequest): string[] {
  const out = [r.path, ...Object.values(r.headers), ...Object.values(r.twice ?? {}).flat(), r.raw ?? ""];
  const visit = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(visit);
    else if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) [k, x].forEach(visit);
  };
  if (r.body !== undefined) visit("json" in r.body ? r.body.json : "text" in r.body ? r.body.text : undefined);
  return out;
}

/** The `{{names}}` a request uses. */
export function placeholders(r: HttpRequest): string[] {
  return [...new Set(textsOf(r).flatMap((t) => [...t.matchAll(PLACEHOLDER)].map((m) => m[1]!)))];
}

/** Checks headers and writes their names in lower case. Of a list it gives the first value. */
function headersOf(given: Record<string, string | string[]>, where: string): Record<string, string> {
  for (const [name, value] of Object.entries(given)) {
    try {
      validateHeaderName(name);
      for (const v of [value].flat()) validateHeaderValue(name, v);
    } catch {
      throw new HttpUsageError(`${where}: the header ${JSON.stringify(name)} holds a character that HTTP does not allow`);
    }
  }
  return Object.fromEntries(Object.entries(given).map(([n, v]) => [n.toLowerCase(), [v].flat()[0]!]));
}

/** What a request holds besides its bytes. */
const BESIDE_RAW = ["method", "path", "headers", "json", "text", "base64"] as const;

/** Reads one line of the requests file; `where` names it in an error. */
export function parseRequest(line: string, where: string): HttpRequest {
  let raw: unknown;
  try {
    raw = parseExact(line);
  } catch (e) {
    throw new HttpUsageError(`${where} is not JSON: ${(e as Error).message}`);
  }
  const r = requestShape.safeParse(raw);
  if (!r.success) throw new HttpUsageError(`${where}: ${r.error.issues.map((x) => `/${x.path.join("/")}: ${x.message}`).join("; ")}. A complete line: ${EXAMPLE_REQUEST}`);
  const d = r.data;
  const bodies = (["json", "text", "base64"] as const).filter((k) => Object.hasOwn(raw as object, k));
  if (bodies.length > 1) throw new HttpUsageError(`${where}: give one body, not ${bodies.join(" and ")}`);
  const more = { save: d.save ?? {}, restart: d.restart ?? false, session: d.session ?? "" };
  if (d.raw !== undefined) {
    const beside = BESIDE_RAW.filter((k) => Object.hasOwn(raw as object, k));
    if (beside.length > 0) throw new HttpUsageError(`${where}: raw holds the whole request, so take out ${beside.join(" and ")}`);
    const line = d.raw.split(/\r?\n/)[0]!;
    const [word = "", target = "/"] = line.split(" ");
    return { name: d.name ?? (line.slice(0, 100) || "raw"), method: word.toUpperCase(), path: target, headers: {}, raw: d.raw, ...more };
  }
  const method = (d.method ?? (bodies.length === 0 ? "GET" : "POST")).toUpperCase();
  if (method === "CONNECT") throw new HttpUsageError(`${where}: CONNECT opens a tunnel and has no answer to compare`);
  const headers = headersOf(d.headers ?? {}, where);
  for (const [name, from] of Object.entries(d.save ?? {})) {
    if (!from.startsWith("match:")) continue;
    try {
      new RegExp(from.slice(6));
    } catch (e) {
      throw new HttpUsageError(`${where}: save ${name}: ${(e as Error).message}`);
    }
  }
  if (d.base64 !== undefined && !/^[A-Za-z0-9+/\s]*={0,2}\s*$/.test(d.base64)) throw new HttpUsageError(`${where}: base64 holds other characters`);
  const path = requestPath(d.path!, where);
  const again = Object.fromEntries(Object.entries(d.headers ?? {}).flatMap(([n, v]) => (Array.isArray(v) && v.length > 1 ? [[n.toLowerCase(), v.slice(1)]] : [])));
  return {
    name: d.name ?? `${method} ${path}`,
    method,
    path,
    headers,
    ...(Object.keys(again).length === 0 ? {} : { twice: again }),
    ...(bodies[0] === undefined ? {} : { body: { [bodies[0]]: d[bodies[0]] } as RequestBody }),
    ...more,
  };
}

/** Reads all requests: those of the configuration, then those of each variant with its name in front. */
export function loadRequests(config: Pick<HttpConfig, "requestsFile"> & Partial<Pick<HttpConfig, "headers" | "variants">>): HttpRequest[] {
  const variants = config.variants ?? [];
  const own = readRequests(config.requestsFile, config.headers);
  const mixed = own.find((r) => variants.some((v) => v.name === r.session));
  if (mixed !== undefined) throw new HttpUsageError(`${mixed.name}: its session ${mixed.session} has the name of a variant. Give one of them another name`);
  const all = [...own, ...variants.flatMap((v) => readRequests(v.requestsFile, config.headers).map((r): HttpRequest => ({ ...r, name: `${v.name}: ${r.name}`, session: r.session === "" ? v.name : `${v.name}: ${r.session}`, variant: v.name })))];
  if (all.length > MAX_REQUESTS) throw new HttpUsageError(`the requests files hold more than ${MAX_REQUESTS} requests together`);
  return all;
}

/** Reads one file with one JSON object per line. Blank lines and lines that start with `//` or `#` are skipped. */
function readRequests(file: string, headers?: Record<string, string>): HttpRequest[] {
  const text = withoutMark(readFileSync(file, "utf8"));
  const out: HttpRequest[] = [];
  const used = new Set<string>();
  const saved = new Set<string>();
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (/^\s*(?:$|\/\/|#)/.test(line)) continue;
    const where = `requests line ${i + 1}`;
    const r = parseRequest(line, where);
    for (const name of placeholders(r))
      if (!saved.has(name)) throw new HttpUsageError(`${where}: {{${name}}} is used before a request saves it. Add "save": {"${name}": "/id"} to the request whose answer holds it`);
    let name = r.name;
    for (let n = 2; used.has(name); n++) name = `${r.name} #${n}`;
    used.add(name);
    for (const s of Object.keys(r.save)) saved.add(s);
    out.push({ ...r, name, headers: r.raw === undefined ? { ...headers, ...r.headers } : {} });
    if (out.length > MAX_REQUESTS) throw new HttpUsageError(`the requests file holds more than ${MAX_REQUESTS} requests`);
  }
  if (out.length === 0) throw new HttpUsageError(`the requests file holds no requests. A complete line: ${EXAMPLE_REQUEST}`);
  return out;
}

/** Names in `ignore.bodies` that no request has: the exception would silently do nothing. */
export function unknownBodies(config: Pick<HttpConfig, "ignore">, requests: readonly HttpRequest[]): string[] {
  return config.ignore.bodies.filter((b) => !requests.some((r) => r.name === b));
}
