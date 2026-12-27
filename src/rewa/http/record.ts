// `rewa http record`: the original gets every request twice, each time with
// fresh data, and both answers are kept. A place that differs between the two
// changes by itself, so a port is held to its kind and not to its value.
//
// Layout of the record folder:
//   record.json     status, digests, both runs with their answers
//   blobs/<sha256>  long bodies, and files that a run has changed

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isUtf8 } from "node:buffer";
import { AppUsageError, insideRel } from "../app/config.js";
import { commandFiles, rewaVersion } from "../app/record.js";
import { AppRefusal, type FileState } from "../app/snapshot.js";
import { canonicalDigest, sha256Hex } from "../canonical.js";
import type { Answer } from "./client.js";
import { type HttpConfig, type HttpRequest, HttpUsageError, allStarts, loadHttpConfig, loadRequests, singleBraced } from "./config.js";
import type { Call } from "./outgoing.js";
import { type Crash, type SideRun, type Step, runSide } from "./run.js";
import { type ChangingGroup, type Group, type StepResult, asksOf, compareRuns, groupChanging, groupDifferences, isChance, stepName } from "./runs.js";
import { type ServerDown, exitWords, freshDigests, runSideBuild, sideCommand, sideWords } from "./servers.js";

export const HTTP_RECORD_SCHEMA = "rewa.http-record/1";
/** Longest body that stands in record.json itself. */
const INLINE = 2_048;

/** Default record folder, next to the configuration. One named `rewa.http.admin.json` is another server and keeps its record in `http-record-admin`. */
export function defaultHttpRecordDir(config: Pick<HttpConfig, "dir" | "file">): string {
  const name = basename(config.file, ".json");
  return join(config.dir, ".rewa", name === "rewa.http" ? "http-record" : `http-record-${name.replace(/^rewa\.http\./, "")}`);
}

type StoredBody = { text: string } | { blob: string; size: number };
type StoredAnswer = Omit<Answer, "body"> & { body: StoredBody };
type StoredCall = Omit<Call, "body" | "answer"> & { body: StoredBody; answer?: StoredAnswer };
interface StoredRun {
  start: number;
  startMs: number;
  /** When each request left, epoch milliseconds. */
  sent: number[];
  answers: (StoredAnswer | null)[];
  ended?: Record<string, Crash>;
  broken?: Record<string, Crash>;
  /** What the original asked of other services, with their answers. */
  calls?: StoredCall[];
  files: Record<string, Record<string, { sha256: string; size: number; stored?: true }>>;
}

export interface HttpRecordFile {
  schema: typeof HTTP_RECORD_SCHEMA;
  status: "complete" | "incomplete";
  createdAt: string;
  rewa: string;
  /** The command of the original, its files and the fresh data. */
  inputsSha256: string;
  /** The other files next to it. */
  nearSha256: string;
  /** The requests, and what the comparison leaves out. */
  requestsSha256: string;
  source: { run: string[]; files: Record<string, string>; node: string };
  runs: StoredRun[];
  runsSha256: string;
  problems: Problem[];
}

export interface Problem {
  /** What went wrong, in one sentence. */
  text: string;
  /** What to do about it. */
  next?: string;
  /** Last lines of the original. */
  log?: string[];
}

export interface HttpRecordOutcome {
  /** Incomplete with `recorded` above 0: the other answers are kept, and the check compares them. */
  status: "complete" | "incomplete";
  exitCode: 0 | 3;
  dir: string;
  recordFile: string;
  /** Requests in the file, and how many of them were answered. */
  total: number;
  recorded: number;
  /** Number of answers per status, such as {"200": 7, "404": 1}. */
  statuses: Record<string, number>;
  changing: ChangingGroup[];
  notCompared: { request: string; what: string }[];
  problems: Problem[];
  /** What would make the check see more. */
  hints: string[];
  /** Requests of the original to other services, when the configuration names some. */
  calls?: number;
  ms: number;
}

// ---------------------------------------------------------------------------
// Digests

export function inputsDigest(config: HttpConfig): string {
  const { run, env, cwd, port } = config.source;
  return canonicalDigest({
    source: { run, env, cwd, ...(port === undefined ? {} : { port }), files: sourceFiles(config) },
    fresh: freshDigests(config),
    ...(config.reset === undefined ? {} : { reset: config.reset }),
    ...(Object.keys(config.outgoing).length === 0 ? {} : { outgoing: config.outgoing }),
    ...(config.variants.length === 0 ? {} : { variants: config.variants.map(({ name, args, env }) => ({ name, args, env })) }),
  });
}

/** Digests of the files that a side names, in its command and in those of its variants. */
export const filesOf = (config: HttpConfig, name: "source" | "candidate"): Record<string, string> => refusable(() => Object.assign({}, ...allStarts(config, name).map((s) => commandFiles(sideCommand(config, s, name)))) as Record<string, string>);
export const sourceFiles = (config: HttpConfig): Record<string, string> => filesOf(config, "source");

const requestsDigest = (config: HttpConfig, requests: readonly HttpRequest[]): string =>
  canonicalDigest({ requests: JSON.parse(JSON.stringify(requests)) as object, ignore: config.ignore, limits: config.limits });

const SKIPPED = new Set(["node_modules", ".git", ".rewa", ".venv", "venv", "__pycache__", "target", ".next", ".cache", "coverage", ".idea", ".vscode", "vendor"]);
const NEAR_FILES = 5_000;
const NEAR_BYTES = 1_048_576;
/** The configurations of other servers and ports in the same folder are no part of the original. */
const CONFIGURATION = /^\s*\{\s*"schema"\s*:\s*"rewa\./;

/** Digest of the other files next to the original, without the port's own folder: a module it loads may have changed. */
function nearDigest(config: HttpConfig): string {
  const top = (words: readonly string[]): string[] => words.flatMap((w) => (w.startsWith("-") ? [] : (insideRel(config.dir, w)?.split("/")[0] ?? []))).filter((d) => d !== "" && existsSync(join(config.dir, d)));
  const theirs = new Set(top(config.source.run));
  const ours = new Set(top([...config.candidate.run, ...(config.candidate.build ?? [])]).filter((d) => !theirs.has(d)));
  const files: Record<string, string> = {};
  let left = NEAR_FILES;
  const visit = (abs: string, rel: string): void => {
    for (const e of readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = rel === "" ? e.name : `${rel}/${e.name}`;
      if (left <= 0 || SKIPPED.has(e.name) || (rel === "" && ours.has(e.name)) || config.fresh.includes(at)) continue;
      const path = join(abs, e.name);
      if (e.isDirectory()) visit(path, at);
      else if (e.isFile() && path !== config.file && ![config, ...config.variants].some((c) => path === c.requestsFile) && !e.name.endsWith(".log")) {
        left--;
        const { size } = statSync(path);
        const bytes = size > NEAR_BYTES ? undefined : readFileSync(path);
        if (bytes === undefined) files[at] = String(size);
        else if (!CONFIGURATION.test(bytes.toString("latin1", 0, 100))) files[at] = sha256Hex(bytes);
      }
    }
  };
  visit(config.dir, "");
  return canonicalDigest(files);
}

/** Runs `f`; what the shared code refuses is a refusal here as well. */
function refusable<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    throw e instanceof AppUsageError ? new HttpUsageError(e.message) : e;
  }
}

// ---------------------------------------------------------------------------
// Runs on the disk

function storeRuns(dir: string, runs: readonly SideRun[], fresh: Record<string, string>): StoredRun[] {
  const blobs = join(dir, "blobs");
  mkdirSync(blobs, { recursive: true });
  const put = (sha: string, bytes: Buffer): void => {
    const file = join(blobs, sha);
    if (!existsSync(file)) writeFileSync(file, bytes);
  };
  const body = (b: Buffer): StoredBody => {
    if (b.length <= INLINE && isUtf8(b)) return { text: b.toString("utf8") };
    const blob = sha256Hex(b);
    put(blob, b);
    return { blob, size: b.length };
  };
  const answer = (a: Answer): StoredAnswer => ({ ...a, ms: Math.round(a.ms * 10) / 10, body: body(a.body) });
  return runs.map((r) => ({
    start: r.moments[0]!.start,
    startMs: Math.round(r.startMs),
    sent: r.moments.map((m) => m.at),
    answers: r.answers.map((a) => (a === undefined ? null : answer(a))),
    ...(r.calls === undefined ? {} : { calls: r.calls.map(({ answer: a, ...c }) => ({ ...c, body: body(c.body), ...(a === undefined ? {} : { answer: answer(a) }) })) }),
    ...(r.ended.size === 0 ? {} : { ended: Object.fromEntries(r.ended) }),
    ...(r.broken.size === 0 ? {} : { broken: Object.fromEntries(r.broken) }),
    files: Object.fromEntries([...r.files].map(([session, tree]) => [session, Object.fromEntries([...tree].map(([p, s]) => {
      const stored = s.bytes !== undefined && fresh[p] !== s.sha256;
      if (stored) put(s.sha256, s.bytes!);
      return [p, { sha256: s.sha256, size: s.size, ...(stored ? { stored: true as const } : {}) }];
    }))])),
  }));
}

function loadRuns(dir: string, config: HttpConfig, runs: readonly StoredRun[]): SideRun[] {
  const blob = (sha: string): Buffer => {
    let bytes: Buffer;
    try {
      bytes = readFileSync(join(dir, "blobs", sha));
    } catch {
      throw new AppRefusal(`the record misses the file blobs/${sha}`);
    }
    if (sha256Hex(bytes) !== sha) throw new AppRefusal(`blobs/${sha} of the record was changed`);
    return bytes;
  };
  const fromProject = (p: string, sha: string): Buffer | undefined => {
    if (!config.fresh.some((f) => p === f || p.startsWith(f + "/")) || p.endsWith("/")) return undefined;
    const path = join(config.dir, ...p.split("/"));
    const bytes = existsSync(path) && statSync(path).size <= config.limits.fileBytes ? readFileSync(path) : undefined;
    return bytes !== undefined && sha256Hex(bytes) === sha ? bytes : undefined;
  };
  const body = (b: StoredBody): Buffer => ("text" in b ? Buffer.from(b.text) : blob(b.blob));
  return runs.map((r) => ({
    side: "source",
    startMs: r.startMs,
    moments: r.sent.map((at) => ({ start: r.start, at })),
    answers: r.answers.map((a) => (a === null ? undefined : { ...a, body: body(a.body) })),
    ...(r.calls === undefined ? {} : { calls: r.calls.map(({ answer: a, ...c }) => ({ ...c, body: body(c.body), ...(a === undefined ? {} : { answer: { ...a, body: body(a.body) } }) })) }),
    skipped: new Map(),
    crashes: [],
    ended: new Map(Object.entries(r.ended ?? {})),
    broken: new Map(Object.entries(r.broken ?? {})),
    files: new Map(Object.entries(r.files).map(([session, files]) => [session, new Map(Object.entries(files).map(([p, s]): [string, FileState] => {
      const bytes = s.stored ? blob(s.sha256) : fromProject(p, s.sha256);
      return [p, { sha256: s.sha256, size: s.size, ...(bytes === undefined ? {} : { bytes }) }];
    }))])),
  }));
}

// ---------------------------------------------------------------------------
// Recording

/** The two runs of the original with what keeps them from being used. */
interface Recorded {
  runs: SideRun[];
  problems: Problem[];
}

export const lastLines = (text: string, n = 12): string[] => text.split(/\r?\n/).map((l) => l.trimEnd()).filter((l) => l !== "").slice(-n);
export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Runs the original twice and looks for requests that prove nothing. Without a tape, the first run asks the other services for real, and only that one. */
async function runOriginal(config: HttpConfig, steps: readonly Step[], log: (line: string) => void, tape?: readonly Call[]): Promise<Recorded> {
  if (config.source.build !== undefined) {
    log("Building the original ...");
    const b = await runSideBuild(config, config.source.build, "source");
    if (!b.ok) return { runs: [], problems: [{ text: `The build of the original failed (${exitWords(b.exit)}).`, log: lastLines(b.output), next: "Fix what the build says, then run the same command again." }] };
  }
  const runs: SideRun[] = [];
  for (const n of [1, 2]) {
    log(`Asking the original ${plural(steps.length, "request")}, run ${n} of 2 ...`);
    const known = tape ?? runs[0]?.calls;
    const r = await runSide({ config, side: "source", steps, ...(known === undefined ? {} : { tape: known }) });
    runs.push(r);
    const problems = [...(known === undefined ? serviceProblems(r, steps) : []), ...runProblems(r, steps, config)];
    if (problems.length > 0) return { runs, problems };
  }
  return { runs, problems: [] };
}

/** Calls that a real service left without an answer: nothing could be sent back later. */
const serviceProblems = (r: SideRun, steps: readonly Step[]): Problem[] =>
  (r.calls ?? []).filter((c) => c.answer === undefined).map((c) => ({ text: `The service ${c.to} gave no answer to ${c.method} ${c.path.split("?")[0]} during ${steps[c.step]!.request.name}.`, next: `Check that ${c.to} works, then run the same command again.` }));

export const downProblem = (e: ServerDown): Problem => ({ text: `${e.message[0]!.toUpperCase()}${e.message.slice(1)}.`, log: e.log, next: e.next });

function runProblems(r: SideRun, steps: readonly Step[], config: HttpConfig): Problem[] {
  if (r.down !== undefined) return [downProblem(r.down.error)];
  const out: Problem[] = [];
  for (const [i, { request }] of steps.entries()) {
    const a = r.answers[i];
    const crash = r.crashes.find((c) => c.step === i);
    if (crash !== undefined) out.push({ text: `The original went away during ${request.name} (${crash.how}).`, log: crash.log, next: "Take this request out of the requests file, or fix the original first." });
    else if (a?.failure !== undefined && !["endless", "large", "invalid"].includes(a.failure.kind))
      out.push({
        text: `The original gave no usable answer to ${request.name}: ${a.failure.text}.`,
        next: a.failure.kind === "timeout" ? `Take the request out, or raise limits.timeoutMs (${config.limits.timeoutMs} now) when it only needs more time.` : "Take this request out of the requests file: there is no answer to compare with.",
      });
    const skipped = r.skipped.get(i);
    if (skipped !== undefined && r.crashes.length === 0) out.push({ text: `${request.name} was not sent: ${skipped}.`, next: `Look at the "save" of the request before it, and at the status of its answer.` });
  }
  return out;
}

/** Answers that came and that no client can read: a body that is not packed as its header says, or no HTTP at all. The other answers are worth as much as before. */
const unreadable = (config: HttpConfig, requests: readonly HttpRequest[], run: SideRun): Problem[] =>
  requests.flatMap(({ name }, i) => {
    const a = run.answers[i];
    if (a?.failure?.kind !== "invalid" || (a.status > 0 && config.ignore.bodies.includes(name))) return [];
    const next = a.status === 0 ? "Take this request out of the requests file: there is no answer to compare with." : `Take this request out of the requests file, or add ${JSON.stringify(name)} to "ignore": {"bodies": [...]} in ${basename(config.file)}: then only its status and headers are compared.`;
    return [{ text: `The original gave no usable answer to ${name}: ${a.failure.text}.`, next }];
  });

/** Clears `out` when it is empty or an earlier record; refuses any other folder. */
function prepareOut(config: HttpConfig, out: string): void {
  for (const f of config.fresh) if (insideRel(join(config.dir, ...f.split("/")), out) !== undefined) throw new HttpUsageError(`--out ${out} is inside the fresh folder ${f}, and every run would copy it`);
  if (existsSync(out)) {
    let ours = false;
    try {
      ours = (JSON.parse(readFileSync(join(out, "record.json"), "utf8")) as { schema?: unknown }).schema === HTTP_RECORD_SCHEMA;
    } catch {
      // No record: the folder may still be empty.
    }
    if (!ours && readdirSync(out).length > 0) throw new HttpUsageError(`--out ${out} exists and holds other files; choose an empty or a new folder`);
    rmSync(out, { recursive: true, force: true });
  }
  mkdirSync(out, { recursive: true });
  if (basename(dirname(out)) === ".rewa") keepOut(dirname(out));
}

/** Keeps a `.rewa` folder out of Git: answers may hold tokens and personal test data. */
export function keepOut(home: string): void {
  mkdirSync(home, { recursive: true });
  if (!existsSync(join(home, ".gitignore"))) writeFileSync(join(home, ".gitignore"), "*\n");
}

export interface HttpRecordOptions {
  /** Record folder; the one of `defaultHttpRecordDir` when absent. */
  out?: string;
  log?: (line: string) => void;
  now?: () => Date;
}

/** Runs the original twice and writes the record. */
export async function recordHttp(configPath: string, o: HttpRecordOptions = {}): Promise<HttpRecordOutcome> {
  const started = Date.now();
  const config = loadHttpConfig(configPath);
  const requests = loadRequests(config);
  sourceFiles(config);
  const recorded = await runOriginal(config, requests.map((request) => ({ request })), o.log ?? (() => undefined));
  return writeRecord(config, requests, recorded, o, started);
}

async function writeRecord(config: HttpConfig, requests: readonly HttpRequest[], { runs, problems }: Recorded, o: HttpRecordOptions, started: number): Promise<HttpRecordOutcome> {
  const dir = o.out === undefined ? defaultHttpRecordDir(config) : resolve(o.out);
  prepareOut(config, dir);
  const steps = requests.map((request) => ({ request }));
  const status = problems.length === 0 ? "complete" : "incomplete";
  const stored = storeRuns(dir, status === "complete" ? runs : [], freshDigests(config));
  const file: HttpRecordFile = {
    schema: HTTP_RECORD_SCHEMA,
    status,
    createdAt: (o.now ?? (() => new Date()))().toISOString(),
    rewa: rewaVersion(),
    inputsSha256: inputsDigest(config),
    nearSha256: nearDigest(config),
    requestsSha256: requestsDigest(config, requests),
    source: { run: config.source.run, files: sourceFiles(config), node: process.version },
    runs: stored,
    runsSha256: canonicalDigest(stored),
    problems,
  };
  const recordFile = join(dir, "record.json");
  writeFileSync(recordFile, JSON.stringify(file, null, 1) + "\n");
  const results = status === "complete" ? compareRuns({ steps, ignore: config.ignore, originals: runs, port: runs[1]! }) : [];
  const answers = (runs[0]?.answers ?? []).filter((a) => a !== undefined && a.status > 0);
  const statuses: Record<string, number> = {};
  for (const a of answers) statuses[a!.status] = (statuses[a!.status] ?? 0) + 1;
  const changing = groupChanging(results, steps);
  const unread = status === "complete" ? unreadable(config, requests, runs[0]!) : [];
  return {
    status: unread.length === 0 ? status : "incomplete",
    exitCode: status === "complete" && unread.length === 0 ? 0 : 3,
    dir,
    recordFile,
    total: requests.length,
    recorded: status === "complete" ? requests.length - unread.length : 0,
    statuses,
    changing,
    notCompared: results.flatMap((r) => r.notCompared.map((what) => ({ request: stepName(steps[r.step]), what }))),
    problems: [...problems, ...unread],
    hints: status === "complete" ? recordHints(config, requests, runs[0]!, changing) : [],
    ...(runs[0]?.calls === undefined ? {} : { calls: runs[0].calls.length }),
    ms: Date.now() - started,
  };
}

/** Without the name of a real header: the filter for secrets takes the value behind it out of every text. */
const LOGIN_ADVICE = 'For a key, add "headers": {"<name of its header>": "<test key>"} to the configuration: every request gets it. For a login, record it first, save its token or cookie with "save", and send it in the later requests.';

/** Why a record proves too little although both sides agree: no request got to what the program does, or a service was never asked. */
export function provesNothing(config: HttpConfig, run: SideRun): Problem | undefined {
  const quiet = Object.keys(config.outgoing).find((name) => !(run.calls ?? []).some((c) => c.to === name));
  if (quiet !== undefined)
    return {
      text: `No request made the original ask the service ${quiet}, so nothing about it was compared.`,
      next: `Check that the server reads the address of ${quiet} where {outgoing:${quiet}} stands in ${basename(config.file)}. When it does, add a request that needs ${quiet}, or take ${quiet} out of "outgoing" and write its real address there. Then run the same command again.`,
    };
  const statuses = run.answers.flatMap((a) => (a === undefined ? [] : [a.status]));
  if (!statuses.every((s) => s >= 400)) return undefined;
  const isLocked = statuses.some((s) => s === 401 || s === 403);
  return {
    text: `Every request ended with an error (${[...new Set(statuses)].join(", ")}), so no right answer of the original was compared.`,
    next: isLocked ? `${LOGIN_ADVICE} Then run the same command again.` : `Check the paths in ${basename(config.requestsFile)} and the data in "fresh", then run the same command again. When these errors are all that you want to compare, add one request that works.`,
  };
}

/** What a person may have forgotten: a check of 401 answers only proves little. */
export function recordHints(config: HttpConfig, requests: readonly HttpRequest[], run: SideRun, changing: readonly ChangingGroup[]): string[] {
  const out: string[] = [];
  const asked = new Set((run.calls ?? []).map((c) => c.to));
  for (const name of Object.keys(config.outgoing)) if (!asked.has(name)) out.push(`No request made the original ask the service ${name}. Check that the server reads its address where {outgoing:${name}} stands, or add a request that needs ${name}.`);
  const [braced, ...others] = requests.filter((r) => singleBraced(r) !== undefined);
  if (braced !== undefined) {
    const name = singleBraced(braced)!;
    const isSaved = requests.some((r) => Object.hasOwn(r.save, name));
    out.push(`${braced.name}${others.length === 0 ? " sends" : ` and ${plural(others.length, "more request")} send`} {${name}} as it is written. ${isSaved ? `To send the saved value, write {{${name}}}.` : `To send a value of an earlier answer, write {{${name}}} and add "save": {"${name}": "/id"} to the request that gets it.`}`);
  }
  const answers = run.answers.map((a, i) => ({ a: a!, r: requests[i]! })).filter((x) => x.a !== undefined);
  const refused = answers.filter((x) => x.a.status === 401 || x.a.status === 403);
  if (refused.length > 0 && refused.length >= answers.length / 3) out.push(`${refused.length} of ${answers.length} answers say that a login or a key is needed (${refused[0]!.a.status}). ${LOGIN_ADVICE}`);
  const wrong = answers.filter((x) => x.a.status >= 400 && !refused.includes(x));
  if (wrong.length === answers.length) out.push(`Every request ended with an error (${wrong[0]?.a.status ?? 401}). Check the paths in ${basename(config.requestsFile)} and the data in "fresh".`);
  for (const { a, r } of answers) {
    const cookie = a.headers.find(([n, v]) => n === "set-cookie" && !/max-age=0|=;|1970/i.test(v))?.[1]?.split("=")[0]?.trim();
    if (cookie === undefined || requests.some((x) => x.headers.cookie !== undefined)) continue;
    out.push(`${r.name} sets the cookie ${cookie}, and no request sends it back. To test what comes after it, add "save": {"${cookie.replace(/\W/g, "_")}": "cookie:${cookie}"} there and "headers": {"cookie": "${cookie}={{${cookie.replace(/\W/g, "_")}}}"} to later requests.`);
    break;
  }
  const trace = answers.find((x) => x.a.status >= 500 && /\bat .+:\d+:\d+|Traceback/.test(x.a.body.toString("latin1")));
  if (trace !== undefined) out.push(`${trace.r.name} answers with a stack trace. When the original hides traces in production, set that mode in both env parts, such as "NODE_ENV": "production".`);
  const writes = answers.some((x) => x.a.status < 400 && !["GET", "HEAD", "OPTIONS"].includes(x.r.method));
  const grows = changing.find((g) => /^a list of \d+ to \d+ items$/.test(g.kind));
  if (writes && config.reset === undefined && grows !== undefined)
    out.push(`${grows.requests[0]} gives ${grows.kind}: what one run writes is still there in the next one, so such lists are held to little. When the data is in a database server, name a command that puts the test data back before each run, such as "reset": ["node", "reset-data.mjs"].`);
  else if (writes && config.reset === undefined && config.fresh.length === 0)
    out.push('No folder is named in "fresh". When the original keeps its data in files, name them there, so that every run starts with the same data and lost writes are found.');
  return out;
}

// ---------------------------------------------------------------------------
// Reading a record

export interface Expected {
  runs: SideRun[];
  file: HttpRecordFile;
  dir: string;
}

/** Whether a folder holds a finished record. */
export function hasHttpRecord(dir: string): boolean {
  try {
    return (JSON.parse(readFileSync(join(dir, "record.json"), "utf8")) as { status?: unknown }).status === "complete";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

export function readHttpRecord(dir: string, config: HttpConfig): Expected {
  const path = join(dir, "record.json");
  let file: HttpRecordFile;
  try {
    file = JSON.parse(readFileSync(path, "utf8")) as HttpRecordFile;
  } catch {
    throw new AppRefusal(`${path} is missing or is not JSON. Run rewa http record --config ${basename(config.file)}`);
  }
  if (file.schema !== HTTP_RECORD_SCHEMA || !Array.isArray(file.runs)) throw new AppRefusal(`${path} is not a ${HTTP_RECORD_SCHEMA} file. Run rewa http record --config ${basename(config.file)}`);
  if (file.status !== "complete") throw new AppRefusal("the record is not finished");
  if (canonicalDigest(file.runs) !== file.runsSha256) throw new AppRefusal(`${path} was changed by hand. Run rewa http record --config ${basename(config.file)}`);
  return { runs: loadRuns(dir, config, file.runs), file, dir };
}

/** The record is there and does not fit any more: the original answers in another way than it did. */
export class StaleRecord extends Error {
  constructor(message: string, readonly groups: Group[]) {
    super(message);
    this.name = "StaleRecord";
  }
}

/**
 * The record to compare with. Without one, or after a change of the requests,
 * the original is recorded now. After a change of the original or its data it
 * runs again, and the record is renewed only when the answers are the same:
 * an original that was changed by accident must not become the new measure.
 */
export async function expectedRuns(config: HttpConfig, requests: readonly HttpRequest[], o: HttpRecordOptions & { recorded?: string }): Promise<{ expected: Expected } | { problems: Problem[] }> {
  const dir = o.recorded === undefined ? defaultHttpRecordDir(config) : resolve(o.recorded);
  const log = o.log ?? (() => undefined);
  const steps = requests.map((request) => ({ request }));
  const renew = async (recorded: Recorded): Promise<{ expected: Expected } | { problems: Problem[] }> => {
    const out = await writeRecord(config, requests, recorded, { ...o, out: dir }, Date.now());
    // An answer that nobody can read is named by the comparison itself.
    return recorded.problems.length === 0 ? { expected: readHttpRecord(dir, config) } : { problems: out.problems };
  };
  if (!hasHttpRecord(dir)) {
    if (o.recorded !== undefined) throw new HttpUsageError(`there is no finished record in ${o.recorded}. Make one with rewa http record --config ${basename(config.file)} --out ${o.recorded}`);
    return renew(await runOriginal(config, steps, log));
  }
  const old = readHttpRecord(dir, config);
  const sameInputs = old.file.inputsSha256 === inputsDigest(config);
  const sameRequests = old.file.requestsSha256 === requestsDigest(config, requests);
  if (sameInputs && sameRequests && old.file.nearSha256 === nearDigest(config)) return { expected: old };
  if (!sameRequests && sameInputs) {
    log("The requests changed, so the original is asked again ...");
    return renew(await runOriginal(config, steps, log));
  }
  log("Files next to the original changed, so it is asked again ...");
  // The same requests need no new answers of other services.
  const tape = sameRequests ? old.runs[0]!.calls : undefined;
  const now = await runOriginal(config, steps, log, tape);
  if (now.problems.length > 0) {
    // Without the original its record still holds, as long as only files around it changed.
    if (sameInputs && sameRequests) return { expected: old };
    return { problems: now.problems };
  }
  if (sameRequests) {
    const against = (run: SideRun): StepResult[] => compareRuns({ steps, ignore: config.ignore, originals: old.runs, port: run });
    const [first, second] = now.runs as [SideRun, SideRun];
    let results = against(first);
    // An open order that came out the same in both recorded runs is no change of the original: one new run that fits is enough.
    for (let n = 0; n < asksOf(results) && isChance(results); n++) {
      const again = n === 0 ? second : await runSide({ config, side: "source", steps, ...(tape === undefined ? {} : { tape }) });
      if (again.down !== undefined) break;
      results = against(again);
    }
    const groups = groupDifferences(results, steps);
    if (groups.length > 0) throw new StaleRecord(`${sideWords.source} answers in another way than when it was recorded`, groups);
  }
  return renew(now);
}
