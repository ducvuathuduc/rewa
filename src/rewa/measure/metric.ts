// One line of the result: what was measured, both numbers and what they say.

import type { SideName } from "../http/config.js";
import type { Calm } from "./calm.js";
import type { MemoryMeter } from "./memory.js";
import { type Series, type Sort, type Unit, type Verdict, verdict } from "./stats.js";

export type Pair<T> = Record<SideName, T>;
export const SIDES = ["source", "candidate"] as const;
/** Who goes first changes with every run: the second one may find a warmer computer. */
export const inTurn = (run: number): readonly SideName[] => (run % 2 === 0 ? SIDES : [...SIDES].reverse());

export interface MeasureInput {
  runs: number;
  /** Milliseconds a server is asked before the clock runs, and for each number. */
  load: { warmUp: number; window: number };
  meter: MemoryMeter;
  /** Waits for a moment in which other programs leave room. */
  calm: Calm;
  log: (line: string) => void;
  /** Names of the cases or requests that count, when the others differ from the original. */
  only?: ReadonlySet<string>;
}

export interface Numbers {
  metrics: Metric[];
  /** What a reader has to know about them. */
  notes: string[];
  /** The port broke down while it was measured. */
  failed?: { reason: string; next: string };
}

/** Name for a person (`#` is filled in), unit, and which words fit. The order is that of the result. */
const KINDS = {
  time: ["Time, # cases", "ms", "time"],
  shortest: ["Start (shortest case, #)", "ms", "time"],
  requests: ["Time, # requests in order", "ms", "time"],
  start: ["Start to first answer", "ms", "time"],
  memory: ["Peak memory", "bytes", "memory"],
  size: ["Size to ship", "bytes", "size"],
  rate1: ["Requests/s, 1 connection", "per second", "rate"],
  half1: ["  half within (p50)", "ms", "time"],
  most1: ["  99 of 100 within (p99)", "ms", "time"],
  rate32: ["Requests/s, 32 connections", "per second", "rate"],
  half32: ["  half within (p50)", "ms", "time"],
  most32: ["  99 of 100 within (p99)", "ms", "time"],
} as const satisfies Record<string, readonly [string, Unit, Sort]>;
export type MetricId = keyof typeof KINDS;

const ORDER = Object.keys(KINDS);
export const inOrder = (list: readonly Metric[]): Metric[] => [...list].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

/** `run 3 of 10, about 40 s left` */
export function progress(done: number, runs: number, began: number): string {
  const left = done === 0 ? 0 : ((Date.now() - began) / done) * (runs - done);
  return `run ${done + 1} of ${runs}${left < 5_000 ? "" : `, about ${left < 90_000 ? `${Math.round(left / 5_000) * 5} s` : `${Math.round(left / 60_000)} minutes`} left`} ...`;
}

export interface Metric extends Verdict {
  id: MetricId;
  name: string;
  unit: Unit;
  original: Series;
  candidate: Series;
  /** Sides whose number is a bound: the true one is higher, or lower. */
  bound?: Bound;
}

export interface Bound {
  sides: SideName[];
  true: "higher" | "lower";
}

const NOT_CLEAR = { port: "same", factor: 1, said: "not clear" } as const;

/** A time or a rate that was read while other programs used the processors says nothing about either side. */
export const disturbed = (m: Metric): Metric => (["time", "rate"].includes(KINDS[m.id][2]) ? { ...m, ...NOT_CLEAR } : m);

/** The original waits for most of such a request: for a timer, a disk or another service. That is no measure of how fast either program works. */
export const waiting = (m: Metric): Metric => ({ ...m, port: "same", factor: 1, said: MOSTLY_WAITS });
const MOSTLY_WAITS = "mostly waiting";
export const isWaiting = (m: Metric): boolean => m.said === MOSTLY_WAITS;

/** A bound leaves a statement true only when it is the one of the side that stands out already. */
function bounded(v: Verdict, both: Pair<Series>, b: Bound): Verdict {
  const higher = both.source.median > both.candidate.median ? "source" : "candidate";
  const standsOut = b.true === "higher" ? higher : SIDES.find((s) => s !== higher);
  return v.port !== "same" && b.sides.length === 1 && b.sides[0] === standsOut ? { ...v, said: `at least ${v.said}` } : NOT_CLEAR;
}

export function metric(id: MetricId, both: Pair<Series>, o: { fill?: string; bound?: Bound } = {}): Metric {
  const [name, unit, sort] = KINDS[id];
  const v = verdict(both.source, both.candidate, sort);
  const bound = o.bound === undefined || o.bound.sides.length === 0 ? undefined : o.bound;
  return {
    id,
    name: name.replace("#", o.fill ?? "").replace(/, 1 (case|request)s/, ", 1 $1"),
    unit,
    original: both.source,
    candidate: both.candidate,
    ...(bound === undefined ? v : { ...bounded(v, both, bound), bound }),
  };
}
