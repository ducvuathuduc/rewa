// One request as its bytes, and the answer read from the bytes that come back.
// The client of a library repairs or refuses an odd request, and it does not
// tell whether the server closes the connection.

import { connect } from "node:net";
import type { Answer, SendOptions } from "./client.js";

/** Time without a new byte behind a whole answer, after which the server keeps the connection open. */
const OPEN_MS = 1_000;

interface Read extends Pick<Answer, "status" | "statusText" | "headers" | "body"> {
  /** False when more of the body has to come. */
  whole: boolean;
  /** Bytes behind this answer. */
  rest: Buffer;
}

function unchunked(from: Buffer): Pick<Read, "body" | "whole" | "rest"> {
  const parts: Buffer[] = [];
  for (let at = 0; ; ) {
    const line = from.indexOf("\r\n", at);
    const size = line === -1 ? NaN : parseInt(from.toString("latin1", at, line), 16);
    const end = size === 0 ? from.indexOf("\r\n\r\n", line) + 4 : line + size + 4;
    if (Number.isNaN(size) || end < 4 || from.length < end) return { body: Buffer.concat(parts), whole: false, rest: Buffer.alloc(0) };
    if (size === 0) return { body: Buffer.concat(parts), whole: true, rest: from.subarray(end) };
    parts.push(from.subarray(line + 2, line + 2 + size));
    at = end;
  }
}

/** The first answer in `bytes`; undefined when they do not begin with one. */
function readAnswer(bytes: Buffer, isHead: boolean, ended: boolean): Read | undefined {
  const end = bytes.indexOf("\r\n\r\n");
  const [first = "", ...lines] = bytes.toString("latin1", 0, Math.max(0, end)).split("\r\n");
  const said = /^HTTP\/\d\.\d (\d{3}) ?(.*)$/.exec(first);
  if (said === null) return undefined;
  const headers = lines.map((l) => l.split(/:(.*)/s)).map(([n, v = ""]): [string, string] => [n!.toLowerCase(), v.trim()]);
  const value = (name: string): string | undefined => headers.find(([n]) => n === name)?.[1];
  const head = { status: Number(said[1]), statusText: said[2]!, headers };
  const from = bytes.subarray(end + 4);
  const length = isHead || head.status < 200 || head.status === 204 || head.status === 304 ? 0 : value("content-length");
  if (length !== 0 && /chunked/i.test(value("transfer-encoding") ?? "")) return { ...head, ...unchunked(from) };
  if (length === undefined) return { ...head, body: from, whole: ended, rest: Buffer.alloc(0) };
  return { ...head, body: from.subarray(0, Number(length)), whole: from.length >= Number(length), rest: from.subarray(Number(length)) };
}

function readAnswers(bytes: Buffer, isHead: boolean, ended: boolean): Read[] {
  const out: Read[] = [];
  for (let rest = bytes; rest.length > 0; rest = out.at(-1)!.rest) {
    const next = readAnswer(rest, isHead, ended);
    if (next === undefined) break;
    out.push(next);
  }
  return out;
}

/** Sends these bytes over a connection of their own and waits until the server closes it, or has said all and leaves it open. The body is still packed. */
export function sendBytes(raw: Buffer, isHead: boolean, o: Pick<SendOptions, "host" | "port" | "timeoutMs" | "bodyBytes">): Promise<Answer> {
  const at = Date.now();
  const began = performance.now();
  return new Promise((resolve) => {
    let got = Buffer.alloc(0);
    let answered = began;
    let connected = false;
    let open: NodeJS.Timeout | undefined;
    const socket = connect(o.port, o.host);
    const finish = (closed: boolean): void => {
      clearTimeout(limit);
      clearTimeout(open);
      socket.destroy();
      const all = readAnswers(got, isHead, closed);
      const main = all.find((a) => a.status >= 200) ?? all[0];
      const others = all.filter((a) => a !== main).map((a): [string, string] => ["another answer", String(a.status)]);
      const { status, statusText, headers, body } = main ?? { status: 0, statusText: "", headers: [], body: Buffer.alloc(0) };
      const failure: Answer["failure"] =
        got.length > o.bodyBytes ? { kind: "large", text: `the body is larger than ${o.bodyBytes} bytes` }
        : main?.whole === false ? (closed ? { kind: "closed", text: `the connection ended in the middle of the answer, after ${body.length} bytes` } : { kind: "endless", text: `the answer did not end within ${o.timeoutMs} ms, after ${body.length} bytes` })
        : main !== undefined ? undefined
        : got.length > 0 ? { kind: "invalid", text: "the answer is not valid HTTP" }
        : !connected ? { kind: "closed", text: "the server takes no connection" }
        : closed ? undefined
        : { kind: "timeout", text: `no answer within ${o.timeoutMs} ms` };
      resolve({ status, statusText, headers: [...headers, ...others], body, at, ms: answered - began, closed, ...(failure === undefined ? {} : { failure }) });
    };
    const limit = setTimeout(() => finish(false), o.timeoutMs);
    socket.on("connect", () => (connected = true));
    socket.on("data", (d: Buffer) => {
      got = Buffer.concat([got, d]);
      answered = performance.now();
      clearTimeout(open);
      if (got.length > o.bodyBytes) finish(false);
      else if (readAnswers(got, isHead, false).at(-1)?.whole === true) open = setTimeout(() => finish(false), OPEN_MS);
    });
    // A server may close with an error of the connection, because it did not read all of the request.
    socket.on("error", () => undefined).on("close", () => finish(true));
    socket.write(raw);
  });
}
