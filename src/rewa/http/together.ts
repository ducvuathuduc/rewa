// Several requests at one moment. Each answer has to be the one that the same
// server gives to the same request alone, and a server that waits has to wait
// for all of them at the same time.

import { type Socket, connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { type Answer, type Outgoing, isFailure, isGood, send, statusAt } from "./client.js";
import { type Difference, answerText, compareAnswer } from "./compare.js";
import type { HttpRequest } from "./config.js";
import { Links, type Moment } from "./changing.js";
import type { Asked, Question } from "./last-round.js";
import { outgoing } from "./run.js";

/** So many requests go out at one moment. */
export const CROWD = 40;
/** Connections that are opened at one time: some servers have room for five that they have not taken yet. */
const OPENED = 4;
/** So often is one connection tried. */
const TRIES = 10;
/** An answer that takes this long waits for something, and does not only work. */
const WAITS_MS = 100;
/** A port is slow in a crowd when it needs so many times as long as the original, and so much more. */
const SLOW = { times: 2.5, ms: 300 } as const;

/** Open connections to the server. Those that fail are left out. */
async function connected(at: Asked, n: number): Promise<Socket[]> {
  const opened = (): Promise<Socket | undefined> => new Promise((done) => {
    const s = connect(at.server.port, at.server.host);
    // For good: an open connection may break later, when nobody waits for it any more.
    s.once("connect", () => done(s)).on("error", () => done(undefined));
    s.setTimeout(3_000, () => done(undefined));
  });
  // Windows refuses a new connection while others still wait to be taken. That says nothing about the program, and clients try again.
  const one = async (): Promise<Socket | undefined> => {
    for (let tried = 1; ; tried++) {
      const s = await opened();
      if (s !== undefined || tried === TRIES) return s;
      await sleep(100);
    }
  };
  const out: Socket[] = [];
  for (let i = 0; i < n; i += OPENED) out.push(...(await Promise.all(Array.from({ length: Math.min(OPENED, n - i) }, one))).flatMap((s) => s ?? []));
  return out;
}

/** Sends all requests at one moment, each over an open connection of its own that stays open as that of a browser does. */
async function atOnce(at: Asked, all: readonly Outgoing[]): Promise<{ answers: Answer[]; ms: number }> {
  const sockets = await connected(at, all.length);
  const began = performance.now();
  try {
    const answers = await Promise.all(all.map((out, i) => send({ ...out, headers: { ...out.headers, connection: "keep-alive" } }, { host: at.server.host, port: at.server.port, timeoutMs: at.config.limits.timeoutMs, bodyBytes: at.config.limits.bodyBytes, ...(sockets[i] === undefined ? {} : { socket: sockets[i] }) })));
    return { answers, ms: performance.now() - began };
  } finally {
    for (const s of sockets) s.destroy();
  }
}

const momentOf = (a: Answer): Moment => ({ start: a.at, at: a.at, end: a.at + a.ms });

interface Mixed {
  /** Two answers to each request alone, and the ones that came in the crowd. */
  alone: Answer[][];
  crowd: Answer[][];
}

/** The first answer in the crowd that is not the one that the server gives alone. */
function wrongInCrowd({ alone, crowd }: Mixed, i: number, request: HttpRequest): Difference | undefined {
  const samples = alone[i]!;
  if (!samples.every((a) => isGood(a.status))) return undefined;
  for (const a of crowd[i]!) {
    const [d] = compareAnswer({ request, samples, moments: samples.map(momentOf), port: a, portMoment: momentOf(a), links: new Links(), ignore: { headers: ["age"], json: [], files: [], bodies: [], extra: [] } }).differences;
    if (d !== undefined) return d;
  }
  return undefined;
}

/** Different reading requests of one session, all at one moment. */
export function mixedCrowd(reads: readonly HttpRequest[]): Question<Mixed> {
  return {
    step: { request: reads[0]!, extra: `among ${CROWD} requests at once`, kind: "several requests at once" },
    ask: async (at) => {
      const outs = reads.map((r) => outgoing(r, new Map()));
      const alone: Answer[][] = [];
      for (const out of outs) alone.push([await send(out, optionsOf(at)), await send(out, optionsOf(at))]);
      const { answers } = await atOnce(at, Array.from({ length: CROWD }, (_, i) => outs[i % outs.length]!));
      return { alone, crowd: outs.map((_, i) => answers.filter((__, n) => n % outs.length === i)) };
    },
    compare: (original, port) => ({
      differences: reads.flatMap((r, i): Difference[] => {
        const d = wrongInCrowd(original, i, r) === undefined ? wrongInCrowd(port, i, r) : undefined;
        return d === undefined ? [] : [{ ...d, place: `${d.place === "" ? "" : `${d.place} `}of ${r.name}`, why: "the port answers it right when it comes alone", cause: `crowd ${r.name}` }];
      }).slice(0, 3),
    }),
  };
}

const optionsOf = (at: Asked): { host: string; port: number; timeoutMs: number; bodyBytes: number } => ({ host: at.server.host, port: at.server.port, timeoutMs: at.config.limits.timeoutMs, bodyBytes: at.config.limits.bodyBytes });

interface Waited {
  aloneMs: number;
  crowdMs: number;
  answers: Answer[];
}

/** The same request many times at one moment, for one on which the original waits. */
export function waitingCrowd(slow: HttpRequest): Question<Waited> {
  return {
    step: { request: slow, extra: `${CROWD} times at once`, kind: "several requests at once" },
    ask: async (at, own) => {
      const alone = await send(own, optionsOf(at));
      // The better one of two, because a busy computer slows any of them down.
      const [a, b] = [await atOnce(at, Array.from({ length: CROWD }, () => own)), await atOnce(at, Array.from({ length: CROWD }, () => own))];
      return { aloneMs: alone.ms, crowdMs: Math.min(a.ms, b.ms), answers: [...a.answers, ...b.answers] };
    },
    compare: (original, port) => {
      const failed = original.answers.every((a) => isGood(a.status)) ? port.answers.find((a) => isFailure(a.status)) : undefined;
      if (failed !== undefined) return { differences: [{ part: "answer", place: "", original: answerText(original.answers[0]!), port: answerText(failed), why: "the port answers it right when it comes alone", cause: "crowd" }] };
      // A port that needs longer for one request also needs longer for many: that is its speed and no mistake.
      const fair = original.crowdMs * Math.max(1, port.aloneMs / Math.max(1, original.aloneMs));
      if (port.crowdMs <= SLOW.times * fair + SLOW.ms) return { differences: [] };
      const ms = (n: number): string => `all answers after ${Math.round(n)} ms`;
      return { differences: [{ part: "time", place: "", original: ms(original.crowdMs), port: ms(port.crowdMs), why: "the port lets requests wait for each other", cause: "crowd time" }] };
    },
  };
}

/** Whether a request waits long enough to show how many of them a server can hold at once. */
export const isWaiting = (a: Answer | undefined): boolean => a !== undefined && isGood(a.status) && a.ms >= WAITS_MS;

/** Clients that send half a request and then nothing more. */
const HALF = 12;

/** Slow clients: whether the server answers others while they keep their connections open. It serves again afterwards, and a server in front of it can hold such clients back, so this is named and no port is refused for it. */
export function slowClients(r: HttpRequest): Question<number> {
  return {
    step: { request: r, extra: `while ${HALF} clients have sent half a request`, kind: "several requests at once" },
    mayStop: false,
    ask: async (at, own) => {
      const sockets = await connected(at, HALF);
      try {
        for (const s of sockets) s.write(`POST ${own.path} HTTP/1.1\r\nHost: localhost:${at.server.port}\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{`);
        return await statusAt(at.server.host, at.server.port, own.path, 3_000);
      } finally {
        for (const s of sockets) s.destroy();
      }
    },
    compare: (original, port) => ({ differences: [], changing: original !== 0 && port === 0 ? [{ part: "answer", place: "", kind: "slow clients hold up all others", seen: { original: String(original), port: "no answer within 3 seconds" } }] : [] }),
  };
}
