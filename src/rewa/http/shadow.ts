// `rewa http shadow`: both versions on live requests. The original answers the
// user, and the port gets a copy of the request afterwards. Nobody waits for
// the port: when it is slow, copies are left out, and when it is down, only
// the report knows.
//
// A live original answers a request once, so nothing says which values change
// by themselves. Before a difference counts, a request that only reads goes to
// the original once more: what is another value there as well is none.
//
// The report holds no value of any answer unless it is asked for. Live
// answers are about people.

import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { type HttpIgnore, isSafe } from "./config.js";
import { type Target, mustAnswer, startProxy } from "./proxy.js";
import { sleep } from "./servers.js";
import type { Found, Outcome, Seen, ShadowWork } from "./shadow-worker.js";

export const HTTP_SHADOW_SCHEMA = "rewa.http-shadow/1";

/** Requests that are being compared or wait for it. More are left out. */
const MOST_OPEN = 200;
/** Bytes of one body that are kept. */
const KEEP = 512 * 1024;
const MOST_KINDS = 500;
const DRAIN_MS = 3_000;
const NO_IGNORE: HttpIgnore = { headers: [], json: [], files: [], bodies: [], extra: [] };

export interface ShadowOptions {
  original: Target;
  port: Target;
  /** Port of the address that users get; 0 picks a free one. */
  listen: number;
  host?: string;
  /** Sends requests that write to the port as well. Only for a port with data of its own. */
  writes?: boolean;
  /** Keeps the values of the first difference of each kind. */
  keepBodies?: boolean;
  ignore?: HttpIgnore;
  /** Gets a line for each new kind of difference. */
  log?: (line: string) => void;
}

/** Differences of one route in one place, with the status and the size of both answers the first time. */
export type ShadowKind = Omit<Found, "key"> & { times: number; first: string; last: string };

export interface ShadowReport {
  schema: typeof HTTP_SHADOW_SCHEMA;
  original: string;
  port: string;
  started: string;
  /** When this report was made. */
  at: string;
  /** False while requests still come in. */
  ended: boolean;
  counts: {
    /** All requests that users sent. */
    requests: number;
    compared: number;
    differing: number;
    /** Requests that write, which the port did not get. */
    writes: number;
    /** Requests that came in faster than both could be compared, or with a body that is too large to be kept. */
    leftOut: number;
    /** Status and headers were compared, and the body could not be: too large, or without an end. */
    withoutBody: number;
    /** A difference that nobody could confirm, because the original gave no second answer. */
    unsure: number;
  };
  /** The most frequent kind first. */
  kinds: ShadowKind[];
  /** Kinds that did not fit into the list. */
  moreKinds: number;
}

export interface Shadow {
  /** Address to use instead of the original's. */
  url: string;
  report(): ShadowReport;
  /** Lets the answers on their way finish and ends. */
  stop(): Promise<ShadowReport>;
}

/** The thread that compares: shadow-worker.js in dist, and the source next to this file under tsx. */
function startWorker(work: ShadowWork): Worker {
  const isSource = import.meta.url.endsWith(".ts");
  // Its own options and not those of this process, which may not fit a thread.
  const execArgv = isSource ? ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href] : [];
  return new Worker(new URL(isSource ? "./shadow-worker.ts" : "./shadow-worker.js", import.meta.url), { workerData: work, execArgv });
}

/** Starts the proxy. Throws AppRefusal when one of the servers does not answer. */
export async function startShadow(o: ShadowOptions): Promise<Shadow> {
  await mustAnswer(o.original, "the original");
  await mustAnswer(o.port, "the port");
  const started = new Date().toISOString();
  const counts: ShadowReport["counts"] = { requests: 0, compared: 0, differing: 0, writes: 0, leftOut: 0, withoutBody: 0, unsure: 0 };
  const kinds = new Map<string, ShadowKind>();
  let moreKinds = 0;
  /** Requests that are being compared. */
  let open = 0;

  const add = ({ found, withoutBody }: Outcome): void => {
    open--;
    if (found === undefined) return void counts.unsure++;
    counts.compared++;
    if (withoutBody) counts.withoutBody++;
    if (found.length > 0) counts.differing++;
    const at = new Date().toISOString();
    for (const { key, ...f } of found) {
      const known = kinds.get(key);
      if (known !== undefined) Object.assign(known, { times: known.times + 1, last: at });
      else if (kinds.size >= MOST_KINDS) moreKinds++;
      else {
        kinds.set(key, { ...f, times: 1, first: at, last: at });
        o.log?.(`New difference: ${f.route}   ${f.part}${f.place === "" ? "" : ` ${f.place}`}   ${f.what}`);
      }
    }
  };
  const work = { original: o.original, port: o.port, ignore: o.ignore ?? NO_IGNORE, keepBodies: o.keepBodies === true, keep: KEEP };
  let worker: Worker | undefined;
  const start = (triesLeft: number): void => {
    worker = startWorker(work);
    worker.on("message", add);
    // Users get their answers whatever happens to the comparison.
    worker.on("error", (e: Error) => {
      o.log?.(`The comparison stopped${triesLeft > 0 ? " and starts again" : ", and your users still get their answers"}: ${e.message}`);
      counts.unsure += open;
      open = 0;
      worker = undefined;
      if (triesLeft > 0) start(triesLeft - 1);
    });
  };
  start(3);

  const proxy = await startProxy({
    target: o.original,
    listen: o.listen,
    ...(o.host === undefined ? {} : { host: o.host }),
    keep: KEEP,
    take: (raw) => {
      counts.requests++;
      return (answer) => {
        if (!isSafe(raw.method) && o.writes !== true) counts.writes++;
        else if (open >= MOST_OPEN || raw.cut || worker === undefined) counts.leftOut++;
        else {
          open++;
          worker.postMessage({ raw, answer } satisfies Seen);
        }
      };
    },
  }).catch(async (e: unknown) => {
    await worker?.terminate();
    throw e;
  });

  const report = (ended = false): ShadowReport => ({
    schema: HTTP_SHADOW_SCHEMA,
    original: o.original.origin,
    port: o.port.origin,
    started,
    at: new Date().toISOString(),
    ended,
    counts: { ...counts },
    kinds: [...kinds.values()].sort((a, b) => b.times - a.times),
    moreKinds,
  });
  return {
    url: proxy.url,
    report,
    async stop() {
      await proxy.stop(DRAIN_MS);
      for (const until = Date.now() + DRAIN_MS; open > 0 && Date.now() < until; ) await sleep(20);
      counts.leftOut += open;
      open = 0;
      await worker?.terminate();
      return report(true);
    },
  };
}
