// The numbers of a server. Every run starts it anew with fresh data, sends the
// recorded requests in order, and then asks the reading ones again and again,
// over one connection and over 32. Original and port take turns, so that a
// busy moment of the computer hits both.

import type { HttpConfig, HttpRequest, SideName } from "../http/config.js";
import { loadRequests } from "../http/config.js";
import { type Outgoing, send } from "../http/client.js";
import { type SideRun, runSide } from "../http/run.js";
import { type HttpServer, ServerDown, copiesProgram, sideWords, sleep } from "../http/servers.js";
import { type LoadResult, type Shot, load, shot } from "./load.js";
import { type Bound, type MeasureInput, type Metric, type MetricId, type Numbers, type Pair, SIDES, inTurn, metric, progress, waiting } from "./metric.js";
import { series } from "./stats.js";

const MANY = 32;
/** A language that compiles while it runs needs a moment to reach its speed. */
export const DEFAULT_LOAD = { warmUp: 1_000, window: 500 } as const;
const SHARED = "Look for data that two requests change at the same time: a map, a list or a counter without a lock. Then run the same command again.";
/** Share of the time in which the load client was busy. Above the first one the server could do more, above the second one answers wait for the client. */
const BUSY = { rate: 0.85, wait: 0.7 } as const;
/** A request waits when nobody works during most of it. A server that only lacks a free processor stays below this share, and a shorter time is the way through the system. */
const WAITS = { share: 0.7, ms: 0.5 } as const;

/** The answers of one kind of load, and the share of the time in which neither this client nor the server worked. */
interface Load extends LoadResult {
  idle?: number;
}

/** What one run of one side gave. */
interface Round {
  requests: number;
  start: number;
  one?: Load;
  many?: Load;
  memory?: number;
}

const isRead = (r: HttpRequest): boolean => r.method === "GET" || r.method === "HEAD";

/** The session with the most reading requests: its server gets the load. */
function mainSession(requests: readonly HttpRequest[]): string {
  const reads = new Map<string, number>();
  for (const r of requests) if (isRead(r)) reads.set(r.session, (reads.get(r.session) ?? 0) + 1);
  return [...reads].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** Windows and macOS check a new program before it starts, and one in a fresh folder is new in every run. */
const heldUp = (config: HttpConfig): SideName[] => (process.platform === "linux" ? [] : SIDES.filter((s) => copiesProgram(config, config[s])));

/** Reading requests that still get a good answer after the last recorded one: a deleted item does not. */
async function lasting(requests: readonly HttpRequest[], counts: (i: number) => boolean, sent: ReadonlyMap<number, Outgoing>, session: string, server: HttpServer, config: HttpConfig): Promise<Map<number, number>> {
  const out = new Map<number, number>();
  for (const [i, r] of requests.entries()) {
    const again = sent.get(i);
    if (again === undefined || !counts(i) || r.session !== session || !isRead(r)) continue;
    const a = await send(again, { host: server.host, port: server.port, timeoutMs: config.limits.timeoutMs, bodyBytes: config.limits.bodyBytes });
    if (a.failure === undefined && !a.events && a.status < 400) out.set(i, a.status);
  }
  return out;
}

export async function measureServer(config: HttpConfig, o: MeasureInput): Promise<Numbers> {
  const requests = loadRequests(config);
  // A request that differs still goes out, because later ones may need what it does. Its time counts for nobody.
  const steps = requests.map((request) => ({ request }));
  const counts = (i: number): boolean => o.only?.has(requests[i]!.name) ?? true;
  const session = mainSession(requests.filter((_, i) => counts(i)));
  const rounds: Pair<Round[]> = { source: [], candidate: [] };
  const notes: string[] = [];
  let reads: Map<number, number> | undefined;
  let noMemory: string | undefined;

  const underLoad = async (r: Round, server: HttpServer, sent: ReadonlyMap<number, Outgoing>): Promise<void> => {
    const launched = server.ended() !== undefined;
    reads ??= await lasting(requests, counts, sent, session, server, config);
    const shots: Shot[] = [...reads].flatMap(([i, status]) => (sent.has(i) ? [shot(sent.get(i)!, server.port, status)] : []));
    const peak = o.meter.watch(server.child.pid!);
    const ask = async (connections: number, ms: number): Promise<LoadResult> => {
      const l = await load({ host: server.host, port: server.port, shots, connections, ms, timeoutMs: config.limits.timeoutMs });
      if (l.wrong > 0) await sleep(100); // The end of a process is known a little later than that of its connections.
      if (!launched && server.ended() !== undefined) throw new ServerDown(server.side, `${sideWords[server.side]} stopped (${server.ended()}) under load, with up to ${MANY} requests at one time`, server.tail(), server.side === "candidate" ? SHARED : "Start the original yourself and find out why. Without it nothing can be compared.");
      return l;
    };
    const worked = async (): Promise<{ ms: number; at: number } | undefined> => {
      const ms = await o.meter.worked(server.child.pid!).catch(() => 0);
      return ms === 0 ? undefined : { ms, at: performance.now() };
    };
    const watched = async (connections: number): Promise<Load> => {
      const before = await worked();
      const l = await ask(connections, o.load.window);
      const after = await worked();
      return before === undefined || after === undefined ? l : { ...l, idle: 1 - l.busy - (after.ms - before.ms) / (after.at - before.at) };
    };
    if (shots.length > 0) {
      await ask(MANY, o.load.warmUp);
      r.one = await watched(1);
      r.many = await watched(MANY);
    }
    if (noMemory === undefined) r.memory = await peak().catch((e: Error) => void (noMemory = e.message));
  };
  let began = Date.now();
  for (let n = 0; n < o.runs; n++) {
    o.log(`Measuring, ${progress(n, o.runs, began)}`);
    for (const side of inTurn(n)) {
      began += await o.calm.before();
      const r: Round = { requests: 0, start: 0 };
      const run: SideRun = await runSide({ config, side, steps, beforeEnd: (name, server, sent) => (name === session ? underLoad(r, server, sent) : Promise.resolve()) });
      if (run.down !== undefined) throw run.down.error;
      if (run.crashes.length > 0) throw new Error(`${sideWords[side]} stopped while it was measured: ${run.crashes[0]!.how}`);
      r.requests = run.answers.reduce((sum, a, i) => sum + (counts(i) ? (a?.ms ?? 0) : 0), 0);
      r.start = run.startMs;
      rounds[side].push(r);
    }
  }

  const both = (f: (r: Round) => number): Pair<ReturnType<typeof series>> => ({ source: series(rounds.source.map(f)), candidate: series(rounds.candidate.map(f)) });
  const metrics: Metric[] = [];
  let failed: Numbers["failed"];
  /** Numbers of connections with which the original mostly waits. */
  const waitsOver: number[] = [];
  const unmeasured = new Set<string>();
  if (reads === undefined || reads.size === 0) notes.push("Requests per second were not measured: no recorded reading request (GET) gets a good answer after the last recorded one.");
  else {
    for (const [key, connections, ids] of [["one", 1, ["rate1", "half1", "most1"]], ["many", MANY, ["rate32", "half32", "most32"]]] as const) {
      const results = (side: SideName): Load[] => rounds[side].flatMap((r) => r[key] ?? []);
      const over = connections === 1 ? "1 connection" : `${connections} connections`;
      const bad = SIDES.filter((s) => results(s).some((l) => l.wrong > 0));
      if (bad.length > 0) {
        const wrong = results(bad[0]!).filter((l) => l.wrong > 0);
        const said = `${wrong.reduce((sum, l) => sum + l.wrong, 0)} answers over ${over} were wrong (${wrong[0]!.wrongly})`;
        const exhausted = SIDES.flatMap((s) => results(s)).find((l) => l.exhausted !== undefined)?.exhausted;
        if (exhausted !== undefined) unmeasured.add(`Speed under load was not measured in full: this computer has no connection left (${exhausted}).`);
        else if (bad[0] === "source") unmeasured.add(`Speed under load was not measured in full: the original gave wrong answers then (${wrong[0]!.wrongly}). When it limits the number of requests, turn that off for the measurement.`);
        else failed ??= { reason: `The port is right when requests come one by one. Under load ${said}, and none of the original.`, next: SHARED };
        continue;
      }
      const bound = (what: keyof typeof BUSY): Bound => ({ sides: SIDES.filter((s) => series(results(s).map((l) => l.busy)).median >= BUSY[what]), true: what === "rate" ? "higher" : "lower" });
      const idle = results("source").map((l) => l.idle ?? 0);
      const waits = series(idle).median > WAITS.share && series(results("source").map((l, i) => l.p50 * idle[i]!)).median > WAITS.ms;
      if (waits) waitsOver.push(connections);
      const add = (id: MetricId, f: (l: LoadResult) => number, what: keyof typeof BUSY): void => {
        const m = metric(id, both((r) => f(r[key]!)), { bound: bound(what) });
        metrics.push(waits ? waiting(m) : m);
      };
      add(ids[0], (l) => l.perSecond, "rate");
      add(ids[1], (l) => l.p50, "wait");
      if (SIDES.every((s) => results(s).every((l) => l.p99 !== undefined))) add(ids[2], (l) => l.p99!, "wait");
      const limited = bound("wait").sides;
      if (waits) notes.push(`Over ${over} the original waits ${Math.round(100 * series(idle).median)} % of the time, for example for a timer, a disk or another service. These numbers show how long it waits and not how fast either program works.`);
      if (limited.length > 0) notes.push(`Over ${over} the load client had little time left, so ${limited.length === 2 ? "both servers" : sideWords[limited[0]!]} can do more than the numbers show.`);
    }
  }
  notes.push(...unmeasured);
  const late = heldUp(config);
  if (late.length > 0) notes.push(`The program of ${late.map((s) => sideWords[s]).join(" and of ")} lies in a folder of "fresh", so every run starts a new copy of it. The system checks a new program first, so the true start time is lower.`);
  const inOrder = metric("requests", both((r) => r.requests), { fill: String(requests.filter((_, i) => counts(i)).length) });
  // One request after another, as over one connection.
  metrics.push(waitsOver.includes(1) ? waiting(inOrder) : inOrder, metric("start", both((r) => r.start), { bound: { sides: late, true: "lower" } }));
  if (noMemory !== undefined) notes.push(`Memory was not measured: ${noMemory}`);
  else metrics.push(metric("memory", both((r) => r.memory ?? 0)));
  return { metrics, notes, ...(failed === undefined ? {} : { failed }) };
}
