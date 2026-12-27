// What a server asks of other services. The original does it once for real,
// through a small proxy that keeps each request with its answer. From then on
// nobody asks the services again: every later run, of either version, gets the
// stored answers, and what it asks is compared.
//
// A server learns the address of the proxy where it reads the address of the
// service: {outgoing:prices} in its variables or its command.

import { type Server, createServer } from "node:http";
import { isUtf8 } from "node:buffer";
import { maskText } from "./changing.js";
import type { Answer } from "./client.js";
import type { HttpConfig, HttpSide } from "./config.js";
import { JsonError, parseJson } from "./json.js";
import { HOP, type Proxy, type RawRequest, mustAnswer, startProxy, targetOf } from "./proxy.js";
import { sleep } from "./servers.js";

/** One request of the server to another service. */
export interface Call extends RawRequest {
  /** Position of the request during which it came. */
  step: number;
  /** Name of the service in the configuration. */
  to: string;
  /** Calls with the same number were on their way together, so their order means nothing. */
  group: number;
  /** What the service answered; absent when it did not, or when nobody recorded this call. */
  answer?: Answer;
}

const KEEP = 32 * 1_048_576;
/** Headers that the library of a client adds by itself, or that belong to the connection. */
const OF_LIBRARY = new Set([...HOP, "host", "content-length", "user-agent", "accept-encoding", "accept-language", "cache-control", "pragma", "expect", "traceparent", "tracestate"]);

const PLACE = /\{outgoing:([\w-]+)\}/g;

/** The configuration with an address for each `{outgoing:name}`. */
export function withServices(config: HttpConfig, addressOf: (name: string) => string): HttpConfig {
  const fill = (w: string): string => w.replace(PLACE, (_, name: string) => addressOf(name));
  const all = (env: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(env).map(([k, v]) => [k, fill(v)]));
  const side = (s: HttpSide): HttpSide => ({ ...s, run: s.run.map(fill), env: all(s.env) });
  return { ...config, source: side(config.source), candidate: side(config.candidate), variants: config.variants.map((v) => ({ ...v, args: v.args.map(fill), env: all(v.env) })) };
}
/** The configuration for a server that asks the real services. */
export const withRealServices = (config: HttpConfig): HttpConfig => withServices(config, (name) => config.outgoing[name]!);

/** The query or a form as an object: some languages sort its keys, and a space is `+` or `%20`. */
function fields(text: string): string {
  const all = new Map<string, string[]>();
  for (const [k, v] of new URLSearchParams(text)) all.set(k, [...(all.get(k) ?? []), v]);
  return JSON.stringify(Object.fromEntries([...all].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, v.length === 1 ? v[0] : v])));
}
const plainPath = (path: string): string => {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/** A call as JSON text, so that it is compared like the body of an answer. */
export function callText(c: Call): string {
  const [path, query = ""] = c.path.split(/\?(.*)/s) as [string, string?];
  const type = c.headers.find(([n]) => n === "content-type")?.[1] ?? "";
  const headers = c.headers.filter(([n, v]) => !OF_LIBRARY.has(n) && !n.startsWith("sec-") && !(n === "accept" && v === "*/*") && !(n === "content-type" && c.body.length === 0));
  const text = isUtf8(c.body) ? c.body.toString("utf8") : `(${c.body.length} bytes) ${c.body.toString("base64")}`;
  const parts = [`"to":${JSON.stringify(c.to)}`, `"method":${JSON.stringify(c.method)}`, `"path":${JSON.stringify(plainPath(path))}`];
  if (query !== "") parts.push(`"query":${fields(query)}`);
  if (headers.length > 0) parts.push(`"headers":${JSON.stringify(Object.fromEntries(headers.map(([n, v]) => [n, n === "content-type" ? v.toLowerCase().replace(/\s/g, "") : v])))}`);
  if (c.body.length > 0) parts.push(`"body":${/^application\/x-www-form-urlencoded\b/i.test(type) ? fields(text) : isJson(text) ? text : JSON.stringify(text)}`);
  return `{${parts.join(",")}}`;
}
function isJson(text: string): boolean {
  try {
    parseJson(text);
    return true;
  } catch (e) {
    if (e instanceof JsonError) return false;
    throw e;
  }
}

/**
 * The calls during one step as the body of an answer. `groups` holds the sizes
 * of the groups that the original sent together: inside of one, the order is
 * chance, so each group is sorted.
 */
export function callsBody(calls: readonly Call[], groups: readonly number[], mask: (text: string) => string): Buffer {
  const texts = calls.map(callText);
  const sorted: string[] = [];
  for (const n of [...groups, texts.length]) sorted.push(...texts.splice(0, n).map((t) => [mask(t), t] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, t]) => t));
  return Buffer.from(`[${sorted.join(",")}]`);
}
export const groupSizes = (calls: readonly Call[]): number[] => [...new Set(calls.map((c) => c.group))].map((g) => calls.filter((c) => c.group === g).length);

/** The other services during one run: the real ones behind a proxy, or their stored answers. */
export interface Services {
  config: HttpConfig;
  calls: Call[];
  /** The address of each stand-in, with the name that belongs in its place. */
  names: [string, string][];
  /** Tells which request is on its way now. */
  during(step: number): void;
  /** Waits for calls that come after the answer: until all recorded ones are there, or a moment when nobody knows their number. */
  settled(): Promise<void>;
  stop(): Promise<void>;
}

/** How long a call may come after the answer, and how long an expected one is waited for. */
const LATE_MS = 60;
const MISSED_MS = 1_500;

/** Starts what stands in the place of the other services. Without `tape`, the real ones are asked. `sameSteps`: the tape was made with the same requests. */
export async function startServices(config: HttpConfig, tape: readonly Call[] | undefined, sameSteps: boolean): Promise<Services> {
  const calls: Call[] = [];
  const proxies: Proxy[] = [];
  const servers: Server[] = [];
  const at = new Map<string, string>();
  let step = 0;
  let group = 0;
  let open = 0;
  const come = (to: string, raw: RawRequest): Call => {
    if (open++ === 0) group++;
    const call = { ...raw, to, step, group };
    calls.push(call);
    return call;
  };
  const stop = async (): Promise<void> => {
    await Promise.all(proxies.map((p) => p.stop()));
    await Promise.all(servers.map((s) => new Promise<void>((done) => (s.close(() => done()), s.closeAllConnections()))));
  };
  try {
    for (const [name, address] of Object.entries(config.outgoing)) {
      const { origin, pathname } = new URL(address);
      const base = pathname === "/" ? "" : pathname.replace(/\/$/, "");
      if (tape === undefined) {
        const target = targetOf(origin, `outgoing.${name}`);
        await mustAnswer(target, `the service ${name}`);
        const proxy = await startProxy({
          target,
          listen: 0,
          plain: true,
          keep: KEEP,
          take: (raw) => {
            const call = come(name, raw);
            return (answer) => {
              open--;
              call.answer = answer;
            };
          },
          failed: () => open--,
        });
        proxies.push(proxy);
        at.set(name, `http://127.0.0.1:${new URL(proxy.url).port}${base}`);
      } else {
        const server = replay(name, tape.filter((c) => c.to === name), (raw) => come(name, raw), () => open--);
        servers.push(server);
        await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
        at.set(name, `http://127.0.0.1:${(server.address() as { port: number }).port}${base}`);
      }
    }
  } catch (e) {
    await stop();
    throw e;
  }
  let patience = MISSED_MS;
  return {
    config: withServices(config, (name) => at.get(name)!),
    calls,
    names: [...at].map(([name, address]) => [new URL(address).host, `{outgoing:${name}}`]),
    during: (n) => (step = n),
    async settled() {
      if (tape === undefined) await sleep(LATE_MS);
      const wanted = sameSteps ? (tape ?? []).filter((c) => c.step === step).length : 0;
      const isOver = (): boolean => open <= 0 && calls.filter((c) => c.step === step).length >= wanted;
      for (const until = Date.now() + patience; !isOver(); await sleep(5)) {
        if (Date.now() < until) continue;
        patience = LATE_MS;
        break;
      }
    },
    stop,
  };
}

/** What a call that nobody recorded gets, whichever version sends it. */
const NOT_RECORDED = JSON.stringify({ error: "REWA has no recorded answer to this request" });

/** A server that gives the stored answers of one service: the first time the first one, then the next, and the last one from then on. */
function replay(name: string, tape: readonly Call[], come: (r: RawRequest) => Call, gone: () => void): Server {
  const now = Date.now();
  const mask = (c: Call): string => maskText(callText(c), { start: now, at: now });
  // A new id or a time makes no other request of it. A request that differs in more gets the answer of its path: what is wrong with it is told once, by its own difference.
  const keys: ((c: Call) => string)[] = [callText, mask, (c) => `${c.method} ${c.path.split("?")[0]}`];
  const stored = keys.map((key) => {
    const out = new Map<string, Call[]>();
    for (const c of tape) out.set(key(c), [...(out.get(key(c)) ?? []), c]);
    return out;
  });
  const given = new Set<Call>();
  return createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      const headers = req.rawHeaders.flatMap((x, i): [string, string][] => (i % 2 === 0 ? [[x.toLowerCase(), req.rawHeaders[i + 1]!]] : []));
      const call = come({ method: req.method ?? "GET", path: req.url ?? "/", headers, body: Buffer.concat(chunks) });
      const fits = keys.flatMap((key, i) => stored[i]!.get(key(call)) ?? []);
      const found = fits.find((c) => !given.has(c)) ?? fits.at(-1);
      res.on("close", gone);
      if (found?.answer === undefined || found.answer.status === 0) return void res.writeHead(404, { "content-type": "application/json", "x-rewa-service": name }).end(NOT_RECORDED);
      given.add(found);
      call.answer = found.answer;
      const { status, statusText, headers: back, body } = found.answer;
      res.sendDate = false;
      res.writeHead(status, statusText, back.filter(([n]) => !HOP.has(n) && n !== "content-length" && n !== "content-encoding" && !n.startsWith("trailer: ")).flat() as never);
      res.end(body);
    });
  });
}
