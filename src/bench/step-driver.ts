/**
 * StepCode CLI driver for the Benchmark_Harness (project benchmark).
 *
 * One call of `runStep` is one Coding_Agent run of one arm:
 *
 *   step -p "<prompt>" --mode json --no-session -C <snapshot> --no-update-check
 *     --approval-mode auto --non-interactive-approval allow --model <model>
 *     --no-skills --no-extensions --no-prompt-templates
 *     [--no-approve | --approve --skill <skillsDir>]
 *
 * with HOME and USERPROFILE set to the arm's own home directory and a child
 * environment built from the Codex driver's allowlist. The Baseline_Arm loads
 * no skills, extensions or prompt templates and does not trust project-local
 * settings. The Toolkit_Arm loads the REWA skills with `--skill` (which still
 * loads under `--no-skills`), trusts project-local files with `--approve`, and
 * its arm config registers the REWA MCP server through the existing
 * `twinport-mcp` shim.
 *
 * The prompt is one argument: several arguments become several messages.
 * Token counts come from assistant `message_end` events in the JSON stream and
 * are summed with the fields kept apart; a field missing from any assistant
 * usage is "not reported". `cost.*` is ignored: the subscription reports 0,
 * which is not a bill. The driver prepares the arm home by copying the real
 * `~/.stepcode/auth.json` into it, never writes to the real home, never logs
 * the sign-in file, and removes the copy and the arm home in a `finally`.
 *
 * StepCode has no filesystem or network sandbox. The arm environment carries
 * no credential and no hidden-data key, but the process runs as the same OS
 * user and can read whatever that user can read on the host.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, type Dirent } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import {
  ARM_MARKER, KILL_GRACE_MS, NOT_REPORTED, RATE_LIMIT, WALL_LIMIT_MS, authTokenValues, buildChildEnv,
  type Arm, type ArmHome, type AuthSync, type CodexUsage, type FailureReason, type NotReported,
} from "./codex-driver.js";
import { benchPaths, isInside } from "./held-out.js";
import { HELDOUT_KEY_ENV } from "./held-out-vault.js";
import {
  TRANSCRIPT_REDACTION_REASON, collectKeyValues, parseDotEnv, redactTranscript, scanTranscript,
  writeRedactedTranscripts, type TranscriptFinding,
} from "./transcript-redact.js";

export const STEP_AGENT_NAME = "step";
export const STEP_HOME_DIR = ".stepcode";
export const STEP_AUTH_FILE = "auth.json";

export interface StepCommand {
  command: string;
  /** Arguments placed before the step arguments (e.g. a stub script path). */
  prefixArgs: string[];
}

/** How to start StepCode without a shell. */
export function resolveStepCommand(env: NodeJS.ProcessEnv = process.env): StepCommand {
  if (process.platform !== "win32") return { command: "step", prefixArgs: [] };
  const pathVar = env.PATH ?? env.Path ?? "";
  for (const dir of pathVar.split(delimiter)) {
    if (dir.trim() === "") continue;
    const exe = join(dir, "step.exe");
    if (existsSync(exe)) return { command: exe, prefixArgs: [] };
  }
  const fallback = join(homedir(), STEP_HOME_DIR, "bin", "step.exe");
  if (existsSync(fallback)) return { command: fallback, prefixArgs: [] };
  throw new Error("step is not on PATH (looked for step.exe)");
}

// ---------------------------------------------------------------------------
// Arm home and config

export function realStepHome(): string {
  return join(homedir(), STEP_HOME_DIR);
}

export interface StepArmHome extends ArmHome {
  /** Directory set as HOME and USERPROFILE of the arm. */
  homeDir: string;
  /** Toolkit arm: directory passed to `--skill`. */
  skillsDir?: string;
  /** Toolkit arm: MCP server name in the arm's config.toml. */
  mcpName?: string;
}

export interface StepToolkitComponents {
  /** Directory holding the REWA skill directories (each with a SKILL.md). */
  skillsDir: string;
  mcpName: string;
}

export interface StepArmConfigOptions {
  arm: Arm;
  /** Directory used as HOME and USERPROFILE of the arm. */
  homeDir: string;
  /** Required for the Toolkit_Arm, refused for the Baseline_Arm. */
  toolkit?: StepToolkitComponents;
  /** Directories the arm home must not be inside or contain (repo root, snapshots). */
  forbiddenRoots: readonly string[];
  heldOutPaths?: readonly string[];
  realHome?: string;
}

function stepConfigText(arm: Arm, toolkit: StepToolkitComponents | undefined): string {
  const header = "# Written by Twinport's Benchmark_Harness (src/bench/step-driver.ts). Per-arm StepCode home.\n";
  if (arm === "baseline" || toolkit === undefined) return header;
  const server = process.platform === "win32"
    ? `command = "cmd"\nargs = ["/c", "twinport-mcp"]\n`
    : `command = "twinport-mcp"\nargs = []\n`;
  return `${header}\n[mcp_servers.${toolkit.mcpName}]\n${server}startup_timeout_sec = 120\n`;
}

/**
 * Create the arm's StepCode home from scratch: a marker file and
 * `.stepcode/config.toml` that holds nothing for the Baseline_Arm and only the
 * REWA MCP server for the Toolkit_Arm. An existing arm home is replaced only
 * when it carries the arm marker; any other non-empty directory is refused.
 */
export function writeStepArmConfig(o: StepArmConfigOptions): StepArmHome {
  const homeDir = resolve(o.homeDir);
  const stepHome = join(homeDir, STEP_HOME_DIR);
  const realHome = resolve(o.realHome ?? realStepHome());
  const heldOut = o.heldOutPaths ?? [benchPaths().private];
  for (const root of [...o.forbiddenRoots, ...heldOut, realHome]) {
    if (isInside(root, homeDir) || isInside(homeDir, root)) throw new Error(`arm home ${homeDir} overlaps ${root}`);
  }
  if (o.arm === "baseline" && o.toolkit) throw new Error("the Baseline_Arm takes no Toolkit components");
  if (o.arm === "toolkit" && !o.toolkit) throw new Error("the Toolkit_Arm needs the REWA skills and MCP server");
  if (o.toolkit) {
    if (!/^[A-Za-z0-9_-]+$/.test(o.toolkit.mcpName)) throw new Error("invalid MCP server name");
    if (!existsSync(resolve(o.toolkit.skillsDir))) throw new Error(`REWA skills directory is missing (${resolve(o.toolkit.skillsDir)})`);
  }
  if (existsSync(homeDir) && readdirSync(homeDir).length > 0) {
    if (!existsSync(join(homeDir, ARM_MARKER))) throw new Error(`${homeDir} is not empty and is not a Twinport arm home`);
    rmSync(homeDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
  mkdirSync(stepHome, { recursive: true });
  writeFileSync(join(homeDir, ARM_MARKER), `${o.arm}\n`, "utf-8");
  writeFileSync(join(stepHome, "config.toml"), stepConfigText(o.arm, o.toolkit), "utf-8");
  const home: StepArmHome = { arm: o.arm, homeDir, codexHome: stepHome, realHome, authDigest: "" };
  if (o.toolkit) {
    home.skillsDir = resolve(o.toolkit.skillsDir);
    home.mcpName = o.toolkit.mcpName;
  }
  return home;
}

/** Copy the real StepCode sign-in file into the arm home (atomic). Never log it. */
export function copyStepAuthIn(home: StepArmHome): void {
  const src = join(home.realHome, STEP_AUTH_FILE);
  if (!existsSync(src)) throw new Error(`no ${STEP_AUTH_FILE} in the real StepCode home; run \`step login\` first`);
  const dst = join(home.codexHome, STEP_AUTH_FILE);
  mkdirSync(home.codexHome, { recursive: true });
  const tmp = `${dst}.tmp-${process.pid}`;
  copyFileSync(src, tmp);
  renameSync(tmp, dst);
  home.authDigest = createHash("sha256").update(readFileSync(dst)).digest("hex");
}

// ---------------------------------------------------------------------------
// Command line and child environment

export interface StepArgsOptions {
  arm: Arm;
  prompt: string;
  model: string;
  snapshot: string;
  skillsDir?: string;
}

/**
 * Arguments after `step` for one run. The prompt is one argument.
 *
 * The fallback for a call that would need approval is `allow`: a headless run
 * has no approver, and with `deny` every such call is blocked, which ends the
 * run at its first command. StepCode has no filesystem or network sandbox, so
 * an arm can read and write what the user can. Run the benchmark on a machine
 * whose files the agent may see.
 */
export function buildStepArgs(o: StepArgsOptions): string[] {
  if (o.arm === "baseline" && o.skillsDir !== undefined) throw new Error("the Baseline_Arm takes no Toolkit components");
  if (o.arm === "toolkit" && (o.skillsDir === undefined || o.skillsDir.trim() === "")) throw new Error("the Toolkit_Arm needs the REWA skills directory");
  if (o.model.trim() === "") throw new Error("the model must be named");
  const args = [
    "-p", o.prompt, "--mode", "json", "--no-session", "-C", o.snapshot, "--no-update-check",
    "--approval-mode", "auto", "--non-interactive-approval", "allow", "--model", o.model,
    "--no-skills", "--no-extensions", "--no-prompt-templates",
  ];
  if (o.arm === "toolkit") args.push("--approve", "--skill", o.skillsDir!);
  else args.push("--no-approve");
  return args;
}

export interface StepRpcArgsOptions {
  arm: Arm;
  snapshot: string;
  skillsDir?: string;
}

/** Arguments after `step` for the arm probe (RPC mode, no model call). */
export function buildStepRpcArgs(o: StepRpcArgsOptions): string[] {
  if (o.arm === "baseline" && o.skillsDir !== undefined) throw new Error("the Baseline_Arm takes no Toolkit components");
  if (o.arm === "toolkit" && (o.skillsDir === undefined || o.skillsDir.trim() === "")) throw new Error("the Toolkit_Arm needs the REWA skills directory");
  const args = ["--mode", "rpc", "--no-session", "--no-update-check", "-C", o.snapshot, "--no-skills", "--no-extensions", "--no-prompt-templates"];
  if (o.arm === "toolkit") args.push("--approve", "--skill", o.skillsDir!);
  else args.push("--no-approve");
  return args;
}

export interface StepChildEnvOptions {
  /** Arm home directory (HOME and USERPROFILE of the child). */
  homeDir: string;
  heldOutPaths: readonly string[];
  keyValues: readonly string[];
  extraNames?: readonly string[];
}

/**
 * The child environment: the Codex allowlist (minus key names, key values and
 * anything naming a held-out path), with no StepCode or Twinport control
 * variables, and HOME/USERPROFILE set to the arm home.
 */
export function buildStepChildEnv(parent: NodeJS.ProcessEnv, o: StepChildEnvOptions): NodeJS.ProcessEnv {
  const env = buildChildEnv(parent, { codexHome: o.homeDir, heldOutPaths: o.heldOutPaths, keyValues: o.keyValues, extraNames: o.extraNames });
  delete env.CODEX_HOME;
  delete env.HOMEDRIVE;
  delete env.HOMEPATH;
  for (const name of Object.keys(env)) {
    if (/^(?:TWINPORT_|STEP_|STEPCODE_)/i.test(name)) delete env[name];
    else if (/(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)$/i.test(name)) delete env[name];
  }
  env.HOME = o.homeDir;
  env.USERPROFILE = o.homeDir;
  return env;
}

/** Key values to redact and to scrub from the child environment: the provider
 *  keys (environment and `.env`) plus the held-out vault key. */
export function collectStepKeyValues(o: { env?: NodeJS.ProcessEnv; root?: string } = {}): string[] {
  const env = o.env ?? process.env;
  const extra: string[] = [];
  const add = (v: string | undefined) => {
    const t = (v ?? "").trim();
    if (t !== "") extra.push(t);
  };
  add(env[HELDOUT_KEY_ENV]);
  if (o.root !== undefined) {
    const p = join(o.root, ".env");
    if (existsSync(p)) add(parseDotEnv(readFileSync(p, "utf-8")).get(HELDOUT_KEY_ENV));
  }
  return collectKeyValues({ env, root: o.root, extra });
}

// ---------------------------------------------------------------------------
// JSON event stream

export type StepUsageField = "input" | "output" | "cacheRead" | "cacheWrite" | "reasoning" | "totalTokens";
export const STEP_USAGE_FIELDS: readonly StepUsageField[] = ["input", "output", "cacheRead", "cacheWrite", "reasoning", "totalTokens"];

export interface StepUsage {
  input: number | NotReported;
  output: number | NotReported;
  cacheRead: number | NotReported;
  cacheWrite: number | NotReported;
  reasoning: number | NotReported;
  totalTokens: number | NotReported;
}

export interface ParsedStepEvents {
  /** Sum over every assistant `message_end` usage; a field missing from any
   *  assistant usage (or no usage at all) is "not reported". */
  stepUsage: StepUsage;
  /** Last assistant model name the stream carried, else "not reported". */
  model: string | NotReported;
  /** Last assistant message text the stream carried, before redaction. */
  finalMessage?: string;
  sessionId?: string;
  turnsCompleted: number;
  errorEvents: number;
  /** Non-empty lines that were not JSON objects. */
  badLines: number;
  /** Number of JSON events by `type`. */
  eventCounts: Record<string, number>;
  /** Skill names the stream reported as discovered, without the `$` or `skill:` prefix. */
  discoveredSkills: string[];
  /** `step.activity` entries of kind `skill` whose resource is REWA's. */
  rewaSkillLoads: number;
  /** An error message or error event matched the rate or usage limit text. */
  rateLimitSeen: boolean;
}

export interface StepParseOptions {
  /** REWA skills directory; an activity whose resource lies inside it is REWA's. */
  rewaSkillsRoot?: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function skillNameOf(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  let s = raw.trim();
  if (s.startsWith("skill:")) s = s.slice("skill:".length);
  if (s.startsWith("$")) s = s.slice(1);
  return s === "" ? undefined : s;
}

function isRewaSkill(name: string | undefined, resourceId: string | undefined, root: string | undefined): boolean {
  if (root !== undefined && root.trim() !== "" && resourceId !== undefined) {
    const norm = (s: string) => resolve(s).replace(/\\/g, "/").toLowerCase();
    const r = norm(root);
    const res = norm(resourceId);
    if (res === r || res.startsWith(r.endsWith("/") ? r : `${r}/`)) return true;
  }
  const n = (name ?? "").toLowerCase();
  if (n === "rewa" || /^rewa[-_:]/.test(n)) return true;
  const res = (resourceId ?? "").replace(/\\/g, "/").toLowerCase();
  return /(?:^|\/)skills\/rewa[-_]/.test(res) || /\/rewa-(?:rewrite|port|gate|setup)\//.test(res);
}

function assistantText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  return parts.length === 0 ? undefined : parts.join("\n");
}

export function parseStepEvents(stdout: string, o: StepParseOptions = {}): ParsedStepEvents {
  const sums: Record<StepUsageField, number> = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0 };
  const missing = new Set<StepUsageField>();
  let usageMessages = 0;
  let model: string | undefined;
  let finalMessage: string | undefined;
  let sessionId: string | undefined;
  let turnsCompleted = 0;
  let errorEvents = 0;
  let badLines = 0;
  let rateLimitSeen = false;
  const eventCounts: Record<string, number> = {};
  const discoveredSkills: string[] = [];
  const seenSkills = new Set<string>();
  let rewaSkillLoads = 0;
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "") continue;
    let ev: unknown;
    try {
      ev = JSON.parse(line);
    } catch {
      badLines++;
      continue;
    }
    if (!isRecord(ev)) {
      badLines++;
      continue;
    }
    const type = typeof ev.type === "string" ? ev.type : "(none)";
    eventCounts[type] = (eventCounts[type] ?? 0) + 1;
    if (type === "session" && typeof ev.id === "string" && ev.id !== "") sessionId = ev.id;
    if (type === "turn_end") turnsCompleted++;
    if (type === "entry_appended") {
      const entry = isRecord(ev.entry) ? ev.entry : undefined;
      if (entry !== undefined && entry.type === "custom" && entry.customType === "step.activity") {
        const data = isRecord(entry.data) ? entry.data : undefined;
        if (data !== undefined && data.kind === "skill") {
          const name = skillNameOf(data.name);
          const resourceId = typeof data.resourceId === "string" ? data.resourceId : undefined;
          if (name !== undefined && !seenSkills.has(name)) {
            seenSkills.add(name);
            discoveredSkills.push(name);
          }
          if (isRewaSkill(name, resourceId, o.rewaSkillsRoot)) rewaSkillLoads++;
        }
      }
    }
    if (type === "message_end") {
      const message = isRecord(ev.message) ? ev.message : undefined;
      if (message !== undefined && message.role === "assistant") {
        if (typeof message.model === "string" && message.model.trim() !== "") model = message.model.trim();
        const text = assistantText(message.content);
        if (text !== undefined) finalMessage = text;
        const usage = isRecord(message.usage) ? message.usage : undefined;
        if (usage !== undefined) {
          usageMessages++;
          for (const f of STEP_USAGE_FIELDS) {
            const v = usage[f];
            if (typeof v === "number" && Number.isFinite(v) && v >= 0) sums[f] += v;
            else missing.add(f);
          }
        }
        if (message.stopReason === "error" || (typeof message.errorMessage === "string" && message.errorMessage.trim() !== "")) {
          errorEvents++;
          if (typeof message.errorMessage === "string" && RATE_LIMIT.test(message.errorMessage)) rateLimitSeen = true;
        }
      }
    }
    if (type === "error") {
      errorEvents++;
      if (typeof ev.message === "string" && RATE_LIMIT.test(ev.message)) rateLimitSeen = true;
    }
    if (type === "auto_retry_end" && ev.success === false) {
      errorEvents++;
      if (typeof ev.finalError === "string" && RATE_LIMIT.test(ev.finalError)) rateLimitSeen = true;
    }
  }
  const stepUsage = {} as StepUsage;
  for (const f of STEP_USAGE_FIELDS) stepUsage[f] = usageMessages === 0 || missing.has(f) ? NOT_REPORTED : sums[f];
  const parsed: ParsedStepEvents = {
    stepUsage, model: model ?? NOT_REPORTED, turnsCompleted, errorEvents, badLines, eventCounts,
    discoveredSkills, rewaSkillLoads, rateLimitSeen,
  };
  if (finalMessage !== undefined) parsed.finalMessage = finalMessage;
  if (sessionId !== undefined) parsed.sessionId = sessionId;
  return parsed;
}

/** Maps the StepCode usage sums onto the harness's Codex-shaped usage fields.
 *  `input_tokens` includes cached input, as the cost estimate expects. */
export function mapStepUsage(s: StepUsage): { usage: CodexUsage; otherUsage: Record<string, number> } {
  const inputTokens = s.input !== NOT_REPORTED && s.cacheRead !== NOT_REPORTED ? s.input + s.cacheRead : NOT_REPORTED;
  const usage: CodexUsage = {
    input_tokens: inputTokens,
    cached_input_tokens: s.cacheRead,
    output_tokens: s.output,
    reasoning_output_tokens: s.reasoning,
  };
  const otherUsage: Record<string, number> = {};
  if (s.cacheWrite !== NOT_REPORTED) otherUsage.cache_write_input_tokens = s.cacheWrite;
  if (s.totalTokens !== NOT_REPORTED) otherUsage.total_tokens = s.totalTokens;
  return { usage, otherUsage };
}

// ---------------------------------------------------------------------------
// MCP invocation counting

/** Counts REWA MCP tool calls logged under a gate directory: `tool_call`
 *  entries of the real server's session audit logs, plus lines of a stub
 *  shim's `mcp-invocations.jsonl`. */
export function countRewaMcpCalls(gateRunsDir: string | undefined): number {
  if (gateRunsDir === undefined || !existsSync(gateRunsDir)) return 0;
  let count = 0;
  const visit = (dir: string, depth: number): void => {
    if (depth > 8) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name === "mcp-invocations.jsonl") {
        try {
          count += readFileSync(full, "utf8").split(/\r?\n/).filter((line) => line.trim() !== "").length;
        } catch {
          /* unreadable log */
        }
      } else if (entry.name === "audit.jsonl") {
        try {
          for (const raw of readFileSync(full, "utf8").split(/\r?\n/)) {
            const line = raw.trim();
            if (line === "") continue;
            try {
              const ev: unknown = JSON.parse(line);
              if (isRecord(ev) && ev.type === "tool_call") count++;
            } catch {
              /* bad line */
            }
          }
        } catch {
          /* unreadable log */
        }
      }
    }
  };
  visit(gateRunsDir, 0);
  return count;
}

// ---------------------------------------------------------------------------
// Process tree stop

function killTree(pid: number): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, timeout: KILL_GRACE_MS });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// One run

export interface RunStepOptions {
  taskId: string;
  arm: Arm;
  prompt: string;
  model: string;
  reasoningEffort: string;
  /** The task's working-tree snapshot (`-C`). */
  snapshot: string;
  armHome: StepArmHome;
  /** Directory the redacted transcripts go to; omitted -> none written. */
  transcriptDir?: string;
  /** Default: the bench home's private directory. */
  heldOutPaths?: readonly string[];
  /** Default: collectStepKeyValues over the env and `.env`, plus the copied auth tokens. */
  keyValues?: readonly string[];
  repoRoot?: string;
  wallLimitMs?: number;
  killGraceMs?: number;
  step?: StepCommand;
  env?: NodeJS.ProcessEnv;
  extraEnvNames?: readonly string[];
  runId?: string;
  /** Test hook passed to writeRedactedTranscripts. */
  redactFn?: (text: string, keys: readonly string[]) => string;
  now?: () => Date;
  /** Called with the StepCode process id right after it starts. */
  onSpawn?: (pid: number) => void;
}

export interface StepRunResult {
  runId: string;
  taskId: string;
  arm: Arm;
  agent: typeof STEP_AGENT_NAME;
  requestedModel: string;
  /** Provider-returned model name, or "not reported". */
  returnedModel: string | NotReported;
  reasoningEffort: string;
  /** UTC, to the second. */
  startedAt: string;
  endedAt: string;
  durationMs: number;
  exitCode: number | null;
  signal: string | null;
  status: "completed" | "failed";
  reason?: FailureReason;
  timedOut: boolean;
  /** Milliseconds from the wall limit to the driver's return (timed-out runs). */
  stopAfterLimitMs?: number;
  /** Harness-shaped usage: input_tokens includes cached input. */
  usage: CodexUsage;
  /** StepCode usage sums, each field kept apart. */
  stepUsage: StepUsage;
  otherUsage: Record<string, number>;
  subagentSessions: number;
  turnsCompleted: number;
  errorEvents: number;
  /** The agent's last message text, redacted, when the stream carried one. */
  finalMessage?: string;
  /** File the redacted final message was saved to, when a transcript directory was given. */
  finalMessagePath?: string;
  transcripts: string[];
  redactionFindings: TranscriptFinding[];
  authSync: AuthSync;
  args: string[];
  /** The event stream or stderr reported a rate or usage limit. */
  rateLimited: boolean;
  /** Skill names the run reported as discovered. */
  discoveredSkills: string[];
  /** REWA skill activity entries in the run's event stream. */
  rewaSkillLoads: number;
  /** Number of JSON events by type. */
  eventCounts: Record<string, number>;
  sessionId?: string;
}

const utcSecond = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

function containsPath(value: string, p: string): boolean {
  const norm = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s).replace(/\\/g, "/");
  const needle = norm(resolve(p));
  return needle !== "" && norm(value).includes(needle);
}

function assertNoHeldOut(o: RunStepOptions, heldOut: readonly string[]): void {
  for (const p of heldOut) {
    for (const [label, dir] of [["snapshot", o.snapshot], ["arm home", o.armHome.homeDir]] as const) {
      if (isInside(p, dir) || isInside(dir, p)) throw new Error(`${label} ${dir} overlaps the held-out directory`);
    }
    if (containsPath(o.prompt, p)) throw new Error("the prompt names the held-out directory");
  }
}

export async function runStep(o: RunStepOptions): Promise<StepRunResult> {
  const now = o.now ?? (() => new Date());
  const wallLimitMs = o.wallLimitMs ?? WALL_LIMIT_MS;
  const killGraceMs = o.killGraceMs ?? KILL_GRACE_MS;
  const heldOut = o.heldOutPaths ?? [benchPaths().private];
  if (!isAbsolute(o.snapshot)) throw new Error("snapshot must be an absolute path");
  assertNoHeldOut(o, heldOut);
  const homeDir = resolve(o.armHome.homeDir);
  const stepHome = o.armHome.codexHome;
  const realHome = resolve(o.armHome.realHome);
  if (isInside(realHome, homeDir) || isInside(homeDir, realHome)) throw new Error("arm home overlaps the real StepCode home");
  if (existsSync(homeDir) && readdirSync(homeDir).length > 0) {
    if (!existsSync(join(homeDir, ARM_MARKER))) throw new Error(`${homeDir} is not empty and is not a Twinport arm home`);
  } else {
    mkdirSync(stepHome, { recursive: true });
    writeFileSync(join(homeDir, ARM_MARKER), `${o.arm}\n`, "utf-8");
  }
  if (!existsSync(join(stepHome, "config.toml")) && o.arm === "toolkit" && o.armHome.skillsDir !== undefined) {
    writeFileSync(join(stepHome, "config.toml"), stepConfigText(o.arm, { skillsDir: o.armHome.skillsDir, mcpName: o.armHome.mcpName ?? "rewa" }), "utf-8");
  }
  const runId = o.runId ?? randomUUID();
  const parentEnv = o.env ?? process.env;

  try {
    copyStepAuthIn(o.armHome);
    const keys = [
      ...(o.keyValues ?? collectStepKeyValues({ env: parentEnv, root: o.repoRoot })),
      ...authTokenValues(join(stepHome, STEP_AUTH_FILE)),
    ];
    const args = buildStepArgs({
      arm: o.arm, prompt: o.prompt, model: o.model, snapshot: o.snapshot,
      ...(o.arm === "toolkit" ? { skillsDir: o.armHome.skillsDir } : {}),
    });
    const env = buildStepChildEnv(parentEnv, { homeDir, heldOutPaths: heldOut, keyValues: keys, extraNames: o.extraEnvNames });
    const started = now();
    const t0 = Date.now();
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let spawnError = false;
    let timedOut = false;
    let limitAt = 0;
    let exitCode: number | null = null;
    let signal: string | null = null;

    await new Promise<void>((done) => {
      let finished = false;
      const timers: NodeJS.Timeout[] = [];
      const finish = () => {
        if (finished) return;
        finished = true;
        for (const t of timers) clearTimeout(t);
        done();
      };
      let child: ReturnType<typeof spawn>;
      try {
        const cmd = o.step ?? resolveStepCommand(parentEnv);
        child = spawn(cmd.command, [...cmd.prefixArgs, ...args], {
          cwd: o.snapshot,
          env,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          detached: process.platform !== "win32",
        });
      } catch {
        spawnError = true;
        finish();
        return;
      }
      child.stdout?.on("data", (b: Buffer) => out.push(b));
      if (child.pid !== undefined) o.onSpawn?.(child.pid);
      child.stderr?.on("data", (b: Buffer) => err.push(b));
      child.on("error", () => {
        spawnError = true;
        finish();
      });
      child.on("exit", (code, sig) => {
        exitCode = code;
        signal = sig;
        timers.push(setTimeout(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish();
        }, timedOut ? Math.max(0, killGraceMs - (Date.now() - limitAt)) : 2_000));
      });
      child.on("close", finish);
      child.stdin?.on("error", () => {});
      child.stdin?.end();
      timers.push(
        setTimeout(() => {
          timedOut = true;
          limitAt = Date.now();
          if (child.pid !== undefined) killTree(child.pid);
          timers.push(setTimeout(() => {
            child.stdout?.destroy();
            child.stderr?.destroy();
            finish();
          }, Math.max(0, killGraceMs - (Date.now() - limitAt) - 250)));
        }, wallLimitMs),
      );
    });

    const ended = now();
    const durationMs = Date.now() - t0;
    const stopAfterLimitMs = timedOut ? Date.now() - limitAt : undefined;
    const stdout = Buffer.concat(out).toString("utf-8");
    const stderr = Buffer.concat(err).toString("utf-8");
    const parsed = parseStepEvents(stdout, o.arm === "toolkit" && o.armHome.skillsDir !== undefined ? { rewaSkillsRoot: o.armHome.skillsDir } : {});

    let reason: FailureReason | undefined;
    if (spawnError) reason = "failed to start";
    else if (timedOut) reason = "wall-time limit";
    else if (signal !== null) reason = "crashed";
    else if (exitCode !== 0) reason = "non-zero exit";

    const redactFn = o.redactFn ?? redactTranscript;
    let finalMessage: string | undefined;
    let finalMessagePath: string | undefined;
    let transcripts: string[] = [];
    let redactionFindings: TranscriptFinding[] = [];
    if (parsed.finalMessage !== undefined) {
      try {
        const redacted = redactFn(parsed.finalMessage, keys);
        const findings = scanTranscript("final-message", redacted, keys);
        if (findings.length > 0) {
          reason = TRANSCRIPT_REDACTION_REASON;
          redactionFindings = findings;
        } else finalMessage = redacted;
      } catch {
        reason = TRANSCRIPT_REDACTION_REASON;
      }
    }
    if (o.transcriptDir !== undefined && reason !== TRANSCRIPT_REDACTION_REASON) {
      const finalPath = join(o.transcriptDir, `${runId}.final-message.txt`);
      const w = writeRedactedTranscripts(
        [
          { path: join(o.transcriptDir, `${runId}.jsonl`), text: stdout },
          { path: join(o.transcriptDir, `${runId}.stderr.txt`), text: stderr },
          ...(parsed.finalMessage === undefined ? [] : [{ path: finalPath, text: parsed.finalMessage }]),
        ],
        keys,
        { redactFn: o.redactFn },
      );
      if (w.ok) {
        finalMessagePath = w.paths.find((p) => p === finalPath);
        transcripts = w.paths.filter((p) => p !== finalPath);
      } else {
        reason = w.reason;
        redactionFindings = w.findings;
      }
    }

    const mapped = mapStepUsage(parsed.stepUsage);
    const result: StepRunResult = {
      runId,
      taskId: o.taskId,
      arm: o.arm,
      agent: STEP_AGENT_NAME,
      requestedModel: o.model,
      returnedModel: parsed.model,
      reasoningEffort: o.reasoningEffort,
      startedAt: utcSecond(started),
      endedAt: utcSecond(ended),
      durationMs,
      exitCode,
      signal,
      status: reason === undefined ? "completed" : "failed",
      reason,
      timedOut,
      usage: mapped.usage,
      stepUsage: parsed.stepUsage,
      otherUsage: mapped.otherUsage,
      subagentSessions: 0,
      turnsCompleted: parsed.turnsCompleted,
      errorEvents: parsed.errorEvents,
      transcripts,
      redactionFindings,
      authSync: "unchanged",
      // The prompt is already recorded by digest; keep it out of the ledger.
      args: args.map((a, i) => (i === 1 && a === o.prompt ? "<prompt>" : a)),
      rateLimited: RATE_LIMIT.test(stderr) || parsed.rateLimitSeen,
      discoveredSkills: parsed.discoveredSkills,
      rewaSkillLoads: parsed.rewaSkillLoads,
      eventCounts: parsed.eventCounts,
    };
    if (stopAfterLimitMs !== undefined) result.stopAfterLimitMs = stopAfterLimitMs;
    if (finalMessage !== undefined) result.finalMessage = finalMessage;
    if (finalMessagePath !== undefined) result.finalMessagePath = finalMessagePath;
    if (parsed.sessionId !== undefined) result.sessionId = parsed.sessionId;
    return result;
  } finally {
    try {
      rmSync(join(stepHome, STEP_AUTH_FILE), { force: true });
    } catch {
      /* the home may already be gone */
    }
    try {
      rmSync(homeDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    } catch {
      /* best effort */
    }
  }
}
