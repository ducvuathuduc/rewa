// The numbers of several runs, and what may be said about two series of them.
//
// One rule stands above the others: a port is called faster or lighter only
// when the spreads of both sides do not touch. Two equal programs of ten runs
// each show such a gap by chance about once in a thousand times.

/** Below this number of runs even a clear gap can be chance. */
export const LEAST_RUNS = 5;

export interface Series {
  median: number;
  /** The spread: all runs, from ten on without the lowest and the highest tenth. */
  low: number;
  high: number;
  runs: number;
}

export function series(values: readonly number[]): Series {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const cut = Math.floor(n / 10);
  return { median: (sorted[(n - 1) >> 1]! + sorted[n >> 1]!) / 2, low: sorted[cut]!, high: sorted[n - 1 - cut]!, runs: n };
}

/** A number that does not change from run to run, such as a size on disk. */
export const exact = (value: number): Series => ({ median: value, low: value, high: value, runs: 1 });

/** The value below which `share` of all values lie. */
export function quantile(sorted: readonly number[], share: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(share * sorted.length) - 1))]!;
}

export type Unit = "ms" | "bytes" | "per second";

/** What a better and a worse port is called. */
const WORDS = { time: ["faster", "slower"], memory: ["less", "more"], size: ["smaller", "larger"], rate: ["more", "fewer"], count: ["fewer", "more"] } as const;
export type Sort = keyof typeof WORDS;

export interface Verdict {
  /** Is the port better, worse, or can nobody tell? */
  port: "better" | "worse" | "same";
  /** How many times; 1 when nobody can tell. */
  factor: number;
  /** "8.4x faster" or "no clear difference". */
  said: string;
}

/** Three significant digits, with a comma in thousands. */
export function digits(x: number, n = 3): string {
  if (x === 0) return "0";
  const places = Math.max(0, n - 1 - Math.floor(Math.log10(Math.abs(x))));
  const rounded = Number(x.toPrecision(n));
  return places > 0 ? rounded.toFixed(places) : rounded.toLocaleString("en-US");
}

/** Compares the port with the original. For a rate more is better, for all else less. */
export function verdict(original: Series, port: Series, sort: Sort): Verdict {
  if (port.low <= original.high && original.low <= port.high) return { port: "same", factor: 1, said: original.low === original.high && port.low === port.high ? "the same" : "no clear difference" };
  const lower = port.median < original.median;
  const factor = lower ? original.median / port.median : port.median / original.median;
  const better = lower !== (sort === "rate");
  return { port: better ? "better" : "worse", factor, said: `${digits(factor, factor < 1.1 ? 3 : 2)}x ${WORDS[sort][better ? 0 : 1]}` };
}

const STEPS: Record<Exclude<Unit, "per second">, readonly [number, string][]> = {
  ms: [[1_000, "s"], [1, "ms"], [0.001, "\u00b5s"]],
  bytes: [[1e9, "GB"], [1e6, "MB"], [1e3, "kB"], [1, "bytes"]],
};

/** One value for a person: `61.2 ms`, `1.23 s`, `7.91 MB`, `14,300`. */
export function value(x: number, unit: Unit): string {
  if (unit === "per second") return digits(x);
  const steps = STEPS[unit];
  const [by, name] = steps.find(([least]) => x >= least) ?? steps.at(-1)!;
  return `${digits(x / by)} ${name}`;
}

/** The median with its spread: `61.2 ms (59.0-66.1)`. A unit stands once unless it changes. */
export function withSpread(s: Series, unit: Unit): string {
  const [median, low, high] = [s.median, s.low, s.high].map((x) => value(x, unit)) as [string, string, string];
  if (s.low === s.high) return median;
  const name = (v: string): string => / \D+$/.exec(v)?.[0] ?? "";
  const same = name(low) === name(median) && name(high) === name(median);
  const bare = (v: string): string => (same ? v.slice(0, v.length - name(v).length) : v);
  return `${median} (${bare(low)}${same ? "-" : " to "}${bare(high)})`;
}
