// One server of an HTTP run: a free port, the start in a sandbox, the wait
// until it answers, its last log lines, and the end of it with everything it
// started.
//
// REWA picks the port, so nothing else can answer in the server's place: a
// taken port gets another try, and a port that still answers after the end
// belongs to a process the server left behind.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, statSync, closeSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { currentKeyValues } from "../../config.js";
import { childEnv, killTree, runChild } from "../../engine/child-runner.js";
import { removeTemp } from "../../temp.js";
import { AppUsageError, insideRel } from "../app/config.js";
import { BUILD_ENV_VARS, type BuildResult, type ResolvedCommand, chooseForBuild, resolveCommand } from "../app/run.js";
import { type Sandbox, makeSandbox, walkTree } from "../app/snapshot.js";
import { sha256Hex } from "../canonical.js";
import { type HttpConfig, type HttpSide, HttpUsageError, type SideName, startedAs } from "./config.js";

/** Bytes of a server's output that are kept, and lines of it that are shown. */
const LOG_KEEP = 16_384;
const LOG_LINES = 12;
/** Time a server gets to end by itself after SIGTERM. */
const STOP_GRACE_MS = 3_000;
const BUILD_LIMIT_MS = 900_000;

export const sideWords = { source: "the original", candidate: "the port" } as const;
const capital = (s: string): string => s[0]!.toUpperCase() + s.slice(1);

/** A server that did not come up or went away: nothing it should have answered can be compared. */
export class ServerDown extends Error {
  constructor(
    readonly side: SideName,
    message: string,
    /** Its last lines of output. */
    readonly log: string[],
    /** What the user can do. */
    readonly next: string,
  ) {
    super(message);
    this.name = "ServerDown";
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** True when something accepts a connection there. */
export function answers(host: string, port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ host, port });
    const end = (v: boolean): void => {
      socket.destroy();
      done(v);
    };
    socket.setTimeout(timeoutMs, () => end(false));
    socket.once("connect", () => end(true));
    socket.once("error", () => end(false));
  });
}

/** Loopback addresses: a server that listens on "localhost" may be on either one. */
export const LOOPBACK = ["127.0.0.1", "::1"] as const;

function bind(host: string, port: number): Promise<number | undefined> {
  return new Promise((done) => {
    const s = createServer();
    s.once("error", (e: NodeJS.ErrnoException) => done(e.code === "EADDRNOTAVAIL" || e.code === "EAFNOSUPPORT" ? port : undefined));
    s.listen({ host, port, exclusive: true }, () => {
      const at = (s.address() as { port: number }).port;
      s.close(() => done(at));
    });
  });
}

/** A port that nothing uses on either loopback address. */
export async function freePort(): Promise<number> {
  for (let i = 0; i < 20; i++) {
    const port = await bind("127.0.0.1", 0);
    if (port !== undefined && port !== 0 && (await bind("::1", port)) !== undefined) return port;
  }
  throw new Error("this computer has no free port on 127.0.0.1");
}

// ---------------------------------------------------------------------------
// The command

const win = process.platform === "win32";

/** The program as this system names it: `./port/server` is `server.exe` after most builds on Windows. */
function programFile(dir: string, word: string): string {
  if (!win || extname(word) !== "" || !/[\\/]/.test(word)) return word;
  const path = resolve(dir, word);
  return !existsSync(path) && existsSync(`${path}.exe`) ? `${word}.exe` : word;
}

const isProgram = (path: string): boolean => {
  const head = Buffer.alloc(2);
  const fd = openSync(path, "r");
  try {
    readSync(fd, head, 0, 2, 0);
  } finally {
    closeSync(fd);
  }
  return head.toString("latin1") === "MZ";
};

/** Copies of programs under a name that Windows starts, and how many callers want to keep them. */
const renamed = new Map<string, { state: string; root: string }>();
let keepers = 0;

function startable(program: string): string {
  const copyIn = (root: string): string => join(root, "server.exe");
  const { size, mtimeMs } = statSync(program);
  const state = `${size} ${mtimeMs}`;
  const have = renamed.get(program);
  if (have?.state === state && existsSync(copyIn(have.root))) return copyIn(have.root);
  if (have !== undefined) removeTemp(have.root);
  const root = mkdtempSync(join(tmpdir(), "rewa-http-"));
  renamed.set(program, { state, root });
  copyFileSync(program, copyIn(root));
  return copyIn(root);
}

function dropPrograms(): void {
  if (running.size > 0 || keepers > 0) return;
  for (const c of renamed.values()) removeTemp(c.root);
  renamed.clear();
}

/** One copy of each program for all servers that `f` starts: the virus scanner holds up the first start of a new one for half a second. */
export async function keepPrograms<T>(f: () => Promise<T>): Promise<T> {
  keepers++;
  try {
    return await f();
  } finally {
    keepers--;
    dropPrograms();
  }
}

/** Runs `f` with its mistakes named as mistakes of this configuration. */
function usage<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof AppUsageError) throw new HttpUsageError(e.message);
    throw e;
  }
}

/** `word` below the configuration folder when it names something in a fresh folder. */
function inFresh(config: Pick<HttpConfig, "dir" | "fresh">, word: string): string | undefined {
  const rel = word.startsWith("-") ? undefined : insideRel(config.dir, word);
  return rel !== undefined && config.fresh.some((f) => rel === f || rel.startsWith(f + "/")) && existsSync(join(config.dir, rel)) ? rel : undefined;
}

/** A program that Windows starts under another name only: `go build -o server` writes `server` there too. */
const needsName = (program: string): boolean => win && extname(program) === "" && isProgram(program);

/** True when each run starts a new copy of the program, because it lies in a fresh folder. */
export function copiesProgram(config: Pick<HttpConfig, "dir" | "fresh">, side: HttpSide): boolean {
  const named = programFile(config.dir, side.run[0]!);
  return inFresh(config, named) !== undefined && !needsName(resolve(config.dir, named));
}

/**
 * The command of a side with the files it names. A word that names something
 * in a fresh folder means the copy in `box`, so that the server never writes
 * into the project.
 */
export function sideCommand(config: Pick<HttpConfig, "dir" | "fresh">, side: HttpSide, name: SideName, port?: number, box?: Pick<Sandbox, "cwd">): ResolvedCommand {
  const words = side.run.map((w, i) => {
    const word = port === undefined ? w : w.replaceAll("{port}", String(port));
    const named = i === 0 ? programFile(config.dir, word) : word;
    const rel = box === undefined ? undefined : inFresh(config, named);
    return rel === undefined ? named : join(box!.cwd, ...rel.split("/"));
  });
  const cmd = usage(() => resolveCommand(config.dir, words, `${name}.run`));
  if (box !== undefined && needsName(cmd.argv[0]!)) cmd.argv[0] = startable(resolve(config.dir, side.run[0]!));
  return cmd;
}

/** The command as a person types it, with its variables in front. */
export function commandText(side: HttpSide, port: number | string): string {
  const quote = (w: string): string => (/^[\w./:=@,+-]+$/.test(w) ? w : JSON.stringify(w));
  const fill = (w: string): string => quote(w.replaceAll("{port}", String(port)));
  return [...Object.entries(side.env).map(([k, v]) => `${k}=${fill(v)}`), ...side.run.map(fill)].join(" ");
}

/** A sandbox with the fresh folders and files copied in. */
export function makeBox(config: Pick<HttpConfig, "dir" | "fresh">): Sandbox {
  const files = config.fresh.filter((f) => lstatSync(join(config.dir, f)).isFile());
  const box = makeSandbox({ dir: config.dir, fresh: config.fresh.filter((f) => !files.includes(f)) });
  for (const f of files) {
    const to = join(box.cwd, ...f.split("/"));
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(join(config.dir, f), to);
  }
  return box;
}

// ---------------------------------------------------------------------------
// Start and end

export interface HttpServer {
  side: SideName;
  port: number;
  /** The loopback address it answered on. */
  host: string;
  child: ChildProcess;
  /** Milliseconds from the start of the process to its first answer. */
  startMs: number;
  /** The last lines it printed. */
  tail(): string[];
  /** How it ended, when it ended by itself. */
  ended(): string | undefined;
  /** Ends it with everything it started. */
  stop(): Promise<void>;
}

export interface StartOptions {
  config: HttpConfig;
  side: SideName;
  box: Sandbox;
  /** Name of the variant to start; the side as it stands in the configuration without one. */
  variant?: string;
  /** The port it had before a restart. */
  port?: number;
  /** Asks one path once and tells whether anything answered. */
  ask: (host: string, port: number, path: string, timeoutMs: number) => Promise<boolean>;
}

/** Servers that run now, each with its folders. */
const running = new Map<HttpServer, Sandbox>();

/** Ends every server at once and removes its folders: for a run that is interrupted. */
export function endServers(): void {
  for (const [s, box] of running) {
    killTree(s.child);
    box.dispose();
  }
  running.clear();
  keepers = 0;
  dropPrograms();
}

const TAKEN = /EADDRINUSE|address (?:is )?already in use|only one usage of each socket address|port \S+ (?:is|was) already in use|WinError 10048|os error (?:48|98|10048)\b/i;

const exitText = (code: number | null, signal: NodeJS.Signals | null): string =>
  code === null ? `signal ${signal ?? "unknown"}` : code >= 0xc0000000 ? `a crash, code 0x${code.toString(16).toUpperCase()}` : `exit code ${code}`;

/** A port that the log names, other than ours; numbers in a stack trace such as `net:1977:8` are lines of code. */
function namedPort(log: string, port: number): number | undefined {
  const named = /(?:\bport\W{1,3}|\bin use\W{1,6}|(?:localhost|\d+\.\d+\.\d+\.\d+|::1?\]?|\*):)(\d{2,5})\b/gi;
  return [...log.matchAll(named)].map((m) => Number(m[1])).find((p) => p !== port && p >= 80 && p <= 65_535);
}

/** The last lines of a log, or the lines from the error on when a long stack trace follows it. */
function shownLines(log: string): string[] {
  const lines = stripVTControlCharacters(log).split(/\r?\n/).map((l) => l.replace(/[^\P{Cc}\t]/gu, "").trimEnd()).filter((l) => l !== "");
  const from = Math.max(0, lines.length - LOG_LINES);
  const isCause = (l: string): boolean => /^(?:panic: |fatal error: |thread '|Exception in thread |Caused by: |(?:Uncaught )?[\w.$]*(?:Error|Exception)\b)/.test(l);
  const cause = lines.map(isCause).lastIndexOf(true);
  const start = cause === -1 ? from : Math.min(from, cause);
  return lines.slice(start, start + LOG_LINES);
}

/** How programs say that something is not there. */
const ABSENT = /ENOENT|no such file|cannot find|can't find|not found|no module named|not import|not open|not locate|not load|does not exist|FileNotFound|NoSuchFile/i;

/**
 * Files and folders of the project that the log misses: the server starts in
 * a folder with copies of `fresh` only. A module goes by its name without the
 * extension: `Could not import module "main"` is about main.py.
 */
export function missed(config: Pick<HttpConfig, "dir" | "fresh">, log: string, box: string): string[] {
  const text = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  const slashes = (s: string): string => s.replace(/\\+/g, "/");
  const inProject = new RegExp(`${text(slashes(config.dir))}[^\\s'"]*`, "gi");
  // Only a path below the folder where the server starts depends on that folder.
  const lines = log.split("\n").filter((l) => ABSENT.test(l)).map((l) => slashes(l).replaceAll(slashes(box), ".").replace(inProject, "").replace(/(?<![\w.])(?:[a-z]:)?\/[^\s'"]*/gi, ""));
  return readdirSync(config.dir).filter((name) => {
    if (/^\.?rewa\b|^node_modules$/.test(name) || config.fresh.includes(name)) return false;
    const n = text(name);
    const stem = name.replace(/(?<=.)\.\w+$/, "");
    const said = [`(?:['"\`/]|: |(?:locate|open|find|load|named) )${n}(?![\\w-])`, `(?<![\\w-])${n}/`, ...(stem === name ? [] : [`(?<![\\w-])${n}(?![\\w-])`, `['"]${text(stem)}(?![\\w-])`])];
    return lines.some((l) => new RegExp(said.join("|")).test(l));
  });
}

/** What the log of a server that did not come up says about the cause. */
function advice(side: HttpSide, name: SideName, config: HttpConfig, log: string, port: number, started: boolean, box: string): string {
  const steps: string[] = [];
  const taken = TAKEN.test(log);
  const other = namedPort(log, port);
  if (taken && other !== undefined) steps.push(`Something else uses port ${other}. Stop that program, or let the server take its port from REWA: write {port} where ${name}.env or ${name}.run sets it.`);
  else if (started && other !== undefined)
    steps.push(`Its output names port ${other}, and REWA waits on port ${port}. Write {port} where the server reads its port in ${name}.env or ${name}.run. When the port is written in the code, add "port": ${other} to ${name}.`);
  const absent = missed(config, log, box);
  const holds = config.fresh.length === 0 ? 'The server starts in an empty folder, because "fresh" lists nothing.' : `The server starts in a folder that holds only copies of ${config.fresh.join(", ")}.`;
  if (absent.length > 0) steps.push(`${holds} It looks for ${absent.join(" and ")} there, so write "fresh": ${JSON.stringify([...config.fresh.filter((f) => !absent.some((a) => f.startsWith(`${a}/`))), ...absent])}.`);
  else if (/ENOENT|no such file|cannot find the (?:file|path)|FileNotFound|NoSuchFile|does not exist/i.test(log)) steps.push(`${holds} List every folder or file that it reads from the current folder in "fresh".`);
  if (/environment variable|env(?:ironment)? var|must be set|is not set|is not defined in the env|DATABASE_URL|missing.*(?:key|secret|token|url)/i.test(log))
    steps.push(`REWA gives the server PATH and a few other variables only. Write what it needs under ${name}.env, or name variables of your shell under "passEnv".`);
  if (steps.length === 0)
    steps.push(started
      ? `Check that the server listens on port ${port} (it gets it through {port}) and that ${side.ready} answers. When it needs more time, raise limits.readyTimeoutMs.`
      : `Start it yourself with "${commandText(side, 3000)}" and fix what it says. Then run the same command again.`);
  return steps.join(" ");
}

async function startOnce(o: StartOptions, port: number): Promise<HttpServer> {
  const side = startedAs(o.config, o.side, o.variant);
  const { argv } = sideCommand(o.config, side, o.side, port, o.box);
  const vars = Object.fromEntries(Object.entries(side.env).map(([k, v]) => [k, v.replaceAll("{port}", String(port))]));
  const env = childEnv({
    toolchainVars: [...BUILD_ENV_VARS, ...o.config.passEnv],
    keyValues: currentKeyValues(),
    // Go, Rust and .NET do not read TZ on Windows, Node and Python do: there all of them get the zone of the computer.
    vars: { ...(win ? {} : { TZ: "UTC" }), LANG: "C.UTF-8", TMP: o.box.tmp, TEMP: o.box.tmp, TMPDIR: o.box.tmp, ...vars },
  });
  const started = performance.now();
  const child = spawn(argv[0]!, argv.slice(1), {
    cwd: join(o.box.cwd, ...side.cwd.split("/").filter((p) => p !== "")),
    env,
    stdio: ["ignore", "pipe", "pipe"],
    shell: false,
    windowsHide: true,
    detached: !win,
  });
  // A server blocks when nobody reads what it prints.
  let log = "";
  for (const s of [child.stdout, child.stderr]) s?.on("data", (d: Buffer) => (log = (log + d.toString("utf8")).slice(-LOG_KEEP)));
  let ended: string | undefined;
  const closed = new Promise<void>((done) => {
    child.once("exit", (code, signal) => {
      ended = exitText(code, signal);
      done();
    });
    child.once("error", (e) => {
      ended ??= `it cannot be started: ${e.message}`;
      done();
    });
  });
  const tail = (): string[] => shownLines(log);
  const server: HttpServer = {
    side: o.side,
    port,
    host: LOOPBACK[0],
    child,
    startMs: 0,
    tail,
    ended: () => ended,
    stop: () =>
      stopServer(server, closed).finally(() => {
        running.delete(server);
        dropPrograms();
      }),
  };
  running.set(server, o.box);

  const down = async (message: string, up: boolean): Promise<never> => {
    await server.stop().catch(() => undefined);
    // The last lines of a program that just ended may still be on their way.
    if (tail().length === 0) await sleep(50);
    throw new ServerDown(o.side, message, tail(), advice(side, o.side, o.config, stripVTControlCharacters(log), port, up, o.box.cwd));
  };
  const deadline = Date.now() + o.config.limits.readyTimeoutMs;
  let left: number | undefined;
  for (;;) {
    for (const host of LOOPBACK) {
      if (!(await answers(host, port, 250))) continue;
      if (await o.ask(host, port, side.ready.replaceAll("{port}", String(port)), Math.max(250, Math.min(5_000, deadline - Date.now()))))
        return Object.assign(server, { host, startMs: performance.now() - started });
    }
    if (ended !== undefined) {
      // A launcher may end after it has started the real server; an error never means that.
      if (ended !== "exit code 0") return down(`${sideWords[o.side]} stopped before it answered (${ended})`, false);
      left ??= Date.now() + 5_000;
      if (Date.now() > left) return down(`${sideWords[o.side]} ended before it answered, with exit code 0`, false);
    }
    if (Date.now() >= deadline) return down(`${sideWords[o.side]} did not answer http://localhost:${port}${side.ready} within ${Math.round(o.config.limits.readyTimeoutMs / 1000)} s`, true);
    // The start time is measured here. A timer on Windows is 15 ms late, and a refused connection takes 2 ms there already.
    const waited = performance.now() - started;
    if (!win || waited > 1_000) await sleep(waited < 1_000 ? 2 : waited < 5_000 ? 20 : 100);
  }
}

/** Starts one server and waits for its first answer. Throws ServerDown. */
export async function startServer(o: StartOptions): Promise<HttpServer> {
  const own = o.config[o.side].port;
  for (let tries = 1; ; tries++) {
    const port = own ?? (tries === 1 ? o.port : undefined) ?? (await freePort());
    if (own !== undefined) {
      for (const host of LOOPBACK)
        if (await answers(host, own))
          throw new ServerDown(o.side, `port ${own} is already in use, so ${sideWords[o.side]} cannot start`, [], `Stop the program that uses port ${own}, then run the same command again.`);
    }
    try {
      return await startOnce(o, port);
    } catch (e) {
      // Somebody took the port between the pick and the start, or the old server still holds it.
      if (!(e instanceof ServerDown) || own !== undefined || tries === 3 || !TAKEN.test(e.log.join("\n")) || !e.log.join("\n").includes(String(port))) throw e;
    }
  }
}

async function stopServer(s: HttpServer, closed: Promise<void>): Promise<void> {
  if (s.child.pid === undefined) return;
  if (win) {
    if (s.ended() === undefined) killTree(s.child);
  } else {
    // A server may write its data when it is asked to end; one that ignores the request is ended by force.
    signalGroup(s.child.pid, "SIGTERM");
    if (s.ended() === undefined) await Promise.race([closed, sleep(STOP_GRACE_MS)]);
    signalGroup(s.child.pid, "SIGKILL");
  }
  await Promise.race([closed, sleep(STOP_GRACE_MS)]);
  s.child.stdout?.destroy();
  s.child.stderr?.destroy();
  let until: number | undefined;
  while (await answers(s.host, s.port, 200)) {
    if (until === undefined) {
      for (const pid of await leftBehind(s.child.pid, s.port)) {
        if (win) spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5_000 });
        else process.kill(pid, "SIGKILL");
      }
      // Counted from here: on a busy computer the search alone takes seconds.
      until = Date.now() + 5_000;
    }
    if (Date.now() > until)
      throw new ServerDown(s.side, `port ${s.port} still answers after ${sideWords[s.side]} was stopped`, s.tail(), `${capital(sideWords[s.side])} left a process running that REWA cannot stop. End it yourself, then start the server without a background mode.`);
    await sleep(50);
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Nobody of the group is left.
  }
}

/** Processes that `pid` started, that outlived it and that listen on its port. */
async function leftBehind(pid: number, port: number): Promise<number[]> {
  if (win) {
    const listing = spawnSync("netstat", ["-ano"], { encoding: "utf8", windowsHide: true, timeout: 10_000 }).stdout ?? "";
    // The word for LISTENING depends on the language of Windows; the foreign address of a listener does not.
    const listening = [...listing.matchAll(/^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)\s*$/gm)].filter((m) => Number(m[1]) === port).map((m) => Number(m[2]));
    if (listening.length === 0) return [];
    const script = "Get-CimInstance Win32_Process | ForEach-Object { '' + $_.ProcessId + ' ' + $_.ParentProcessId }";
    const table = spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true, timeout: 30_000 }).stdout ?? "";
    const parent = new Map([...table.matchAll(/^(\d+) (\d+)\s*$/gm)].map((m) => [Number(m[1]), Number(m[2])]));
    const ours = (p: number | undefined, depth = 0): boolean => p !== undefined && depth < 32 && (p === pid || ours(parent.get(p), depth + 1));
    return [...new Set(listening)].filter((p) => ours(p));
  }
  if (process.platform !== "linux") {
    const said = spawnSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], { encoding: "utf8", timeout: 10_000 }).stdout ?? "";
    const found = said.split(/\s+/).filter((p) => p !== "").map(Number);
    return found.filter((p) => Number(spawnSync("ps", ["-o", "sess=", "-p", String(p)], { encoding: "utf8" }).stdout) === pid || parentOf(p) === 1);
  }
  const hex = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
  const nodes = new Set<string>();
  for (const f of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    try {
      for (const l of readFileSync(f, "utf8").split("\n").slice(1)) {
        const w = l.trim().split(/\s+/);
        if (w[1]?.endsWith(hex) && w[3] === "0A") nodes.add(`socket:[${w[9]}]`);
      }
    } catch {
      // No IPv6 here.
    }
  }
  return readdirSync("/proc").filter((d) => /^\d+$/.test(d)).map(Number).filter((p) => {
    try {
      const holds = readdirSync(`/proc/${p}/fd`).some((fd) => nodes.has(readlinkSync(`/proc/${p}/fd/${fd}`)));
      return holds && (Number(readFileSync(`/proc/${p}/stat`, "utf8").split(") ").pop()!.split(" ")[3]) === pid || parentOf(p) === 1);
    } catch {
      return false; // Ended meanwhile, or a process of somebody else.
    }
  });
}

/** Parent of a process on macOS and Linux; one whose parent ended has parent 1. */
const parentOf = (pid: number): number => Number(spawnSync("ps", ["-o", "ppid=", "-p", String(pid)], { encoding: "utf8" }).stdout);

// ---------------------------------------------------------------------------
// The data

/** Digest of each file of the fresh data as it stands in the project. */
export function freshDigests(config: Pick<HttpConfig, "dir" | "fresh">): Record<string, string> {
  return Object.fromEntries(config.fresh.flatMap((f): [string, string][] => {
    const path = join(config.dir, ...f.split("/"));
    return lstatSync(path).isDirectory() ? [...walkTree(path, -1)].map(([p, s]) => [`${f}/${p}`, s.sha256]) : [[f, sha256Hex(readFileSync(path))]];
  }));
}

/** Waits until the server stopped writing: an answer may leave before its file is on the disk. */
export async function settleFiles(dir: string, quietMs = 200, limitMs = 3_000): Promise<void> {
  const state = (): string => {
    const out: string[] = [];
    const visit = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) visit(p);
        else {
          const st = statSync(p, { throwIfNoEntry: false });
          out.push(`${p}\0${st?.size}\0${st?.mtimeMs}`);
        }
      }
    };
    try {
      visit(dir);
    } catch {
      out.push(String(Date.now())); // A file came or went while it was listed.
    }
    return out.join("\n");
  };
  const until = Date.now() + limitMs;
  let last = state();
  let since = Date.now();
  while (Date.now() < until) {
    if (Date.now() - since >= (last === "" ? quietMs / 2 : quietMs)) return;
    await sleep(25);
    const now = state();
    if (now !== last) [last, since] = [now, Date.now()];
  }
}

/** Runs a build command once in the configuration folder. */
export async function runSideBuild(config: Pick<HttpConfig, "dir" | "passEnv">, build: readonly string[], name: SideName): Promise<BuildResult> {
  await chooseForBuild(build);
  return runOnce(config, build, `${name}.build`, {});
}

/** Puts the data of a database server back, with the variables of the side that runs next. */
export async function resetData(config: HttpConfig, name: SideName): Promise<void> {
  if (config.reset === undefined) return;
  const vars = Object.fromEntries(Object.entries(config[name].env).filter(([, v]) => !v.includes("{port}")));
  const r = await runOnce(config, config.reset, "reset", vars);
  // Named after the original in any case: no port is judged by this command.
  if (!r.ok) throw new ServerDown("source", `the command in "reset" failed (${exitWords(r.exit)})`, shownLines(r.output), `Run it yourself with "${commandText({ ...config[name], env: vars, run: config.reset }, 0)}" and fix what it says. Then run the same command again.`);
}

/** `exit code 1`, `timeout` or `signal SIGKILL` */
export const exitWords = (exit: string): string => (/^\d+$/.test(exit) ? `exit code ${exit}` : exit);

async function runOnce(config: Pick<HttpConfig, "dir" | "passEnv">, command: readonly string[], field: string, vars: Record<string, string>): Promise<BuildResult> {
  const { argv } = usage(() => resolveCommand(config.dir, command, field));
  const r = await runChild({ command: argv[0]!, args: argv.slice(1), cwd: config.dir }, {
    stdin: "",
    env: childEnv({ toolchainVars: [...BUILD_ENV_VARS, ...config.passEnv], keyValues: currentKeyValues(), vars }),
    timeoutMs: BUILD_LIMIT_MS,
  });
  if (r.kind === "spawn error") return { ok: false, exit: "spawn error", output: r.message, ms: 0 };
  const output = stripVTControlCharacters((r.kind === "exited" ? r.stdout.toString("utf8") : "") + r.stderr).slice(-8000);
  if (r.kind !== "exited") return { ok: false, exit: r.kind, output, ms: r.elapsedMs };
  return { ok: r.code === 0, exit: r.code === null ? `signal ${r.signal}` : String(r.code), output, ms: r.elapsedMs };
}
