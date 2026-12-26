// Servers of a web run: shared services (an API) and the app server of one
// side. Each server runs without a shell in a new sandbox (empty, plus its
// fresh folders), with the build allow-list of the environment, and is ready
// once its `ready` URL answers any HTTP response. A port that already answers
// before REWA starts the server refuses the run: the page would talk to
// something REWA did not start.

import { type ChildProcess, spawn } from "node:child_process";
import { connect } from "node:net";
import { join } from "node:path";
import { currentKeyValues } from "../../config.js";
import { childEnv, killTree, runChild } from "../../engine/child-runner.js";
import { AppUsageError } from "../app/config.js";
import { BUILD_ENV_VARS, type ResolvedCommand, resolveCommand } from "../app/run.js";
import { AppRefusal, makeSandbox } from "../app/snapshot.js";
import { WebRefusal } from "./browser.js";
import { type WebCommand, type WebConfig, type WebLimits, type WebServer, WebUsageError } from "./config.js";

const STDERR_TAIL = 4096;

/** A server that did not answer its ready URL in time, or exited first. */
export class ServerNotReady extends Error {
  constructor(
    readonly server: string,
    readonly role: "service" | "serve",
    readonly url: string,
    /** Exit code or signal when it exited early; undefined on the time limit. */
    readonly exit: string | undefined,
    readonly stderr: string,
  ) {
    const tail = stderr.trim() === "" ? "" : `; stderr: ${stderr.trim().split(/\r?\n/).slice(-3).join(" | ")}`;
    super(exit === undefined ? `${server} did not answer ${url} in time${tail}` : `${server} exited (${exit}) before answering ${url}${tail}`);
    this.name = "ServerNotReady";
  }
}

export interface RunningServer {
  name: string;
  url: string;
  stop(): Promise<void>;
}

/** `resolveCommand` with web usage errors. */
export function resolveWebCommand(dir: string, run: readonly string[], field: string): ResolvedCommand {
  try {
    return resolveCommand(dir, run, field);
  } catch (e) {
    if (e instanceof AppUsageError) throw new WebUsageError(e.message);
    throw e;
  }
}

function hostPort(url: string): { host: string; port: number } {
  const u = new URL(url);
  return { host: u.hostname.replace(/^\[|\]$/g, ""), port: u.port === "" ? 80 : Number(u.port) };
}

/** True when something accepts a TCP connection on the URL's host and port. */
function answers(url: string, timeoutMs = 500): Promise<boolean> {
  const { host, port } = hostPort(url);
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (v: boolean) => {
      socket.destroy();
      resolve(v);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts one server and waits until its ready URL answers. Throws ServerNotReady or WebRefusal. */
export async function startServer(spec: WebServer, dir: string, limits: Pick<WebLimits, "readyTimeoutMs">, side: "source" | "candidate" | "service"): Promise<RunningServer> {
  const field = side === "service" ? `services.${spec.name}.run` : `${side}.serve.run`;
  const role = side === "service" ? "service" : "serve";
  const { argv } = resolveWebCommand(dir, spec.run, field);
  const { port } = hostPort(spec.ready);
  if (await answers(spec.ready)) throw new WebRefusal(`port ${port} for ${spec.name} is already in use before the run`);
  let box;
  try {
    box = makeSandbox({ dir, fresh: spec.fresh });
  } catch (e) {
    if (e instanceof AppRefusal) throw new WebRefusal(e.message);
    throw e;
  }
  const env = childEnv({ toolchainVars: BUILD_ENV_VARS, keyValues: currentKeyValues(), vars: { TZ: "UTC", LANG: "C.UTF-8", ...spec.env } });
  let child: ChildProcess;
  try {
    child = spawn(argv[0], argv.slice(1), { cwd: box.cwd, env, stdio: ["ignore", "pipe", "pipe"], shell: false, windowsHide: true, detached: process.platform !== "win32" });
  } catch (e) {
    box.dispose();
    throw new WebRefusal(`cannot start ${spec.name}: ${e instanceof Error ? e.message : String(e)}`);
  }
  let stderr = "";
  let exit: string | undefined;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", (code, signal) => {
      exit = code !== null ? `exit ${code}` : `signal ${signal ?? "unknown"}`;
      resolve();
    });
    child.once("error", (e) => {
      exit ??= `spawn error: ${e.message}`;
      resolve();
    });
  });
  child.stdout?.resume();
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL);
  });

  let stopped = false;
  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    if (exit === undefined) killTree(child);
    await Promise.race([exited, sleep(2000)]);
    const until = Date.now() + 5000;
    let busy = await answers(spec.ready, 200);
    while (busy && Date.now() < until) {
      await sleep(100);
      busy = await answers(spec.ready, 200);
    }
    try {
      box.dispose();
    } catch {
      // a file still held open; the temp folder is left behind
    }
    if (busy) throw new WebRefusal(`port ${port} still busy after stopping ${spec.name}`);
  };

  const deadline = Date.now() + limits.readyTimeoutMs;
  for (;;) {
    if (exit !== undefined) {
      await stop();
      throw new ServerNotReady(spec.name, role, spec.ready, exit, stderr);
    }
    try {
      const res = await fetch(spec.ready, { redirect: "manual", signal: AbortSignal.timeout(1000) });
      await res.body?.cancel().catch(() => undefined);
      return { name: spec.name, url: spec.ready, stop };
    } catch {
      // not listening yet
    }
    if (Date.now() >= deadline) {
      await stop().catch(() => undefined);
      throw new ServerNotReady(spec.name, role, spec.ready, undefined, stderr);
    }
    await sleep(100);
  }
}

export interface RunningSide {
  servers: RunningServer[];
  /** Stops every server in reverse order; throws the first WebRefusal after trying all. */
  stop(): Promise<void>;
}

async function stopAll(servers: readonly RunningServer[]): Promise<void> {
  let first: unknown;
  for (const s of [...servers].reverse()) {
    try {
      await s.stop();
    } catch (e) {
      first ??= e;
    }
  }
  if (first !== undefined) throw first;
}

/** Starts the services in order, then the side's app server. On a failure stops what it started. */
export async function startRun(config: WebConfig, side: "source" | "candidate"): Promise<RunningSide> {
  const servers: RunningServer[] = [];
  try {
    for (const s of config.services) servers.push(await startServer(s, config.dir, config.limits, "service"));
    servers.push(await startServer(config[side].serve, config.dir, config.limits, side));
  } catch (e) {
    await stopAll(servers).catch(() => undefined);
    throw e;
  }
  return { servers, stop: () => stopAll(servers) };
}

export interface WebBuildResult {
  ok: boolean;
  exit: string;
  /** The last 2000 characters of stdout and stderr. */
  output: string;
  ms: number;
}

/** Runs a build command once in its folder, with the build allow-list and its env, for at most 300 s. */
export async function runWebBuild(config: WebConfig, cmd: WebCommand, field: string): Promise<WebBuildResult> {
  const { argv } = resolveWebCommand(config.dir, cmd.run, `${field}.run`);
  const cwd = cmd.cwd === "" ? config.dir : join(config.dir, ...cmd.cwd.split("/"));
  const r = await runChild({ command: argv[0], args: argv.slice(1), cwd }, {
    stdin: "",
    env: childEnv({ toolchainVars: BUILD_ENV_VARS, keyValues: currentKeyValues(), vars: cmd.env }),
    timeoutMs: 300_000,
  });
  if (r.kind === "spawn error") return { ok: false, exit: "spawn error", output: r.message, ms: 0 };
  const output = ((r.kind === "exited" ? r.stdout.toString("utf8") : "") + r.stderr).slice(-2000);
  if (r.kind !== "exited") return { ok: false, exit: r.kind, output, ms: r.elapsedMs };
  return { ok: r.code === 0, exit: r.code === null ? `signal ${r.signal}` : String(r.code), output, ms: r.elapsedMs };
}
