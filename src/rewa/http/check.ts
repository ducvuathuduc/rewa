// `rewa http check`: the port gets the recorded requests and has to answer as
// the original did. Then both servers get the extra requests, in the same
// order and with fresh data.
//
// The original has the last word on what may change. Before a difference is
// reported it answers once more, and a value that is another one then counts
// as changing.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { type BuildResult, programName } from "../app/run.js";
import { AppRefusal } from "../app/snapshot.js";
import { borrowedFrame } from "../app/traces.js";
import { jsonType } from "./json.js";
import { readBody } from "./compare.js";
import { type HttpConfig, type HttpIgnore, type HttpRequest, HttpUsageError, isSafe, loadHttpConfig, loadRequests, unknownBodies } from "./config.js";
import { type Extra, longList, makeExtras, withExtras } from "./extra.js";
import { lastRound, questionsFor } from "./last-round.js";
import { writeHttpReceipt } from "./receipt.js";
import { type Expected, type Problem, StaleRecord, defaultHttpRecordDir, downProblem, expectedRuns, keepOut, lastLines, plural, provesNothing, recordHints } from "./record.js";
import { isFailure } from "./client.js";
import { type RunOptions, type SideRun, type Step, runSide } from "./run.js";
import { type ChangingGroup, FILES, type Group, type StepResult, byWeight, compareRuns, confirmed, groupChanging, groupDifferences, stepName } from "./runs.js";
import { commandText, exitWords, keepPrograms, runSideBuild } from "./servers.js";

export const HTTP_CHECK_SCHEMA = "rewa.http-check/1";
export type HttpDecision = "passed" | "failed" | "incomplete";
export const HTTP_EXIT: Record<HttpDecision, 0 | 1 | 3> = { passed: 0, failed: 1, incomplete: 3 };
/** Extra requests when nobody gives a number: as many as the original answers in this time, within these bounds. */
export const USUAL_EXTRA = { least: 60, most: 300, ms: 2_000 } as const;
/** What the usual extra requests may cost in one run, by the recorded times: sixty of them to an answer of four seconds would take four minutes. */
const USUAL_COST_MS = 15_000;

export interface HttpCheckOptions {
  /** Folder for the report and the receipt; `.rewa/runs` next to the configuration by default. */
  runsDir?: string;
  runId?: string;
  /** Record folder of the original. */
  recorded?: string;
  /** Number of extra requests; see USUAL_EXTRA for the usual one. */
  extra?: number;
  seed?: number;
  /** Verification runs the port as it is and never builds it again. */
  skipBuild?: boolean;
  log?: (line: string) => void;
  now?: () => Date;
}

export interface HttpCheckResult {
  schema: typeof HTTP_CHECK_SCHEMA;
  decision: HttpDecision;
  exitCode: 0 | 1 | 3;
  /** Why nothing or not everything could be compared, or why the build failed. */
  reason?: string;
  /** Last lines of the program that kept the check from finishing. */
  log?: string[];
  next?: string;
  config: string;
  recorded: string;
  runDir: string;
  reportFile: string;
  receiptFile?: string;
  build?: BuildResult;
  /** One entry per cause, in the order of the requests. */
  differences: Group[];
  notCompared: { request: string; what: string }[];
  /** Places where only the kind of the value was compared. */
  changing: ChangingGroup[];
  /** The ways in which both servers were started besides the one of the configuration itself. */
  variants?: { name: string; how: string; requests: number; matching: number }[];
  /** The port runs on another runtime than the original and sends a frame of the original's one. */
  borrowed?: { request: string; line: string };
  /** What the configuration leaves out of the comparison. */
  ignore: HttpIgnore;
  /** What would make the check see more. */
  hints: string[];
  counts: {
    /** Requests of the file, and how many of them differ. */
    requests: number;
    /** Those that the port got and answered. */
    compared: number;
    differing: number;
    /** Files that differ after the last request. */
    differingFiles: number;
    /** Extra requests that were compared, that differ, and that the original itself could not answer. */
    extra: number;
    differingExtra: number;
    leftOut: number;
  };
  /** Requests to other services, when the configuration names some. */
  calls?: number;
  extra: number;
  seed: number;
  ms: number;
}

/** A port that needs far longer than the original is waiting for something. */
function patience(config: HttpConfig, originals: readonly SideRun[]): (step: number) => number {
  return (i) => Math.min(config.limits.timeoutMs, Math.max(3_000, 20 * Math.max(...originals.map((r) => r.answers[i]?.ms ?? 0))));
}

/** From the recorded times, so that the same record always gives the same number. */
function usualExtra(run: SideRun): number {
  const times = run.answers.map((a) => a?.ms ?? 0).sort((a, b) => a - b);
  return Math.min(USUAL_EXTRA.most, Math.max(USUAL_EXTRA.least, Math.round(USUAL_EXTRA.ms / Math.max(1, times[times.length >> 1] ?? 1))));
}

/** The extra requests that fit into the usual time. Those of quick answers still go out behind slow ones. */
export function affordable(extras: readonly Extra[], run: SideRun): Extra[] {
  let spent = 0;
  return extras.filter((e) => {
    const ms = run.answers[e.from]?.ms ?? 0;
    if (spent + ms > USUAL_COST_MS) return false;
    spent += ms;
    return true;
  });
}

const differs = (r: StepResult): boolean => r.differences.length > 0;

/** The differences that stay after the original was asked again. */
function sureResults(o: { config: HttpConfig; tape: Pick<RunOptions, "tape">; steps: readonly Step[]; originals: SideRun[]; port: SideRun; counts?: (i: number) => boolean; mayRefuse?: (i: number) => boolean; log: (line: string) => void }): Promise<StepResult[]> {
  const { config, tape, steps, originals, port, counts, mayRefuse, log } = o;
  return confirmed({
    originals,
    compare: () => compareRuns({ steps, ignore: config.ignore, originals, port, ...(counts === undefined ? {} : { counts }), ...(mayRefuse === undefined ? {} : { mayRefuse }), files: port.crashes.length === 0 }),
    ask: async (n, most) => {
      log(n === 1 ? "A difference: asking the original once more ..." : `That may be chance: asking the original again, ${n} of at most ${most} times ...`);
      const again = await runSide({ config, side: "source", steps, untilLate: true, ...tape });
      return again.down !== undefined || again.crashes.length > 0 ? undefined : again;
    },
  });
}

/** What the passes over the requests found, before the decision. */
class Findings {
  groups: Group[] = [];
  changing: ChangingGroup[] = [];
  readonly notCompared: { request: string; what: string }[] = [];
  readonly differing = new Set<string>();
  readonly differingExtra = new Set<string>();
  readonly differingFiles = new Set<string>();
  readonly skipped: { request: string; what: string }[] = [];
  borrowed: HttpCheckResult["borrowed"];

  /** Looks for lines of the original's runtime in the answers of a port that runs on another one. */
  seeAnswers(port: SideRun, steps: readonly Step[], config: HttpConfig): void {
    const [original, own] = [programName(config.source.run[0]!), programName(config.candidate.run[0]!)];
    for (const [i, a] of port.answers.entries()) {
      const line = this.borrowed !== undefined || a === undefined || a.status < 400 ? undefined : borrowedFrame(a.body.toString("utf8"), original, own);
      if (line !== undefined) this.borrowed = { request: stepName(steps[i]), line };
    }
  }

  add(results: readonly StepResult[], steps: readonly Step[]): void {
    this.groups = groupDifferences(results, steps, this.groups);
    this.changing = groupChanging(results, steps, this.changing);
    for (const r of results) {
      const s = steps[r.step];
      const request = stepName(s);
      for (const what of r.notCompared) if (!this.notCompared.some((x) => x.request === request && x.what === what)) this.notCompared.push({ request, what });
      if (r.skipped !== undefined) this.skipped.push({ request, what: r.skipped });
      if (s === undefined) r.differences.forEach((d) => this.differingFiles.add(d.part));
      else if (differs(r)) (s.extra === undefined ? this.differing : this.differingExtra).add(request);
    }
  }
}

/** Compares a port with its original, as `rewa http check` does. Throws HttpUsageError for a wrong configuration. */
export const checkHttp = (configPath: string, o: HttpCheckOptions = {}): Promise<HttpCheckResult> => keepPrograms(() => check(configPath, o));

async function check(configPath: string, o: HttpCheckOptions): Promise<HttpCheckResult> {
  const started = Date.now();
  const log = o.log ?? (() => undefined);
  const config = loadHttpConfig(configPath);
  const requests = loadRequests(config);
  const unknown = unknownBodies(config, requests);
  if (unknown.length > 0) throw new HttpUsageError(`ignore.bodies: no request has the name ${JSON.stringify(unknown[0])}. The names: ${requests.slice(0, 20).map((r) => r.name).join(", ")}`);
  let extra = o.extra ?? USUAL_EXTRA.least;
  const seed = o.seed ?? 1;
  const recorded = o.recorded === undefined ? defaultHttpRecordDir(config) : resolve(o.recorded);
  const runDir = join(o.runsDir ?? join(config.dir, ".rewa", "runs"), o.runId ?? `http-${started}-${process.pid}`);
  if (existsSync(runDir)) throw new AppRefusal(`run directory already exists: ${runDir}`);
  mkdirSync(runDir, { recursive: true });
  if (o.runsDir === undefined) keepOut(join(config.dir, ".rewa"));
  const reportFile = join(runDir, "check.json");
  const found = new Findings();
  let build: BuildResult | undefined;
  let answered = 0;
  let extras = 0;
  let leftOut = 0;
  let tooSlow = 0;

  const finish = (decision: HttpDecision, more: { problem?: Problem; expected?: Expected } = {}): HttpCheckResult => {
    const { problem, expected } = more;
    const out: HttpCheckResult = {
      schema: HTTP_CHECK_SCHEMA,
      decision,
      exitCode: HTTP_EXIT[decision],
      ...(problem === undefined ? {} : { reason: problem.text, ...(problem.log === undefined || problem.log.length === 0 ? {} : { log: problem.log }), ...(problem.next === undefined ? {} : { next: problem.next }) }),
      config: config.file,
      recorded,
      runDir,
      reportFile,
      ...(build === undefined ? {} : { build }),
      differences: byWeight(found.groups),
      notCompared: found.notCompared,
      changing: found.changing,
      ...(config.variants.length === 0 ? {} : { variants: config.variants.map(({ name, args, env }) => {
        const own = requests.filter((r) => r.variant === name);
        const open = new Set([...found.differing, ...[...found.notCompared, ...found.skipped].map((x) => x.request)]);
        return { name, how: commandText({ ...config.source, run: args, env }, "{port}"), requests: own.length, matching: own.filter((r) => !open.has(r.name)).length };
      }) }),
      ...(found.borrowed === undefined ? {} : { borrowed: found.borrowed }),
      ignore: config.ignore,
      hints: [
        ...(expected === undefined ? [] : recordHints(config, requests, expected.runs[0]!, found.changing)),
        ...(tooSlow === 0 ? [] : [`${plural(tooSlow, "extra request")} ${tooSlow === 1 ? "was" : "were"} not sent, because the original answers ${tooSlow === 1 ? "it" : "them"} slowly. Send more with --extra ${extra + 1}.`]),
      ],
      counts: { requests: requests.length, compared: answered, differing: found.differing.size, differingFiles: found.differingFiles.size, extra: extras, differingExtra: found.differingExtra.size, leftOut },
      ...(expected?.runs[0]!.calls === undefined ? {} : { calls: expected.runs[0]!.calls.length }),
      extra,
      seed,
      ms: Date.now() - started,
    };
    writeFileSync(reportFile, JSON.stringify(out, null, 2) + "\n");
    if (decision === "incomplete" || expected === undefined) return out;
    return { ...out, receiptFile: writeHttpReceipt({ config, expected, result: out, ...(o.now === undefined ? {} : { now: o.now }) }) };
  };

  let expected: Expected;
  try {
    const e = await expectedRuns(config, requests, { log, ...(o.recorded === undefined ? {} : { recorded: o.recorded }), ...(o.now === undefined ? {} : { now: o.now }) });
    if ("problems" in e) return finish("incomplete", { problem: e.problems[0]! });
    expected = e.expected;
    extra = o.extra ?? usualExtra(expected.runs[0]!);
  } catch (e) {
    if (e instanceof StaleRecord) {
      const g = e.groups[0]!;
      const where = `${g.requests[0]}: ${g.part}${g.place === "" ? "" : ` ${g.place}`} was ${g.original.slice(0, 80)} and is ${g.port.slice(0, 80)}`;
      return finish("incomplete", { problem: { text: `The original answers in another way than when it was recorded (${where}).`, next: `When you changed the original or its data on purpose, run rewa http record --config ${basename(config.file)} to record it again.` } });
    }
    if (e instanceof AppRefusal) return finish("incomplete", { problem: { text: `${e.message[0]!.toUpperCase()}${e.message.slice(1)}.` } });
    throw e;
  }

  if (config.candidate.build !== undefined && o.skipBuild !== true) {
    log("Building the port ...");
    build = await runSideBuild(config, config.candidate.build, "candidate");
    if (!build.ok) return finish("failed", { expected, problem: { text: `The build of the port failed (${exitWords(build.exit)}).`, log: lastLines(build.output, 15), next: "Fix what the build says, then run the same command again." } });
  }

  // The recorded requests alone: what differs here differs for every client.
  const steps: Step[] = requests.map((request) => ({ request }));
  const originals = [...expected.runs];
  log("Asking the port ...");
  const { calls } = expected.runs[0]!;
  const tape = calls === undefined ? {} : { tape: calls };
  const run = (at: readonly Step[], theirs: readonly SideRun[]): Promise<SideRun> => runSide({ config, side: "candidate", steps: at, timeoutMs: patience(config, theirs), ...tape });
  const first = await run(steps, originals);
  if (first.down !== undefined) return finish("incomplete", { problem: downProblem(first.down.error) });
  answered = first.answers.filter((a) => a !== undefined && a.status > 0).length;
  const results = await sureResults({ config, tape, steps, originals, port: first, log });
  found.add(results, steps);
  found.seeAnswers(first, steps, config);

  let unfinished: Problem | undefined;
  // A header that is missing everywhere is one mistake; other data on every page make all that follows wrong.
  const wrong = results.filter((r) => r.step < steps.length && r.differences.some((d) => !/^(?:header|cookie) /.test(d.part))).length;
  if (first.crashes.length === 0 && wrong * 2 <= steps.length) {
    if (extra > 0) {
      const theirs = expected.runs[0]!;
      const made = makeExtras(requests, theirs, extra, seed, config.ignore.extra, config.file);
      // A verification names the number of the check that it repeats.
      const chosen = o.extra === undefined || extra === usualExtra(theirs) ? affordable(made, theirs) : made;
      tooSlow = made.length - chosen.length;
      const r = await checkExtras({ config, tape, requests, recorded: theirs, extras: [...chosen, ...longList(requests, theirs, config.ignore.extra)], run, found, log });
      extras = r.compared;
      leftOut = r.leftOut;
      unfinished = r.problem;
      if (unfinished === undefined) await checkLast({ config, tape, requests, recorded: theirs, found, log, failed: r.failed ?? [] });
    } else if (!results.some(differs)) {
      // A list in the order of a hash map looks right once.
      const second = await run(steps, originals);
      if (second.down !== undefined) unfinished = downProblem(second.down.error);
      else found.add(await sureResults({ config, tape, steps, originals, port: second, log }), steps);
    }
  }

  if (found.groups.length > 0) return finish("failed", { expected });
  if (unfinished !== undefined) return finish("incomplete", { problem: unfinished });
  const open = [...found.notCompared, ...found.skipped];
  if (open.length > 0) {
    const { request, what } = open[0]!;
    const files = open.filter((x) => x.request === FILES).length;
    const accepted = request === FILES ? `When the file does not matter, name it in "ignore": {"files": [...]} in ${basename(config.file)}.` : what.startsWith("the answer is not valid HTTP") ? "Take this request out of the requests file: the original gives no answer to compare with." : `When that is all right, add ${JSON.stringify(request)} to "ignore": {"bodies": [...]} in ${basename(config.file)}: its status and headers are still compared.`;
    // An answer that still comes is as a rule a slow one, and only a feed never ends.
    const slow = what.includes("did not end within") ? `When the answer only needs more time, raise "limits": {"timeoutMs": ${Math.min(600_000, 3 * config.limits.timeoutMs)}} in ${basename(config.file)}. When it never ends: ` : "";
    return finish("incomplete", {
      problem: {
        text: `${plural(open.length, files === 0 ? "request" : files === open.length ? "file" : "place")} could not be compared in full. ${request === FILES ? "" : `${request}: `}${what}.`,
        ...(found.notCompared.length === 0 ? {} : { next: slow === "" ? accepted : `${slow}${accepted.replace("When that is all right, add", "add")}` }),
      },
    });
  }
  const nothing = provesNothing(config, expected.runs[0]!);
  return nothing === undefined ? finish("passed", { expected }) : finish("incomplete", { problem: nothing });
}

interface ExtrasInput {
  config: HttpConfig;
  /** What other services answered when the original was recorded. */
  tape: Pick<RunOptions, "tape">;
  requests: readonly HttpRequest[];
  /** The original with the recorded requests alone. */
  recorded: SideRun;
  extras: readonly Extra[];
  run: (steps: readonly Step[], originals: readonly SideRun[]) => Promise<SideRun>;
  found: Findings;
  log: (line: string) => void;
}

/** Runs of the original with the extra requests, without those that break it. */
async function originalWithExtras(o: ExtrasInput, extras: readonly Extra[]): Promise<{ extras: readonly Extra[]; runs: SideRun[] } | { problem: Problem }> {
  let left = extras;
  for (let round = 0; ; round++) {
    const steps = withExtras(o.requests, left);
    const runs: SideRun[] = [];
    const broken = new Set<Step>();
    for (let n = 0; n < 2 && broken.size === 0; n++) {
      const r = await runSide({ config: o.config, side: "source", steps, ...o.tape });
      if (r.down !== undefined) {
        const p = downProblem(r.down.error);
        if (r.down.step === steps.length) return { problem: p };
        // After an extra request the original may be unable to start again on its own data.
        const before = steps.slice(0, r.down.step).filter((s) => s.extra !== undefined);
        if (r.down.step === 0 || before.length === 0) return { problem: { ...p, text: `${p.text} REWA needs it to send the extra requests.`, next: `${p.next} To check with the record alone, use --extra 0.` } };
        before.forEach((s) => broken.add(s));
        break;
      }
      runs.push(r);
      r.crashes.forEach((c) => broken.add(steps[c.step]!));
      r.answers.forEach((a, i) => (a?.failure !== undefined && steps[i]!.extra !== undefined ? broken.add(steps[i]!) : undefined));
    }
    if (broken.size === 0) return { extras: left, runs };
    const next = left.filter((e) => !broken.has(e));
    if (next.length === left.length || round === 5) return { problem: { text: "The original does not stay up under the extra requests.", next: "Use --extra 0 to check with the recorded requests alone." } };
    left = next;
  }
}

/** Asks both sides what no single request shows. */
async function checkLast(o: Pick<ExtrasInput, "config" | "tape" | "requests" | "recorded" | "found" | "log"> & { failed: readonly Step[] }): Promise<void> {
  const { config, tape, requests, found, log } = o;
  const questions = questionsFor(requests, o.recorded.answers, o.failed, config.ignore.extra);
  if (questions.length === 0) return;
  log("Asking both servers many things at once ...");
  const { steps, results } = await lastRound({ config, tape, requests, questions });
  found.add(results, steps);
}

/** The answers without those of some steps: a request that changed nothing can be taken out afterwards. */
function without(r: SideRun, drop: ReadonlySet<number>): SideRun {
  const keep = <T>(list: readonly T[]): T[] => list.filter((_, i) => !drop.has(i));
  return { ...r, answers: keep(r.answers), moments: keep(r.moments) };
}

/**
 * Sends the extra requests to both sides. One that only one side accepts
 * leaves the two with other data, and later answers differ because of that. So
 * it is reported, taken out, and the rest is looked at again. `failed`: the
 * requests on which both sides break down.
 */
async function checkExtras(o: ExtrasInput): Promise<{ compared: number; leftOut: number; problem?: Problem; failed?: Step[] }> {
  const { config, tape, requests, run, found, log } = o;
  if (o.extras.length === 0) return { compared: 0, leftOut: 0 };
  log(`Asking the original ${plural(o.extras.length, "extra request")} ...`);
  const theirs = await originalWithExtras(o, o.extras);
  if ("problem" in theirs) return { compared: 0, leftOut: 0, problem: theirs.problem };
  let { extras, runs } = theirs;
  const shape = (r: SideRun, i: number): string => {
    const a = r.answers[i];
    if (a === undefined) return "none";
    const body = readBody(a);
    return `${a.status} ${"json" in body ? jsonType(body.json) : Object.keys(body)[0]}`;
  };
  const steady = (at: number, all: readonly SideRun[]): boolean => all.every((r) => shape(r, at) === shape(all[0]!, at));
  const all = withExtras(requests, extras);
  // What a recorded request shows by itself was compared before. When it breaks down only now, the data of an extra request did it.
  const breaksAlone = new Set(requests.filter((_, i) => (o.recorded.answers[i]?.status ?? 0) >= 500).map((r) => r.name));
  // The items of a long list are there for the requests that read it.
  const counts = (s: Step): boolean => s.extra !== undefined && !(s.kind === "a long list of mixed values" && !isSafe(s.request.method));
  const compared = all.filter((s, i) => counts(s) && steady(i, runs)).length;
  const leftOut = o.extras.filter(counts).length - compared;

  for (let round = 1; ; round++) {
    const steps = withExtras(requests, extras);
    log(round === 1 ? "Asking the port the same ..." : "Asking the port again, without the requests that only one side accepts ...");
    const port = await run(steps, runs);
    if (port.down !== undefined) {
      const p = downProblem(port.down.error);
      return { compared, leftOut, problem: port.down.step === steps.length ? p : { ...p, text: `${p.text} It was up before the extra requests.` } };
    }
    found.seeAnswers(port, steps, config);
    const originals = [...runs];
    const all = await sureResults({ config, tape, steps, originals, port, counts: (i) => steps[i]!.extra === undefined || steady(i, originals), mayRefuse: (i) => steps[i]!.extra !== undefined || !breaksAlone.has(steps[i]!.request.name), log });
    // A write that differs leaves other files: that is no second mistake.
    const wrote = all.some((r) => (differs(r) || r.apart === true) && steps[r.step]?.extra !== undefined && !isSafe(steps[r.step]!.request.method));
    const results = wrote ? all.filter((r) => r.step < steps.length) : all;
    // Every answer behind the request that broke the server is wrong because of that one.
    const broken = results.find((r) => r.differences.some((d) => d.cause === "broken"))?.step;
    const split = results.filter((r) => {
      const s = steps[r.step];
      return s?.extra !== undefined && r.step <= (broken ?? Infinity) && (r.log !== undefined || (r.apart === true && !differs(r)) || (!isSafe(s.request.method) && r.differences.some((d) => d.part === "status" || d.part === "answer")));
    });
    const after = split[0]?.step ?? Infinity;
    if (split.length === 0 || round === 3 || !results.some((r) => differs(r) && r.step > after && !split.includes(r))) {
      found.add(results, steps);
      return { compared, leftOut, failed: steps.filter((_, i) => isFailure(port.answers[i]?.status ?? 200) && !results.some((r) => r.step === i && differs(r))) };
    }
    found.add(results.filter((r) => r.step < after || split.includes(r)), steps);
    // Another error of the original would break the port again.
    const drop = new Set([...split.map((r) => r.step), ...(broken !== undefined ? steps.flatMap((s, i) => (s.extra !== undefined && originals.every((x) => isFailure(x.answers[i]?.status ?? 200)) ? [i] : [])) : [])]);
    extras = extras.filter((e) => ![...drop].some((i) => steps[i] === e));
    const accepted = split.some((r) => originals.some((x) => (x.answers[r.step]?.status ?? 0) < 400));
    if (!accepted) runs = runs.map((r) => without(r, drop));
    else {
      const again = await originalWithExtras(o, extras);
      if ("problem" in again) return { compared, leftOut, problem: again.problem };
      ({ extras, runs } = again);
    }
  }
}
