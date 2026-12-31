// The last round: what no request shows that goes out alone. Both servers
// start once more and get the recorded requests. Then come the questions of
// this round, which may leave any data behind: nobody looks at it any more.

import { availableParallelism } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { type Answer, type Outgoing, isFailure, isGood, send, statusAt } from "./client.js";
import type { Result } from "./compare.js";
import { type HttpConfig, type HttpRequest, type SideName, placeholders, routeOf } from "./config.js";
import type { ExtraKind } from "./extra.js";
import { type RunOptions, type SideRun, type Step, runSide } from "./run.js";
import { GOES_ON, type StepResult } from "./runs.js";
import { rawQuestions } from "./raw.js";
import type { HttpServer } from "./servers.js";
import { isWaiting, mixedCrowd, slowClients, waitingCrowd } from "./together.js";

/** A server that has answered the recorded requests. */
export interface Asked {
  config: HttpConfig;
  server: HttpServer;
}

/** One question of the last round. */
export interface Question<T = unknown> {
  /** What the result calls it. */
  step: Step & { extra: string; kind: ExtraKind };
  /** Asks one server, and gives what came back. `own` is the request of the step with its saved values filled in; it went out once already. */
  ask(at: Asked, own: Outgoing): Promise<T>;
  /** What is wrong when the port says `port` and the original `original`. */
  compare?(original: T, port: T): Pick<Result, "differences"> & Partial<Result>;
  /** False for a question that only names what it saw and never refuses a port, so a slow answer afterwards says nothing about it. */
  mayStop?: boolean;
}

/** Longest wait for a server that may be gone. */
const GONE_MS = 3_000;

/** A request to the server of `at`, over a connection of its own. */
export const ask = (at: Asked, out: Outgoing, timeoutMs = at.config.limits.timeoutMs): Promise<Answer> => send(out, { host: at.server.host, port: at.server.port, timeoutMs, bodyBytes: at.config.limits.bodyBytes });

/** What is wrong with the server now; undefined when it still serves. `works` is a request that it answered well before. */
async function wrongWith(at: Asked, works: Outgoing | undefined): Promise<string | undefined> {
  const { server, config } = at;
  const statusNow = (): Promise<number> => works === undefined ? statusAt(server.host, server.port, config[server.side].ready.replaceAll("{port}", String(server.port)), GONE_MS) : ask(at, works, GONE_MS).then((a) => a.status);
  let status = await statusNow();
  // A busy computer may hold an answer back for a moment: ask once more before calling the server gone.
  if (status === 0) {
    await sleep(250);
    status = await statusNow();
  }
  if (status === 0) return server.ended() === undefined ? "it does not answer any more" : `it ended with ${server.ended()}`;
  return works !== undefined && isFailure(status) ? `it answers ${status} from then on` : undefined;
}

/** What one side said to each question, and after which one it stopped to serve. */
interface Said {
  values: Map<Question, unknown>;
  stopped?: { after: Question; how: string; log: string[] };
  run: SideRun;
}

async function askSide(o: LastRoundInput, side: SideName, questions: readonly Question[]): Promise<Said> {
  const values = new Map<Question, unknown>();
  let stopped: Said["stopped"];
  const beforeEnd: RunOptions["beforeEnd"] = async (session, server, sent, answers) => {
    const at = { config: o.config, server };
    const works = o.requests.map((r, i) => r.session === session && r.method === "GET" && isGood(answers[i]?.status ?? 0)).lastIndexOf(true);
    for (const [i, q] of questions.entries()) {
      const own = sent.get(o.requests.length + i);
      if (q.step.request.session !== session || own === undefined) continue;
      if (stopped !== undefined) return;
      values.set(q, await q.ask(at, own));
      if (q.mayStop === false) continue;
      const how = await wrongWith(at, sent.get(works));
      if (how !== undefined) stopped = { after: q, how, log: server.tail() };
    }
  };
  // The questions stand behind the recorded requests, so that a saved id is filled into them.
  const steps = [...o.requests.map((request) => ({ request })), ...questions.map((q) => q.step)];
  const run = await runSide({ config: o.config, side, steps, beforeEnd, ...o.tape });
  return { values, run, ...(stopped === undefined ? {} : { stopped }) };
}

export interface LastRoundInput {
  config: HttpConfig;
  tape: Pick<RunOptions, "tape">;
  requests: readonly HttpRequest[];
  questions: readonly Question[];
}

/** Asks both sides all questions and compares what they say. `asked`: the questions that the original answered. */
export async function lastRound(o: LastRoundInput): Promise<{ steps: Step[]; results: StepResult[] }> {
  const original = await askSide(o, "source", o.questions);
  // What the original does not survive is no measure for a port.
  const questions = o.questions.filter((q) => original.values.has(q) && original.stopped?.after !== q);
  if (original.run.down !== undefined || questions.length === 0) return { steps: [], results: [] };
  const port = await askSide(o, "candidate", questions);
  const results = questions.flatMap((q, step): StepResult[] => {
    if (!port.values.has(q)) return [];
    const r = q.compare?.(original.values.get(q), port.values.get(q));
    const stopped = port.stopped?.after === q ? port.stopped : undefined;
    return [{
      step,
      differences: [...(stopped === undefined ? [] : [{ part: "answer", place: "", original: GOES_ON, port: stopped.how, cause: "broken" }]), ...(r?.differences ?? [])],
      changing: r?.changing ?? [],
      notCompared: r?.notCompared ?? [],
      ...(stopped === undefined ? {} : { log: stopped.log }),
    }];
  });
  return { steps: questions.map((q) => q.step), results };
}

// ---------------------------------------------------------------------------
// The questions

const MOST_READS = 8;

/** All questions for these requests. `answers`: what the original said to each one when it was recorded. */
export function questionsFor(requests: readonly HttpRequest[], answers: readonly (Answer | undefined)[], failed: readonly Step[], ignore: readonly string[] = []): Question[] {
  // The session with the most reading requests has the server that most clients use.
  const reads = requests.filter((r, i) => r.raw === undefined && r.method === "GET" && isGood(answers[i]?.status ?? 0) && !answers[i]!.events && !hasPlaceholder(r));
  const count = (session: string): number => reads.filter((r) => r.session === session).length;
  const main = [...new Set(reads.map((r) => r.session))].sort((a, b) => count(b) - count(a))[0];
  const own = reads.filter((r) => r.session === main);
  const quick = own.filter((r) => !isWaiting(answers[requests.indexOf(r)])).slice(0, MOST_READS);
  const slow = own.find((r) => isWaiting(answers[requests.indexOf(r)]));
  const write = requests.find((r, i) => r.raw === undefined && r.session === main && r.method === "POST" && r.body !== undefined && isGood(answers[i]?.status ?? 0) && !hasPlaceholder(r));
  const all = [
    ...(quick[0] === undefined ? [] : [mixedCrowd(quick), slowClients(quick[0]), ...rawQuestions(quick[0], write)]),
    ...(slow === undefined ? [] : [waitingCrowd(slow)]),
    ...manyErrors(failed),
  ] as Question[];
  return all.filter((q) => !ignore.includes(q.step.kind));
}
const hasPlaceholder = (r: HttpRequest): boolean => placeholders(r).length > 0;

// ---------------------------------------------------------------------------
// The same error many times

/** More than most pools have threads: a server that loses one with each error has none left. */
const TIMES = Math.max(40, 2 * availableParallelism());
const AT_ONCE = 8;
/** Longest time for the repeats of one request. */
const REPEAT_MS = 3_000;
/** Requests that are repeated, each of another route when there are so many. */
const MOST_ERRORS = 3;

/** Requests that end with an error of the server on both sides: each one may cost the port a thread, and one alone shows nothing. */
export function manyErrors(failed: readonly Step[]): Question[] {
  const routes = failed.map((s) => routeOf(s.request));
  const apart = failed.filter((_, i) => routes.indexOf(routes[i]!) === i);
  return [...apart, ...failed.filter((s) => !apart.includes(s))].slice(0, MOST_ERRORS).map((s): Question => {
    const step = { request: s.request, extra: `${s.extra === undefined ? "" : `${s.extra}, `}${TIMES} times`, kind: "an error many times" } as const;
    return {
      step,
      ask: async (at, own) => {
        const until = Date.now() + REPEAT_MS;
        for (let n = 0; n < TIMES && Date.now() < until; n += AT_ONCE) await Promise.all(Array.from({ length: Math.min(AT_ONCE, TIMES - n) }, () => ask(at, own, GONE_MS)));
      },
    };
  });
}
