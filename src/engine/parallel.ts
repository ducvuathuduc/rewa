// Runs Cases side by side. Every Case has a child process of its own, so its
// result does not depend on how many others run at the same time.
//
// Language-neutral by rule (Requirement 2.2): nothing here names a language.

import { availableParallelism } from "node:os";

/** Children shared by all Units of this process; more would only queue on the CPU and fill the memory. */
const SLOTS = Math.max(1, Math.min(8, availableParallelism() - 1));
let free = SLOTS;
const waiting: (() => void)[] = [];

async function inSlot<T>(run: () => Promise<T>): Promise<T> {
  if (free > 0) free--;
  else await new Promise<void>((go) => waiting.push(go));
  try {
    return await run();
  } finally {
    const next = waiting.shift();
    if (next === undefined) free++;
    else next();
  }
}

/**
 * `run` on every item, results in item order. The first item runs before the
 * others, so an adapter prepares its files once. Every started item ends
 * before an error is thrown: the caller may remove those files next.
 */
export async function inParallel<A, B>(items: readonly A[], run: (item: A) => Promise<B>): Promise<B[]> {
  if (items.length === 0) return [];
  const first = await inSlot(() => run(items[0]));
  const rest = await Promise.allSettled(items.slice(1).map((item) => inSlot(() => run(item))));
  const failed = rest.find((r) => r.status === "rejected");
  if (failed !== undefined) throw failed.reason;
  return [first, ...rest.map((r) => (r as PromiseFulfilledResult<B>).value)];
}
