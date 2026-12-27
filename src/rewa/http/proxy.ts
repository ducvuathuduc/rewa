// A server that stands in front of another one. What comes in goes on to it,
// and its answer goes back while it still comes in. Who wants to look at both
// gets them after the end of the answer, so that looking holds up nobody.

import { Agent, type IncomingMessage, type ServerResponse, createServer, request as httpRequest } from "node:http";
import { Agent as SecureAgent, request as httpsRequest } from "node:https";
import { type Socket, connect as tcpConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { AppRefusal } from "../app/snapshot.js";
import type { Answer } from "./client.js";
import { HttpUsageError, isSafe } from "./config.js";
import { LOOPBACK, answers, sleep } from "./servers.js";

/** A request as it came in. */
export interface RawRequest {
  method: string;
  path: string;
  /** Header lines as received, names in lower case. */
  headers: readonly (readonly [string, string])[];
  body: Buffer;
  /** The body is longer than what was kept of it. */
  cut?: true;
}

/** A server that requests are sent to. */
export interface Target {
  /** `http://127.0.0.1:3000` */
  origin: string;
  host: string;
  port: number;
  secure: boolean;
  /** It runs on this computer, so its certificate may be a home-made one. */
  local: boolean;
}

export interface ProxyOptions {
  target: Target;
  /** Port to listen on; 0 picks a free one. */
  listen: number;
  /** Address to listen on. Without one it is reached from this computer only. */
  host?: string;
  /** Asks for answers without a content encoding. */
  plain?: boolean;
  /** Bytes of one body that are kept. */
  keep: number;
  /** Gets each request once all of it came in, and gives what takes the whole answer. */
  take(r: RawRequest): (a: Answer) => void;
  /** A request that got no answer. */
  failed?(method: string, path: string, why: string): void;
  /** A WebSocket was passed on. */
  upgraded?(path: string): void;
}

export interface Proxy {
  /** Address to use instead of the one of the target. */
  url: string;
  /** `localhost:4000` and the other names of that address. */
  own: string[];
  /** Ends it. Answers on their way get this long to finish. */
  stop(graceMs?: number): Promise<void>;
}

/** Headers that belong to one connection. */
export const HOP: ReadonlySet<string> = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade"]);
const NO_PAGE = "text/plain; charset=utf-8";

/** Reads an address given with `flag`: a port, a host with a port, or a full address. */
export function targetOf(to: string, flag: string): Target {
  let url: URL;
  try {
    url = new URL(/^\d+$/.test(to) ? `http://127.0.0.1:${to}` : /^https?:/.test(to) ? to : `http://${to}`);
  } catch {
    throw new HttpUsageError(`${flag}: ${to} is no address. Write it like http://127.0.0.1:3000`);
  }
  if ((url.pathname !== "/" && url.pathname !== "") || url.search !== "") throw new HttpUsageError(`${flag}: give the address without a path: ${url.origin}`);
  const secure = url.protocol === "https:";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  return { origin: url.origin, host, port: Number(url.port || (secure ? 443 : 80)), secure, local: /^(?:localhost|127\.\d+\.\d+\.\d+|::1)$/i.test(host) };
}

/** Throws unless something listens there. `what` names it: "the original". */
export async function mustAnswer(t: Target, what: string): Promise<void> {
  if (!(await answers(t.host, t.port, 3_000))) throw new AppRefusal(`nothing answers at ${t.origin}. Start ${what} there first, then run this command again`);
}

const pairsOf = (raw: readonly string[]): [string, string][] => raw.flatMap((x, i): [string, string][] => (i % 2 === 0 ? [[x, raw[i + 1]!]] : []));
const lower = (raw: readonly string[]): [string, string][] => pairsOf(raw).map(([n, v]) => [n.toLowerCase(), v]);

/** Starts to listen. Throws AppRefusal when the port is taken. */
export async function startProxy(o: ProxyOptions): Promise<Proxy> {
  const { host, port, secure, local, origin } = o.target;
  const ask = secure ? httpsRequest : httpRequest;
  const certificate = secure && local ? { rejectUnauthorized: false } : {};
  // A new connection for each request costs the user time. Quiet ones end before the server ends them.
  const pool = secure ? new SecureAgent({ keepAlive: true, timeout: 4_000, ...certificate }) : new Agent({ keepAlive: true, timeout: 4_000 });
  let open = 0;
  let url = "";

  const pass = (req: IncomingMessage, res: ServerResponse): void => {
    const method = req.method ?? "GET";
    const path = req.url ?? "/";
    const at = Date.now();
    const began = performance.now();
    open++;
    res.on("close", () => open--);
    const sent: Buffer[] = [];
    let sentSize = 0;
    let answered: ((a: Answer) => void) | undefined;
    req.on("data", (d: Buffer) => {
      if ((sentSize += d.length) <= o.keep) sent.push(d);
    });
    req.on("end", () => (answered = o.take({ method, path, headers: lower(req.rawHeaders), body: Buffer.concat(sent), ...(sentSize > o.keep ? { cut: true as const } : {}) })));

    const headers = pairsOf(req.rawHeaders).filter(([n]) => !HOP.has(n.toLowerCase()) && n.toLowerCase() !== "expect" && !(o.plain && n.toLowerCase() === "accept-encoding") && (local || n.toLowerCase() !== "host"));
    if (!local) headers.push(["Host", new URL(origin).host]);
    if (req.headers["transfer-encoding"] !== undefined) headers.push(["Transfer-Encoding", "chunked"]);
    const bare = isSafe(method) && req.headers["content-length"] === undefined && req.headers["transfer-encoding"] === undefined;
    const go = (agent: Agent | false): void => {
      const out = ask({ host, port, method, path, headers: headers.flat() as never, setHost: false, agent, ...certificate });
      out.on("response", (got) => {
        const back = pairsOf(got.rawHeaders).filter(([n]) => !HOP.has(n.toLowerCase())).map(([n, v]) => [n, /^location$/i.test(n) && v.startsWith(origin) ? `${url}${v.slice(origin.length)}` : v]);
        res.sendDate = false;
        res.writeHead(got.statusCode!, got.statusMessage, back.flat());
        const kept: Buffer[] = [];
        let size = 0;
        const events = String(got.headers["content-type"] ?? "").startsWith("text/event-stream");
        let over = false;
        const finish = (): void => {
          if (answered === undefined || over) return;
          over = true;
          const large = size > o.keep ? { failure: { kind: "large" as const, text: `the body is larger than ${o.keep} bytes` } } : {};
          answered({ status: got.statusCode!, statusText: got.statusMessage ?? "", headers: lower(got.rawHeaders), body: Buffer.concat(kept), at, ms: performance.now() - began, ...(events ? { events: true as const } : {}), ...large });
        };
        // An event stream has no end to wait for.
        if (events) {
          res.flushHeaders();
          finish();
        }
        got.on("data", (d: Buffer) => {
          if ((size += d.length) <= o.keep && !events) kept.push(d);
        });
        got.on("error", () => res.destroy());
        got.pipe(res);
        // The user has the whole answer before anybody looks at it.
        got.on("end", () => setImmediate(finish));
      });
      out.on("upgrade", (_got, socket) => socket.destroy());
      out.on("error", (e) => {
        if (res.headersSent || res.destroyed) return void res.destroy();
        // The server had ended a quiet connection. A browser asks once more then, and so does REWA.
        if (bare && agent !== false && out.reusedSocket) return go(false);
        res.writeHead(502, { "content-type": NO_PAGE }).end(`REWA got no answer from ${origin}: ${e.message}\n`);
        o.failed?.(method, path, e.message);
      });
      res.on("close", () => out.destroy());
      if (bare) out.end();
      else req.pipe(out);
    };
    // A write is never sent twice, so it does not go over a connection that may have ended.
    go(bare ? pool : false);
  };

  const upgrade = (req: IncomingMessage, socket: Socket, head: Buffer): void => {
    o.upgraded?.(req.url ?? "/");
    const to = secure ? tlsConnect({ host, port, rejectUnauthorized: !local }) : tcpConnect({ host, port });
    to.write(`${req.method} ${req.url} HTTP/1.1\r\n${pairsOf(req.rawHeaders).map(([n, v]) => `${n}: ${v}\r\n`).join("")}\r\n`);
    to.write(head);
    to.pipe(socket).pipe(to);
    to.on("error", () => socket.destroy());
    socket.on("error", () => to.destroy());
  };
  const serve = (at: number, on: string) =>
    new Promise<ReturnType<typeof createServer>>((done, fail) => {
      const server = createServer({ maxHeaderSize: 262_144, requestTimeout: 0 }, pass);
      server.on("clientError", (_e, socket) => socket.destroy());
      server.on("upgrade", upgrade);
      server.once("error", fail);
      server.listen({ port: at, host: on }, () => done(server));
    });

  let first: ReturnType<typeof createServer>;
  try {
    first = await serve(o.listen, o.host ?? LOOPBACK[0]);
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    throw new AppRefusal(code === "EADDRINUSE" ? `port ${o.listen} is already in use. Choose another one with --listen` : `cannot listen on port ${o.listen}: ${message}`);
  }
  const at = (first.address() as { port: number }).port;
  // "localhost" is one of the two addresses on one computer and the other one on the next.
  const second = o.host === undefined ? await serve(at, LOOPBACK[1]).catch(() => undefined) : undefined;
  url = `http://localhost:${at}`;
  const servers = [first, ...(second === undefined ? [] : [second])];
  return {
    url,
    own: [`localhost:${at}`, `127.0.0.1:${at}`, `[::1]:${at}`],
    async stop(graceMs = 0) {
      const closed = servers.map((s) => new Promise<void>((done) => s.close(() => done())));
      servers.forEach((s) => s.closeIdleConnections());
      for (const until = Date.now() + graceMs; open > 0 && Date.now() < until; ) await sleep(20);
      servers.forEach((s) => s.closeAllConnections());
      pool.destroy();
      await Promise.all(closed);
      // The last answer is looked at right behind its end.
      await new Promise((done) => setImmediate(done));
    },
  };
}
