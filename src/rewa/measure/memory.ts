// The most memory a program held at one moment, with everything it started.
//
// Windows: the peak working set, asked through PowerShell (memory-windows.ts).
// Linux: the high-water mark that the kernel keeps in /proc/<pid>/status.
// macOS: `/usr/bin/time -l` for a program that ends, `ps` for a server.

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { setImmediate as soon } from "node:timers/promises";
import { currentKeyValues } from "../../config.js";
import { childEnv, killTree } from "../../engine/child-runner.js";
import { BUILD_ENV_VARS } from "../app/run.js";
import { sleep } from "../http/servers.js";
import { SCRIPT, commandLine, field } from "./memory-windows.js";

export interface Program {
  argv: readonly string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string | Buffer;
  timeoutMs: number;
}

/** Peak memory in bytes. What cannot be measured is an error with the reason. */
export interface MemoryMeter {
  /** Runs a program to its end. */
  run(p: Program): Promise<number>;
  /** Watches a running server; the function that comes back says its peak so far. */
  watch(pid: number): () => Promise<number>;
  /** Milliseconds that processors have worked for a running server so far, with everything it started. */
  worked(pid: number): Promise<number>;
  close(): void;
}

export function memoryMeter(platform: NodeJS.Platform = process.platform): MemoryMeter {
  if (platform === "win32") return new WindowsMeter();
  return platform === "darwin" ? macMeter : linuxMeter;
}

class WindowsMeter implements MemoryMeter {
  private child: ChildProcess | undefined;
  private readonly waiting: { done: (line: string) => void; failed: (e: Error) => void }[] = [];

  /** The helper starts with the first question: most of its time is the compiler. */
  private start(): ChildProcess {
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", SCRIPT], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, env: childEnv({ toolchainVars: BUILD_ENV_VARS, keyValues: currentKeyValues(), vars: {} }) });
    const gone = (why: string): void => {
      for (const w of this.waiting.splice(0)) w.failed(new Error(why));
    };
    child.on("error", (e) => gone(`PowerShell cannot be started: ${e.message}`));
    child.on("exit", () => gone("PowerShell ended early"));
    child.stdin!.on("error", () => undefined);
    createInterface({ input: child.stdout! }).on("line", (l) => {
      const w = this.waiting.shift();
      if (l.startsWith("! ")) w?.failed(new Error(l.slice(2)));
      else w?.done(l);
    });
    void this.next().catch(() => undefined);
    return child;
  }

  private next(): Promise<string> {
    return new Promise((done, failed) => this.waiting.push({ done, failed }));
  }

  private async ask(line: string): Promise<number> {
    this.child ??= this.start();
    if (this.child.exitCode !== null) throw new Error("PowerShell cannot compile the helper that asks Windows for it");
    const answer = this.next();
    this.child.stdin!.write(`${line}\n`);
    return Number(await answer);
  }

  run(p: Program): Promise<number> {
    const env = Object.entries(p.env).map(([k, v]) => `${k}=${v}`).join("\0");
    return this.ask(["run", field(p.argv[0]!), field(commandLine(p.argv.slice(1))), field(p.cwd), field(env), field(p.stdin), p.timeoutMs].join(" "));
  }

  watch(pid: number): () => Promise<number> {
    return () => this.ask(`tree ${pid}`);
  }

  worked(pid: number): Promise<number> {
    return this.ask(`time ${pid}`);
  }

  close(): void {
    this.child?.stdin?.end();
    this.child = undefined;
  }
}

/** Runs a program without reading what it prints; `during` is called again and again until it ends. */
async function follow(p: Program, during?: (pid: number) => void): Promise<string> {
  const child = spawn(p.argv[0]!, p.argv.slice(1), { cwd: p.cwd, env: p.env, stdio: ["pipe", "ignore", during === undefined ? "pipe" : "ignore"], detached: true });
  let said = "";
  child.stderr?.on("data", (d: Buffer) => (said = (said + d.toString("latin1")).slice(-8_192)));
  child.stdin!.on("error", () => undefined);
  child.stdin!.end(p.stdin);
  let over = false;
  const ended = new Promise<void>((done, failed) => {
    child.once("close", () => done((over = true) as never));
    child.once("error", failed);
  });
  const began = Date.now();
  const limit = setTimeout(() => killTree(child), p.timeoutMs);
  try {
    // A small program lives for some milliseconds only, so the first second is watched without a pause.
    if (during !== undefined && child.pid !== undefined) for (; !over; await (Date.now() - began < 1_000 ? soon() : sleep(5))) during(child.pid);
    await ended;
  } finally {
    clearTimeout(limit);
  }
  if (Date.now() - began >= p.timeoutMs) throw new Error("it did not end in time");
  return said;
}

/** `VmHWM` of /proc/<pid>/status in bytes; 0 when the process is gone. */
export const highWater = (status: string): number => Number(/^VmHWM:\s+(\d+) kB$/m.exec(status)?.[1] ?? 0) * 1024;

/** Processor time of /proc/<pid>/stat in milliseconds: a tick is 10 ms on every Linux. The name in front may hold spaces and brackets. */
export function ticks(stat: string): number {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  return (Number(fields[11] ?? 0) + Number(fields[12] ?? 0)) * 10;
}

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // Ended meanwhile.
  }
};

/** The sum of what `of` says about a process and everything below it. */
function linuxTree(pid: number, of: (folder: string) => number): number {
  let tasks: string[] = [];
  try {
    tasks = readdirSync(`/proc/${pid}/task`);
  } catch {
    return 0;
  }
  // Any thread may have started a child.
  const below = tasks.flatMap((t) => read(`/proc/${pid}/task/${t}/children`).split(" ").filter((s) => s.trim() !== "").map(Number));
  return below.reduce((sum, child) => sum + linuxTree(child, of), of(`/proc/${pid}`));
}
const linuxPeak = (pid: number): number => linuxTree(pid, (folder) => highWater(read(`${folder}/status`)));

const linuxMeter: MemoryMeter = {
  async run(p) {
    let most = 0;
    await follow(p, (pid) => (most = Math.max(most, linuxPeak(pid))));
    if (most === 0) throw new Error("it ended before its memory could be read");
    return most;
  },
  watch: (pid) => () => Promise.resolve(linuxPeak(pid)),
  worked: (pid) => Promise.resolve(linuxTree(pid, (folder) => ticks(read(`${folder}/stat`)))),
  close: () => undefined,
};

/** The sum of the third column for `root` and all below it, from `ps -axo pid=,ppid=,rss=`: kilobytes as bytes, and a time such as `0:01.25` as milliseconds. */
export function macTree(table: string, root: number): number {
  const number = (s: string): number => (s.includes(":") ? Math.round(1_000 * s.split(":").reduce((sum, part) => sum * 60 + Number(part), 0)) : Number(s) * 1024);
  const rows = [...table.matchAll(/^\s*(\d+)\s+(\d+)\s+([\d:.]+)\s*$/gm)].map((m) => [Number(m[1]), Number(m[2]), number(m[3]!)] as const);
  const sum = (pid: number, seen: number): number => (seen > 32 ? 0 : rows.reduce((s, [p, parent, n]) => s + (p === pid ? n : 0) + (parent === pid && p !== pid ? sum(p, seen + 1) : 0), 0));
  return sum(root, 0);
}
const macTable = (column: "rss" | "time"): string => spawnSync("ps", ["-axo", `pid=,ppid=,${column}=`], { encoding: "utf8", timeout: 5_000 }).stdout ?? "";

/** What `/usr/bin/time -l` says about the program it ran, in bytes. */
export const macPeak = (said: string): number => Number(/(\d+)\s+maximum resident set size/.exec(said)?.[1] ?? 0);

const macMeter: MemoryMeter = {
  async run(p) {
    const peak = macPeak(await follow({ ...p, argv: ["/usr/bin/time", "-l", ...p.argv] }));
    if (peak === 0) throw new Error("/usr/bin/time -l did not say it");
    return peak;
  },
  watch(pid) {
    let most = 0;
    const look = (): void => {
      most = Math.max(most, macTree(macTable("rss"), pid));
    };
    const timer = setInterval(look, 100).unref();
    return () => {
      clearInterval(timer);
      look();
      return Promise.resolve(most);
    };
  },
  worked: (pid) => Promise.resolve(macTree(macTable("time"), pid)),
  close: () => undefined,
};
