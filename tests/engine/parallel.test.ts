import { expect, it } from "vitest";
import { int } from "../../src/engine/canonical.js";
import { inParallel } from "../../src/engine/parallel.js";
import { observePairs } from "../../src/engine/recorder.js";
import type { ObservationView } from "../../src/engine/types.js";
import type { CaseEnv } from "../../src/adapters/types.js";

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const returned = (n: number): ObservationView => ({ kind: "return", value: int(n), stdout: "", mutated: [] });
const env: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: {} };
/** Jobs numbered from 0, each with its number as the only argument. */
const jobs = (count: number, zones = ["UTC"]) => Array.from({ length: count }, (_, n) => ({ n, cs: { origin: "generated" as const, seed: 1, args: [int(n)] }, env: { ...env, zone: zones[n % zones.length] } }));
const timeout: ObservationView = { kind: "throw", error: { kind: "timeout", message: "too long" }, stdout: "", mutated: [] };

it("keeps item order, prepares with the first item alone and never runs more than eight at once", async () => {
  let running = 0;
  let most = 0;
  const started: number[] = [];
  const out = await inParallel([...Array(40).keys()], async (n) => {
    if (n > 0) expect(started).toContain(0);
    started.push(n);
    most = Math.max(most, ++running);
    if (n === 0) expect(running).toBe(1);
    await wait((40 - n) % 7);
    running--;
    return n * 2;
  });
  expect(out).toEqual([...Array(40).keys()].map((n) => n * 2));
  expect(most).toBeGreaterThan(1);
  expect(most).toBeLessThanOrEqual(8);
  expect(await inParallel([], async () => 1)).toEqual([]);
});

it("throws only after every started item has ended", async () => {
  let ended = 0;
  await expect(inParallel([0, 1, 2, 3, 4], async (n) => {
    await wait(n * 5);
    ended++;
    if (n === 1) throw new Error("adapter failed");
  })).rejects.toThrow("adapter failed");
  expect(ended).toBe(5);
});

it("runs jobs that disturb each other one by one and records what they do alone", async () => {
  // Every run writes a shared file, then reads it back: beside another job it can read the other job's value.
  let file = -1;
  const run = async ({ n }: { n: number }) => {
    file = n;
    await wait(3);
    return returned(file);
  };
  expect(await observePairs(jobs(6), run)).toEqual(jobs(6).map(({ n }) => [returned(n), returned(n)]));
});

it("runs every job once more with other random numbers, together and alone", async () => {
  const other = <J extends { env: CaseEnv }>(job: J): J => ({ ...job, env: { ...job.env, seed: 2 } });
  const run = async ({ n, env: { seed } }: { n: number; env: CaseEnv }) => returned(n === 3 ? 100 * seed : n);
  const together = async (all: readonly { n: number; env: CaseEnv }[]) => Promise.all(all.map(run));
  for (const count of [6, 12]) {
    const pairs = await observePairs(jobs(count), run, { together, second: other });
    expect(pairs.map((p) => p![0])).toEqual(jobs(count).map(({ n }) => returned(n === 3 ? 100 : n)));
    expect(pairs.map((p) => p![1])).toEqual(jobs(count).map(({ n }) => returned(n === 3 ? 200 : n)));
  }
});

it("does not let a busy machine decide a timeout", async () => {
  let running = 0;
  const run = async ({ n }: { n: number }) => {
    const crowded = ++running > 1;
    await wait(2);
    running--;
    return n === 3 && crowded ? timeout : returned(n);
  };
  expect(await observePairs(jobs(5), run)).toEqual([0, 1, 2, 3, 4].map((n) => [returned(n), returned(n)]));
  expect(await observePairs(jobs(2), async ({ n }) => (n === 1 ? timeout : returned(n)))).toEqual([[returned(0), returned(0)], [timeout, timeout]]);
});

it("ends at the first job confirmed unstable when asked to", async () => {
  let calls = 0;
  const run = async ({ n }: { n: number }) => returned(n === 2 ? ++calls : n);
  const pairs = await observePairs(jobs(4), run, { untilUnstable: true });
  expect(pairs).toHaveLength(3);
  expect(pairs[2][0]).not.toEqual(pairs[2][1]);
});

/** A Unit in a process of its own per call, and the same Unit called several times in one process. */
function unit(call: (n: number, state: { calls: number }) => ObservationView | undefined) {
  const seen = { alone: 0, together: [] as number[][] };
  return {
    seen,
    run: async ({ n }: { n: number }) => {
      seen.alone++;
      return call(n, { calls: 0 }) ?? returned(-1);
    },
    together: async (list: readonly { n: number }[]) => {
      seen.together.push(list.map((j) => j.n));
      const state = { calls: 0 };
      return list.map((j) => call(j.n, state));
    },
  };
}

it("runs Cases in two processes, in both orders, and repeats six alone", async () => {
  const u = unit((n) => returned(n * 2));
  let told = false;
  expect(await observePairs(jobs(21), u.run, { together: u.together, orderMatters: () => void (told = true) })).toEqual(jobs(21).map(({ n }) => [returned(n * 2), returned(n * 2)]));
  expect(told).toBe(false);
  const order = jobs(21).map((j) => j.n);
  expect(u.seen.together).toEqual([order, [20, ...[...order].reverse()]]);
  expect(u.seen.alone).toBe(6);
});

it("never mixes zones in one process, and a short list gets a process per Case", async () => {
  const u = unit((n) => returned(n));
  await observePairs(jobs(12, ["UTC", "Asia/Ho_Chi_Minh"]), u.run, { together: u.together });
  expect(u.seen.together).toHaveLength(4);
  expect(u.seen.together.every((list) => new Set(list.map((n) => n % 2)).size === 1)).toBe(true);
  const few = unit((n) => returned(n));
  await observePairs(jobs(9), few.run, { together: few.together });
  expect(few.seen).toEqual({ alone: 18, together: [] });
});

it.each<[string, (n: number, state: { calls: number }) => ObservationView]>([
  ["counts its calls", (n, state) => returned(n * 100 + state.calls++)],
  ["flips a switch at every call", (n, state) => returned(n * 100 + (state.calls++ % 2))],
  ["caches its first answer", (n, state) => returned(state.calls++ === 0 ? n : -n)],
])("records what a Unit does in a process of its own when it %s", async (_name, call) => {
  const u = unit(call);
  const fresh = (n: number) => call(n, { calls: 0 });
  let told = false;
  expect(await observePairs(jobs(20), u.run, { together: u.together, orderMatters: () => void (told = true) })).toEqual(jobs(20).map(({ n }) => [fresh(n), fresh(n)]));
  expect(told).toBe(true);
});

it("does not trust shared processes that agree with each other but not with a process per Case", async () => {
  const u = unit((n) => returned(n));
  const pairs = await observePairs(jobs(20), u.run, { together: async (list) => list.map(({ n }) => returned(n + 1)) });
  expect(pairs).toEqual(jobs(20).map(({ n }) => [returned(n), returned(n)]));
});

it("runs only the Cases a shared process could not finish by themselves", async () => {
  const u = unit((n) => (n === 5 || n === 11 ? undefined : returned(n)));
  const pairs = await observePairs(jobs(20), u.run, { together: u.together });
  expect(pairs[5]).toEqual([returned(-1), returned(-1)]);
  expect(pairs[11]).toEqual([returned(-1), returned(-1)]);
  expect(pairs[12]).toEqual([returned(12), returned(12)]);
  expect(u.seen.alone).toBe(6 + 4);
});

it("leaves out optional jobs that never finish, and still runs the ones somebody asked for", async () => {
  const slow = (n: number) => n >= 10;
  const u = unit((n) => (slow(n) ? undefined : returned(n)));
  const run = async (job: { n: number }) => (slow(job.n) ? timeout : u.run(job));
  const pairs = await observePairs(jobs(20), run, { together: u.together, optional: ({ n }) => n !== 15 });
  expect(pairs.slice(0, 10)).toEqual(jobs(10).map(({ n }) => [returned(n), returned(n)]));
  expect(pairs[15]).toEqual([timeout, timeout]);
  expect([...pairs.slice(10, 15), ...pairs.slice(16)]).toEqual(Array(9).fill(undefined));
});

it.each([
  ["in one process", true],
  ["in processes of their own", false],
])("stops after a confirmed hang when jobs run %s", async (_name, shared) => {
  let runs = 0;
  const run = async ({ n }: { n: number }) => {
    runs++;
    await wait(2);
    return n < 5 ? returned(n) : timeout;
  };
  const pairs = await observePairs(jobs(200), run, { stopAtHang: true, ...(shared ? { together: async (list: readonly { n: number }[]) => list.map(({ n }) => (n < 5 ? returned(n) : undefined)) } : {}) });
  expect(pairs.slice(0, 6)).toEqual([...[0, 1, 2, 3, 4].map((n) => [returned(n), returned(n)]), [timeout, timeout]]);
  expect(pairs.at(-1)).toBeUndefined();
  expect(runs).toBeLessThan(40);
});

it("runs every job when a hang was only a busy machine", async () => {
  let running = 0;
  const run = async ({ n }: { n: number }) => {
    const crowded = ++running > 1;
    await wait(2);
    running--;
    return crowded ? timeout : returned(n);
  };
  expect(await observePairs(jobs(12), run, { stopAtHang: true })).toEqual(jobs(12).map(({ n }) => [returned(n), returned(n)]));
});
