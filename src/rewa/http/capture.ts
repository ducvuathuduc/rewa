// `rewa http capture`: a proxy in front of the original. What a browser, an
// app or a test suite sends through it becomes the requests file.
//
// An id, a token or a cookie that an answer gave is another one in every run.
// So the request that got it saves it, and the later requests name it.

import { existsSync, writeFileSync } from "node:fs";
import { type IncomingMessage, type ServerResponse, createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isUtf8 } from "node:buffer";
import { type Socket, connect as tcpConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { AppRefusal } from "../app/snapshot.js";
import { ExactNumber, parseExact } from "../exact-json.js";
import type { Answer } from "./client.js";
import { header, readBody } from "./compare.js";
import { type HttpRequest, HttpUsageError, type RequestBody } from "./config.js";
import { isSafe } from "./extra.js";
import { type Json, JsonNumber, JsonObject, jsonText, parseJson, pathStep } from "./json.js";
import { fromHtml } from "./run.js";
import { answers } from "./servers.js";

/** Bytes of one body that are kept. */
const BODY_KEEP = 32 * 1_048_576;
/** Values of one answer that are remembered. */
const LEAVES = 5_000;
/** The same reading request is kept this often while nothing is written. */
const REPEATS = 3;
const WRITE_EVERY_MS = 500;

/** A request as it came in. */
export interface RawRequest {
  method: string;
  path: string;
  /** Header lines as received, names in lower case. */
  headers: readonly (readonly [string, string])[];
  body: Buffer;
}

interface Entry {
  request: HttpRequest;
  /** Its answer came: it belongs into the file. */
  done: boolean;
}

/** A value that an answer gave. */
interface Value {
  by: Entry;
  /** Where the answer holds it, as in `save`. */
  from: string;
  key: string;
  /** Its name, once a later request uses it. */
  name?: string;
}

/** Headers of the connection, and those that a browser adds by itself. */
const NOT_KEPT = new Set([
  "host", "connection", "keep-alive", "proxy-connection", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "content-length", "expect",
  "accept-encoding", "accept-language", "user-agent", "referer", "dnt", "pragma", "cache-control", "if-none-match", "if-modified-since", "priority", "upgrade-insecure-requests", "cookie",
]);
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);

/** Words and numbers such as `my-first-post-2024`, or a date. */
const READABLE = /^(?:[a-z]+(?:[-_.~:/=+](?:[a-z]+|\d+))*|\d{4}-\d\d-\d\d.*)$/i;
/** A text that nobody types: the server made it, and it is another one in the next run. */
const isToken = (s: string): boolean => s.length >= 12 && s.length <= 4_096 && /\d/.test(s) && /[a-z]/i.test(s) && /^[\w.~+/=:-]+$/.test(s) && !READABLE.test(s);
/** A key that says "the id" and not of what. */
const PLAIN_ID = /^_?(?:id|uuid|guid|key|slug|code|number)$/;
const isIdKey = (key: string): boolean => /^(?:_?id|uuid|guid|key|slug|code|number|token|.*(?:_id|Id|ID|_token|Token))$/.test(key);

/** `posts` is `post`, `categories` is `category`. */
export const singular = (s: string): string => (/ies$/.test(s) ? `${s.slice(0, -3)}y` : /[^s]s$/.test(s) && s.length > 3 ? s.slice(0, -1) : s);
const words = (path: string): string[] => path.split(/[?#]/)[0]!.split("/").filter((w) => /^[a-z][\w-]*$/i.test(w) && !/^v\d+$/.test(w));

/** The conversation so far: requests in the order in which they came in, and the values their answers gave. */
export class Tape {
  private readonly entries: Entry[] = [];
  private readonly values = new Map<string, Value[]>();
  private readonly names = new Set<string>();
  /** Reading requests since the last one that may have changed something. */
  private recent = new Map<string, { answers: Set<string>; n: number }>();
  /** Notes for the person, each once. */
  readonly notes = new Set<string>();
  repeats = 0;

  /** `ownHosts`: addresses of the proxy, whose Origin header means "the same site". */
  constructor(private readonly ownHosts: readonly string[] = []) {}

  add(raw: RawRequest): Entry {
    const entry: Entry = { done: false, request: { name: "", method: raw.method, path: this.path(raw.path), headers: this.headers(raw), save: {}, restart: false, session: "" } };
    const body = this.body(raw);
    if (body !== undefined) entry.request.body = body;
    const type = entry.request.headers["content-type"];
    if (body === undefined || ("json" in body && /^application\/json(?:;\s*charset=utf-8)?$/i.test(type ?? ""))) delete entry.request.headers["content-type"];
    this.entries.push(entry);
    return entry;
  }

  /** The answer to a request that `add` gave. */
  finish(entry: Entry, raw: RawRequest, a: Answer): void {
    if (isSafe(raw.method)) {
      const key = JSON.stringify([raw.method, entry.request.path, entry.request.headers]);
      const seen = this.recent.get(key) ?? { answers: new Set<string>(), n: 0 };
      const answer = `${a.status} ${a.body.toString("base64")}`;
      this.recent.set(key, seen);
      if (seen.answers.has(answer) || seen.n >= REPEATS) {
        this.repeats++;
        this.entries.splice(this.entries.indexOf(entry), 1);
        return;
      }
      seen.answers.add(answer);
      seen.n++;
    } else this.recent = new Map();
    entry.done = true;
    // The language of the client only counts where the answer depends on it.
    const language = raw.headers.find(([n]) => n === "accept-language")?.[1];
    if (language !== undefined && (header(a, "content-language") !== undefined || /accept-language/i.test(header(a, "vary") ?? ""))) entry.request.headers["accept-language"] = language;
    if (a.status < 400) this.learn(entry, a);
  }

  /** The finished requests, ready for the file. */
  requests(): HttpRequest[] {
    return this.entries.filter((e) => e.done).map((e) => e.request);
  }

  // -------------------------------------------------------------------------
  // What an answer gives

  private learn(by: Entry, a: Answer): void {
    const writes = !isSafe(by.request.method);
    const add = (text: string, from: string, key: string): void => {
      const known = this.values.get(text);
      if (known === undefined) this.values.set(text, [{ by, from, key }]);
      // A short number is the id of many things; a long text is one thing only.
      else if (!isToken(text) && known.length < 50) known.push({ by, from, key });
    };
    for (const [n, v] of a.headers) {
      if (n === "set-cookie") {
        const [pair] = v.split(";");
        const at = pair!.indexOf("=");
        const [name, value] = [pair!.slice(0, at).trim(), pair!.slice(at + 1).trim()];
        if (value !== "") this.values.set(`cookie ${name}=${value}`, [{ by, from: `cookie:${name}`, key: name }]);
        if (isToken(value)) add(value, `cookie:${name}`, name);
      } else if (n === "location" && writes) {
        const path = v.replace(/^https?:\/\/[^/?#]+/, "");
        if (path.split("/").some((s) => /^\d+$/.test(s) || isToken(s))) add(`location ${path}`, "header:location", "location");
      } else if (n === "etag" || (isToken(v) && !/^(?:date|expires|last-modified|location|server|via|content-.*)$/.test(n))) add(v, `header:${n}`, n);
    }
    const body = readBody(a);
    if ("json" in body) this.leaves(body.json, "", "", (v, path, key) => {
      if (v instanceof JsonNumber ? writes && isIdKey(key) && /^\d+$/.test(v.token) : isToken(v) || (writes && isIdKey(key) && /\d/.test(v) && v.length <= 200)) add(v instanceof JsonNumber ? v.token : v, path, key);
    });
    else if ("text" in body && /html/.test(header(a, "content-type") ?? ""))
      // Hidden fields of a form, such as the mark against forged requests.
      for (const [tag] of body.text.matchAll(/<(?:input|meta)\b[^>]*>/gi)) {
        const name = /\bname=["']([^"']+)["']/i.exec(tag)?.[1];
        const value = /\b(?:value|content)=["']([^"']+)["']/i.exec(tag);
        if (name === undefined || value === null || !isToken(fromHtml(value[1]!))) continue;
        const first = tag.indexOf(value[0]) > tag.search(/\bname=/i);
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        add(fromHtml(value[1]!), first ? `match:name=["']${escaped}["'][^>]*(?:value|content)=["']([^"']+)` : `match:(?:value|content)=["']([^"']+)["'][^>]*name=["']${escaped}["']`, name);
      }
  }

  private leaves(v: Json, path: string, key: string, tell: (v: string | JsonNumber, path: string, key: string) => void, left = { n: LEAVES }): void {
    if (left.n-- <= 0) return;
    if (typeof v === "string" || v instanceof JsonNumber) tell(v, path, key);
    else if (Array.isArray(v)) v.forEach((x, i) => this.leaves(x, path + pathStep(i), key, tell, left));
    else if (v instanceof JsonObject) for (const [k, x] of v.map) this.leaves(x, path + pathStep(k), k, tell, left);
  }

  // -------------------------------------------------------------------------
  // What a later request uses

  /** `{{name}}` for a value that an earlier answer gave. `near`: words that say what it is an id of. */
  private use(text: string, near: readonly string[], isId: boolean): string | undefined {
    if (!isToken(text) && !isId) return undefined;
    const known = this.values.get(text);
    if (known === undefined) return undefined;
    if (isToken(text)) return this.named(known[0]!);
    const word = (w: string): string => singular(w).toLowerCase();
    const wanted = near.map(word);
    const latest = [...known].reverse();
    const is = (v: Value): string => word(this.noun(v.key, v.by.request.path)[0] ?? "");
    // The id of what a request made comes before a `postId` in some other answer.
    const best = latest.find((v) => PLAIN_ID.test(v.key) && wanted.includes(is(v))) ?? latest.find((v) => wanted.includes(is(v))) ?? latest.find((v) => PLAIN_ID.test(v.key) && words(v.by.request.path).some((w) => wanted.includes(word(w))));
    return best === undefined ? undefined : this.named(best);
  }

  private named(v: Value): string {
    if (v.name === undefined) {
      const of = words(v.by.request.path).at(-1);
      const base = (PLAIN_ID.test(v.key) && of !== undefined ? `${singular(of)}_id` : v.key).replace(/\W+/g, "_").replace(/^(?=\d)/, "_").slice(0, 50);
      let name = base;
      for (let n = 2; this.names.has(name); n++) name = `${base}_${n}`;
      this.names.add(name);
      v.name = name;
      v.by.request.save[name] = v.from;
    }
    return `{{${v.name}}}`;
  }

  private path(path: string): string {
    const [bare, query] = path.split(/\?(.*)/s) as [string, string?];
    const parts = bare.split("/");
    const plain = (s: string): string => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    const filled = parts.map((s, i) => (i === 0 || s === "" ? s : (this.use(plain(s), parts.slice(i - 1, i), true) ?? s))).join("/");
    const whole = filled === bare ? this.values.get(`location ${path}`)?.[0] : undefined;
    if (whole !== undefined) return this.named(whole);
    return query === undefined ? filled : `${filled}?${this.pairs(query, bare)}`;
  }

  /** What the value of `key` is an id of: `postId` names a post, and `id` what the path names. */
  private noun(key: string, path: string): string[] {
    const own = PLAIN_ID.test(key) ? "" : key.replace(/_?(?:id|uuid|key)$/i, "");
    return own === "" ? words(path).slice(-1) : [own];
  }

  /** `a=1&b=2`, of a query or a form. */
  private pairs(text: string, path: string): string {
    return text.split("&").map((p) => {
      const [k, v] = p.split(/=(.*)/s) as [string, string?];
      if (v === undefined) return p;
      let plain = v;
      try {
        plain = decodeURIComponent(v.replaceAll("+", " "));
      } catch {
        // Kept as it was sent.
      }
      const name = this.use(plain, this.noun(k, path), isIdKey(k));
      return name === undefined ? p : `${k}=${name}`;
    }).join("&");
  }

  private headers(raw: RawRequest): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [n, v] of raw.headers) {
      if (NOT_KEPT.has(n) || n.startsWith("sec-") || (n === "accept" && v === "*/*")) continue;
      if (n === "origin" && this.ownHosts.some((h) => v.toLowerCase() === `http://${h}`)) continue;
      const filled = v.split(" ").map((w) => this.use(w, [], false) ?? w).join(" ");
      if (n === "authorization" && filled === v && !/^basic /i.test(v)) this.notes.add("The header authorization holds a value that no answer gave. It stands in the file as it was sent: do not share the file when that value is secret. A login that goes through this address is saved by name instead.");
      out[n] = out[n] === undefined ? filled : `${out[n]}, ${filled}`;
    }
    const cookies = raw.headers.filter(([n]) => n === "cookie").flatMap(([, v]) => v.split(";").map((c) => c.trim()).filter((c) => c !== ""));
    const known = cookies.flatMap((c) => {
      const v = this.values.get(`cookie ${c}`)?.[0];
      if (v === undefined) this.notes.add(`The cookie ${c.split("=")[0]} was set before the capture began, so it is left out. When the server needs it, log out and in again through this address.`);
      return v === undefined ? [] : [`${v.key}=${this.named(v)}`];
    });
    if (known.length > 0) out.cookie = known.join("; ");
    return out;
  }

  private body(raw: RawRequest): RequestBody | undefined {
    const { body } = raw;
    if (body.length === 0) return undefined;
    const type = raw.headers.find(([n]) => n === "content-type")?.[1] ?? "";
    if (raw.headers.some(([n]) => n === "content-encoding") || !isUtf8(body) || body.includes(0)) return { base64: body.toString("base64") };
    const text = body.toString("utf8");
    if (/^application\/x-www-form-urlencoded\b/i.test(type)) return { text: this.pairs(text, raw.path) };
    if (/[/+]json\b/i.test(type)) {
      try {
        const json = parseExact(text);
        // A key that stands twice, or in an order that JavaScript changes, is kept as text.
        const exact = parseJson(text);
        if (JSON.stringify(json) === jsonText(exact, false) && !repeats(exact)) return { json: this.fill(json, "", raw.path) };
      } catch {
        // Broken JSON is sent as it was.
      }
    }
    return { text };
  }

  private fill(v: unknown, key: string, path: string): unknown {
    if (typeof v === "string" || v instanceof ExactNumber) return this.use(v instanceof ExactNumber ? v.token : v, this.noun(key, path), isIdKey(key)) ?? v;
    if (Array.isArray(v)) return v.map((x) => this.fill(x, key, path));
    if (v === null || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.fill(x, k, path)]));
  }
}

/** Whether an object somewhere in it has a key twice. */
const repeats = (v: Json): boolean => (Array.isArray(v) ? v.some(repeats) : v instanceof JsonObject && (v.repeated.length > 0 || [...v.map.values()].some(repeats)));

/** One line of the requests file. */
export function requestLine(r: HttpRequest): string {
  const { name, method, path, headers, body, save, restart, session } = r;
  return JSON.stringify({
    ...(name === "" || name === `${method} ${path}` ? {} : { name }),
    ...(method === "GET" && body === undefined ? {} : { method }),
    path,
    ...(Object.keys(headers).length === 0 ? {} : { headers }),
    ...(body ?? {}),
    ...(Object.keys(save).length === 0 ? {} : { save }),
    ...(restart ? { restart } : {}),
    ...(session === "" ? {} : { session }),
  });
}

// ---------------------------------------------------------------------------
// The proxy

export interface CaptureOptions {
  /** Address of the original, such as http://127.0.0.1:3000. */
  to: string;
  /** Port of the proxy; 0 picks a free one. */
  listen: number;
  out: string;
  /** Gets one line per request. */
  log?: (line: string) => void;
}

export interface CaptureSummary {
  file: string;
  requests: number;
  /** Readings that came again with nothing new, and are not in the file. */
  repeats: number;
  notes: string[];
}

export interface Capture {
  /** Address to use instead of the original's. */
  url: string;
  /** Ends the proxy and writes the file a last time. */
  stop(): Promise<CaptureSummary>;
}

function targetOf(to: string): URL {
  let url: URL;
  try {
    url = new URL(/^\d+$/.test(to) ? `http://127.0.0.1:${to}` : /^https?:/.test(to) ? to : `http://${to}`);
  } catch {
    throw new HttpUsageError(`--to: ${to} is no address. Write it like http://127.0.0.1:3000`);
  }
  if ((url.pathname !== "/" && url.pathname !== "") || url.search !== "") throw new HttpUsageError(`--to: give the address without a path: ${url.origin}`);
  return url;
}

const isLocal = (host: string): boolean => /^(?:localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i.test(host);
const pairsOf = (raw: readonly string[]): [string, string][] => raw.flatMap((x, i): [string, string][] => (i % 2 === 0 ? [[x, raw[i + 1]!]] : []));

/** Starts the proxy. Throws HttpUsageError or AppRefusal when it cannot work. */
export async function startCapture(o: CaptureOptions): Promise<Capture> {
  const target = targetOf(o.to);
  const secure = target.protocol === "https:";
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const port = Number(target.port || (secure ? 443 : 80));
  if (existsSync(o.out)) throw new HttpUsageError(`${o.out} exists already. Name another file with --out, or remove it first`);
  if (!(await answers(host, port, 3_000))) throw new AppRefusal(`nothing answers at ${target.origin}. Start the original there first, then run this command again`);
  try {
    // Fails now and not after an hour of clicking.
    writeFileSync(o.out, "", { flag: "wx" });
  } catch (e) {
    throw new HttpUsageError(`cannot write ${o.out}: ${(e as Error).message}`);
  }

  const own: string[] = [];
  const tape = new Tape(own);
  const local = isLocal(host);
  let writing: NodeJS.Timeout | undefined;
  const write = (): void => {
    clearTimeout(writing);
    writing = undefined;
    writeFileSync(o.out, tape.requests().map((r) => `${requestLine(r)}\n`).join(""));
  };
  const say = (method: string, path: string, what: string | number): void => o.log?.(`${method} ${path.length > 120 ? `${path.slice(0, 120)}...` : path}   ${what}`);

  const pass = (req: IncomingMessage, res: ServerResponse): void => {
    const method = req.method ?? "GET";
    const path = req.url ?? "/";
    const sent: Buffer[] = [];
    let entry: Entry | undefined;
    const raw = (): RawRequest => ({ method, path, headers: pairsOf(req.rawHeaders).map(([n, v]) => [n.toLowerCase(), v] as const), body: Buffer.concat(sent) });
    // Without this header the answer comes as plain text, and REWA can read it on the way.
    const headers = pairsOf(req.rawHeaders).filter(([n]) => !HOP.has(n.toLowerCase()) && !["accept-encoding", "expect"].includes(n.toLowerCase()) && (local || n.toLowerCase() !== "host"));
    if (!local) headers.push(["Host", target.host]);
    if (req.headers["transfer-encoding"] !== undefined) headers.push(["Transfer-Encoding", "chunked"]);
    const at = Date.now();
    const out = (secure ? httpsRequest : httpRequest)({ host, port, method, path, headers: headers.flat() as never, setHost: false, agent: false, ...(secure && local ? { rejectUnauthorized: false } : {}) });
    req.on("data", (d: Buffer) => sent.push(d));
    req.on("end", () => (entry = tape.add(raw())));
    req.pipe(out);
    out.on("response", (got) => {
      const back = pairsOf(got.rawHeaders).filter(([n]) => !HOP.has(n.toLowerCase())).map(([n, v]) => [n, /^location$/i.test(n) && v.startsWith(target.origin) ? `${url}${v.slice(target.origin.length)}` : v]);
      res.writeHead(got.statusCode!, got.statusMessage, back.flat());
      const kept: Buffer[] = [];
      let size = 0;
      const events = String(got.headers["content-type"] ?? "").startsWith("text/event-stream");
      let over = false;
      const finish = (): void => {
        if (entry === undefined || over) return;
        over = true;
        const answer: Answer = { status: got.statusCode!, statusText: got.statusMessage ?? "", headers: pairsOf(got.rawHeaders).map(([n, v]) => [n.toLowerCase(), v]), body: Buffer.concat(kept), at, ms: Date.now() - at };
        tape.finish(entry, raw(), answer);
        say(method, path, got.statusCode!);
        writing ??= setTimeout(write, WRITE_EVERY_MS);
      };
      // An event stream has no end to wait for.
      if (events) {
        res.flushHeaders();
        finish();
      }
      got.on("data", (d: Buffer) => {
        if (!events && (size += d.length) <= BODY_KEEP) kept.push(d);
      });
      got.on("end", finish);
      got.on("error", () => res.destroy());
      got.pipe(res);
    });
    out.on("upgrade", (_got, socket) => socket.destroy());
    out.on("error", (e) => {
      if (res.headersSent || res.destroyed) return void res.destroy();
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8" }).end(`REWA got no answer from ${target.origin}: ${e.message}\n`);
      say(method, path, `no answer from ${target.origin} (${e.message}), not recorded`);
    });
    res.on("close", () => out.destroy());
  };

  const server = createServer({ maxHeaderSize: 262_144, requestTimeout: 0 }, pass);
  server.on("clientError", (_e, socket) => socket.destroy());
  server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
    tape.notes.add(`${req.url} is a WebSocket. It was passed on and is not in the file: test it with another tool.`);
    const to = secure ? tlsConnect({ host, port, rejectUnauthorized: !local }) : tcpConnect({ host, port });
    const start = `${req.method} ${req.url} HTTP/1.1\r\n${pairsOf(req.rawHeaders).map(([n, v]) => `${n}: ${v}\r\n`).join("")}\r\n`;
    to.write(start);
    to.write(head);
    to.pipe(socket).pipe(to);
    to.on("error", () => socket.destroy());
    socket.on("error", () => to.destroy());
  });
  // On both loopback addresses: "localhost" is one of them on one computer and the other on the next.
  await new Promise<void>((done, fail) => {
    server.once("error", (e: NodeJS.ErrnoException) => fail(new AppRefusal(e.code === "EADDRINUSE" ? `port ${o.listen} is already in use. Choose another one with --listen` : `cannot listen on port ${o.listen}: ${e.message}`)));
    server.listen({ port: o.listen, host: "127.0.0.1" }, done);
  });
  const at = (server.address() as { port: number }).port;
  const url = `http://localhost:${at}`;
  const second = createServer({ maxHeaderSize: 262_144, requestTimeout: 0 }, pass);
  for (const event of ["clientError", "upgrade"] as const) for (const f of server.listeners(event)) second.on(event, f as never);
  await new Promise<void>((done) => second.once("error", () => done()).listen({ port: at, host: "::1" }, done));
  own.push(`localhost:${at}`, `127.0.0.1:${at}`, `[::1]:${at}`);

  return {
    url,
    async stop() {
      const closed = [server, second].filter((s) => s.listening).map((s) => new Promise<void>((done) => s.close(() => done())));
      for (const s of [server, second]) s.closeAllConnections();
      await Promise.all(closed);
      write();
      return { file: o.out, requests: tape.requests().length, repeats: tape.repeats, notes: [...tape.notes] };
    },
  };
}
