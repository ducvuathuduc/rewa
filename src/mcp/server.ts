// MCP_Server (task 15.1; Requirements 13.1, 13.2, 13.4, 13.8, 13.9, 32.7;
// design "MCP_Server").
//
// A `McpServer` from @modelcontextprotocol/sdk 1.32.2 on a
// `StdioServerTransport`. The tools of `./tools.ts` are registered with
// `registerTool`, so `tools/list` publishes each zod input schema as JSON
// Schema (field names, types, required list). stdout carries MCP protocol
// messages only; diagnostics go to stderr (`main.ts` also routes console.log
// to stderr).
//
// Tool calls: the SDK's own call handler validates arguments before a tool
// callback runs and answers a validation failure itself, so such a call would
// leave no Audit_Log entry. The server therefore replaces the `tools/call`
// handler after registration with `handleCall`, which validates with the same
// zod schemas, runs the tool, appends the session Audit_Log entry and only
// then returns the response (Requirement 13.4). Every response is redacted
// with the key values Secret_Scan reads (Requirement 32.7) and capped
// (bounds.ts).
//
// Isolation (W11). "inline" (the default, used by in-process tests) runs
// every call in this process, one at a time, on the shared registry.
// "process" (the stdio server) runs every tool that executes code in its own
// child process (call-worker.ts), at most `maxParallel` at once, so ping and
// cancellation stay live and no call disposes another call's adapters. The
// read-only tools still run inline, one at a time. The child relays its
// Audit_Log events; the parent appends them and then the call's tool_call
// entry when the call completes, so the session chain has one writer.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, type CallToolResult, SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { type ChildProcess, fork, spawn } from "node:child_process";
import { availableParallelism, homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { type DefaultRegistry, createDefaultRegistry } from "../adapters/index.js";
import { currentKeyValues } from "../config.js";
import { PRODUCT } from "../product.js";
import { redactValue } from "../redact.js";
import { SessionLog } from "./session-log.js";
import { RESULT_TEXT_LIMIT, boundResult } from "./bounds.js";
import { TEST_SLOW_TOOL, type WorkerCall, type WorkerMessage, testSlowEnabled } from "./call-worker.js";
import { uuidEnabled, uuidTool, verifyUuid } from "./uuid-go.js";
import { snapshot } from "../port-project/analyze.js";
import { projectTool, projectTools } from "../port-project/run.js";
import {realpathSync} from "node:fs";
import { CORE_TOOLS, SERVER_INSTRUCTIONS, TEXT_TOOLS, TOOL_NAMES, TOOL_SCHEMAS, type ToolContext, type ToolName, type ToolOutcome, type ToolProgress, WRITES, approvalFields, runTool, toolOutputSchema } from "./tools.js";

/** Default parent of the session and engine run directories: outside any source checkout, so a sandbox never overlaps one. */
export const DEFAULT_RUNS_DIR = join(homedir(), mcpServerName() === "rewa-mcp" ? ".rewa" : `.${PRODUCT.cliName}`, "runs");

/** Tools that only read files: they stay in the server process under process isolation. */
export const INLINE_TOOLS: readonly ToolName[] = ["list_pairs", "plan", "parity_report", "audit_verify", "evidence_check", "handoff", "evidence_show", "doctor"];

/** Default process-isolated calls at once: half the CPUs, 1 to 4. */
export function defaultMaxParallel(cpus: number = availableParallelism()): number {
  return Math.min(4, Math.max(1, Math.floor(cpus / 2)));
}

/** Interval of notifications/progress while a call runs, when the client asked for progress. */
const PROGRESS_MS = 5_000;

/** The server/discover request of protocol revision 2026-07-28; any params are accepted. */
export const DiscoverRequestSchema = z.object({ method: z.literal("server/discover"), params: z.object({}).passthrough().optional() });

/**
 * Windows npm shims pass the shared script as argv[1]. Use the REWA name
 * for that entry point and preserve the legacy name when it is explicit.
 */
export function mcpServerName(entry: string | undefined = process.argv[1]): string {
  return entry !== undefined && /^twinport-mcp(?:\.(?:cmd|ps1))?$/.test(basename(entry)) ? "twinport-mcp" : "rewa-mcp";
}

export interface ServerOptions {
  project?: {root:string,digest:string};
  /** Optional user opt-in for running the fixed UUID checks, independent of unit writes. */
  uuidRoot?: string;
  /** `--approve` given at process start: the only source of write approval (Requirement 13.9). */
  approved: boolean;
  runsDir?: string;
  /** Base for relative paths in tool arguments. Default `process.cwd()`. */
  cwd?: string;
  /** Default: `createDefaultRegistry()`. */
  registry?: DefaultRegistry;
  /** Default: the keys Secret_Scan reads (env, then `.env`). */
  keyValues?: string[];
  harnessDir?: string;
  version?: string;
  /** Diagnostics sink; default stderr. */
  log?: (line: string) => void;
  /** "inline" (default): every call in this process, one at a time. "process": code-running tools in a child process each. */
  isolation?: "process" | "inline";
  /** Process-isolated calls at once. Default `defaultMaxParallel()`. */
  maxParallel?: number;
  /** "core": only the tools a port needs (CORE_TOOLS). Default "all". */
  tools?: "core" | "all";
}

type SendProgress = (p: { progress: number; total?: number; message: string }) => void;

export interface CallOptions {
  /** Aborting stops the call: its child process tree is killed and the result is "cancelled". */
  signal?: AbortSignal;
  /** Called when a gate has compared another function, and every 5 s for every call. */
  onProgress?: SendProgress;
}

/**
 * Progress of one call. Every value is higher than the one before, as MCP
 * requires: a gate counts functions and adds a thousandth for each quiet
 * interval, and so does a call that says what it does. Any other call counts seconds.
 */
export function callProgress(name: string, send: SendProgress, everyMs = PROGRESS_MS): { told(p: ToolProgress): void; stop(): void } {
  const started = Date.now();
  let last = 0;
  let now: ToolProgress | undefined;
  const step = (): number => Number((last + 0.001).toFixed(3));
  const timer = setInterval(() => {
    const s = Math.round((Date.now() - started) / 1000);
    if (now?.total !== undefined && step() > now.total) return;
    last = name === "gate" || now !== undefined ? step() : s;
    send({ progress: last, ...(now?.total === undefined ? {} : { total: now.total }), message: now === undefined ? `${name} running for ${s} s` : `${now.message} (${s} s)` });
  }, everyMs);
  return {
    told(p) {
      now = p;
      last = Math.max(p.progress ?? 0, step());
      send({ progress: last, ...(p.total === undefined ? {} : { total: p.total }), message: p.message });
    },
    stop: () => clearInterval(timer),
  };
}

export interface TwinportMcp {
  server: McpServer;
  session: SessionLog;
  registry: DefaultRegistry;
  /**
   * Validates, runs and logs one call; the `tools/call` handler. For the tools that answer with text the
   * result also has the facts behind it as structuredContent: a caller in this process may read them, a
   * client never gets them, because many clients would show the model both.
   */
  handleCall(name: string, args: unknown, call?: CallOptions): Promise<CallToolResult>;
  close(): Promise<void>;
}

/** Kills a call worker and every process it started. */
function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => child.kill("SIGKILL"));
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

/** The worker entry next to this module: call-worker.js in dist, call-worker.ts under tsx. */
function workerEntry(): string {
  const self = fileURLToPath(import.meta.url);
  return fileURLToPath(new URL(self.endsWith(".ts") ? "./call-worker.ts" : "./call-worker.js", import.meta.url));
}

/** `text` within the result limit, cut at a line end. */
function boundText(text: string): string {
  if (Buffer.byteLength(text) <= RESULT_TEXT_LIMIT) return text;
  const kept = Buffer.from(text).subarray(0, RESULT_TEXT_LIMIT - 200).toString("utf8");
  return `${kept.slice(0, kept.lastIndexOf("\n"))}\n... cut here. The same command in a terminal prints everything.\n`;
}

export function createTwinportMcp(opts: ServerOptions): TwinportMcp {
  const log = opts.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const keyValues = opts.keyValues ?? currentKeyValues();
  const runsDir = opts.runsDir ?? DEFAULT_RUNS_DIR;
  const registry = opts.registry ?? createDefaultRegistry();
  const session = new SessionLog(runsDir, undefined, keyValues);
  const isolation = opts.isolation ?? "inline";
  const maxParallel = Math.max(1, Math.floor(opts.maxParallel ?? defaultMaxParallel()));
  let runs = 0;
  const ctx: ToolContext = {
    registry,
    approved: opts.approved,
    runsDir,
    audit: session.audit,
    keyValues,
    cwd: opts.cwd ?? process.cwd(),
    ...(opts.harnessDir === undefined ? {} : { harnessDir: opts.harnessDir }),
    nextRunId: () => `${session.sessionId}-${++runs}`,
  };

  const serverName = mcpServerName();
  const server = new McpServer({ name: serverName, version: opts.version ?? "0.0.0" }, { instructions: SERVER_INSTRUCTIONS });
  const offered: readonly ToolName[] = opts.tools === "core" ? CORE_TOOLS : TOOL_NAMES;
  for (const name of offered) {
    const t = TOOL_SCHEMAS[name];
    // The callback is not reached: `handleCall` replaces the SDK's tools/call handler below.
    server.registerTool(name, { title: t.title, description: t.description, inputSchema: t.shape, ...(TEXT_TOOLS.includes(name) ? {} : { outputSchema: toolOutputSchema() }), annotations: t.annotations }, async () => handleCall(name, {}));
  }

  const uuidRoot = uuidEnabled(ctx.cwd, opts.uuidRoot) ? opts.uuidRoot : undefined;
  if (uuidRoot) {
    server.registerTool(uuidTool, {
      title: "Verify the UUID Go port",
      description: "Build and test the Go library and CLI you wrote in go-port/ against the original uuidjs/uuid TypeScript package. No arguments. Repair any failure and rerun. Check accepted, exitCode and log.",
      inputSchema: {},
      outputSchema: toolOutputSchema(),
      annotations: WRITES,
    }, async () => handleCall(uuidTool, {}));
  }
  const project=opts.project && realpathSync(ctx.cwd)===opts.project.root ? opts.project:undefined;
  // `gate` does what these two did in one call, so the default list leaves them out.
  if(project && opts.tools !== "core")for(const name of projectTools){
    server.registerTool(name,{
      title:name==="generate_go_tests"?"Generate Go tests for the package":"Verify the Go package port",
      description:name==="generate_go_tests"?"Record the TypeScript exports of this trusted package and generate Go tests. Returns the Go binding names and argument shapes to implement. No arguments.":"Run generated independent caller comparisons, native Go tests and vet for go-port/. No arguments. Check accepted and fix failures.",
      inputSchema:{},
      outputSchema: toolOutputSchema(),
      annotations: WRITES,
    },async()=>handleCall(name,{}));
  }
  const slowTool = isolation === "process" && testSlowEnabled();
  if (slowTool) {
    server.registerTool(TEST_SLOW_TOOL, {
      title: "Sleep (test only)",
      description: "Test only (REWA_TEST_SLOW_TOOL=1): sleep in a child process for the given seconds.",
      inputSchema: { seconds: z.number().int().min(1).max(600).optional() },
      outputSchema: toolOutputSchema(),
      annotations: WRITES,
    }, async () => handleCall(TEST_SLOW_TOOL, {}));
  }

  // server/discover (the 2026-07-28 discovery request): answered with the protocol revisions this SDK
  // speaks, so a client never assumes 2026-07-28 support this server does not have.
  server.server.setRequestHandler(DiscoverRequestSchema, async () => ({
    supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
    resultType: "complete",
    serverInfo: { name: serverName, version: opts.version ?? "0.0.0" },
  }) as never);

  const inlineOutcome = async (name: string, args: unknown): Promise<ToolOutcome> =>
    project && projectTools.some(k=>k===name)
      ? projectTool(ctx.cwd,project,name,args,ctx.runsDir)
      : name === uuidTool && uuidRoot
      ? verifyUuid(ctx.cwd, uuidRoot, args)
      : await runTool({ ...ctx, approved: ctx.approved || trustedGate(name, args) }, name, args);

  /** `--go-project`: the person agreed to run this package at this digest, so gate may run it and a port inside it. */
  const trustedGate = (name: string, args: unknown): boolean => {
    if (name !== "gate" || project === undefined) return false;
    const { repoRoot, portDir } = (args ?? {}) as { repoRoot?: unknown; portDir?: unknown };
    const real = (p: unknown): string => realpathSync(resolve(ctx.cwd, typeof p === "string" ? p : "."));
    try {
      const port = relative(project.root, real(portDir));
      return real(repoRoot) === project.root && port !== "" && !port.startsWith("..") && !isAbsolute(port) && snapshot(project.root).digest === project.digest;
    } catch {
      return false;
    }
  };

  /** Appends the relayed events and the call's entry, then builds the response (Requirement 13.4: entry first). */
  const respond = (name: string, outcome: ToolOutcome, events: readonly Extract<WorkerMessage, { type: "audit" }>[] = []): CallToolResult => {
    for (const e of events) session.audit.append(e.engine, e.event, e.detail);
    const r = outcome.result;
    const errors = Array.isArray(r.errors) ? (r.errors as { field: string }[]) : [];
    session.record({
      tool: name,
      status: r.status,
      actions: outcome.actions,
      ...(typeof r.ruleId === "string" ? { ruleId: r.ruleId } : {}),
      ignoredApprovalFields: outcome.ignoredApprovalFields,
      fields: errors.map((e) => e.field),
      ...(typeof r.verdict === "string" ? { verdict: r.verdict } : {}),
      ...((name === "review" || name === "project" || name === "check" || name === "verify" || name === "selftest" || name === "app_replay" || name === "web_check" || name === "compare" || name === "gate") && typeof r.decision === "string" ? { decision: r.decision } : {}),
      ...(typeof r.divergenceCount === "number" ? { divergenceCount: r.divergenceCount } : {}),
      ...(typeof r.reportPath === "string" && name !== "parity_report" ? { reportPath: r.reportPath } : {}),
    });
    const said = redactValue(
      outcome.ignoredApprovalFields.length === 0 ? r : { ...r, ignoredApprovalFields: outcome.ignoredApprovalFields, approval: "ignored: approval comes only from the server's --approve start option" },
      keyValues,
    );
    if (typeof said.text === "string") {
      const { text, ...facts } = said;
      return { content: [{ type: "text", text: boundText(text as string) }], structuredContent: facts };
    }
    const result = boundResult(said);
    return {
      // Compact text: the same JSON as structuredContent without indentation, so each result costs fewer tokens.
      content: [{ type: "text", text: JSON.stringify(result) }],
      structuredContent: result,
      ...(result.status === "ok" ? {} : { isError: true }),
    };
  };

  const cancelled = (name: string, args: unknown): ToolOutcome => ({
    result: { status: "cancelled", tool: name, message: "The client cancelled the call; its process tree was stopped." },
    actions: [],
    ignoredApprovalFields: approvalFields(args),
  });

  // Inline calls: one at a time, so the shared registry is disposed between calls.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = (run: () => Promise<CallToolResult>): Promise<CallToolResult> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };

  // Process calls: a semaphore of maxParallel.
  let active = 0;
  const waiting: (() => void)[] = [];
  const children = new Set<ChildProcess>();
  const inflight = new Set<Promise<unknown>>();
  const acquire = (signal?: AbortSignal): Promise<boolean> => {
    if (active < maxParallel) {
      active++;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const go = (): void => {
        signal?.removeEventListener("abort", stop);
        active++;
        resolve(true);
      };
      const stop = (): void => {
        const i = waiting.indexOf(go);
        if (i >= 0) waiting.splice(i, 1);
        resolve(false);
      };
      waiting.push(go);
      signal?.addEventListener("abort", stop, { once: true });
    });
  };
  const release = (): void => {
    active--;
    waiting.shift()?.();
  };

  const runInChild = (name: string, args: unknown, signal?: AbortSignal, told?: (p: ToolProgress) => void): Promise<{ outcome: ToolOutcome; events: Extract<WorkerMessage, { type: "audit" }>[] }> =>
    new Promise((resolve) => {
      const events: Extract<WorkerMessage, { type: "audit" }>[] = [];
      const call: WorkerCall = {
        name, args, approved: ctx.approved || trustedGate(name, args), runsDir: ctx.runsDir, cwd: ctx.cwd, keyValues,
        ...(ctx.harnessDir === undefined ? {} : { harnessDir: ctx.harnessDir }),
        runId: ctx.nextRunId(), sessionId: session.sessionId,
        ...(project === undefined ? {} : { project }),
        ...(uuidRoot === undefined ? {} : { uuidRoot }),
      };
      const child = fork(workerEntry(), [], {
        cwd: ctx.cwd,
        env: { ...process.env, REWA_MCP_CALL_WORKER: "1" },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
        serialization: "json",
        // fork passes this to spawn; the ForkOptions type omits it.
        ...({ windowsHide: true } as object),
        // Its own process group, so a cancel can kill everything it started.
        detached: process.platform !== "win32",
      });
      children.add(child);
      log(`${serverName}: call ${name} worker pid ${child.pid}`);
      const forward = (d: Buffer): void => {
        const text = d.toString("utf8").trimEnd();
        if (text !== "") log(text);
      };
      child.stdout?.on("data", forward);
      child.stderr?.on("data", forward);
      let outcome: ToolOutcome | undefined;
      let wasCancelled = false;
      const onAbort = (): void => {
        wasCancelled = true;
        killTree(child);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      child.on("message", (m: WorkerMessage) => {
        if (m.type === "progress") told?.(m);
        else if (m.type === "audit") events.push(m);
        else if (m.type === "done") outcome = m.outcome;
      });
      let settled = false;
      const settle = (code: number | null, error?: Error): void => {
        if (settled) return;
        settled = true;
        children.delete(child);
        signal?.removeEventListener("abort", onAbort);
        log(`${serverName}: call ${name} worker pid ${child.pid} stopped${wasCancelled ? " (cancelled)" : ""}`);
        if (wasCancelled) return resolve({ outcome: cancelled(name, args), events });
        resolve({
          outcome: outcome ?? {
            result: { status: "error", tool: name, message: `the call worker ${error === undefined ? `exited with code ${code}` : `failed: ${error.message}`} before it answered` },
            actions: [],
            ignoredApprovalFields: approvalFields(args),
          },
          events,
        });
      };
      child.on("exit", (code) => settle(code));
      child.on("error", (e) => settle(null, e));
      if (signal?.aborted) onAbort();
      else child.send({ type: "call", call });
    });

  const handleCall = (name: string, args: unknown, call: CallOptions = {}): Promise<CallToolResult> => {
    if ((TOOL_NAMES as readonly string[]).includes(name) && !(offered as readonly string[]).includes(name)) {
      const message = `${name} is off in this server. Start it with --tools all, or run the same command with the CLI.`;
      return enqueue(async () => respond(name, { result: { status: "not found", tool: name, message }, actions: [], ignoredApprovalFields: approvalFields(args) }));
    }
    const progress = call.onProgress === undefined ? undefined : callProgress(name, call.onProgress);
    const done = <T>(p: Promise<T>): Promise<T> => p.finally(() => progress?.stop());
    const inline = isolation === "inline" || (INLINE_TOOLS as readonly string[]).includes(name) || !isKnownCall(name);
    if (inline) return done(enqueue(async () => respond(name, await inlineOutcome(name, args))));
    const p = done((async () => {
      if (!(await acquire(call.signal))) return respond(name, cancelled(name, args));
      try {
        const { outcome, events } = await runInChild(name, args, call.signal, progress?.told);
        return respond(name, outcome, events);
      } finally {
        release();
      }
    })());
    inflight.add(p);
    void p.finally(() => inflight.delete(p)).catch(() => undefined);
    return p;
  };

  /** A name the child can run; anything else is answered inline as "not found". */
  const isKnownCall = (name: string): boolean =>
    (TOOL_NAMES as readonly string[]).includes(name) ||
    (project !== undefined && projectTools.some((k) => k === name)) ||
    (name === uuidTool && uuidRoot !== undefined) ||
    (name === TEST_SLOW_TOOL && slowTool);

  server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const token = request.params._meta?.progressToken;
    try {
      const { structuredContent, ...answer } = await handleCall(request.params.name, request.params.arguments, {
        signal: extra.signal,
        ...(token === undefined ? {} : {
          onProgress: (p) => {
            void extra.sendNotification({ method: "notifications/progress", params: { progressToken: token, ...p } }).catch(() => undefined);
          },
        }),
      });
      return (TEXT_TOOLS as readonly string[]).includes(request.params.name) ? answer : { ...answer, ...(structuredContent === undefined ? {} : { structuredContent }) };
    } catch (e) {
      // The Audit_Log append itself failed: report it without content from the call.
      log(`${serverName}: tool call ${request.params.name} failed: ${(e as Error).message}`);
      return { content: [{ type: "text", text: JSON.stringify({ status: "error", tool: request.params.name, message: "session Audit_Log could not be written" }) }], isError: true };
    }
  });

  return {
    server,
    session,
    registry,
    handleCall,
    async close() {
      // The client is gone: stop running workers, then let every call write its entry.
      for (const child of children) killTree(child);
      await Promise.allSettled([...inflight]);
      await queue;
      await server.close();
      registry.disposeAll();
    },
  };
}

/** Starts the server on stdio with process isolation; resolves when the transport is connected. */
export async function startStdioServer(opts: ServerOptions): Promise<TwinportMcp> {
  const mcp = createTwinportMcp({ isolation: "process", ...opts });
  const transport = new StdioServerTransport();
  await mcp.server.connect(transport);
  const deliver = transport.onmessage;
  transport.onmessage = (message) => {
    const params = (message as { method?: string; params?: { arguments?: unknown } }).params;
    const args = params?.arguments;
    if ((message as { method?: string }).method === "tools/call" && args && typeof args === "object" && (Object.hasOwn(args, "__proto__") || Object.hasOwn(args, "constructor"))) {
      const copy: Record<string, unknown> = {};
      for (const key of Object.keys(args)) {
        const value = (args as Record<string, unknown>)[key];
        if (key === "__proto__" || key === "constructor") Object.defineProperty(copy, key + " (refused)", { value, enumerable: true, configurable: true, writable: true });
        else copy[key] = value;
      }
      params!.arguments = copy;
    }
    deliver?.(message);
  };
  return mcp;
}
