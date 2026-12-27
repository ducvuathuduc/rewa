// One pass over the requests with one side: servers in sandboxes, one per
// session, started when the first request of the session comes and ended after
// its last one. Every answer is kept with the values that belong to this run
// (its port, its temporary folder) written as names, so that two runs of the
// same server give the same text.

import { isUtf8 } from "node:buffer";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { canonicalDigest } from "../canonical.js";
import { ExactNumber } from "../exact-json.js";
import { pathForms } from "../app/normalize.js";
import { type Sandbox, type Tree, walkTree } from "../app/snapshot.js";
import { type Moment, clockStep } from "./changing.js";
import { type Answer, Connection, type Outgoing, isFailure, isGood, send, statusAt } from "./client.js";
import { header, readBody } from "./compare.js";
import { type HttpConfig, type HttpRequest, PLACEHOLDER, type SideName, escapeText, isSafe, placeholders, routeOf } from "./config.js";
import { type Json, JsonNumber, atPath, jsonText } from "./json.js";
import { OUTSIDE, OUTSIDE_FILE, OUTSIDE_TEXT } from "./odd-paths.js";
import { type Call, type Services, startServices } from "./outgoing.js";
import { type HttpServer, ServerDown, answers, freshDigests, makeBox, resetData, settleFiles, sideWords, sleep, startServer } from "./servers.js";

/** One request of a run: from the file, or one that REWA made from it. */
export interface Step {
  request: HttpRequest;
  /** What REWA changed: "without title". */
  extra?: string;
  /** Kind of the change: "a missing field". */
  kind?: string;
  /** The request asks for an order by a field whose values are of several types. */
  sorted?: true;
}

/** The server went away or stopped answering during a request. */
export interface Crash {
  step: number;
  how: string;
  log: string[];
}

export interface SideRun {
  side: SideName;
  /** Same length and order as the steps; undefined when the request was not sent. */
  answers: (Answer | undefined)[];
  moments: Moment[];
  /** Why a request was not sent, by step. */
  skipped: Map<number, string>;
  crashes: Crash[];
  /** Sessions whose server ended by itself after its last answer. */
  ended: Map<string, Crash>;
  /** Sessions whose server has answered nothing but errors since one of the requests, although it answered the same ones before. */
  broken: Map<string, Crash>;
  /** What each session left in its folder. */
  files: Map<string, Tree>;
  /** What the server asked of other services, when the configuration names some. */
  calls?: Call[];
  /** Milliseconds until the first server answered. */
  startMs: number;
  /** Why the run is worth nothing: a server that did not start for this step, or, behind the last one, one that wrote into the project. */
  down?: { error: ServerDown; step: number };
}

export interface RunOptions {
  config: HttpConfig;
  side: SideName;
  steps: readonly Step[];
  /** Longest wait for one answer once the side has let the whole limit pass: one long pause is a busy computer, a second one is not. */
  timeoutMs?: (step: number) => number;
  /** Called after the last request of a session, while its server still runs; `sent` holds the requests as they went out. */
  beforeEnd?: (session: string, server: HttpServer, sent: ReadonlyMap<number, Outgoing>, answers: readonly (Answer | undefined)[]) => Promise<void>;
  /** Looks longer for a server that ends by itself after its last answer. A port is always looked at longer. */
  untilLate?: true;
  /** The calls of an earlier run: other services are not asked again, and their stored answers come back. */
  tape?: readonly Call[];
}

/** A server that has gone away this often is not started again. */
const MOST_CRASHES = 3;

/** Reading requests that are sent again behind the last one, to see whether they still work. */
const MOST_PROBES = 5;
/** Longest wait for a server that may be gone. */
const PROBE_MS = 3_000;

/** A job in the background may fail a moment after an answer that was right, and take the server with it. */
const LATE_END_MS = 500;

/** What a clock needs on top of its own step before a new time is another one for sure. */
const MOVE_ON_MS = 40;
/** Longest that one run waits for clocks. */
const MOST_WAIT_MS = 2_500;

/** Whether a request changes a thing that is there already: `PATCH /posts/4`, or a saved id in the body. */
function changes(r: HttpRequest): boolean {
  if (isSafe(r.method) || r.method === "DELETE") return false;
  const body = r.body === undefined || "base64" in r.body ? "" : "text" in r.body ? r.body.text : JSON.stringify(r.body.json);
  return routeOf(r).includes("*") || body.includes("{{");
}

/**
 * Lets the clock move on before the first change of each kind. A port that
 * writes a new creation date with every change, or forgets the date of the
 * change, looks right as long as both requests come in one tick.
 */
class ClockWait {
  private readonly known = new Set<string>();
  /** The recording holds a PUT or a PATCH, so a POST below an id makes something new. */
  private readonly updates: boolean;
  private step: number | undefined;
  private wrote: number | undefined;
  private waited = 0;
  private read = 0;

  constructor(steps: readonly Step[]) {
    this.updates = steps.some((s) => s.request.method !== "POST" && changes(s.request));
  }

  /** Milliseconds to wait before this request. */
  before(r: HttpRequest): number {
    const form = routeOf(r);
    if (this.step === undefined || this.wrote === undefined || this.known.has(form) || !changes(r)) return 0;
    // One second is long: only where it is likely to show something.
    if (this.step >= 1_000 && this.updates && r.method === "POST") return 0;
    const wait = Math.ceil(this.wrote + this.step + MOVE_ON_MS - Date.now());
    if (wait > 0 && this.waited + wait > MOST_WAIT_MS) return 0;
    this.known.add(form);
    this.waited += Math.max(0, wait);
    return Math.max(0, wait);
  }

  after(r: HttpRequest, a: Answer, m: Moment): void {
    if (a.status === 0 || a.status >= 400) return;
    if (!isSafe(r.method)) this.wrote = a.at + a.ms;
    // The first answers tell how fine the times of this server are.
    if (this.read >= 5 || a.body.length > 100_000 || !isUtf8(a.body)) return;
    const step = clockStep(a.body.toString("utf8"), m);
    if (step === undefined) return;
    this.read++;
    this.step = Math.max(this.step ?? 0, step);
  }
}

interface Session {
  box: Sandbox;
  server: HttpServer;
  line: Connection;
  variant?: string;
  /** What the server answered first, on the path that REWA waits for. */
  firstStatus: number;
  /** A launcher that ended leaves the server to another process. */
  launched: boolean;
}

const GONE = "it does not answer any more";

/** A saved value as text, for a path, a header or the middle of a text. */
const asText = (v: Json): string => (typeof v === "string" ? v : jsonText(v, false));

function fillText(text: string, saved: ReadonlyMap<string, Json>, write: (s: string) => string = (s) => s): string {
  return text.replace(PLACEHOLDER, (_, name: string) => write(asText(saved.get(name)!)));
}

const WHOLE = new RegExp(`^${PLACEHOLDER.source}$`);

/** JSON text of a request body. A text that is only `{{id}}` becomes the saved value with its own type. */
function fillJson(v: unknown, saved: ReadonlyMap<string, Json>): string {
  if (typeof v === "string") {
    const whole = WHOLE.exec(v);
    return whole === null ? JSON.stringify(fillText(v, saved)) : jsonText(saved.get(whole[1]!)!, false);
  }
  if (Array.isArray(v)) return `[${v.map((x) => fillJson(x, saved)).join(",")}]`;
  if (v === null || typeof v !== "object" || v instanceof ExactNumber || v instanceof JsonNumber) return v instanceof ExactNumber || v instanceof JsonNumber ? v.token : JSON.stringify(v);
  return `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(fillText(k, saved))}:${fillJson(x, saved)}`).join(",")}}`;
}

const isForm = (headers: Record<string, string>): boolean => /^application\/x-www-form-urlencoded\b/i.test(headers["content-type"] ?? "");

/** The request as it goes out, with the saved values filled in. */
export function outgoing(r: HttpRequest, saved: ReadonlyMap<string, Json>): Outgoing {
  if (r.raw !== undefined) return { method: r.method, path: r.path, headers: {}, raw: Buffer.from(fillText(r.raw, saved), "latin1") };
  let path = fillText(r.path, saved, escapeText);
  // A saved link, such as the Location of an answer, is a path already.
  const link = /^\{\{\s*([\w-]+)\s*\}\}/.exec(r.path);
  if (link !== null) {
    const to = asText(saved.get(link[1]!)!).replace(/^https?:\/\/[^/?#]+/, "").replace(/#.*/, "");
    path = (to.startsWith("/") ? to : `/${to}`) + fillText(r.path.slice(link[0].length), saved, escapeText);
  }
  const headers = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, fillText(v, saved)]));
  const twice = r.twice === undefined ? {} : { twice: Object.fromEntries(Object.entries(r.twice).map(([k, v]) => [k, [v].flat().map((x) => fillText(x, saved))])) };
  if (r.body === undefined) return { method: r.method, path, headers, ...twice };
  const [body, type] =
    "json" in r.body ? [Buffer.from(fillJson(r.body.json, saved)), "application/json"] : "text" in r.body ? [Buffer.from(fillText(r.body.text, saved, isForm(headers) ? escapeText : undefined)), "text/plain; charset=utf-8"] : [Buffer.from(r.body.base64, "base64"), "application/octet-stream"];
  return { method: r.method, path, headers: { "content-type": type, ...headers }, ...twice, body };
}

const ENTITIES: Record<string, string> = { amp: "&", quot: '"', apos: "'", lt: "<", gt: ">" };

/** A value of an HTML page as its form sends it: `&#43;` is `+`. */
export const fromHtml = (s: string): string => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|quot|apos|lt|gt));/gi, (_, dec?: string, hex?: string, name?: string) => (name !== undefined ? ENTITIES[name.toLowerCase()]! : String.fromCodePoint(Math.min(0x10ffff, dec !== undefined ? Number(dec) : parseInt(hex!, 16)))));

/** The value of an answer that a later request uses. */
export function pick(from: string, a: Answer): Json | undefined {
  if (from.startsWith("header:")) return header(a, from.slice(7).trim().toLowerCase());
  if (from.startsWith("cookie:")) {
    const name = from.slice(7).trim();
    return a.headers.flatMap(([n, v]) => (n === "set-cookie" && v.split("=")[0]!.trim() === name ? [v.split(";")[0]!.slice(v.indexOf("=") + 1).trim()] : []))[0];
  }
  if (from.startsWith("match:")) {
    const m = new RegExp(from.slice(6)).exec(a.body.toString("utf8"));
    return m === null ? undefined : fromHtml(m[1] ?? m[0]);
  }
  const body = readBody(a);
  if (from === "" && "text" in body) return body.text;
  return "json" in body ? atPath(body.json, from) : undefined;
}

/** Writes the port and the folders of this run as names. */
function tidy(a: Answer, port: number, names: readonly [string, string][]): Answer {
  const own = new RegExp(`(?<=[\\w.\\]-])(:|%3A)${port}(?!\\d)`, "gi");
  const clean = (s: string): string => {
    let out = s.includes(String(port)) ? s.replace(own, "$1{port}") : s;
    for (const [path, name] of names) if (out.includes(path)) out = out.replaceAll(path, name);
    return out;
  };
  const headers = a.headers.map(([n, v]): [string, string] => [n, clean(v)]);
  if (a.body.length === 0 || !isUtf8(a.body)) return { ...a, headers };
  const text = a.body.toString("utf8");
  const changed = clean(text);
  return { ...a, headers, body: changed === text ? a.body : Buffer.from(changed) };
}

/** Sends the steps in order to one side. A server that does not start ends the run; nothing is thrown for it. */
export async function runSide(o: RunOptions): Promise<SideRun> {
  if (Object.keys(o.config.outgoing).length === 0) return runSteps(o);
  const services = await startServices(o.config, o.tape, !o.steps.some((s) => s.extra !== undefined));
  try {
    return { ...(await runSteps({ ...o, config: services.config }, services)), calls: services.calls };
  } finally {
    await services.stop();
  }
}

async function runSteps(o: RunOptions, services?: Services): Promise<SideRun> {
  const { config, side, steps } = o;
  const run: SideRun = { side, answers: steps.map(() => undefined), moments: [], skipped: new Map(), crashes: [], ended: new Map(), broken: new Map(), files: new Map(), startMs: 0 };
  const sessions = new Map<string, Session>();
  const saved = new Map<string, Json>();
  const sent = new Map<number, Outgoing>();
  const last = new Map(steps.map((s, i) => [s.request.session, i]));
  // The recorded requests alone show it already, so a run with extra requests need not wait again.
  const clock = steps.some((s) => s.extra !== undefined) ? undefined : new ClockWait(steps);
  const project = canonicalDigest(freshDigests(config));
  const start = Date.now();
  let hung = false;
  let answeredAt = 0;

  const up = async (box: Sandbox, variant?: string, port?: number): Promise<Session> => {
    const as = variant === undefined ? {} : { variant };
    let firstStatus = 0;
    const ask = async (...at: Parameters<typeof statusAt>): Promise<boolean> => (firstStatus = await statusAt(...at)) !== 0;
    const server = await startServer({ config, side, box, ask, ...as, ...(port === undefined ? {} : { port }) });
    run.startMs ||= server.startMs;
    const line = new Connection({ host: server.host, port: server.port, timeoutMs: config.limits.timeoutMs, bodyBytes: config.limits.bodyBytes });
    return { box, server, line, ...as, firstStatus, launched: server.ended() !== undefined };
  };
  const again = async (name: string, s: Session): Promise<Session> => {
    s.line.close();
    await s.server.stop();
    const next = await up(s.box, s.variant, s.server.port);
    sessions.set(name, next);
    return next;
  };
  const end = async (name: string, s: Session): Promise<void> => {
    s.line.close();
    sessions.delete(name);
    try {
      await settleFiles(s.box.cwd);
      if ((side === "candidate" || o.untilLate) && !s.launched) while (s.server.ended() === undefined && Date.now() < answeredAt + LATE_END_MS) await sleep(20);
      const how = s.launched || run.crashes.length >= MOST_CRASHES ? undefined : s.server.ended();
      if (how !== undefined) run.ended.set(name, { step, how: `it ended with ${how}`, log: s.server.tail() });
      else if (run.crashes.length < MOST_CRASHES) {
        const broken = await brokenSince(name, s);
        if (broken !== undefined) run.broken.set(name, broken);
      }
      await s.server.stop();
      // Python keeps its compiled modules next to the program: no data, and no other language has them.
      run.files.set(name, new Map([...walkTree(s.box.cwd, config.limits.fileBytes)].filter(([path]) => !/(?:^|\/)__pycache__\//.test(path) && basename(path) !== OUTSIDE_FILE)));
    } finally {
      s.box.dispose();
    }
  };
  /** What is wrong with the server after a request that got no answer; undefined when it still works. */
  const wrongWith = async (s: Session): Promise<string | undefined> => {
    await sleep(50);
    const ended = s.launched ? undefined : s.server.ended();
    if (ended !== undefined) return `it ended with ${ended}`;
    const { host, port } = s.server;
    const status = (await answers(host, port)) ? await statusAt(host, port, config[side].ready.replaceAll("{port}", String(port)), PROBE_MS) : 0;
    if (status === 0) return GONE;
    return isFailure(status) && !isFailure(s.firstStatus) ? `it answers ${status} from then on` : undefined;
  };
  /**
   * Looks for the request after which a server only fails: a lock that an
   * error left closed, or no thread left. Requests that worked go out once
   * more; when they fail now, the first failure behind their last good answer
   * did it.
   */
  const brokenSince = async (name: string, s: Session): Promise<Crash | undefined> => {
    const own = steps.flatMap((x, i) => (x.request.session === name && run.answers[i] !== undefined ? [i] : []));
    const crash = (at: number, how: string): Crash => ({ step: at, how, log: s.server.tail() });
    if (!own.some((i) => isFailure(run.answers[i]!.status))) {
      const how = await wrongWith(s);
      return how === undefined ? undefined : crash(own.at(-1)!, how);
    }
    const worked = own.filter((i) => steps[i]!.request.method === "GET" && isGood(run.answers[i]!.status)).reverse();
    const probes = worked.filter((i, n) => worked.findIndex((k) => sent.get(k)!.path === sent.get(i)!.path) === n).slice(0, MOST_PROBES);
    let how: string | undefined;
    let good = -1;
    for (const i of probes) {
      const { status } = await send(sent.get(i)!, { host: s.server.host, port: s.server.port, timeoutMs: PROBE_MS, bodyBytes: 1 });
      if (!isFailure(status)) continue;
      good = Math.max(good, i);
      how ??= status === 0 ? GONE : `it answers ${status} from then on`;
      if (status === 0) break;
    }
    return how === undefined ? undefined : crash(own.find((i) => i > good && isFailure(run.answers[i]!.status)) ?? own.at(-1)!, how);
  };

  let step = 0;
  try {
    await resetData(config, side);
    for (; step < steps.length; step++) {
      const r = steps[step]!.request;
      let s = sessions.get(r.session);
      if (run.crashes.length >= MOST_CRASHES) {
        run.moments.push({ start, at: Date.now() });
        run.skipped.set(step, `${sideWords[side]} went away ${run.crashes.length} times before`);
      } else {
        if (s === undefined) {
          const box = makeBox(config);
          try {
            if (steps.some((x) => x.kind === OUTSIDE)) writeFileSync(join(box.cwd, ...config[side].cwd.split("/"), OUTSIDE_FILE), OUTSIDE_TEXT);
            s = await up(box, r.variant);
          } catch (e) {
            box.dispose();
            throw e;
          }
          sessions.set(r.session, s);
        } else if (r.restart) {
          await settleFiles(s.box.cwd);
          s = await again(r.session, s);
        }
        const missing = placeholders(r).find((n) => !saved.has(n));
        const wait = clock?.before(r) ?? 0;
        if (wait > 0) await sleep(wait);
        run.moments.push({ start, at: Date.now() });
        if (missing !== undefined) run.skipped.set(step, `it needs {{${missing}}}, and no answer of ${sideWords[side]} held that value`);
        else {
          const out = outgoing(r, saved);
          sent.set(step, out);
          services?.during(step);
          const a = await s.line.send(out, hung ? o.timeoutMs?.(step) : undefined);
          answeredAt = Date.now();
          hung ||= a.failure?.kind === "timeout" || a.failure?.kind === "endless";
          run.moments[step] = { start, at: a.at };
          clock?.after(r, a, run.moments[step]!);
          for (const [name, from] of Object.entries(r.save)) {
            const v = pick(from, a);
            if (v === undefined) saved.delete(name);
            else saved.set(name, v);
          }
          const { box, server } = s;
          const names = ([[box.cwd, "[CWD]"], [box.root, "[SANDBOX]"], [config.dir, "[PROJECT]"]] as const).flatMap(([p, name]) => (p.length < 6 ? [] : pathForms([p]).map((f): [string, string] => [f, name])));
          run.answers[step] = tidy(a, server.port, [...names, ...(services?.names ?? [])]);
          await services?.settled();
          const how = a.failure === undefined || a.failure.kind === "large" || a.failure.kind === "endless" ? undefined : await wrongWith(s);
          if (how !== undefined) {
            run.crashes.push({ step, how, log: server.tail() });
            if (run.crashes.length < MOST_CRASHES) await again(r.session, s);
          }
        }
      }
      if (last.get(r.session) === step && sessions.has(r.session)) {
        const over = sessions.get(r.session)!;
        // A server that serves one connection after the other is free for the next one now.
        over.line.close();
        await o.beforeEnd?.(r.session, over.server, sent, run.answers);
        await end(r.session, over);
      }
    }
  } catch (e) {
    if (!(e instanceof ServerDown)) throw e;
    run.down = { error: e, step };
    while (run.moments.length < steps.length) run.moments.push({ start, at: Date.now() });
  } finally {
    // After an error no server and no folder may stay behind.
    for (const s of sessions.values()) {
      s.line.close();
      await s.server.stop().catch(() => undefined);
      s.box.dispose();
    }
  }
  if (run.down === undefined && canonicalDigest(freshDigests(config)) !== project)
    run.down = {
      error: new ServerDown(side, `${sideWords[side]} wrote into ${config.fresh.join(", ")} of your project and not into the copy that REWA made for this run`, [], `It finds that folder by the place of its own file, so its own files have to be in the copy too. Move ${basename(config.file)} one folder up, name the folder of the server in "fresh" and as "cwd", and put the changed files back. Another way is a variable in ${side}.env that names the data folder. Then run the same command again.`),
      step: steps.length,
    };
  return run;
}
