// The numbers of a program that runs and ends: every recorded case with the
// original and the port in turn, so that a busy moment of the computer hits
// both. Memory is read in runs of its own, because reading it takes time.

import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { currentKeyValues } from "../../config.js";
import { childEnv, runChild } from "../../engine/child-runner.js";
import { type AppCase, type AppConfig, loadCases } from "../app/config.js";
import { OUTPUT_LIMIT, resolveCommand } from "../app/run.js";
import { AppRefusal, type Sandbox, makeSandbox } from "../app/snapshot.js";
import type { SideName } from "../http/config.js";
import { type MeasureInput, type Numbers, type Pair, SIDES, inTurn, metric, progress } from "./metric.js";
import { LEAST_RUNS, series } from "./stats.js";

/** Cases that are measured. More of them tell little more and take long. */
const MOST_CASES = 20;

/** At most `most` of them, evenly spread over the list. */
export function spread<T>(list: readonly T[], most: number): T[] {
  return list.length <= most ? [...list] : Array.from({ length: most }, (_, i) => list[Math.round((i * (list.length - 1)) / (most - 1))]!);
}

/** What the program sees, as in a check. */
const environment = (box: Sandbox): Record<string, string> =>
  childEnv({
    toolchainVars: ["PATH", "PATHEXT", "SystemRoot", "SystemDrive", "ComSpec", "WINDIR"],
    keyValues: currentKeyValues(),
    vars: { TZ: "UTC", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", TMP: box.tmp, TEMP: box.tmp, TMPDIR: box.tmp, HOME: box.home, USERPROFILE: box.home },
  });

export async function measureProgram(config: AppConfig, o: MeasureInput): Promise<Numbers> {
  const all = loadCases(config);
  const cases = spread(all, MOST_CASES);
  const argv: Pair<string[]> = { source: resolveCommand(config.dir, config.source.run, "source.run").argv, candidate: resolveCommand(config.dir, config.candidate.run, "candidate.run").argv };
  const inBox = async <T>(f: (box: Sandbox, cwd: string) => Promise<T>): Promise<T> => {
    const box = makeSandbox(config);
    try {
      return await f(box, config.source.cwd === "" ? box.cwd : join(box.cwd, ...config.source.cwd.split("/")));
    } finally {
      box.dispose();
    }
  };
  const timed = (side: SideName, c: AppCase): Promise<number> =>
    inBox(async (box, cwd) => {
      const env = environment(box);
      const began = performance.now();
      const r = await runChild({ command: argv[side][0]!, args: [...argv[side].slice(1), ...c.args], cwd }, { stdin: c.stdin ?? "", env, timeoutMs: config.limits.timeoutMs, rawStdoutLimitBytes: OUTPUT_LIMIT });
      const ms = performance.now() - began;
      if (r.kind !== "exited") throw new AppRefusal(`case ${c.name} did not end while it was measured (${r.kind})`);
      return ms;
    });

  const notes = cases.length < all.length ? [`${cases.length} of the ${all.length} cases were measured, evenly chosen.`] : [];
  // By side, case and run.
  const ms: Pair<number[][]> = { source: cases.map(() => []), candidate: cases.map(() => []) };
  o.log("Running both once, so that their files are in memory ...");
  for (const c of cases) for (const side of SIDES) await timed(side, c);
  let began = Date.now();
  for (let n = 0; n < o.runs; n++) {
    o.log(`Measuring time, ${progress(n, o.runs, began)}`);
    began += await o.calm.before();
    for (const [i, c] of cases.entries()) for (const side of inTurn(n)) ms[side][i]!.push(await timed(side, c));
  }
  const sums = (side: SideName): number[] => Array.from({ length: o.runs }, (_, n) => ms[side].reduce((sum, runs) => sum + runs[n]!, 0));
  const metrics = [metric("time", { source: series(sums("source")), candidate: series(sums("candidate")) }, { fill: `${cases.length}` })];
  if (cases.length > 1) {
    const medians = ms.source.map((runs) => series(runs).median);
    const least = medians.indexOf(Math.min(...medians));
    metrics.push(metric("shortest", { source: series(ms.source[least]!), candidate: series(ms.candidate[least]!) }, { fill: cases[least]!.name }));
  }

  const peak = (side: SideName, c: AppCase): Promise<number> => inBox((box, cwd) => o.meter.run({ argv: [...argv[side], ...c.args], cwd, env: environment(box), stdin: c.stdin ?? "", timeoutMs: config.limits.timeoutMs }));
  try {
    o.log("Measuring memory ...");
    // The case that needs most stands for the program; it alone runs again.
    const peaks: Pair<number[]> = { source: [], candidate: [] };
    const first: Pair<number[]> = { source: [], candidate: [] };
    for (const c of cases) for (const side of SIDES) first[side].push(await peak(side, c));
    const largest = (side: SideName): number => first[side].indexOf(Math.max(...first[side]));
    for (const side of SIDES) peaks[side].push(first[side][largest(side)]!);
    for (let n = 1; n < LEAST_RUNS; n++) for (const side of inTurn(n)) peaks[side].push(await peak(side, cases[largest(side)]!));
    metrics.push(metric("memory", { source: series(peaks.source), candidate: series(peaks.candidate) }));
  } catch (e) {
    notes.push(`Memory was not measured: ${(e as Error).message}`);
  }
  return { metrics, notes };
}
