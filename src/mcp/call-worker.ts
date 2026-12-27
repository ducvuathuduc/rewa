// One MCP tool call in its own process (W11). The server forks this entry
// for every tool that runs code (rewrite, compare, record, replay, fuzz, gate, review, guard,
// project, check, verify, selftest, app_replay, web_check and the trusted project tools), so a long call never
// blocks the server's event loop (ping and cancellation stay live) and each
// call gets its own adapter registry (no shared disposeAll).
//
// Protocol over the IPC channel:
//   parent -> child  { type: "call", call: WorkerCall }
//   child -> parent  { type: "audit", engine, event, detail }   one per Audit_Log append
//                    { type: "progress", progress, total, message }   while a gate runs
//                    { type: "done", outcome: ToolOutcome }
// The child never writes the session Audit_Log itself: the parent appends the
// relayed events and then the call's tool_call entry, so one process writes
// the hash chain. No caller in the engine reads the hash `append` returns.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { createDefaultRegistry } from "../adapters/index.js";
import { AuditLog, type AuditEvent, type AuditEventType } from "../audit.js";
import { projectTool, projectTools } from "../port-project/run.js";
import { type ToolContext, type ToolOutcome, type ToolProgress, approvalFields, runTool } from "./tools.js";
import { uuidTool, verifyUuid } from "./uuid-go.js";

/** Test-only tool, registered when REWA_TEST_SLOW_TOOL=1: sleeps in a grandchild process. */
export const TEST_SLOW_TOOL = "test_slow";
export const testSlowEnabled = (): boolean => process.env.REWA_TEST_SLOW_TOOL === "1";

export interface WorkerCall {
  name: string;
  args: unknown;
  approved: boolean;
  runsDir: string;
  cwd: string;
  harnessDir?: string;
  keyValues: string[];
  /** Run id of the call's first engine run; later runs append "-2", "-3", ... */
  runId: string;
  sessionId: string;
  project?: { root: string; digest: string };
  uuidRoot?: string;
}

export type WorkerMessage =
  | { type: "audit"; engine: string; event: AuditEventType; detail: Record<string, unknown> }
  | ToolProgress
  | { type: "done"; outcome: ToolOutcome };

/** An Audit_Log whose appends go to the parent instead of a file. */
class RelayAudit extends AuditLog {
  constructor(file: string, runId: string, keyValues: string[], private readonly relay: (m: WorkerMessage) => void) {
    super(file, runId, keyValues);
  }

  override append(engine: string, type: AuditEventType, detail: Record<string, unknown>): AuditEvent {
    this.relay({ type: "audit", engine, event: type, detail });
    // The chain hash is computed by the parent when it appends; nothing here reads it.
    return { ts: new Date().toISOString(), runId: this.runId, engine, type, detail, hash: "" };
  }
}

function sleepInGrandchild(args: unknown): Promise<ToolOutcome> {
  const seconds = typeof (args as { seconds?: unknown } | undefined)?.seconds === "number" ? (args as { seconds: number }).seconds : 60;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["-e", `setTimeout(() => {}, ${Math.max(1, Math.min(600, seconds)) * 1000})`], { stdio: "ignore", windowsHide: true });
    process.stderr.write(`test_slow grandchild pid ${child.pid}\n`);
    child.on("exit", () => resolve({ result: { status: "ok", tool: TEST_SLOW_TOOL, slept: seconds }, actions: [], ignoredApprovalFields: [] }));
  });
}

/** Runs one call with its own registry; Audit_Log events go to `relay`. */
export async function runWorkerCall(c: WorkerCall, relay: (m: WorkerMessage) => void): Promise<ToolOutcome> {
  if (c.name === TEST_SLOW_TOOL && testSlowEnabled()) return sleepInGrandchild(c.args);
  if (c.project !== undefined && projectTools.some((k) => k === c.name)) return projectTool(c.cwd, c.project, c.name, c.args, c.runsDir);
  if (c.name === uuidTool && c.uuidRoot !== undefined) return verifyUuid(c.cwd, c.uuidRoot, c.args);
  const registry = createDefaultRegistry();
  let runs = 0;
  const ctx: ToolContext = {
    registry,
    approved: c.approved,
    runsDir: c.runsDir,
    // A file name that is never written: appends are relayed.
    audit: new RelayAudit(join(c.runsDir, c.sessionId, "relay.never-written.jsonl"), c.sessionId, c.keyValues, relay),
    keyValues: c.keyValues,
    cwd: c.cwd,
    ...(c.harnessDir === undefined ? {} : { harnessDir: c.harnessDir }),
    nextRunId: () => (++runs === 1 ? c.runId : `${c.runId}-${runs}`),
  };
  try {
    return await runTool(ctx, c.name, c.args);
  } finally {
    registry.disposeAll();
  }
}

if (typeof process.send === "function" && process.env.REWA_MCP_CALL_WORKER === "1") {
  // stdout is not a protocol channel here, but keep every diagnostic on stderr.
  console.log = console.error;
  console.info = console.error;
  const send = (m: WorkerMessage): void => {
    process.send?.(m);
  };
  process.once("message", (m: { type?: string; call?: WorkerCall }) => {
    if (m?.type !== "call" || m.call === undefined) process.exit(2);
    const call = m.call as WorkerCall;
    runWorkerCall(call, send)
      .catch((e: unknown): ToolOutcome => ({
        result: { status: "error", tool: call.name, message: (e as Error).message ?? String(e) },
        actions: [],
        ignoredApprovalFields: approvalFields(call.args),
      }))
      .then((outcome) => {
        process.send?.({ type: "done", outcome } satisfies WorkerMessage, () => process.exit(0));
      });
  });
}
