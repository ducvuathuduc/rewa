// A small load client: some connections, each kept open, each asking the next
// request as soon as the last answer is complete.
//
// It speaks HTTP on plain sockets. `node:http` needs more time for a request
// than a fast server does, so both sides would look alike.

import { type Socket, connect } from "node:net";
import { performance } from "node:perf_hooks";
import type { Outgoing } from "../http/client.js";
import { quantile } from "./stats.js";

/** One request to send again and again, and the status it gets. */
export interface Shot {
  bytes: Buffer;
  /** The answer has no body. */
  head: boolean;
  status: number;
}

export function shot(r: Outgoing, port: number, status: number): Shot {
  const own = new Set(Object.keys(r.headers).map((k) => k.toLowerCase()));
  const lines = [
    `${r.method} ${r.path} HTTP/1.1`,
    ...(own.has("host") ? [] : [`host: localhost:${port}`]),
    ...(own.has("accept") ? [] : ["accept: */*"]),
    ...(own.has("connection") ? [] : ["connection: keep-alive"]),
    ...(r.body === undefined || own.has("content-length") ? [] : [`content-length: ${r.body.length}`]),
    ...Object.entries(r.headers).map(([k, v]) => `${k}: ${v}`),
  ];
  return { bytes: Buffer.concat([Buffer.from(`${lines.join("\r\n")}\r\n\r\n`, "latin1"), r.body ?? Buffer.alloc(0)]), head: r.method === "HEAD", status };
}

const NONE: Buffer = Buffer.alloc(0);
const LENGTH = /\r\ncontent-length:[ \t]*(\d+)/i;
const CHUNKED = /\r\ntransfer-encoding:[^\r]*\bchunked\b/i;
const CLOSE = /\r\nconnection:[^\r]*\bclose\b/i;
const KEEP = /\r\nconnection:[^\r]*\bkeep-alive\b/i;

/** Reads one answer after another from the bytes of a connection. */
export class AnswerReader {
  status = 0;
  /** The server ends the connection after this answer. */
  closes = false;
  /** Something of the answer has come. */
  begun = false;
  private rest = NONE;
  private part: "head" | "body" | "size" | "chunk" | "trailer" | "to the end" = "head";
  private left = 0;
  private bare = false;

  /** The next answer begins; one to HEAD has no body. */
  next(bare: boolean): void {
    this.part = "head";
    this.rest = NONE;
    this.status = this.left = 0;
    this.closes = this.begun = false;
    this.bare = bare;
  }

  /** Takes what came in. True when the answer is complete. Throws when it is not HTTP. */
  push(got: Buffer): boolean {
    this.begun = true;
    const b = this.rest.length === 0 ? got : Buffer.concat([this.rest, got]);
    this.rest = NONE;
    for (let at = 0; ; ) {
      if (this.part === "to the end") return false;
      if (this.part === "body" || this.part === "chunk") {
        const n = Math.min(this.left, b.length - at);
        this.left -= n;
        at += n;
        if (this.left > 0) return false;
        if (this.part === "body") return true;
        this.part = "size";
        continue;
      }
      const end = b.indexOf(this.part === "head" ? "\r\n\r\n" : "\r\n", at);
      if (end === -1) {
        this.rest = b.subarray(at);
        return false;
      }
      const text = b.toString("latin1", at, end);
      at = end + (this.part === "head" ? 4 : 2);
      if (this.part === "head") {
        if (this.head(text)) return true;
      } else if (this.part === "size") {
        const size = parseInt(text, 16);
        if (!(size >= 0)) throw new Error("the answer is not valid HTTP");
        // The two bytes after a chunk belong to it.
        [this.part, this.left] = size === 0 ? ["trailer", 0] : ["chunk", size + 2];
      } else if (text === "") return true;
    }
  }

  /** Reads the status and the headers. True when no body follows. */
  private head(text: string): boolean {
    const m = /^HTTP\/1\.([01]) (\d{3})/.exec(text);
    if (m === null) throw new Error("the answer is not valid HTTP");
    const status = Number(m[2]);
    if (status < 200) return false; // "100 Continue": the answer itself follows.
    this.status = status;
    this.closes = m[1] === "0" ? !KEEP.test(text) : CLOSE.test(text);
    if (this.bare || status === 204 || status === 304) return true;
    const length = LENGTH.exec(text)?.[1];
    if (CHUNKED.test(text)) this.part = "size";
    else if (length === undefined) [this.part, this.closes] = ["to the end", true];
    else [this.part, this.left] = ["body", Number(length)];
    return this.part === "body" && this.left === 0;
  }
}

export interface LoadInput {
  host: string;
  port: number;
  shots: readonly Shot[];
  connections: number;
  /** After this time no new request goes out. */
  ms: number;
  timeoutMs: number;
}

export interface LoadResult {
  requests: number;
  perSecond: number;
  /** Milliseconds within which half of the answers, and 99 of 100, were complete. */
  p50: number;
  /** Absent when there were too few answers to tell. */
  p99?: number;
  /** Answers with another status, and requests without an answer. */
  wrong: number;
  /** The first of them. */
  wrongly?: string;
  /** This computer had no connection left, which is no fault of the server. */
  exhausted?: string;
  /** Share of the time in which this client was busy: near 1, the server could do more. */
  busy: number;
}

const EXHAUSTED = /\b(?:EADDRINUSE|EADDRNOTAVAIL|ENOBUFS|EMFILE)\b/;
/** Wrong answers after which it makes no sense to go on. */
const MOST_WRONG = 100;
/** Fewer answers than this say nothing about one of a hundred. */
const LEAST_FOR_P99 = 100;

/** One connection; it is opened again when the server ends it. */
class Line {
  private socket: Socket | undefined;
  private readonly reader = new AnswerReader();
  private settle: ((e?: Error) => void) | undefined;

  constructor(private readonly o: Pick<LoadInput, "host" | "port" | "timeoutMs">) {}

  open(): Promise<void> {
    return new Promise((done, failed) => {
      const s = connect({ host: this.o.host, port: this.o.port, noDelay: true });
      this.socket = s;
      s.setTimeout(this.o.timeoutMs, () => s.destroy(new Error(`no answer within ${this.o.timeoutMs} ms`)));
      s.once("connect", () => done());
      s.on("data", (b) => {
        try {
          if (this.reader.push(b)) this.settle?.();
        } catch (e) {
          s.destroy(e as Error);
        }
      });
      let why: Error | undefined;
      s.on("error", (e) => failed((why = e)));
      s.on("close", () => {
        if (this.socket === s) this.socket = undefined;
        this.settle?.(why ?? new Error("the connection ended"));
      });
    });
  }

  /** Sends one request and waits until its answer is complete. Returns the status. */
  async ask(shot: Shot): Promise<number> {
    const used = this.socket !== undefined;
    if (!used) await this.open();
    this.reader.next(shot.head);
    const answer = new Promise<void>((done, failed) => {
      this.settle = (e) => {
        this.settle = undefined;
        // Without a length the end of the connection is the end of the answer.
        if (e === undefined || (this.reader.status > 0 && this.reader.closes && e.message === "the connection ended")) done();
        else failed(e);
      };
    });
    this.socket!.write(shot.bytes);
    try {
      await answer;
    } catch (e) {
      // The server had ended a quiet connection: every client asks once more.
      if (used && !this.reader.begun) {
        this.close();
        return this.ask(shot);
      }
      throw e;
    }
    if (this.reader.closes) this.close();
    return this.reader.status;
  }

  close(): void {
    const s = this.socket;
    this.socket = undefined;
    s?.destroy();
  }
}

/** Asks for `ms` milliseconds and tells how many answers came and how fast. */
export async function load(o: LoadInput): Promise<LoadResult> {
  const lines = Array.from({ length: o.connections }, () => new Line(o));
  // One that cannot be opened is tried again, and counted, with its first request.
  await Promise.all(lines.map((l) => l.open().catch(() => undefined)));
  const took: number[] = [];
  let wrong = 0;
  let wrongly: string | undefined;
  let exhausted: string | undefined;
  const mistake = (text: string): void => {
    if (EXHAUSTED.test(text)) exhausted ??= text;
    wrong++;
    wrongly ??= text;
  };
  const before = performance.eventLoopUtilization();
  const began = performance.now();
  const until = began + o.ms;
  let last = began;
  await Promise.all(
    lines.map(async (line, i) => {
      // The connections ask different requests at one time.
      for (let at = i; last < until && wrong < MOST_WRONG; at++) {
        const s = o.shots[at % o.shots.length]!;
        const from = performance.now();
        try {
          const status = await line.ask(s);
          if (status !== s.status) mistake(`status ${status} instead of ${s.status}`);
        } catch (e) {
          line.close();
          mistake((e as Error).message);
        }
        last = performance.now();
        took.push(last - from);
      }
      line.close();
    }),
  );
  const busy = performance.eventLoopUtilization(before).utilization;
  took.sort((a, b) => a - b);
  return {
    requests: took.length,
    perSecond: (took.length * 1_000) / (last - began),
    p50: quantile(took, 0.5),
    ...(took.length < LEAST_FOR_P99 ? {} : { p99: quantile(took, 0.99) }),
    wrong,
    ...(wrongly === undefined ? {} : { wrongly }),
    ...(exhausted === undefined ? {} : { exhausted }),
    busy,
  };
}
