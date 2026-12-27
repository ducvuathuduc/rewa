// Requests that no HTTP client sends, written to a socket byte by byte. The
// HTTP library of each language answers most of them in its own way, so an
// answer alone is no difference. What a port must not do: answer a request
// that hides in the body of another one, take a length that the original
// refuses, or stop to serve.

import { connect } from "node:net";
import { type Outgoing, isGood } from "./client.js";
import type { HttpRequest } from "./config.js";
import type { Asked, Question } from "./last-round.js";

/** What came back on one connection: the status of each answer. */
type Statuses = number[];

/** Time without a new byte after which an answer counts as complete, and the longest wait for the first one. */
const QUIET_MS = 150;
const RAW_MS = 1_500;

/** Writes the bytes, and reads until the server closes or falls silent. */
function sendRaw(at: Asked, text: string): Promise<Statuses> {
  return new Promise((done) => {
    let got = "";
    let timer: NodeJS.Timeout;
    const socket = connect(at.server.port, at.server.host);
    const end = (): void => {
      clearTimeout(timer);
      socket.destroy();
      done([...got.matchAll(/HTTP\/1\.[01] (\d{3})\b/g)].map((m) => Number(m[1])));
    };
    timer = setTimeout(end, RAW_MS);
    socket.on("data", (d: Buffer) => {
      got += d.toString("latin1");
      clearTimeout(timer);
      timer = setTimeout(end, QUIET_MS);
    });
    // A server may refuse the head and close while the rest is still on its way.
    socket.on("error", end).on("close", end);
    socket.write(Buffer.from(text, "latin1"));
  });
}

/** One form of a raw request. */
interface Form {
  words: string;
  text(read: string, write: (length: string, body: string) => string, host: string): string;
  /** The length of the body is not clear, so taking the request may let another one slip through. */
  length?: true;
}

const chunk = (body: string): string => `${body.length.toString(16)}\r\n${body}\r\n0\r\n\r\n`;
const get = (path: string, host: string, version = "1.1"): string => `GET ${path} HTTP/${version}\r\nHost: ${host}\r\n\r\n`;

const FORMS: readonly Form[] = [
  { words: "with an absolute address", text: (path, _, host) => get(`http://${host}${path}`, host) },
  { words: "over HTTP/1.0", text: (path, _, host) => get(path, host, "1.0") },
  { words: "without a Host header", text: (path) => `GET ${path} HTTP/1.1\r\n\r\n` },
  { words: "with the unknown method REWA", text: (path, _, host) => get(path, host).replace("GET", "REWA") },
  { words: "with a header of 20,000 letters", text: (path, _, host) => get(path, host).replace("\r\n\r\n", `\r\nX-Long: ${"a".repeat(20_000)}\r\n\r\n`) },
  // Who reads the body by its length finds a second request in the first chunk.
  { words: "with Content-Length and chunks, and another request inside", length: true, text: (path, write, host) => {
    const inner = get(path, host);
    return write(`Content-Length: ${inner.length.toString(16).length + 2}\r\nTransfer-Encoding: chunked`, chunk(inner));
  } },
  { words: "with the Content-Length abc, and another request behind", length: true, text: (path, write, host) => write("Content-Length: abc", get(path, host)) },
  { words: "with two different Content-Length headers", length: true, text: (path, write, host) => write("Content-Length: 0\r\nContent-Length: 5", get(path, host)) },
];

const said = (s: Statuses): string => (s.length === 0 ? "no answer" : s.join(" and "));

/** The raw forms of one reading request, and those with a body of one writing request. A length that is not clear is a danger for whoever stands in front of the port: RFC 9112 tells servers to refuse it, or to read by the chunks alone. */
export function rawQuestions(read: HttpRequest, write: HttpRequest | undefined): Question<Statuses>[] {
  return FORMS.filter((f) => f.length === undefined || write !== undefined).map((form): Question<Statuses> => ({
    step: { request: form.length === undefined ? read : write!, extra: form.words, kind: "a raw request" },
    ask: async (at, own) => {
      const host = `localhost:${at.server.port}`;
      const target = own.path;
      const headers = Object.entries(own.headers).filter(([n]) => !/^(?:content-length|transfer-encoding|host|connection)$/.test(n)).map(([n, v]) => `${n}: ${v}\r\n`).join("");
      const post = (length: string, body: string): string => `${own.method} ${target} HTTP/1.1\r\nHost: ${host}\r\n${headers}${length}\r\n\r\n${body}`;
      return sendRaw(at, form.text(form.length === undefined ? target : read.path, post, host));
    },
    compare: (original, port) => {
      const [first] = port;
      const hidden = port.filter(isGood).length > original.filter(isGood).length && port.length > original.length;
      const takes = form.length === true && !original.some(isGood) && first !== undefined && isGood(first) && !form.words.includes("chunks");
      if (hidden || takes)
        return { differences: [{ part: "answer", place: "", original: said(original), port: said(port), why: hidden ? "the port answers a request that hides in the body of another one" : "the port takes a length that no server may take", cause: "raw" }] };
      return { differences: [], ...(said(original) === said(port) ? {} : { changing: [{ part: "answer", place: "", kind: "each HTTP library answers it in its own way", seen: { original: said(original), port: said(port) } }] }) };
    },
  }));
}
