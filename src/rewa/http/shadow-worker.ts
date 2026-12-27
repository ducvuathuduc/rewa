// The half of `rewa http shadow` that sends copies to the port and compares.
// It runs in a thread of its own: comparing one large answer takes longer than
// a user should wait for another one.

import { parentPort, workerData } from "node:worker_threads";
import { Links, type Moment } from "./changing.js";
import { type Answer, Connection, type Outgoing, decodeBody } from "./client.js";
import { type Difference, MISSING, type Result, compareAnswer } from "./compare.js";
import { type HttpIgnore, type HttpRequest, isSafe } from "./config.js";
import { HOP, type RawRequest, type Target } from "./proxy.js";

/** What the thread is started with. */
export interface ShadowWork {
  original: Target;
  port: Target;
  ignore: HttpIgnore;
  keepBodies: boolean;
  /** Bytes of one body that are kept. */
  keep: number;
}

/** One request that users sent, with the answer they got. */
export interface Seen {
  raw: RawRequest;
  answer: Answer;
}

/** A difference of one answer. */
export interface Found {
  /** Differences with the same key are of one kind. */
  key: string;
  /** `GET /quote/*` */
  route: string;
  /** "status", "body", "header location". */
  part: string;
  place: string;
  /** What is wrong, without a value. */
  what: string;
  /** Status and bytes of both answers. */
  status: { original: number; port: number };
  bytes: { original: number; port: number };
  /** Only when the values are to be kept. */
  example?: { path: string; original: string; port: string; why?: string };
}

/** What became of one request. */
export interface Outcome {
  /** Undefined when a difference could not be confirmed. */
  found?: Found[];
  withoutBody?: true;
}

/** Copies that are on their way at the same time. */
const AT_ONCE = 4;
const TIMEOUT_MS = 10_000;
/** A kind of difference that was confirmed this often counts without asking the original again. */
const SURE_AFTER = 3;
/** An open order comes out the same by chance: the original is asked again this often at most. */
const MOST_AGAIN = 5;

/** A path without what may name a person or a thing: only plain words stay. */
export const routeText = (method: string, path: string): string => `${method} ${path.split("?")[0]!.split("/").map((s) => (s === "" || /^(?:[a-z][a-z_-]{0,39}|v\d+)(?:\.[a-z]{1,5})?$/i.test(s) ? s : "*")).join("/")}`;

/** `/users/*` for an object whose keys are ids; `/items/*` for a list. */
const placeText = (place: string): string => (place.startsWith("/") ? place.split("/").map((s) => (s === "" || /^[a-z_$][a-z_$-]*\d{0,2}$/i.test(s) ? s : "*")).join("/") : place);

/** What is wrong with a difference, in words that hold no value of an answer. */
function plainWords(d: Difference): string {
  const statusOf = (text: string): string => /^\d{3}(?= |$)/.exec(text)?.[0] ?? text.slice(0, 120);
  if (d.part === "status" || d.part === "answer") return `original ${statusOf(d.original)}, port ${statusOf(d.port)}`;
  if (d.port === MISSING) return "missing in the port";
  if (d.original === MISSING) return "only in the port";
  return d.why !== undefined && /^the port sends (?:an? \w+|null), the original (?:an? \w+|null)$|^the same \d+ (?:items?|lines) in another order$|^the key has another name$|^another item stands here$/.test(d.why) ? d.why : "another value";
}

/** The request as the original got it. Links in an answer often hold the name of the host, so both get the same one. */
function outgoing(r: RawRequest, original: Target): Outgoing {
  const headers: Record<string, string> = {};
  for (const [n, v] of r.headers) if (!HOP.has(n) && n !== "expect" && n !== "content-length") headers[n] = headers[n] === undefined ? v : `${headers[n]}${n === "cookie" ? "; " : ", "}${v}`;
  if (!original.local || headers.host === undefined) headers.host = new URL(original.origin).host;
  return { method: r.method, path: r.path, headers, ...(r.body.length === 0 ? {} : { body: r.body }) };
}

/** An answer that was passed on, with its body as a client reads it. */
async function readable(a: Answer, keep: number): Promise<Answer> {
  if (a.failure !== undefined || a.body.length === 0) return a;
  try {
    return { ...a, body: await decodeBody(a.body, a.headers.filter(([n]) => n === "content-encoding").map(([, v]) => v).join(","), keep) };
  } catch {
    return { ...a, failure: { kind: "large", text: `the body is larger than ${keep} bytes` } };
  }
}

const momentOf = (a: Answer): Moment => ({ start: a.at, at: a.at, end: a.at + a.ms });

/** Gives a function that compares what users got with what the port answers. */
export function comparer(o: ShadowWork): (s: Seen) => Promise<Outcome> {
  // Connections stay open: on a busy site, a new one for each copy would use up the free ports of this computer.
  const lineTo = (t: Target): Connection => new Connection({ host: t.host, port: t.port, secure: t.secure, local: t.local, timeoutMs: TIMEOUT_MS, bodyBytes: o.keep });
  const free = Array.from({ length: AT_ONCE }, () => lineTo(o.port));
  const waiting: ((line: Connection) => void)[] = [];
  /** One line only: the original gets one more request at a time, so that its users do not feel it. */
  const second = lineTo(o.original);
  let turn: Promise<unknown> = Promise.resolve();
  const askAgain = (r: Outgoing): Promise<Answer> => {
    const answer = turn.then(() => second.send(r));
    turn = answer;
    return answer;
  };
  const askPort = async (r: Outgoing): Promise<Answer> => {
    const line = free.pop() ?? (await new Promise<Connection>((got) => waiting.push(got)));
    const answer = await line.send(r);
    const next = waiting.shift();
    if (next === undefined) free.push(line);
    else next(line);
    return answer;
  };
  const confirmed = new Map<string, number>();
  const keyOf = (route: string, d: Difference): string => `${route} ${d.part} ${d.place.startsWith("/") ? placeText(d.place) : d.place.replace(/\d+/, "")} ${d.part === "answer" ? "" : plainWords(d)}`;

  return async ({ raw, answer }) => {
    const out = outgoing(raw, o.original);
    const first = await readable(answer, o.keep);
    const port = await askPort(out);
    const route = routeText(raw.method, raw.path);
    const request: HttpRequest = { name: route, method: raw.method, path: raw.path, headers: {}, save: {}, restart: false, session: "" };
    const samples = [first, first];
    const look = (): Result => compareAnswer({ request, samples, moments: samples.map(momentOf), port, portMoment: momentOf(port), links: new Links(), ignore: o.ignore });
    let r = look();
    const isSure = (): boolean => r.differences.every((d) => (confirmed.get(keyOf(route, d)) ?? 0) >= SURE_AFTER);
    for (let n = 1; isSafe(raw.method) && r.differences.length > 0 && !isSure() && n <= Math.min(MOST_AGAIN, Math.max(...r.differences.map((d) => d.asks ?? 1))); n++) {
      const again = await askAgain(out);
      if (again.failure !== undefined && again.failure.kind !== "large") return {};
      if (n === 1) samples[1] = again;
      else samples.push(again);
      r = look();
    }
    const found = [...new Map(r.differences.map((d) => [keyOf(route, d), d]))].map(([key, d]): Found => ({
      key, route, part: d.part, place: placeText(d.place), what: plainWords(d),
      status: { original: first.status, port: port.status },
      bytes: { original: first.body.length, port: port.body.length },
      ...(o.keepBodies ? { example: { path: raw.path, original: d.original, port: d.port, ...(d.why === undefined ? {} : { why: d.why }) } } : {}),
    }));
    for (const { key } of found) confirmed.set(key, (confirmed.get(key) ?? 0) + 1);
    return { found, ...(r.notCompared.length > 0 ? { withoutBody: true } : {}) };
  };
}

if (parentPort !== null) {
  const port = parentPort;
  const compare = comparer(workerData as ShadowWork);
  // A message holds plain bytes and no Buffer.
  const bytes = (b: Uint8Array): Buffer => Buffer.from(b.buffer, b.byteOffset, b.byteLength);
  port.on("message", ({ raw, answer }: Seen) => {
    void compare({ raw: { ...raw, body: bytes(raw.body) }, answer: { ...answer, body: bytes(answer.body) } })
      .catch((): Outcome => ({}))
      .then((outcome) => port.postMessage(outcome));
  });
}
