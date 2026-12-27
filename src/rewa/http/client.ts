// One request to one server, and all that a client can see of the answer:
// the status line, every header line, trailers and the body after its
// content encoding. Redirects are answers like any other and are not followed.

import { Agent, type ClientRequest, type IncomingMessage, type OutgoingHttpHeaders, request as httpRequest } from "node:http";
import { Agent as SecureAgent, request as httpsRequest } from "node:https";
import type { Socket } from "node:net";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { sendBytes } from "./bytes.js";

/** Why there is no complete answer. */
export type FailureKind =
  /** Nothing came back in time. */
  | "timeout"
  /** The answer began and did not end in time. */
  | "endless"
  /** The connection ended without an answer or in the middle of one. */
  | "closed"
  /** Something came back that is not HTTP. */
  | "invalid"
  /** The body is larger than the limit. */
  | "large";

export interface Failure {
  kind: FailureKind;
  text: string;
  /** The connection was an open one that the server had closed meanwhile. */
  stale?: true;
}

export interface Answer {
  status: number;
  statusText: string;
  /** Header lines as received, names in lower case; trailers are named `trailer: name`. */
  headers: [string, string][];
  /** The body after its content encoding; empty for HEAD, 204 and 304. */
  body: Buffer;
  /** Server-sent events never end: REWA reads the head and closes. */
  events?: true;
  failure?: Failure;
  /** Whether the server closed the connection behind the answer; known for a request that went out as bytes. */
  closed?: boolean;
  /** When the request left, epoch milliseconds, and how long the answer took. */
  at: number;
  ms: number;
}

export interface Outgoing {
  method: string;
  path: string;
  headers: Record<string, string>;
  /** Headers that go out once more with each of these values. */
  twice?: Record<string, string | string[]>;
  body?: Buffer;
  /** The whole request as its bytes: they go out in place of all others. */
  raw?: Buffer;
}

export interface SendOptions {
  host: string;
  port: number;
  timeoutMs: number;
  bodyBytes: number;
  agent?: Agent;
  /** An open connection to use in place of a new one. */
  socket?: Socket;
  /** Over TLS; a server on this computer may have a home-made certificate. */
  secure?: boolean;
  local?: boolean;
}

const KEEP = { keepAlive: true, maxSockets: 1, keepAliveMsecs: 60_000 } as const;
/** Servers close a quiet connection after some seconds; a request on it would be lost. */
const FRESH_AFTER_MS = 2_000;

const inflate: Record<string, (b: Buffer, o: { maxOutputLength: number }) => Promise<Buffer>> = {
  gzip: promisify(zlib.gunzip) as never,
  "x-gzip": promisify(zlib.gunzip) as never,
  br: promisify(zlib.brotliDecompress) as never,
  // Some servers send raw deflate data under this name.
  deflate: async (b, o) => (await (((b[0] ?? 0) & 0x0f) === 8 ? promisify(zlib.inflate) : promisify(zlib.inflateRaw))(b, o)) as Buffer,
};
const zstd = (zlib as unknown as { zstdDecompress?: (b: Buffer, o: object, done: (e: Error | null, r: Buffer) => void) => void }).zstdDecompress;
if (zstd !== undefined) inflate.zstd = promisify(zstd) as never;

/** The body without its content encodings. Throws when it is not what the header says. */
export async function decodeBody(body: Buffer, encoding: string, maxOutputLength: number): Promise<Buffer> {
  let out = body;
  for (const name of encoding.split(",").map((s) => s.trim().toLowerCase()).filter((s) => s !== "" && s !== "identity").reverse()) {
    const undo = inflate[name];
    if (undo === undefined) throw new Error(`REWA cannot read the content encoding ${name}`);
    if (out.length > 0) out = await undo(out, { maxOutputLength });
  }
  return out;
}

const pairs = (raw: readonly string[], prefix = ""): [string, string][] => {
  const out: [string, string][] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) out.push([prefix + raw[i]!.toLowerCase(), raw[i + 1]!]);
  return out;
};

const reason = (e: NodeJS.ErrnoException): string => (e.code === undefined ? e.message : e.message.includes(e.code) ? e.message : `${e.code}: ${e.message}`);

/** The answer without the content encoding of its body. */
function unpacked(answer: Answer, o: Pick<SendOptions, "bodyBytes">): Promise<Answer> {
  const encoding = answer.headers.filter(([n]) => n === "content-encoding").map(([, v]) => v).join(",");
  return decodeBody(answer.body, encoding, o.bodyBytes).then(
    (body) => ({ ...answer, body }),
    (e: Error & { code?: string }): Answer => ({ ...answer, failure: e.code === "ERR_BUFFER_TOO_LARGE" ? { kind: "large", text: `the body is larger than ${o.bodyBytes} bytes` } : { kind: "invalid", text: `the body is not ${encoding}: ${e.message}` } }),
  );
}

/** Sends one request. Never throws: what went wrong is in `failure`. */
export function send(r: Outgoing, o: SendOptions): Promise<Answer> {
  if (r.raw !== undefined) return sendBytes(r.raw, r.method === "HEAD", o).then((a) => (a.failure === undefined ? unpacked(a, o) : a));
  const at = Date.now();
  const began = performance.now();
  return new Promise((resolve) => {
    let res: IncomingMessage | undefined;
    let req: ClientRequest | undefined;
    let over = false;
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = (failure?: Failure, events = false): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      const headers = res === undefined ? [] : [...pairs(res.rawHeaders), ...pairs(res.rawTrailers ?? [], "trailer: ")];
      const answer: Answer = { status: res?.statusCode ?? 0, statusText: res?.statusMessage ?? "", headers, body: Buffer.concat(chunks), at, ms: performance.now() - began, ...(events ? { events: true as const } : {}) };
      if (failure !== undefined || events) {
        req?.destroy();
        resolve(failure === undefined ? answer : { ...answer, failure });
        return;
      }
      resolve(unpacked(answer, o));
    };
    const timer = setTimeout(
      () => finish(res === undefined ? { kind: "timeout", text: `no answer within ${o.timeoutMs} ms` } : { kind: "endless", text: `the answer did not end within ${o.timeoutMs} ms, after ${size} bytes` }),
      o.timeoutMs,
    );
    const headers: OutgoingHttpHeaders = { host: `localhost:${o.port}`, accept: "*/*", ...r.headers };
    for (const [name, second] of Object.entries(r.twice ?? {})) headers[name] = [headers[name] ?? [], second].flat().map(String);
    if (r.body !== undefined && headers["content-length"] === undefined && headers["transfer-encoding"] === undefined) headers["content-length"] = r.body.length;
    try {
      req = (o.secure ? httpsRequest : httpRequest)({ host: o.host, port: o.port, method: r.method, path: r.path, headers, ...(o.socket === undefined ? { agent: o.agent ?? false } : { createConnection: () => o.socket! }), maxHeaderSize: 262_144, ...(o.secure && o.local ? { rejectUnauthorized: false } : {}) });
    } catch (e) {
      finish({ kind: "invalid", text: `the request cannot be sent: ${(e as Error).message}` });
      return;
    }
    req.on("response", (got) => {
      res = got;
      const type = String(got.headers["content-type"] ?? "").toLowerCase();
      if (type.startsWith("text/event-stream") && got.statusCode !== 204 && r.method !== "HEAD") {
        finish(undefined, true);
        return;
      }
      got.on("data", (d: Buffer) => {
        size += d.length;
        if (size > o.bodyBytes) finish({ kind: "large", text: `the body is larger than ${o.bodyBytes} bytes` });
        else chunks.push(d);
      });
      got.on("end", () => finish(got.complete ? undefined : { kind: "closed", text: `the connection ended in the middle of the answer, after ${size} bytes` }));
      got.on("error", (e) => finish({ kind: (e as NodeJS.ErrnoException).code?.startsWith("HPE_") ? "invalid" : "closed", text: `the connection ended in the middle of the answer, after ${size} bytes (${reason(e)})` }));
    });
    req.on("upgrade", (got, socket) => {
      res = got;
      socket.destroy();
      finish();
    });
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code?.startsWith("HPE_")) finish({ kind: "invalid", text: `the answer is not valid HTTP: ${e.message}` });
      else finish({ kind: "closed", text: `the connection ended without an answer (${reason(e)})`, ...(req!.reusedSocket ? { stale: true as const } : {}) });
    });
    req.end(r.body);
  });
}

/**
 * The connection of one client to one server, kept open between requests as a
 * browser does. A request that finds its connection closed before the first
 * byte of an answer goes out once more on a new one, as in a browser.
 */
export class Connection {
  private agent: Agent;
  private last = 0;

  constructor(private readonly o: Omit<SendOptions, "agent">) {
    this.agent = this.fresh();
  }

  private fresh(): Agent {
    return this.o.secure ? new SecureAgent(KEEP) : new Agent(KEEP);
  }

  async send(r: Outgoing, timeoutMs = this.o.timeoutMs): Promise<Answer> {
    if (Date.now() - this.last > FRESH_AFTER_MS) this.reset();
    let answer = await send(r, { ...this.o, timeoutMs, agent: this.agent });
    if (answer.failure?.stale) {
      this.reset();
      answer = await send(r, { ...this.o, timeoutMs, agent: this.agent });
    }
    if (answer.failure !== undefined) this.reset();
    this.last = Date.now();
    return answer;
  }

  private reset(): void {
    this.agent.destroy();
    this.agent = this.fresh();
  }

  close(): void {
    this.agent.destroy();
  }
}

/** The status that a server answers there; 0 without an answer. */
export async function statusAt(host: string, port: number, path: string, timeoutMs: number): Promise<number> {
  return (await send({ method: "GET", path, headers: {} }, { host, port, timeoutMs, bodyBytes: 1 })).status;
}

/** Whether anything answers there: any status counts. */
export const asks = async (...at: Parameters<typeof statusAt>): Promise<boolean> => (await statusAt(...at)) !== 0;

/** Neither an answer nor an error that the program chose: the server itself failed. */
export const isFailure = (status: number): boolean => status === 0 || status >= 500;
export const isGood = (status: number): boolean => status > 0 && status < 400;
