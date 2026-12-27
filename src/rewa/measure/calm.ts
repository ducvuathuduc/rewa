// Other programs on the computer. A program that waits for a free processor
// looks slow, and each language suffers from that in its own way: a Go server
// that is faster on a calm computer had 2 to 7 times fewer requests per second
// on a busy one, in every run. So the processors are looked at before each run.

import { cpus } from "node:os";
import { sleep } from "../http/servers.js";
import { series } from "./stats.js";

const WINDOW_MS = 100;
const PAUSE_MS = 1_000;
/** Share of the processors that other programs may use. */
export const MOST_BUSY = 0.5;
/** How long one measurement waits for calmer moments, all together. */
const PATIENCE_MS = 60_000;

/** Time that all processors together have spent, in milliseconds. */
interface Spent {
  idle: number;
  all: number;
}

function spent(): Spent {
  const times = cpus().map((c) => c.times);
  return { idle: times.reduce((sum, t) => sum + t.idle, 0), all: times.reduce((sum, t) => sum + t.user + t.nice + t.sys + t.idle + t.irq, 0) };
}

/** Share of the processors in use, while REWA itself does nothing. */
export async function inUse(count: () => Spent = spent): Promise<number> {
  for (let tries = 1; ; tries++) {
    const before = count();
    await sleep(WINDOW_MS);
    const after = count();
    const all = after.all - before.all;
    const share = all === 0 ? 0 : 1 - (after.idle - before.idle) / all;
    // Windows counts idle time and all time at slightly different moments, and some windows give a senseless number.
    if ((share >= 0 && share <= 1) || tries === 3) return Math.min(1, Math.max(0, share));
  }
}

export interface Calm {
  /** Looks at the processors, and waits a while when other programs need most of them. Returns the milliseconds that took. */
  before(): Promise<number>;
  /** The share that other programs used in the middle one of all runs. */
  busy(): number;
}

export function calm(log: (line: string) => void, o: { look?: () => Promise<number>; pause?: number; patience?: number } = {}): Calm {
  const { look = () => inUse(), pause = PAUSE_MS } = o;
  let patience = o.patience ?? PATIENCE_MS;
  const seen: number[] = [];
  return {
    before: async () => {
      const began = Date.now();
      let now = await look();
      if (now > MOST_BUSY && patience > 0) log("Other programs use most of the processors, waiting for a calmer moment ...");
      for (; now > MOST_BUSY && patience > 0; patience -= pause) {
        await sleep(pause);
        now = await look();
      }
      seen.push(now);
      return Date.now() - began;
    },
    busy: () => (seen.length === 0 ? 0 : series(seen).median),
  };
}
