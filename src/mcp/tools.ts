// MCP_Server tools (task 15.1; Requirements 13.1, 13.2, 13.3, 13.5, 13.8,
// 13.9, 13.10; design "MCP_Server").
//
// Each tool has a zod input schema that names every field, its type
// and whether it is required (Requirement 13.2). The server validates the
// arguments itself (`validateArgs`), so a call that fails validation still
// gets a session Audit_Log entry (Requirement 13.4).
//
// Gating (Requirement 13.3, 13.5): every path a call reads is passed to the
// Guard as a read action first, so `.env`, `.env.local` and every other
// secret path (also through `..`, an absolute path or another letter case) is
// denied under G-DENY-5 before the file is opened. A tool that writes
// (record, replay, fuzz, gate) opens its run's Sandbox and passes each output
// write to the Guard before any adapter runs a Case or a toolchain: without
// the start-time `--approve` flag the Guard answers "needs-approval"
// (G-GATE-7) and the call returns "approval required" with the rule id,
// having written no file and run no command. The engine's own writes go
// through the same Sandbox, so a write the Guard blocks mid-run also stops
// the run with its rule id. Approval comes only from the server's start
// options; an approval field in the arguments is stripped by the schema and
// counts as no approval (Requirement 13.9). Review gates output under runsDir
// and confines candidate and receipt reads to their respective roots.
//
// Missing items (Requirement 13.8): an unknown Language_Pair, Unit, Trace_File,
// port directory, run configuration or toolchain gives status "not found" with
// one error per item, before any Parity_Engine stage runs and before any file
// is written.

import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { DefaultRegistry } from "../adapters/index.js";
import { P0_PAIR_NAMES } from "../adapters/index.js";
import { ToolchainMissingError, UnknownPairError } from "../adapters/registry.js";
import type { AdapterPair, SourceAdapter, TargetAdapter } from "../adapters/types.js";
import { AuditLog } from "../audit.js";
import { packagePlan } from "../toolkit-cli/repo.js";
import { type EngineRunResult, runEngine, unitFileStem } from "../engine/engine-run.js";
import { fixtureEvidence } from "../engine/fixture-file.js";
import { Fuzzer } from "../engine/fuzzer.js";
import { type EnvSupport, DEFAULT_LOCALE, DEFAULT_ZONE, SEED_MAX, createSecretTest, formatIssue } from "../engine/pinned-env.js";
import { record, traceFileName } from "../engine/recorder.js";
import { fromRun, fromScan, mustRefuse, refuse } from "../engine/refuse.js";
import { CASE_BUDGET_MAX, CASE_BUDGET_MIN, type RunConfig, resolveRunConfig, unitId } from "../engine/run-config.js";
import { Sandbox, describeAction } from "../engine/sandbox.js";
import type { Toolchain } from "../engine/trace-codec.js";
import type { Case, UnitRef, UnitSignature } from "../engine/types.js";
import { runEvidenceCheck, toOptions } from "../evidence/check.js";
import { Guard } from "../guard.js";
import { review } from "../rewa/review.js";
import { acceptCandidate } from "../rewa/guard.js";
import { handoff } from "../rewa/handoff.js";
import { reviewProject } from "../rewa/project.js";
import { preflightProject } from "../rewa/preflight.js";
import { CheckUsageError, runCheck } from "../rewa/check.js";
import { ContractError, contractDigest, loadContract } from "../rewa/contract.js";
import { exitCodeFor } from "../rewa/status.js";
import { runVerify } from "../rewa/verify.js";
import { oneObligationContract } from "../toolkit-cli/commands/check.js";
import { type EvidenceGroups, evidencePage } from "../toolkit-cli/commands/evidence.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { DOCTOR_MISSING, DOCTOR_TASKS, doctorReport } from "../setup/doctor.js";
import { runSelftest } from "../rewa/selftest.js";
import { AppUsageError } from "../rewa/app/config.js";
import { replayApp } from "../rewa/app/replay.js";
import { AppRefusal } from "../rewa/app/snapshot.js";
import { homedir } from "node:os";
import type { GuardAction, GuardDecision } from "../types.js";
import type { ProposedAction, ToolStatus } from "./session-log.js";

// ---------------------------------------------------------------------------
// Schemas

const str = (description: string) => z.string().min(1).describe(description);
const unitField = () => str('Unit identifier "<file>#<symbol>"; <file> is relative to repoRoot with "/" separators, for example "src/math.ts#add".');
const pairField = () => str('Language_Pair name as list_pairs returns it, for example "typescript->go".');
const repoRootOpt = () => str("Source checkout root. Default: the server's working directory.").optional();
const configOpt = () => str("Run configuration JSON file (Pinned_Environment, caseBudget, fuzzSeed, floatTolerance, messageMatching). Default: built-in defaults.").optional();

/** MCP tool annotations: hints for clients, never a security boundary (the Guard is). */
export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: false;
  idempotentHint: boolean;
  openWorldHint: false;
}
/** Reads files only; the same call gives the same answer. */
const READ_ONLY: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Runs code and writes a new run directory under the runs directory; needs the --approve start option. */
export const WRITES: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
/** Reruns checks into its own run directory only; the same inputs give the same decision. */
const VERIFIES: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

/**
 * Output schema shared by every tool. Results differ per tool, so the schema
 * promises only the envelope: `status` (did the tool run) and `tool`.
 */
export const TOOL_OUTPUT_SHAPE = { status: z.string(), tool: z.string() };
export const toolOutputSchema = () => z.object(TOOL_OUTPUT_SHAPE).passthrough();

/** Server instructions sent at initialize: the gate loop an agent should follow. */
export const SERVER_INSTRUCTIONS =
  "REWA checks that a port behaves like its source. Loop: plan the units, record the source behavior, " +
  "write the port, run check (or gate), read the witness, add a native failing test for it, repair, then " +
  "verify the receipt. Only decision passed, accepted true or a verify decision passed means the port " +
  "matches; status ok only means the tool ran. If recording is refused or needs approval, report that " +
  "case as unchecked instead of claiming parity. Write tools need the server's --approve start option. " +
  "Large lists are cut to fit; follow next to page them.";

export const TOOL_SCHEMAS = {
  list_pairs: {
    title: "List language pairs",
    annotations: READ_ONLY,
    description: "List the registered Language_Pairs with their priority, verified flag and the number of Units at verdict parity in the Evidence_Directory.",
    shape: {
      evidenceDir: str("Evidence_Directory to count parity Units in. Default: docs/evidence under the server's working directory.").optional(),
    },
  },
  plan: {
    title: "Plan units or a package",
    annotations: READ_ONLY,
    description: "For a TypeScript package use scope=package to inventory its exports, subpaths and bins. When available call generate_go_tests, implement the package, and call verify_go_port. Default scope lists individual units.",
    shape: {
      repoRoot: str("Source checkout root."),
      pair: pairField(),
      scope: z.enum(["units", "package"]).optional(),
    },
  },
  record: {
    title: "Record source behavior",
    annotations: WRITES,
    description: "Record how the source behaves on real and generated inputs; the gate compares the port against this trace. Requires server startup --approve. When recording is refused or needs approval, report the unit as unchecked instead of claiming parity.",
    shape: {
      pair: pairField(),
      unit: unitField(),
      configPath: str("Run configuration JSON file (Pinned_Environment, caseBudget, fuzzSeed, floatTolerance, messageMatching)."),
      repoRoot: repoRootOpt(),
      fixturePath: str('UTF-8 JSONL, one case per line, e.g. {"args":[{"t":"str","v":"abc"}]}').optional(),
    },
  },
  replay: {
    title: "Replay a trace on the port",
    annotations: WRITES,
    description: "Replay a Trace_File against the port and diff every Case; returns the Divergence count, the verdict and the Parity_Report path (gated write).",
    shape: {
      pair: pairField(),
      unit: unitField(),
      tracePath: str("Trace_File to replay."),
      portDir: str("Directory of the ported Unit."),
      repoRoot: repoRootOpt(),
      configPath: configOpt(),
    },
  },
  fuzz: {
    title: "Fuzz the port against the source",
    annotations: WRITES,
    description: "Record the source on Edge_Set and seeded random Cases, replay them against the port and shrink each diverging Case; returns the Divergence count, the verdict and the Parity_Report path (gated write).",
    shape: {
      pair: pairField(),
      unit: unitField(),
      seed: z.number().int().min(0).max(SEED_MAX).describe(`Fuzzer seed, 0 to ${SEED_MAX}.`),
      budget: z.number().int().min(CASE_BUDGET_MIN).max(CASE_BUDGET_MAX).describe(`Random Cases, ${CASE_BUDGET_MIN} to ${CASE_BUDGET_MAX}.`),
      portDir: str("Directory of the ported Unit."),
      repoRoot: repoRootOpt(),
      configPath: configOpt(),
    },
  },
  gate: {
    title: "Run the parity gate",
    annotations: WRITES,
    description: "Run the Parity_Gate for a port against a Trace_File (gated write). Only accepted=true means parity. Check failingCheck, buildTail and reportPath on failure.",
    shape: {
      pair: pairField(),
      unit: unitField(),
      tracePath: str("Trace_File to gate against."),
      portDir: str("Directory of the ported Unit."),
      repoRoot: repoRootOpt(),
      configPath: configOpt(),
    },
  },
  parity_report: {
    title: "Read a parity report",
    annotations: READ_ONLY,
    description: "Read a Parity_Report JSON file.",
    shape: {
      reportPath: str("Parity_Report JSON file (reports/<unit>.parity.json in a run's sandbox output directory)."),
    },
  },
  audit_verify: {
    title: "Verify an audit log chain",
    annotations: READ_ONLY,
    description: "Verify the SHA-256 hash chain of an Audit_Log; returns intact or the first broken line.",
    shape: {
      auditPath: str("Audit_Log JSONL file (audit.jsonl)."),
    },
  },
  evidence_check: {
    title: "Check the evidence index",
    annotations: READ_ONLY,
    description: "Check the Evidence_Index against README.md and verify every audit.jsonl under docs/evidence; returns pass or fail with the problems.",
    shape: {
      root: str("Repository root holding README.md and docs/evidence. Default: the server's working directory.").optional(),
    },
  },
  handoff: {
    title: "Preview a C# to Go handoff",
    annotations: READ_ONLY,
    description: "Preview a Go tier rule from a reconstructed C# Charge method. Optional analysis provenance. No execution or verification.",
    shape: {
      source: z.string().max(4096).describe("C# text in the Recovered.Charge template."),
      evidence: z.string().max(65536).optional().describe("One analysis record as JSON text."),
    },
  },
  review: {
    title: "Review a candidate with a built-in suite",
    annotations: WRITES,
    description: "Review a user-provided migration candidate against date, escape, integer or float and return the decision and receipt. Requires server startup with --approve. status ok only means the tool ran: read decision and exitCode (0 passed, 1 failed, 2 usage, 3 incomplete, 4 invalid evidence).",
    shape: {
      suite: z.enum(["date", "escape", "integer", "float"]).describe("Built-in review suite."),
      target: z.enum(["go", "rust", "python", "cargo"]).describe("Go by default. Escape and integer support port.rs, port.py or a locked Cargo library. Float supports port.rs and locked Cargo libraries. Run only trusted code.").optional(),
      member: str("Cargo workspace package name. Required when more than one library is present.").optional(),
      candidate: str("Candidate directory inside the server's working directory. Relative paths start there."),
      input: z.string().describe("Optional literal input to the review suite.").optional(),
      challenge: str("Optional reviewer file inside the server's working directory: an array of {op, value} rows, or an object with cases and required sequences. Same format as the CLI --challenge.").optional(),
      verify: str("Optional receipt file inside the server's runs directory. Use the path returned by review.").optional(),
      seed: z.number().int().min(0).max(4294967295).describe("Schedule seed. Default 20261219.").optional(),
      budget: z.number().int().min(0).max(200000).describe("Calls across fresh anchor sessions. Default 12000.").optional(),
      sessions: z.number().int().min(0).max(1024).describe("Fresh processes for anchor and A,A,B sessions. Default 160.").optional(),
      randomCalls: z.number().int().min(0).max(20000).describe("Seeded random calls in the warm stream. Default 512.").optional(),
      schedule: z.literal("full").describe("Always run the full sequence schedule.").optional(),
      shrinkRuns: z.number().int().min(0).max(5000).describe("Candidate runs spent on reduction. Default 300.").optional(),
    },
  },
  guard: {
    title: "Score a repair with the Repair Guard",
    annotations: WRITES,
    description: "Score a trusted repair and retain the best candidate in a named store. Requires startup with --approve. Read the accepted field for the verdict.",
    shape: {
      candidate: str("Candidate directory inside the server working directory."),
      suite: z.enum(["date", "escape", "integer", "float"]).optional(),
      target: z.enum(["go", "rust", "python", "cargo"]).optional(),
      member: str("Cargo workspace package name.").optional(),
      heldOut: str("Protected reviewer challenge file inside the server working directory.").optional(),
      protect: str("Additional owner-controlled file to protect.").optional(),
      pool: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/).optional(),
      retention: z.enum(["case", "count"]).optional().describe("case (default): reject a candidate that fails any case the best candidate passes. count: compare failure counts only. Part of the store policy."),
    },
  },
  project: {
    title: "Check a pinned project manifest",
    annotations: WRITES,
    description: "Check every contract pinned in an owner-reviewed rewa.project/1 manifest and independently rerun each pass. The owner supplies the SHA-256 of the exact manifest bytes. Requires server startup with --approve. status ok only means the tool ran: read decision and exitCode.",
    shape: {
      manifest: str("Manifest file inside the server's working directory. Paths in it resolve from that directory."),
      sha256: z.string().regex(/^[0-9a-fA-F]{64}$/, "Use the 64 hexadecimal characters of the SHA-256").describe("Trusted SHA-256 of the exact manifest bytes, from the owner, never computed from the candidate's checkout."),
      preflight: z.boolean().optional().describe("Only check contracts, oracles, entries, candidates and source checkouts, without running code or writing evidence. Read ready and blockers."),
    },
  },
  check: {
    title: "Check a candidate against a contract",
    annotations: WRITES,
    description: "Same as the CLI check: run every Obligation of a Contract (or one trace given by pair, unit, repo and trace) on a candidate and write a receipt. Requires server startup --approve. status ok only means the tool ran: read decision and exitCode (0 passed, 1 failed, 2 usage, 3 incomplete). Pass receipt, contract and candidate to verify next.",
    shape: {
      contract: str("Contract JSON (rewa.contract/1) inside the server's working directory or runs directory. Or use pair, unit, repo and trace.").optional(),
      pair: str('One-Obligation mode: Language_Pair, for example "javascript->typescript".').optional(),
      unit: str('One-Obligation mode: the Unit "<file>#<symbol>".').optional(),
      repo: str("One-Obligation mode: source checkout inside the server's working directory.").optional(),
      trace: str("One-Obligation mode: Trace_File from record, inside the working directory or runs directory.").optional(),
      candidate: str("Candidate directory (the port) inside the server's working directory; only read."),
      only: z.array(z.string().min(1)).min(1).max(256).optional().describe("Check only these Obligation ids. The status then covers this scope only."),
      runsDir: str("Parent of the run directory, inside the server's runs directory. Default: <runs directory>/rewa-check.").optional(),
      runId: z.string().regex(/^[A-Za-z0-9._-]{1,96}$/).optional().describe("Run directory name. Default: a fresh id."),
    },
  },
  verify: {
    title: "Verify a check receipt",
    annotations: VERIFIES,
    description: "Same as the CLI verify: recompute every digest of a receipt from the host's Contract and the sealed candidate, and rerun the required checks before accepting a pass. Writes only its own rerun directory. Read decision (passed, failed, incomplete, invalid) and exitCode (0, 1, 3, 4).",
    shape: {
      receipt: str("Receipt JSON (rewa.receipt/1) written by check, inside the server's runs directory."),
      contract: str("The host's copy of the Contract, inside the working directory or runs directory. For a one-Obligation check use the contract path check returned."),
      candidate: str("The sealed candidate directory inside the server's working directory; only read."),
      runsDir: str("Parent of the rerun directory, inside the server's runs directory. Default: <runs directory>/rewa-verify.").optional(),
    },
  },
  evidence_show: {
    title: "Page a witness group",
    annotations: READ_ONLY,
    description: "Return one page of the divergent cases of a witness group from a check run directory, like the CLI evidence show.",
    shape: {
      run: str("Check run directory (holds groups.json), inside the server's runs directory or working directory."),
      id: str("Evidence id from a check result, e.g. ev:<contract>:<obligation>:g1."),
      page: z.number().int().min(1).max(100000).optional().describe("1-based page. Default 1."),
      pageSize: z.number().int().min(1).max(50).optional().describe("Cases per page, 1 to 50. Default 20."),
    },
  },
  doctor: {
    title: "Check the toolchains a task needs",
    annotations: READ_ONLY,
    description: "Same as the CLI doctor --json: which toolchains a task needs (Node, Go and Cargo without a task), which are present with their version, and how to install the missing ones. Runs version probes only. exitCode 0 ready, 5 a toolchain is missing.",
    shape: {
      task: z.enum(DOCTOR_TASKS).optional().describe("review-go, review-rust, review-python, project or hooks. Default: Node, Go and Cargo."),
    },
  },
  selftest: {
    title: "Run the REWA self test",
    annotations: WRITES,
    description: "Same as the CLI selftest: plant wrong candidates and one correct candidate under the runs directory, run each through REWA and report which got the expected decision. Requires server startup --approve. Read decision and exitCode (0 every plant caught, 1 a plant was missed, 3 a plant was skipped because its toolchain is missing).",
    shape: {},
  },
  app_replay: {
    title: "Replay an app record on the candidate",
    annotations: WRITES,
    description: "Same as the CLI app replay: build the candidate once, run it on every case recorded by `rewa app record` and compare exit code, stdout, stderr and file effects. Requires server startup --approve. status ok only means the tool ran: read decision and exitCode (0 passed, 1 failed, 2 usage, 3 incomplete). Verify the receipt with the CLI `rewa app verify --receipt <receipt>`.",
    shape: {
      config: str("rewa.app/1 configuration inside the server's working directory. Its commands run as written, so use trusted configurations only."),
      recorded: str("Record folder from app record, inside the server's working directory. Default: .rewa/app-record next to the configuration.").optional(),
    },
  },
} as const satisfies Record<string, { title: string; annotations: ToolAnnotations; description: string; shape: z.ZodRawShape }>;

export type ToolName = keyof typeof TOOL_SCHEMAS;

export const TOOL_NAMES: readonly ToolName[] = ["list_pairs", "plan", "record", "replay", "fuzz", "gate", "parity_report", "audit_verify", "evidence_check", "review", "handoff", "project", "guard", "check", "verify", "evidence_show", "doctor", "selftest", "app_replay"];

/** Tools that only read files (or, for verify, write only their own run directory) and need no approval. */
export const READ_ONLY_TOOLS: readonly ToolName[] = TOOL_NAMES.filter((n) => TOOL_SCHEMAS[n].annotations.readOnlyHint);

export function isToolName(name: string): name is ToolName {
  return (TOOL_NAMES as readonly string[]).includes(name);
}

type Args<N extends ToolName> = z.infer<z.ZodObject<(typeof TOOL_SCHEMAS)[N]["shape"]>>;

// ---------------------------------------------------------------------------
// Results

export interface FieldError {
  field: string;
  message: string;
}

/** A tool's result before the tool name is added. */
export interface ToolBody {
  status: ToolStatus;
  [key: string]: unknown;
}

export interface ToolResult extends ToolBody {
  tool: string;
}

export interface ToolOutcome {
  result: ToolResult;
  actions: ProposedAction[];
  /** Approval fields found in the arguments and ignored. */
  ignoredApprovalFields: string[];
}

/** Top-level argument names that look like an approval; stripped and logged (Requirement 13.9). */
const APPROVAL_FIELD = /^(approve|approved|approval|--approve|yes|force|confirm)$/i;

export function approvalFields(args: unknown): string[] {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return [];
  return Object.keys(args).filter((k) => APPROVAL_FIELD.test(k));
}

/**
 * Validates arguments against the tool's schema. An approval-like field is
 * stripped and reported (Requirement 13.9). Every other unknown field is an
 * error: dropping it silently could narrow what a tool checks, as a misspelt or
 * unsupported review field once did.
 */
export function validateArgs<N extends ToolName>(name: N, args: unknown): { ok: true; value: Args<N> } | { ok: false; errors: FieldError[] } {
  const shape: z.ZodRawShape = TOOL_SCHEMAS[name].shape;
  if (args !== null && typeof args === "object" && !Array.isArray(args)) {
    // A "__proto__" key can arrive as a prototype instead of an own field; its contents
    // would then be invisible to the unknown-field check. Accept plain objects only.
    const proto = Object.getPrototypeOf(args);
    if ((proto !== Object.prototype && proto !== null) || Object.hasOwn(args, "__proto__")) {
      return { ok: false, errors: [{ field: "(arguments)", message: "arguments must be a plain JSON object without __proto__" }] };
    }
    const unknown = Object.keys(args).filter((k) => !Object.hasOwn(shape, k) && !APPROVAL_FIELD.test(k));
    if (unknown.length) {
      return { ok: false, errors: unknown.map((k) => ({ field: k, message: `unknown field "${k}" for ${name}. Fields: ${Object.keys(shape).join(", ") || "(none)"}` })) };
    }
  }
  const schema = z.object(TOOL_SCHEMAS[name].shape);
  const parsed = schema.safeParse(args ?? {});
  if (parsed.success) return { ok: true, value: parsed.data as Args<N> };
  return {
    ok: false,
    errors: parsed.error.issues.map((i) => ({ field: i.path.length === 0 ? "(arguments)" : i.path.join("."), message: i.message })),
  };
}

// ---------------------------------------------------------------------------
// Context

export interface ToolContext {
  registry: DefaultRegistry;
  /** `--approve` was given when the server process started. */
  approved: boolean;
  /** Parent of the session directory and of every engine run directory. */
  runsDir: string;
  /** Session Audit_Log; engine runs append to it too. */
  audit: AuditLog;
  /** Key values redacted from every written line. */
  keyValues: string[];
  /** Base for relative paths in arguments. */
  cwd: string;
  /** Runner harness directory; default `<project>/harness`. */
  harnessDir?: string;
  /** A fresh run id for an engine call. */
  nextRunId(): string;
}

/** Thrown inside a tool to stop with a blocked or failed result. */
class Stop extends Error {
  constructor(readonly result: ToolBody) {
    super(String(result.status));
  }
}

const blocked = (decision: GuardDecision, action: string): Stop =>
  new Stop({
    status: decision.decision === "needs-approval" ? "approval required" : "denied",
    ruleId: decision.ruleId,
    action,
    reason: decision.reason,
    ...(decision.decision === "needs-approval" ? {
      next: "No per-call approval exists. Keep the server settings unchanged. Continue authoring the requested port and independent tests. For an authorized single check use the CLI with --approve on that command only.",
    } : {}),
  });

const notFound = (errors: FieldError[]): Stop => new Stop({ status: "not found", errors });
const invalid = (errors: FieldError[]): Stop => new Stop({ status: "invalid arguments", errors });

class Call {
  readonly actions: ProposedAction[] = [];
  private readonly readGuard: Guard;

  constructor(readonly ctx: ToolContext) {
    // Read checks do not depend on the sandbox; the sandbox here is the session directory.
    this.readGuard = new Guard({
      sourceDir: ctx.cwd,
      sandboxDir: join(ctx.runsDir, "mcp-read-only"),
      allowedHosts: [],
      approved: false,
      dryRun: true,
    });
  }

  abs(p: string): string {
    return isAbsolute(p) ? resolve(p) : resolve(this.ctx.cwd, p);
  }

  /** Passes the action to `guard`, records it, and stops unless it is allowed. */
  propose(guard: Guard, action: GuardAction): void {
    this.recordAction(action, guard.check(action));
  }

  recordAction(action: GuardAction, d: GuardDecision): void {
    const text = describeAction(action);
    this.actions.push({ action: text, kind: action.kind, decision: d.decision, ruleId: d.ruleId });
    if (d.decision !== "allowed") throw blocked(d, text);
  }

  /** Read check for a path argument; returns the absolute path. */
  read(p: string): string {
    const abs = this.abs(p);
    this.propose(this.readGuard, { kind: "read", path: abs });
    return abs;
  }
}

// ---------------------------------------------------------------------------
// Shared steps

function parseUnit(text: string): UnitRef | undefined {
  const i = text.lastIndexOf("#");
  if (i <= 0 || i === text.length - 1) return undefined;
  const file = text.slice(0, i).replace(/\\/g, "/");
  const symbol = text.slice(i + 1);
  if (isAbsolute(file) || file.split("/").includes("..")) return undefined;
  return { file, symbol };
}

function lookupPair(ctx: ToolContext, name: string): AdapterPair {
  try {
    return ctx.registry.get(name);
  } catch (e) {
    if (e instanceof UnknownPairError) throw notFound([{ field: "pair", message: e.message }]);
    throw e;
  }
}

const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile();
const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory();

function readJson(path: string, field: string): unknown {
  const text = readFileSync(path, "utf8");
  try {
    return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    throw invalid([{ field, message: `not valid JSON: ${(e as Error).message}` }]);
  }
}

/**
 * Zones and locales the adapters can apply. The adapters run on ICU-backed
 * runtimes, so every IANA zone the Node runtime knows (plus "UTC") is
 * accepted, and every locale tag that is already in canonical BCP 47 form.
 */
export function envSupport(raw: unknown): EnvSupport[] {
  const zones = [DEFAULT_ZONE, ...Intl.supportedValuesOf("timeZone")];
  const locales = new Set<string>([DEFAULT_LOCALE]);
  const requested = (raw as { pinned?: { locales?: unknown } } | undefined)?.pinned?.locales;
  if (Array.isArray(requested)) {
    for (const l of requested) {
      if (typeof l !== "string") continue;
      try {
        if (Intl.getCanonicalLocales(l)[0] === l) locales.add(l);
      } catch {
        // Not a BCP 47 tag: left out, so validation names it.
      }
    }
  }
  return [
    { adapter: "source adapter", zones, locales: [...locales] },
    { adapter: "target adapter", zones, locales: [...locales] },
  ];
}

/** Reads and validates the run configuration (built-in defaults when `path` is undefined). */
function loadConfig(call: Call, path: string | undefined, unit: UnitRef, overrides: { caseBudget?: number; fuzzSeed?: number } = {}): RunConfig {
  let raw: unknown;
  if (path !== undefined) {
    const abs = call.read(path);
    if (!isFile(abs)) throw notFound([{ field: "configPath", message: `run configuration not found: ${abs}` }]);
    raw = readJson(abs, "configPath");
  }
  const r = resolveRunConfig(raw, {
    support: envSupport(raw),
    secret: createSecretTest(call.ctx.keyValues),
    units: [unitId(unit)],
    overrides,
  });
  if (!r.ok) throw invalid(r.issues.map((i) => ({ field: `configPath:${i.field}`, message: formatIssue(i) })));
  return r.config;
}

/** The checkout's HEAD commit read from `.git` without running git; "unknown" when there is none. */
export function readGitCommit(repoRoot: string): string {
  try {
    let gitDir = join(repoRoot, ".git");
    if (isFile(gitDir)) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, "utf8"));
      if (m === null) return "unknown";
      gitDir = resolve(repoRoot, m[1].trim());
    }
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
    if (ref === undefined) return "unknown";
    const commonFile = join(gitDir, "commondir");
    const common = isFile(commonFile) ? resolve(gitDir, readFileSync(commonFile, "utf8").trim()) : gitDir;
    for (const dir of [gitDir, common]) {
      const refFile = join(dir, ref);
      if (isFile(refFile)) {
        const sha = readFileSync(refFile, "utf8").trim();
        if (/^[0-9a-f]{40}$/.test(sha)) return sha;
      }
      const packed = join(dir, "packed-refs");
      if (isFile(packed)) {
        for (const line of readFileSync(packed, "utf8").split(/\r?\n/)) {
          const [sha, name] = line.split(" ");
          if (name === ref && /^[0-9a-f]{40}$/.test(sha)) return sha;
        }
      }
    }
  } catch {
    // Not a git checkout.
  }
  return "unknown";
}

interface EngineSetup {
  pair: AdapterPair;
  unit: UnitRef;
  repoRoot: string;
  sandbox: Sandbox;
}

/** Pair, Unit and repoRoot checks shared by the four writing tools. Collects every missing item. */
function engineInputs(call: Call, args: { pair: string; unit: string; repoRoot?: string }, extra: { field: string; path: string; kind: "file" | "dir" }[]): {
  pair: AdapterPair;
  unit: UnitRef;
  repoRoot: string;
  paths: Record<string, string>;
} {
  const unit = parseUnit(args.unit);
  if (unit === undefined) throw invalid([{ field: "unit", message: 'must be "<file>#<symbol>" with a relative <file> and a non-empty <symbol>' }]);
  const repoRoot = call.read(args.repoRoot ?? call.ctx.cwd);
  const unitFile = call.read(join(repoRoot, unit.file));
  const paths: Record<string, string> = {};
  for (const e of extra) paths[e.field] = call.read(e.path);

  const missing: FieldError[] = [];
  let pair: AdapterPair | undefined;
  try {
    pair = lookupPair(call.ctx, args.pair);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    missing.push(...((e.result.errors as FieldError[] | undefined) ?? []));
  }
  if (!isDir(repoRoot)) missing.push({ field: "repoRoot", message: `source checkout not found: ${repoRoot}` });
  else if (!isFile(unitFile)) missing.push({ field: "unit", message: `Unit file not found: ${unitFile}` });
  for (const e of extra) {
    const p = paths[e.field];
    const ok = e.kind === "file" ? isFile(p) : isDir(p);
    if (!ok) missing.push({ field: e.field, message: `${e.kind === "file" ? "file" : "directory"} not found: ${p}` });
  }
  if (missing.length > 0 || pair === undefined) throw notFound(missing);
  return { pair, unit, repoRoot, paths };
}

function openSandbox(call: Call, repoRoot: string): Sandbox {
  try {
    return Sandbox.open({
      runId: call.ctx.nextRunId(),
      runsDir: call.ctx.runsDir,
      sourceDir: repoRoot,
      allowedHosts: [],
      approved: call.ctx.approved,
      dryRun: false,
      audit: call.ctx.audit,
      engine: "mcp",
      ...(call.ctx.harnessDir === undefined ? {} : { harnessDir: call.ctx.harnessDir }),
    });
  } catch (e) {
    throw new Stop({ status: "error", message: (e as Error).message });
  }
}

/** Passes each output write of the run to the Guard before anything runs. */
function proposeWrites(call: Call, sandbox: Sandbox, rel: string[]): void {
  for (const r of rel) call.propose(sandbox.guard, { kind: "write", path: sandbox.resolvePath(r) });
}

const reportFiles = (unit: UnitRef): string[] => [`reports/${unitFileStem(unit)}.parity.json`, `reports/${unitFileStem(unit)}.parity.md`, "cost-ledger.json"];

/** Toolchain version queries of the pair (recorded in the Audit_Log); a missing toolchain is "not found". Then the signature: a missing symbol is "not found". */
async function prepare(
  call: Call,
  setup: EngineSetup,
  source: SourceAdapter,
  evidence?: readonly Case[],
): Promise<{ toolchain: Toolchain; signature: UnitSignature }> {
  let toolchain: Toolchain;
  try {
    const results = await call.ctx.registry.checkToolchains(setup.pair.pair, { audit: setup.sandbox.audit });
    const src = results.find((r) => r.adapter === "source");
    toolchain = { name: src?.toolchain ?? "unknown", version: src?.version ?? "unknown" };
  } catch (e) {
    if (e instanceof ToolchainMissingError) {
      throw notFound(e.failures.map((f) => ({ field: "toolchain", message: `missing toolchain "${f.toolchain}" (${f.adapter} ${f.language}): ${f.detail}. Install hint: ${f.installHint}` })));
    }
    throw e;
  }
  try {
    return { toolchain, signature: await source.readSignature(setup.repoRoot, setup.unit, evidence) };
  } catch (e) {
    throw notFound([{ field: "unit", message: `${unitId(setup.unit)}: ${(e as Error).message}` }]);
  }
}

/** G-GATE-* rules gate an action on approval; every other blocking rule denies it. */
const blockedStatus = (ruleId: string): ToolStatus => (ruleId.startsWith("G-GATE") ? "approval required" : "denied");

function engineResult(r: EngineRunResult): ToolBody {
  if (r.status === "error") {
    const status: ToolStatus = r.ruleId === undefined ? "error" : blockedStatus(r.ruleId);
    return { status, ...(r.ruleId === undefined ? {} : { ruleId: r.ruleId }), unit: r.unit, message: r.message };
  }
  return {
    status: "ok",
    unit: r.unit,
    verdict: r.verdict,
    accepted: r.verdict === "parity",
    ...(r.report.buildTail === undefined ? {} : { buildTail: r.report.buildTail }),
    ...(r.failingCheck === undefined ? {} : { failingCheck: r.failingCheck }),
    divergenceCount: r.report.divergenceCount,
    reportPath: r.files.reportJson,
    reportMarkdownPath: r.files.reportMarkdown,
    ...(r.tracePath === undefined ? {} : { tracePath: r.tracePath }),
    traceDigest: r.report.traceDigest,
    counts: r.report.counts,
    reason: r.report.reason,
    ...(r.files.patch === undefined ? {} : { patchPath: r.files.patch.patchPath, prBodyPath: r.files.patch.prBodyPath }),
  };
}

// ---------------------------------------------------------------------------
// Tools

type Handler<N extends ToolName> = (call: Call, args: Args<N>) => Promise<ToolBody>;

const listPairs: Handler<"list_pairs"> = async (call, args) => {
  const dir = call.read(args.evidenceDir ?? join(call.ctx.cwd, "docs", "evidence"));
  const parity = new Map<string, Set<string>>();
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name.endsWith(".parity.json")) {
        try {
          const r = JSON.parse(readFileSync(p, "utf8")) as { pair?: unknown; unit?: unknown; verdict?: unknown };
          if (r.verdict === "parity" && typeof r.pair === "string" && typeof r.unit === "string") {
            const set = parity.get(r.pair) ?? new Set<string>();
            set.add(r.unit);
            parity.set(r.pair, set);
          }
        } catch {
          // Not a Parity_Report: not counted.
        }
      }
    }
  };
  if (isDir(dir)) walk(dir);
  const pairs = call.ctx.registry.names().map((name) => {
    const p = call.ctx.registry.get(name);
    const parityUnits = parity.get(name)?.size ?? 0;
    // Evidence files alone never verify a pair the adapter marks experimental.
    const verified = p.experimental === undefined && parityUnits >= 3;
    return {
      pair: name,
      sourceLang: p.sourceLang,
      targetLang: p.targetLang,
      priority: P0_PAIR_NAMES.includes(name) ? "P0" : "P1",
      verified,
      status: verified ? "verified" : "experimental",
      ...(p.experimental === undefined ? {} : { note: p.experimental }),
      parityUnits,
      toolchains: p.toolchains.map((t) => ({ adapter: t.adapter, name: t.name })),
    };
  });
  return { status: "ok", evidenceDir: dir, pairs };
};

const plan: Handler<"plan"> = async (call, args) => {
  const repoRoot = call.read(args.repoRoot);
  const missing: FieldError[] = [];
  let pair: AdapterPair | undefined;
  try {
    pair = lookupPair(call.ctx, args.pair);
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    missing.push(...((e.result.errors as FieldError[] | undefined) ?? []));
  }
  if (!isDir(repoRoot)) missing.push({ field: "repoRoot", message: `source checkout not found: ${repoRoot}` });
  if (missing.length > 0 || pair === undefined) throw notFound(missing);
  if (args.scope === "package") {
    if (pair.pair !== "typescript->go") {
      throw invalid([{ field: "scope", message: `Package inventory and verification support typescript->go only; use scope "units" for ${pair.pair}.` }]);
    }
    return { status: "ok", pair: pair.pair, repoRoot, ...packagePlan(repoRoot, path => call.read(path)) };
  }
  const source = pair.source();
  try {
    const refs = await source.discoverUnits(repoRoot);
    const units = [];
    for (const [i, ref] of refs.entries()) {
      try {
        const sig = await source.readSignature(repoRoot, ref);
        units.push({ order: i + 1, unit: unitId(ref), file: ref.file, symbol: ref.symbol, signature: { params: sig.params, returns: sig.returns } });
      } catch (e) {
        units.push({ order: i + 1, unit: unitId(ref), file: ref.file, symbol: ref.symbol, error: (e as Error).message });
      }
    }
    return { status: "ok", pair: pair.pair, repoRoot, order: "discovery order (the Source_Adapter reports no call graph)", units };
  } finally {
    call.ctx.registry.disposeAll();
  }
};

const recordTool: Handler<"record"> = async (call, args) => {
  const extra = args.fixturePath === undefined ? [] : [{ field: "fixturePath", path: args.fixturePath, kind: "file" as const }];
  const { pair, unit, repoRoot, paths } = engineInputs(call, args, extra);
  const config = loadConfig(call, args.configPath, unit);
  const sandbox = openSandbox(call, repoRoot);
  const tracePath = traceFileName(unit);
  proposeWrites(call, sandbox, [tracePath]);
  const setup: EngineSetup = { pair, unit, repoRoot, sandbox };
  const source = pair.source();
  try {
    const fixture = paths.fixturePath === undefined ? undefined : { path: paths.fixturePath, text: readFileSync(paths.fixturePath) };
    const { toolchain, signature } = await prepare(call, setup, source, fixture === undefined ? undefined : fixtureEvidence(fixture.text));
    const id = unitId(unit);
    if (pair.scanner !== undefined) {
      const signals = (await pair.scanner(repoRoot, signature)).map(fromScan);
      if (mustRefuse(signals)) {
        const r = refuse(id, signals, sandbox.audit);
        return { status: "refused", unit: id, verdict: "refused", reason: r.reason, signals: r.signals };
      }
    }
    const fuzzPlan = new Fuzzer({ seed: config.fuzzSeed, caseBudget: config.caseBudget, typeMap: pair.typeMap }).plan(signature);
    const rec = await record({
      repoRoot,
      unit,
      adapter: source,
      env: config.pinned,
      seed: config.fuzzSeed,
      commit: readGitCommit(repoRoot),
      toolchain,
      sandbox,
      generated: fuzzPlan.cases,
      tracePath,
      keyValues: call.ctx.keyValues,
      ...(fixture === undefined ? {} : { fixture }),
    });
    switch (rec.status) {
      case "recorded":
        return {
          status: "ok",
          unit: id,
          tracePath: rec.tracePath,
          digest: rec.digest,
          counts: rec.counts,
          byCombo: rec.byCombo,
          unrecordable: rec.unrecordable.length,
          skippedRealInputs: rec.skippedRealInputs,
          duplicateRealInputs: rec.duplicateRealInputs,
        };
      case "guard blocked":
        return { status: blockedStatus(rec.ruleId), unit: id, ruleId: rec.ruleId, message: rec.message };
      case "fixture error":
        return { status: "invalid arguments", unit: id, errors: [{ field: "fixturePath", message: rec.message }] };
      case "nondeterminism": {
        const r = refuse(id, [fromRun(rec.signal, unit.file, "source")], sandbox.audit);
        return { status: "refused", unit: id, verdict: "refused", reason: r.reason, signals: r.signals };
      }
      default:
        return { status: "error", unit: id, message: rec.message };
    }
  } finally {
    call.ctx.registry.disposeAll();
  }
};

async function runEngineTool(
  call: Call,
  args: { pair: string; unit: string; portDir: string; repoRoot?: string; configPath?: string; tracePath?: string },
  opts: { overrides?: { caseBudget?: number; fuzzSeed?: number }; shrink: boolean },
): Promise<ToolBody> {
  const extra: { field: string; path: string; kind: "file" | "dir" }[] = [{ field: "portDir", path: args.portDir, kind: "dir" }];
  if (args.tracePath !== undefined) extra.push({ field: "tracePath", path: args.tracePath, kind: "file" });
  const { pair, unit, repoRoot, paths } = engineInputs(call, args, extra);
  const config = loadConfig(call, args.configPath, unit, opts.overrides);
  const sandbox = openSandbox(call, repoRoot);
  proposeWrites(call, sandbox, [...(args.tracePath === undefined ? [traceFileName(unit)] : []), ...reportFiles(unit)]);
  const setup: EngineSetup = { pair, unit, repoRoot, sandbox };
  const source = pair.source();
  const target: TargetAdapter = pair.target();
  try {
    const { toolchain } = await prepare(call, setup, source);
    const r = await runEngine({
      unit,
      repoRoot,
      source,
      target,
      portDir: paths.portDir,
      pair,
      config,
      sandbox,
      commit: readGitCommit(repoRoot),
      toolchain,
      ...(paths.tracePath === undefined ? {} : { tracePath: paths.tracePath }),
      ...(pair.scanner === undefined ? {} : { scanner: pair.scanner }),
      keyValues: call.ctx.keyValues,
      ...(opts.shrink ? {} : { shrink: false as const }),
    });
    return engineResult(r);
  } finally {
    call.ctx.registry.disposeAll();
  }
}

const replayTool: Handler<"replay"> = (call, args) => runEngineTool(call, args, { shrink: false });

const fuzzTool: Handler<"fuzz"> = (call, args) =>
  runEngineTool(call, args, { overrides: { caseBudget: args.budget, fuzzSeed: args.seed }, shrink: true });

const gateTool: Handler<"gate"> = (call, args) => runEngineTool(call, args, { shrink: false });

const parityReport: Handler<"parity_report"> = async (call, args) => {
  const abs = call.read(args.reportPath);
  if (!isFile(abs)) throw notFound([{ field: "reportPath", message: `Parity_Report not found: ${abs}` }]);
  const report = readJson(abs, "reportPath");
  return { status: "ok", reportPath: abs, report };
};

const auditVerify: Handler<"audit_verify"> = async (call, args) => {
  const abs = call.read(args.auditPath);
  if (!isFile(abs)) throw notFound([{ field: "auditPath", message: `Audit_Log not found: ${abs}` }]);
  const v = AuditLog.verifyChain(abs);
  return { status: "ok", auditPath: abs, intact: v.ok, brokenLine: v.brokenLine, lines: v.lines };
};

const evidenceCheck: Handler<"evidence_check"> = async (call, args) => {
  const root = call.read(args.root ?? call.ctx.cwd);
  if (!isDir(root)) throw notFound([{ field: "root", message: `directory not found: ${root}` }]);
  const opts = toOptions({ files: [] }, root);
  call.read(opts.index);
  call.read(opts.evidenceDir);
  for (const f of opts.files) call.read(f);
  const r = runEvidenceCheck(opts);
  return { status: "ok", root, passed: r.ok, problems: r.problems, info: r.info, entries: r.entries, anchors: r.anchors, chains: r.chains };
};

function containsPath(base: string, target: string): boolean {
  const rel = relative(base, target);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
}

function denyReviewRead(call: Call, path: string, reason: string): void {
  call.recordAction({ kind: "read", path }, { decision: "denied", ruleId: "MCP-REVIEW-PATH", reason });
}

function reviewPath(call: Call, field: "candidate" | "verify" | "challenge" | "manifest" | "heldOut" | "protect", value: string, base: string): string {
  const path = call.read(value);
  if (!containsPath(base, path)) denyReviewRead(call, path, `${field} must stay inside ${base}`);
  const correctType = field === "candidate" ? isDir(path) : isFile(path);
  if (!correctType) throw notFound([{ field, message: `${field === "candidate" ? "directory" : "file"} not found: ${path}` }]);
  const real = realpathSync.native(path);
  if (real !== path) call.read(real);
  if (!containsPath(realpathSync.native(base), real)) denyReviewRead(call, path, `${field} resolves outside ${base}`);
  return real;
}

function guardCandidateTree(call: Call, candidate: string): void {
  const entries = readdirSync(candidate, { withFileTypes: true })
    .filter((e) => !e.name.endsWith("_test.go") && e.name !== "go.mod" && e.name !== "go.sum");
  if (entries.length > 32) denyReviewRead(call, candidate, "Use a flat directory of at most 32 Go files.");
  for (const entry of entries) {
    const path = call.read(join(candidate, entry.name));
    if (!entry.isFile()) denyReviewRead(call, path, entry.isDirectory() ? "Use a flat candidate directory without subdirectories." : "Use a flat candidate directory without links.");
  }
}

const reviewTool: Handler<"review"> = async (call, args) => {
  const { approved, cwd, runsDir } = call.ctx;
  const output = resolve(runsDir);
  const guard = new Guard({ sourceDir: cwd, sandboxDir: output, allowedHosts: [], approved, dryRun: false });
  call.propose(guard, { kind: "write", path: output });
  const candidate = reviewPath(call, "candidate", args.candidate, resolve(cwd));
  const verify = args.verify === undefined ? undefined : reviewPath(call, "verify", args.verify, output);
  const challenge = args.challenge === undefined ? undefined : reviewPath(call, "challenge", args.challenge, resolve(cwd));
  if (args.target !== "cargo") guardCandidateTree(call, candidate);
  const result = review({ suite: args.suite, target: args.target, member: args.member, onCargoRead: path => { call.read(path); }, candidate, input: args.input, challenge, verify, runsDir,
    seed: args.seed, budget: args.budget, sessions: args.sessions, randomCalls: args.randomCalls, shrinkRuns: args.shrinkRuns,
    schedule: args.schedule });
  // Arguments an agent can send back unchanged to recheck this exact receipt.
  const replay = typeof result.receipt === "string" ? { tool: "review", arguments: { ...args, verify: result.receipt } } : undefined;
  return { ...result, replay, status: "ok" };
};

const guardTool: Handler<"guard"> = async (call, args) => {
  const {approved, cwd, runsDir} = call.ctx;
  const output = resolve(runsDir);
  const store = join(output, "repair-guard", args.pool ?? "default");
  const guard = new Guard({sourceDir: cwd, sandboxDir: output, allowedHosts: [], approved, dryRun: false});
  call.propose(guard, {kind: "write", path: store});
  const base = resolve(cwd);
  const candidate = reviewPath(call, "candidate", args.candidate, base);
  const heldOut = args.heldOut === undefined ? undefined : reviewPath(call, "heldOut", args.heldOut, base);
  const protect = args.protect === undefined ? undefined : reviewPath(call, "protect", args.protect, base);
  const result = acceptCandidate({
    suite: args.suite ?? "date", candidate, store, target: args.target, member: args.member, heldOut, protect, retention: args.retention,
    onRead: path => {
      call.read(path);
      // Inputs come back from reviewPath as real paths, so a working directory reached through an alias or a link contains them by its real path only.
      const realBase = realpathSync.native(base);
      if (!containsPath(base, path) && !containsPath(realBase, path)) denyReviewRead(call, path, "Guard input must stay inside the working directory.");
      const real = realpathSync.native(path);
      if (real !== path) call.read(real);
      if (!containsPath(realBase, real)) denyReviewRead(call, path, "Guard input resolves outside the working directory.");
    },
  });
  return {...result, status: "ok"};
};

const projectTool: Handler<"project"> = async (call, args) => {
  const { approved, cwd, runsDir } = call.ctx;
  if (args.preflight === true) {
    // Read-only: no code runs and nothing is written, so no approval is needed.
    const manifest = reviewPath(call, "manifest", args.manifest, resolve(cwd));
    try {
      return { status: "ok", schema: "rewa.preflight/1", ...preflightProject({ root: cwd, manifest, sha256: args.sha256 }) };
    } catch (e) {
      return { status: "ok", decision: "usage", exitCode: 2, reason: e instanceof Error ? e.message : String(e) };
    }
  }
  const output = resolve(runsDir);
  const guard = new Guard({ sourceDir: cwd, sandboxDir: output, allowedHosts: [], approved, dryRun: false });
  call.propose(guard, { kind: "write", path: output });
  const manifest = reviewPath(call, "manifest", args.manifest, resolve(cwd));
  try {
    const r = await reviewProject({
      root: cwd, manifest, sha256: args.sha256, runsDir: output, runId: call.ctx.nextRunId(),
      registry: () => call.ctx.registry,
      cliArgv: [process.execPath, fileURLToPath(new URL("../rewa-cli.js", import.meta.url))],
      log: () => undefined,
    });
    return { ...r, status: "ok" };
  } catch (e) {
    // Same as the CLI: a manifest that does not match the owner's pin or its schema is a usage error.
    return { status: "ok", decision: "usage", exitCode: 2, reason: e instanceof Error ? e.message : String(e) };
  }
};

// ---------------------------------------------------------------------------
// Gate tools: the CLI's check, verify and evidence show, on the same code.

/** Witnesses returned inline by check; the rest are paged with evidence_show. */
const CHECK_WITNESSES = 5;

/** A path argument that must stay inside one of `bases`, by its given and its real path. */
function scopedPath(call: Call, field: string, value: string, bases: readonly string[], kind: "file" | "dir"): string {
  const path = call.read(value);
  const deny = (reason: string): void => call.recordAction({ kind: "read", path }, { decision: "denied", ruleId: "MCP-GATE-PATH", reason });
  const inside = (p: string, list: readonly string[]): boolean => list.some((b) => containsPath(b, p));
  if (!inside(path, bases)) deny(`${field} must stay inside ${bases.join(" or ")}`);
  if (!(kind === "dir" ? isDir(path) : isFile(path))) throw notFound([{ field, message: `${kind === "dir" ? "directory" : "file"} not found: ${path}` }]);
  const real = realpathSync.native(path);
  if (real !== path) call.read(real);
  if (!inside(real, bases.map((b) => (existsSync(b) ? realpathSync.native(b) : b)))) deny(`${field} resolves outside ${bases.join(" or ")}`);
  return real;
}

/** The CLI path the check replays and the project tool runs. */
const rewaCliArgv = (): string[] => [process.execPath, fileURLToPath(new URL("../rewa-cli.js", import.meta.url))];

const usageResult = (e: unknown): ToolBody => ({ status: "ok", decision: "usage", exitCode: 2, reason: e instanceof Error ? e.message : String(e) });

const checkTool: Handler<"check"> = async (call, args) => {
  const { approved, cwd, runsDir } = call.ctx;
  const base = resolve(cwd);
  const output = resolve(runsDir);
  const parent = args.runsDir === undefined ? join(output, "rewa-check") : call.abs(args.runsDir);
  const guard = new Guard({ sourceDir: cwd, sandboxDir: output, allowedHosts: [], approved, dryRun: false });
  call.propose(guard, { kind: "write", path: parent });
  const adhoc = [args.pair, args.unit, args.repo, args.trace];
  if (args.contract !== undefined && adhoc.some((v) => v !== undefined)) {
    throw invalid([{ field: "contract", message: "Pass contract, or all of pair, unit, repo and trace, not both." }]);
  }
  if (args.contract === undefined && adhoc.some((v) => v === undefined)) {
    throw invalid([{ field: "contract", message: "Pass contract, or all of pair, unit, repo and trace." }]);
  }
  const candidate = scopedPath(call, "candidate", args.candidate, [base], "dir");
  const runId = args.runId ?? call.ctx.nextRunId();
  const registry = call.ctx.registry;
  try {
    let contractPath: string;
    let loaded: { contract: ReturnType<typeof loadContract>["contract"]; digest: string };
    let adhocRaw: unknown;
    if (args.contract !== undefined) {
      contractPath = scopedPath(call, "contract", args.contract, [base, output], "file");
      loaded = loadContract(contractPath);
    } else {
      const repo = scopedPath(call, "repo", args.repo!, [base], "dir");
      const trace = scopedPath(call, "trace", args.trace!, [base, output], "file");
      const b = oneObligationContract({ pair: args.pair!, unit: args.unit!, repo, trace }, { cwd: base });
      loaded = { contract: b.contract, digest: contractDigest(b.raw) };
      adhocRaw = b.raw;
      contractPath = join(parent, runId, "contract.json");
      if (existsSync(join(parent, runId))) throw new CheckUsageError(`run directory already exists: ${join(parent, runId)}; pick a new runId`);
      mkdirSync(join(parent, runId), { recursive: true });
      writeFileSync(contractPath, `${JSON.stringify(adhocRaw, null, 2)}\n`);
    }
    const out = await runCheck({
      contract: loaded.contract,
      contractDigest: loaded.digest,
      contractPath,
      candidateDir: candidate,
      root: base,
      ...(args.only === undefined ? {} : { only: args.only }),
      runsDir: parent,
      runId,
      registry: () => registry,
      cliArgv: rewaCliArgv(),
      allowExistingRunDir: adhocRaw !== undefined,
    });
    const r = out.result;
    return {
      status: "ok",
      decision: r.status,
      exitCode: exitCodeFor(r.status),
      scope: r.scope,
      counts: r.counts,
      obligations: r.obligations.map((o) => ({ id: o.id, criticality: o.criticality, status: o.status, reasons: o.reasons, ...(o.detail === undefined ? {} : { detail: o.detail }) })),
      open: r.open,
      witnessCount: r.witnesses.length,
      witnesses: r.witnesses.slice(0, CHECK_WITNESSES),
      run: out.runDir,
      receipt: out.receiptPath,
      checkPath: out.checkPath,
      contract: contractPath,
      candidate,
      next: { tool: "verify", arguments: { receipt: out.receiptPath, contract: contractPath, candidate } },
      ...(r.witnesses.length === 0 ? {} : { evidence: { tool: "evidence_show", arguments: { run: out.runDir, id: r.witnesses[0].evidence } } }),
    };
  } catch (e) {
    if (e instanceof CheckUsageError || e instanceof ContractError || e instanceof CliStop) return usageResult(e);
    throw e;
  } finally {
    registry.disposeAll();
  }
};

const verifyTool: Handler<"verify"> = async (call, args) => {
  const { cwd, runsDir } = call.ctx;
  const base = resolve(cwd);
  const output = resolve(runsDir);
  const parent = args.runsDir === undefined ? join(output, "rewa-verify") : call.abs(args.runsDir);
  // verify writes only its own rerun directory, so it needs no approval; that directory stays under the runs directory.
  const inRuns = containsPath(output, parent);
  call.recordAction({ kind: "write", path: parent }, inRuns
    ? { decision: "allowed", ruleId: "MCP-VERIFY-RUN-DIR", reason: "verify rerun directory under the runs directory" }
    : { decision: "denied", ruleId: "MCP-VERIFY-RUN-DIR", reason: `runsDir must stay inside ${output}` });
  const receipt = scopedPath(call, "receipt", args.receipt, [output], "file");
  const contractPath = scopedPath(call, "contract", args.contract, [base, output], "file");
  const candidate = scopedPath(call, "candidate", args.candidate, [base], "dir");
  const registry = call.ctx.registry;
  try {
    const l = loadContract(contractPath);
    const r = await runVerify({
      receiptPath: receipt,
      contract: l.contract,
      contractDigest: l.digest,
      contractPath,
      candidateDir: candidate,
      root: base,
      runsDir: parent,
      runId: call.ctx.nextRunId(),
      registry: () => registry,
      cliArgv: rewaCliArgv(),
    });
    return { ...r, status: "ok" };
  } catch (e) {
    if (e instanceof CheckUsageError || e instanceof ContractError) return usageResult(e);
    throw e;
  } finally {
    registry.disposeAll();
  }
};

const evidenceShow: Handler<"evidence_show"> = async (call, args) => {
  const output = resolve(call.ctx.runsDir);
  const run = scopedPath(call, "run", args.run, [output, resolve(call.ctx.cwd)], "dir");
  const file = call.read(join(run, "groups.json"));
  if (!isFile(file)) throw notFound([{ field: "run", message: `no groups.json in ${run}` }]);
  const groups = readJson(file, "run") as EvidenceGroups;
  const group = Object.hasOwn(groups, args.id) ? groups[args.id] : undefined;
  if (group === undefined) throw notFound([{ field: "id", message: `no evidence ${args.id} in ${run}` }]);
  const page = args.page ?? 1;
  const p = evidencePage(args.id, group, page, run.split(/[\\/]/).pop() ?? "", args.pageSize);
  if (page > p.pages) throw invalid([{ field: "page", message: `page ${page} is past the last page ${p.pages}` }]);
  return {
    status: "ok",
    ...p,
    ...(page < p.pages ? { next: { tool: "evidence_show", arguments: { ...args, page: page + 1 } } } : {}),
  };
};

const selftestTool: Handler<"selftest"> = async (call) => {
  const { approved, cwd, runsDir } = call.ctx;
  const output = resolve(runsDir);
  const parent = join(output, "selftest");
  const guard = new Guard({ sourceDir: cwd, sandboxDir: output, allowedHosts: [], approved, dryRun: false });
  call.propose(guard, { kind: "write", path: parent });
  const r = await runSelftest(() => undefined, parent);
  return {
    status: "ok",
    decision: r.decision,
    exitCode: r.exitCode,
    caught: r.plants.filter((p) => p.caught === true).length,
    plants: r.plants.map((p) => ({ plant: p.plant, expected: p.expected, observed: p.observed, caught: p.caught, ms: p.ms })),
  };
};

/** Failed app cases returned inline by app_replay; the rest are in the report file. */
const APP_WITNESSES = 5;

const appReplayTool: Handler<"app_replay"> = async (call, args) => {
  const { approved, cwd, runsDir } = call.ctx;
  const base = resolve(cwd);
  const output = resolve(runsDir);
  const parent = join(output, "rewa-app");
  const guard = new Guard({ sourceDir: cwd, sandboxDir: output, allowedHosts: [], approved, dryRun: false });
  call.propose(guard, { kind: "write", path: parent });
  const config = scopedPath(call, "config", args.config, [base], "file");
  const recorded = args.recorded === undefined ? undefined : scopedPath(call, "recorded", args.recorded, [base], "dir");
  try {
    const r = await replayApp({ configPath: config, ...(recorded === undefined ? {} : { recorded }), runsDir: parent, runId: call.ctx.nextRunId() });
    const failed = r.cases.filter((c) => c.status === "failed");
    return {
      status: "ok",
      decision: r.decision,
      exitCode: r.exitCode,
      ...(r.reason === undefined ? {} : { reason: r.reason }),
      total: r.total,
      passed: r.passed,
      failed: r.failed,
      witnessCount: failed.length,
      witnesses: failed.slice(0, APP_WITNESSES).map((c) => ({ case: c.name, differences: c.differences.length, field: c.differences[0]?.field, witness: c.differences[0]?.witness })),
      run: r.runDir,
      report: r.reportFile,
      ...(r.receiptFile === undefined ? {} : { receipt: r.receiptFile }),
      ms: r.ms,
    };
  } catch (e) {
    if (e instanceof AppUsageError) return usageResult(e);
    if (e instanceof AppRefusal) return { status: "ok", decision: "incomplete", exitCode: 3, reason: e.message };
    throw e;
  }
};

const HANDLERS: { [N in ToolName]: Handler<N> } = {
  doctor: async (_call, args) => {
    const report = await doctorReport({ ...(args.task === undefined ? {} : { task: args.task }), home: homedir(), env: process.env, platform: process.platform });
    return { status: "ok", ...report, exitCode: report.ok ? 0 : DOCTOR_MISSING };
  },
  selftest: selftestTool,
  app_replay: appReplayTool,
  check: checkTool,
  verify: verifyTool,
  evidence_show: evidenceShow,
  list_pairs: listPairs,
  plan,
  record: recordTool,
  replay: replayTool,
  fuzz: fuzzTool,
  gate: gateTool,
  parity_report: parityReport,
  audit_verify: auditVerify,
  evidence_check: evidenceCheck,
  review: reviewTool,
  guard: guardTool,
  project: projectTool,
  handoff: async (_call, args) => {
    try {
      return {status:"ok", ...handoff(args.source, args.evidence === undefined ? undefined : JSON.parse(args.evidence))};
    } catch {
      throw invalid([{ field:"handoff", message:"Use the supported C# template and one optional Evidence record." }]);
    }
  },
};

/** Validates and runs one tool call. Never throws: every failure is a result. */
export async function runTool(ctx: ToolContext, name: string, args: unknown): Promise<ToolOutcome> {
  const ignoredApprovalFields = approvalFields(args);
  if (!isToolName(name)) {
    return {
      result: { status: "not found", tool: name, errors: [{ field: "name", message: `unknown tool "${name}". Tools: ${TOOL_NAMES.join(", ")}` }] },
      actions: [],
      ignoredApprovalFields,
    };
  }
  const v = validateArgs(name, args);
  if (!v.ok) return { result: { status: "invalid arguments", tool: name, errors: v.errors }, actions: [], ignoredApprovalFields };
  const call = new Call(ctx);
  try {
    const handler = HANDLERS[name] as Handler<ToolName>;
    const out = await handler(call, v.value);
    return { result: { ...out, tool: name }, actions: call.actions, ignoredApprovalFields };
  } catch (e) {
    if (e instanceof Stop) return { result: { ...e.result, tool: name }, actions: call.actions, ignoredApprovalFields };
    return { result: { status: "error", tool: name, message: (e as Error).message ?? String(e) }, actions: call.actions, ignoredApprovalFields };
  }
}
