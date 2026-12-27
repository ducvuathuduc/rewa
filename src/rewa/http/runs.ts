// Whole runs, compared: every answer in the order of the requests, then the
// files. Values that appear again later in a run (an id, a stored date) are
// followed through all answers and files of that run.

import { isUtf8 } from "node:buffer";
import { withoutTraces } from "../app/traces.js";
import { Links, type Moment, type Timeline, endOf, maskText } from "./changing.js";
import { type Answer, isGood } from "./client.js";
import { type Changing, type Difference, type Result, answerText, compareAnswer, isLibraryError, readBody } from "./compare.js";
import { type HttpIgnore, type HttpRequest, isSafe } from "./config.js";
import type { ExtraKind } from "./extra.js";
import { compareFiles } from "./files.js";
import { sameJson } from "./json.js";
import { OUTSIDE } from "./odd-paths.js";
import { type Call, callsBody, groupSizes } from "./outgoing.js";
import { ownDetail, ownWay } from "./own-way.js";
import type { SideRun, Step } from "./run.js";

/** What one request or the files of one session showed. */
export interface StepResult extends Result {
  /** Position of the request; the number of requests stands for the files. */
  step: number;
  /** The port got no such request, and why. */
  skipped?: string;
  /** Last lines of the port when it went away here. */
  log?: string[];
  /** The two sides hold other data behind this request, and both may be right. */
  apart?: true;
}

export interface RunsInput {
  steps: readonly Step[];
  ignore: HttpIgnore;
  originals: readonly SideRun[];
  port: SideRun;
  /** False for a request whose answers of the original decide nothing. */
  counts?: (step: number) => boolean;
  /** Whether any refusal will do when the original breaks down on this request. Without it, that holds for the extra requests. */
  mayRefuse?: (step: number) => boolean;
  /** The files say nothing after a run that was cut short. */
  files?: boolean;
}

export const GOES_ON = "the server goes on after it";

/** When a request left and when its answer was there. */
const momentOf = (r: SideRun, step: number): Moment => ({ ...r.moments[step]!, end: r.moments[step]!.at + (r.answers[step]?.ms ?? 0) });

/** An answer that only shows that the original itself failed. */
const failed = (status: number): boolean => status >= 500;

/** Forms of a path that many servers refuse, or send on to a clean one, before the program sees the request. Each library has a status of its own for that. */
const REFUSED_EARLY: ReadonlySet<string | undefined> = new Set<ExtraKind>(["a broken percent sign", "a doubled slash", "a parent folder in the path", OUTSIDE, "a name that no file can have", "a stream of a file"]);
/** Of these, the ones that a program looks for on the disk: when it fails there with words of its own, that is its mistake. */
const LOOKED_FOR: ReadonlySet<string | undefined> = new Set<ExtraKind>([OUTSIDE, "a name that no file can have", "a stream of a file"]);

/** When each request was answered, and which ones may have written something: a stored time comes from one of them. */
const timeline = (steps: readonly Step[], originals: readonly SideRun[], port: SideRun): Timeline => ({
  runs: new Map([...originals, port].map((r) => [r.moments[0]?.start ?? 0, r.moments.map((m, i) => ({ at: m.at, end: m.at + (r.answers[i]?.ms ?? 0) }))])),
  writes: steps.flatMap((s, i) => (!isSafe(s.request.method) && originals.some((r) => (r.answers[i]?.status ?? 500) < 400) ? [i] : [])),
});

/** Another answer of the port that does not count: named with both, unless the original itself varies. */
function seenAnswer(samples: readonly Answer[], own: Answer, kind: string): Changing[] {
  // Each language writes its own trace, so the message in front of it is what counts.
  const text = (a: Answer): string => answerText(isUtf8(a.body) ? { ...a, body: Buffer.from(withoutTraces(a.body.toString("utf8"))) } : a);
  const [original, port] = [text(samples[0]!), text(own)];
  const [a, b] = [readBody(samples[0]!), readBody(own)];
  if (original === port || (samples[0]!.status === own.status && "json" in a && "json" in b && sameJson(a.json, b.json))) return [];
  return [{ part: "status", place: "", kind, ...(samples.every((s) => text(s) === original) ? { seen: { original, port } } : {}) }];
}

/** Whether HEAD tells a length that stays: that of a page with a time in it is another one now and then. */
function keepsLength({ request }: Step, steps: readonly Step[], runs: readonly SideRun[]): boolean {
  const get = steps.findIndex((s) => s.request.method === "GET" && s.request.path === request.path);
  const bodies = runs.flatMap((r) => r.answers[get]?.body ?? []);
  return bodies.every((b) => b.equals(bodies[0]!));
}

/**
 * What a server asked of other services during one request, compared like the
 * body of an answer. An id in it is held to the same id in the answers.
 */
function compareCalls(i: number, step: Step, originals: readonly SideRun[], port: SideRun, links: Links, ignore: HttpIgnore): Result {
  const during = (r: SideRun): Call[] => (r.calls ?? []).filter((c) => c.step === i);
  const theirs = during(originals[0]!);
  const placeOf = links.known();
  const body = (r: SideRun): Answer => {
    const m = momentOf(r, i);
    return { status: 200, statusText: "", headers: [["content-type", "application/json"]], body: callsBody(during(r), groupSizes(theirs), (t) => maskText(t, m, placeOf)), at: m.at, ms: endOf(m) - m.at };
  };
  const r = compareAnswer({ request: step.request, name: stepName(step), samples: originals.map(body), moments: originals.map((x) => momentOf(x, i)), port: body(port), portMoment: momentOf(port, i), links, ignore: { ...ignore, bodies: [] }, length: false });
  // `/0/query/sku` is the query of the first call.
  const at = (place: string): { part: string; place: string } => {
    const [, n, rest = ""] = /^\/(\d+)(\/.*)?$/.exec(place) ?? [];
    return n === undefined ? { part: "calls to other services", place } : { part: `call ${Number(n) + 1} to ${theirs[Number(n)]?.to ?? "other services"}`, place: rest };
  };
  return {
    differences: r.differences.map((d) => ({ ...d, ...at(d.place), cause: d.cause.replace(/^body/, "calls") })),
    changing: r.changing.map((c) => ({ ...c, ...at(c.place) })),
    notCompared: r.notCompared,
  };
}

/** Compares one run of the port with two or more of the original. Results without anything to say are left out. */
export function compareRuns(o: RunsInput): StepResult[] {
  const { steps, ignore, originals, port } = o;
  const links = new Links(timeline(steps, originals, port));
  const withExtras = steps.some((s) => s.extra !== undefined);
  const out: StepResult[] = [];
  const add = (r: StepResult): void => {
    if (r.differences.length + r.changing.length + r.notCompared.length > 0 || r.skipped !== undefined) out.push(r);
  };
  /** Position of the last request of the file: the extra ones behind it were made from it. */
  let plain = 0;
  for (const [i, step] of steps.entries()) {
    const { request, extra } = step;
    if (extra === undefined) plain = i;
    links.step = i;
    const asked = originals.filter((r) => r.answers[i] !== undefined);
    if (asked.length < 2 || (o.counts !== undefined && !o.counts(i))) continue;
    const samples = asked.map((r) => r.answers[i]!);
    const own = port.answers[i];
    if (own === undefined) {
      add({ step: i, differences: [], changing: [], notCompared: [], skipped: port.skipped.get(i) ?? "the port was not running" });
      continue;
    }
    // The original broke down on a request that nobody recorded, or on the data that one left behind: refusing it is enough.
    const broke = (o.mayRefuse?.(i) ?? extra !== undefined) && samples.every((s) => failed(s.status));
    if (broke && own.status >= 400) {
      add({ step: i, differences: [], changing: seenAnswer(samples, own, `the original fails with ${samples[0]!.status}${extra === undefined ? " after the extra requests" : ""}, so any refusal will do`), notCompared: [] });
      continue;
    }
    const breaks = LOOKED_FOR.has(step.kind) && failed(own.status) && !isLibraryError(own);
    if (REFUSED_EARLY.has(step.kind) && own.status >= 300 && !breaks && samples.every((s) => s.status >= 400)) {
      if (samples.some((s) => s.status !== own.status)) add({ step: i, differences: [], changing: seenAnswer(samples, own, "neither side takes it, each library in its own way"), notCompared: [] });
      continue;
    }
    const r = compareAnswer({ request, name: stepName(step), samples, moments: asked.map((x) => momentOf(x, i)), port: own, portMoment: momentOf(port, i), links, ignore, ...(request.method === "HEAD" ? { length: keepsLength(step, steps, asked) } : {}) });
    if (broke) for (const d of r.differences) if (d.part === "status") d.why = "the original itself fails here, so any status of 400 or above will do, but the port takes the request";
    // A page that the original sends for every path is no file.
    if (step.kind === OUTSIDE && isGood(own.status) && own.status < 300) for (const d of r.differences) if (d.part === "status" || d.part === "body") Object.assign(d, { why: "the port gives away a file outside of the folder that it serves", cause: OUTSIDE });
    const crash = port.crashes.find((c) => c.step === i);
    if (crash !== undefined && !r.differences.some((d) => d.part !== "answer"))
      // "connection refused" is only the client's view of it.
      r.differences = [{ part: "answer", place: "", original: answerText(samples[0]!), port: `no answer: ${crash.how}`, cause: "crash" }];
    const apart = crash === undefined && leaveOwnWays(r, { step, samples, own, plain: asked.flatMap((x) => x.answers[plain] ?? []) }) && !isSafe(request.method);
    add({ step: i, differences: r.differences, changing: r.changing, notCompared: r.notCompared, ...(crash === undefined ? {} : { log: crash.log }), ...(apart ? { apart } : {}) });
    // Another status has other calls behind it. A call that nobody recorded has no answer, so the extra requests say nothing about them.
    if (port.calls !== undefined && !withExtras && !r.differences.some((d) => d.part === "status" || d.part === "answer")) add({ step: i, ...compareCalls(i, step, asked, port, links, ignore) });
  }
  // A mistake in the background ends a server after an answer that was right.
  for (const [session, { step, how, log }] of port.ended)
    if (!originals.some((r) => r.ended.has(session))) add({ step, differences: [{ part: "answer", place: "", original: GOES_ON, port: `${how} after it`, cause: "ended" }], changing: [], notCompared: [], log });
  // Every later answer is wrong because of this one request, so it comes first.
  for (const [session, { step, how, log }] of port.broken)
    if (!originals.some((r) => r.broken.has(session))) out.unshift({ step, differences: [{ part: "answer", place: "", original: GOES_ON, port: how, cause: "broken" }], changing: [], notCompared: [], log });
  if (o.files === false) return out;
  links.step = steps.length;
  const end = (r: SideRun): Moment => ({ start: r.moments[0]?.start ?? 0, at: r.moments.length === 0 ? 0 : endOf(momentOf(r, r.moments.length - 1)) });
  for (const session of originals[0]!.files.keys()) {
    const trees = originals.map((r) => r.files.get(session));
    const own = port.files.get(session);
    if (own === undefined || !trees.every((t) => t !== undefined)) continue;
    const r = compareFiles({ samples: trees, moments: originals.map(end), port: own, portMoment: end(port), links, ignore, session });
    add({ step: steps.length, differences: r.differences, changing: r.changing, notCompared: r.notCompared });
  }
  return out;
}

/** Moves the differences that a library or the standard explains to what was seen and not compared. True when there was one. */
function leaveOwnWays(r: Result, { step, samples, own, plain }: { step: Step; samples: readonly Answer[]; own: Answer; plain: readonly Answer[] }): boolean {
  if (r.differences.length === 0 || step.kind === undefined) return false;
  const moment = (a: Answer): Moment => ({ start: a.at, at: a.at });
  /** Whether an answer is the one to the recorded request. */
  const asPlain = (s: Answer): boolean => plain.length > 0 && compareAnswer({ request: step.request, samples: plain, moments: plain.map(moment), port: s, portMoment: moment(s), links: new Links(), ignore: { headers: [], json: [], files: [], bodies: [], extra: [] } }).differences.length === 0;
  const all = ownWay({ step, original: samples[0]!, port: own, asPlain: asPlain(own), ...(plain[0] === undefined ? {} : { plain: plain[0] }), ...(step.request.twice === undefined ? {} : { takesOne: samples.every(asPlain) }) });
  const told = r.differences.map((d) => [d, all ?? ownDetail(step, d)] as const);
  r.differences = told.flatMap(([d, why]) => (why === undefined ? [d] : []));
  for (const [d, why] of told) if (why !== undefined) r.changing.push({ part: d.part, place: d.place, kind: why, seen: { original: d.original, port: d.port } });
  return told.some(([, why]) => why !== undefined);
}

/** Enough for an order next to a difference that is sure: the port is wrong in any case, and nobody should wait for the rest. */
const FEW_ASKS = 5;

/** How often the original is asked again before these differences stand: once, or as often as chance needs. */
export function asksOf(results: readonly StepResult[]): number {
  const most = results.reduce((n, r) => r.differences.reduce((m, d) => Math.max(m, d.asks ?? 1), n), 0);
  return isChance(results) ? most : Math.min(most, FEW_ASKS);
}

/** Whether an open order may explain every difference. */
export const isChance = (results: readonly StepResult[]): boolean => results.every((r) => r.differences.every((d) => (d.asks ?? 1) > 1));

/** Compares, and asks the original again before a difference stands. `ask` gives one more run of it, or nothing when it broke down. */
export async function confirmed(o: { compare: () => StepResult[]; originals: SideRun[]; ask: (n: number, most: number) => Promise<SideRun | undefined> }): Promise<StepResult[]> {
  let results = o.compare();
  for (let n = 1; n <= asksOf(results); n++) {
    const again = await o.ask(n, asksOf(results));
    if (again === undefined) break;
    o.originals.push(again);
    results = o.compare();
  }
  return results;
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

/** A port that gives files away comes first. Spare headers come last: nothing else goes wrong because of them. */
export function byWeight(groups: readonly Group[]): Group[] {
  const place = (g: Group): number => (g.cause === OUTSIDE ? 0 : isSpare(g) ? 2 : 1);
  return [...groups].sort((a, b) => place(a) - place(b));
}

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
  const keyOf = ({ part, kind, seen }: Changing, place: string): string => `${seen === undefined ? "" : "seen "}${part} ${place} ${kind.replace(/such as .*/, "")}`;
  const groups = new Map(into.map((g) => [keyOf(g, g.place), g]));
  for (const r of results) {
    for (const c of r.changing) {
      const place = c.place.replace(/\/\d+(?=\/|$)/g, "/*");
      const key = keyOf(c, place);
      const known = groups.get(key);
      const name = stepName(steps[r.step]);
      if (known === undefined) groups.set(key, { ...c, place, requests: [name] });
      else if (!known.requests.includes(name)) known.requests.push(name);
    }
  }
  return [...groups.values()];
}
