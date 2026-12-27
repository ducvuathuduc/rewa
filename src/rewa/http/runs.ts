// Whole runs, compared: every answer in the order of the requests, then the
// files. Values that appear again later in a run (an id, a stored date) are
// followed through all answers and files of that run.

import { Links, type Moment, type Timeline } from "./changing.js";
import { type Changing, type Difference, type Result, answerText, compareAnswer } from "./compare.js";
import { type HttpIgnore, type HttpRequest, isSafe } from "./config.js";
import { compareFiles } from "./files.js";
import type { SideRun, Step } from "./run.js";

/** What one request or the files of one session showed. */
export interface StepResult extends Result {
  /** Position of the request; the number of requests stands for the files. */
  step: number;
  /** The port got no such request, and why. */
  skipped?: string;
  /** Last lines of the port when it went away here. */
  log?: string[];
}

export interface RunsInput {
  steps: readonly Step[];
  ignore: HttpIgnore;
  originals: readonly SideRun[];
  port: SideRun;
  /** False for a request whose answers of the original decide nothing. */
  counts?: (step: number) => boolean;
  /** The files say nothing after a run that was cut short. */
  files?: boolean;
}

/** An answer that only shows that the original itself failed. */
const failed = (status: number): boolean => status >= 500;

/** When each request was answered, and which ones may have written something: a stored time comes from one of them. */
const timeline = (steps: readonly Step[], originals: readonly SideRun[], port: SideRun): Timeline => ({
  runs: new Map([...originals, port].map((r) => [r.moments[0]?.start ?? 0, r.moments.map((m, i) => ({ at: m.at, end: m.at + (r.answers[i]?.ms ?? 0) }))])),
  writes: steps.flatMap((s, i) => (!isSafe(s.request.method) && originals.some((r) => (r.answers[i]?.status ?? 500) < 400) ? [i] : [])),
});

/** Whether HEAD tells a length that stays: that of a page with a time in it is another one now and then. */
function keepsLength({ request }: Step, steps: readonly Step[], runs: readonly SideRun[]): boolean {
  const get = steps.findIndex((s) => s.request.method === "GET" && s.request.path === request.path);
  const bodies = runs.flatMap((r) => r.answers[get]?.body ?? []);
  return bodies.every((b) => b.equals(bodies[0]!));
}

/** Compares one run of the port with two or more of the original. Results without anything to say are left out. */
export function compareRuns(o: RunsInput): StepResult[] {
  const { steps, ignore, originals, port } = o;
  const links = new Links(timeline(steps, originals, port));
  const out: StepResult[] = [];
  const add = (r: StepResult): void => {
    if (r.differences.length + r.changing.length + r.notCompared.length > 0 || r.skipped !== undefined) out.push(r);
  };
  for (const [i, step] of steps.entries()) {
    const { request, extra } = step;
    links.step = i;
    const asked = originals.filter((r) => r.answers[i] !== undefined);
    if (asked.length < 2 || (o.counts !== undefined && !o.counts(i))) continue;
    const samples = asked.map((r) => r.answers[i]!);
    const own = port.answers[i];
    if (own === undefined) {
      add({ step: i, differences: [], changing: [], notCompared: [], skipped: port.skipped.get(i) ?? "the port was not running" });
      continue;
    }
    // The original broke down on a request that nobody recorded: refusing it is enough.
    const broke = extra !== undefined && samples.every((s) => failed(s.status));
    if (broke && own.status >= 400) {
      add({ step: i, differences: [], changing: [{ part: "status", place: "", kind: `the original fails with ${samples[0]!.status}, so any refusal will do` }], notCompared: [] });
      continue;
    }
    const r = compareAnswer({ request, name: stepName(step), samples, moments: asked.map((x) => x.moments[i]!), port: own, portMoment: port.moments[i]!, links, ignore, ...(request.method === "HEAD" ? { length: keepsLength(step, steps, asked) } : {}) });
    if (broke) for (const d of r.differences) if (d.part === "status") d.why = "the original itself fails here, so any status of 400 or above will do, but the port takes the request";
    const crash = port.crashes.find((c) => c.step === i);
    if (crash !== undefined && !r.differences.some((d) => d.part !== "answer"))
      // "connection refused" is only the client's view of it.
      r.differences = [{ part: "answer", place: "", original: answerText(samples[0]!), port: `no answer: ${crash.how}`, cause: "crash" }];
    add({ step: i, differences: r.differences, changing: r.changing, notCompared: r.notCompared, ...(crash === undefined ? {} : { log: crash.log }) });
  }
  // A mistake in the background ends a server after an answer that was right.
  for (const [session, { step, how, log }] of port.ended)
    if (!originals.some((r) => r.ended.has(session))) add({ step, differences: [{ part: "answer", place: "", original: "the server goes on after it", port: `${how} after it`, cause: "ended" }], changing: [], notCompared: [], log });
  if (o.files === false) return out;
  links.step = steps.length;
  const end = (r: SideRun): Moment => ({ start: r.moments[0]?.start ?? 0, at: r.moments.at(-1)?.at ?? 0 });
  for (const session of originals[0]!.files.keys()) {
    const trees = originals.map((r) => r.files.get(session));
    const own = port.files.get(session);
    if (own === undefined || !trees.every((t) => t !== undefined)) continue;
    const r = compareFiles({ samples: trees, moments: originals.map(end), port: own, portMoment: end(port), links, ignore, session });
    add({ step: steps.length, differences: r.differences, changing: r.changing, notCompared: r.notCompared });
  }
  return out;
}

/** Differences with one cause: the first of them, and the requests that show the same. */
export interface Group extends Difference {
  request?: HttpRequest;
  /** What REWA changed: "without title"; absent for a request of the file. */
  extra?: string;
  /** Kind of the change, a word for `ignore.extra`. */
  kind?: string;
  step: number;
  /** Names of all requests with this cause, in order. */
  requests: string[];
  log?: string[];
}

/** Headers that no page reads and no browser needs to work, and the words behind the status, which HTTP/2 does not send. */
const SPARE = /^status text$|^header (?:etag|last-modified|accept-ranges|cache-control|age|expires|via|x-(?!frame-options|content-type-options|csrf|xsrf|total|page|next|link).*|request-id|server-timing|content-language|status)$/;
export const isSpare = (d: Difference): boolean => SPARE.test(d.part);

/** Spare headers last: nothing else goes wrong because of them. */
export const byWeight = (groups: readonly Group[]): Group[] => [...groups.filter((g) => !isSpare(g)), ...groups.filter(isSpare)];

/** What a result is called that belongs to no request. */
export const FILES = "the files";
export const stepName = (s: Step | undefined): string => (s === undefined ? FILES : s.extra === undefined ? s.request.name : `${s.request.name} ${s.extra}`);

/** Puts differences with the same cause together, in the order of the requests; `into` holds those of an earlier run. */
export function groupDifferences(results: readonly StepResult[], steps: readonly Step[], into: readonly Group[] = []): Group[] {
  const groups = new Map(into.map((g) => [g.cause, g]));
  for (const r of [...results].sort((a, b) => a.step - b.step)) {
    const s = steps[r.step];
    for (const d of r.differences) {
      const known = groups.get(d.cause);
      if (known === undefined) groups.set(d.cause, { ...d, step: r.step, requests: [stepName(s)], ...(s === undefined ? {} : { request: s.request, ...(s.extra === undefined ? {} : { extra: s.extra }), ...(s.kind === undefined ? {} : { kind: s.kind }) }), ...(r.log === undefined ? {} : { log: r.log }) });
      else if (!known.requests.includes(stepName(s))) known.requests.push(stepName(s));
    }
  }
  return [...groups.values()];
}

export interface ChangingGroup extends Changing {
  requests: string[];
}

/** The places whose value is not compared, each once, with the requests that have it. */
export function groupChanging(results: readonly StepResult[], steps: readonly Step[], into: readonly ChangingGroup[] = []): ChangingGroup[] {
  // A sample value in the words differs from run to run.
  const keyOf = (part: string, place: string, kind: string): string => `${part} ${place} ${kind.replace(/such as .*/, "")}`;
  const groups = new Map(into.map((g) => [keyOf(g.part, g.place, g.kind), g]));
  for (const r of results) {
    for (const c of r.changing) {
      const place = c.place.replace(/\/\d+(?=\/|$)/g, "/*");
      const key = keyOf(c.part, place, c.kind);
      const known = groups.get(key);
      const name = stepName(steps[r.step]);
      if (known === undefined) groups.set(key, { ...c, place, requests: [name] });
      else if (!known.requests.includes(name)) known.requests.push(name);
    }
  }
  return [...groups.values()];
}
