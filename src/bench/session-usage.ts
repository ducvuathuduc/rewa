/**
 * Token usage of the sub-agent sessions an arm starts (for example the writers,
 * scout and reviewer of `rewa rewrite`).
 *
 * The coding agent reports its own session on stdout (`turn.completed.usage`),
 * but sub-agents run in sessions of their own and write their usage to the
 * arm's session directory instead. This module reads those session files and
 * adds their usage to the main session's, so the total is not under-counted.
 *
 * Formats understood, each line one JSON object:
 *   - Codex rollout files (`sessions/.../rollout-*.jsonl`): `session_meta` with
 *     the session id, and `token_count` events with `total_token_usage` (the
 *     last one is the session total) or `last_token_usage` (summed).
 *   - Codex event streams (`codex exec --json`): `turn.completed` with `usage`.
 *   - Claude Code transcripts: `message.usage` on each assistant message.
 *
 * A field that any included session leaves out is "not reported" in the sum.
 * A session file with no usage record is skipped, never counted as zero.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { CodexUsage } from "./codex-driver.js";

const NOT_REPORTED = "not reported" as const;
type UsageField = keyof CodexUsage;
const USAGE_FIELDS: readonly UsageField[] = ["input_tokens", "cached_input_tokens", "output_tokens", "reasoning_output_tokens"];
const MAX_SESSION_FILE_BYTES = 64 * 1024 * 1024;
const MAX_SESSION_DEPTH = 12;

export type SessionFormat = "codex-rollout" | "codex-events" | "claude-transcript";

export interface SessionUsage {
  /** Path of the session file. */
  file: string;
  /** Session id when the file names one. */
  sessionId?: string;
  /** Usage reported by the session. */
  usage: CodexUsage;
  /** Numeric usage fields outside CodexUsage (for example cache_write_input_tokens). */
  otherUsage: Record<string, number>;
  /** Format the file was read as. */
  format: SessionFormat;
}

export interface ParsedSessionUsage {
  sessionId?: string;
  usage: CodexUsage;
  otherUsage: Record<string, number>;
  /** True when the file held at least one usage record. */
  hasUsage: boolean;
  format: SessionFormat;
}

interface PartialUsage {
  fields: Partial<Record<UsageField, number>>;
  missing: Set<UsageField>;
  other: Record<string, number>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function emptyPartial(): PartialUsage {
  return { fields: {}, missing: new Set<UsageField>(), other: {} };
}

/** One usage record as a partial usage; undefined when it holds no numeric usage field. */
function readPartial(raw: unknown): PartialUsage | undefined {
  if (!isRecord(raw)) return undefined;
  const out = emptyPartial();
  let found = false;
  for (const f of USAGE_FIELDS) {
    const v = raw[f];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out.fields[f] = v;
      found = true;
    } else {
      out.missing.add(f);
    }
  }
  for (const [k, v] of Object.entries(raw)) {
    if ((USAGE_FIELDS as readonly string[]).includes(k) || typeof v !== "number" || !Number.isFinite(v) || v < 0) continue;
    out.other[k] = v;
  }
  return found ? out : undefined;
}

function addRecord(target: PartialUsage, raw: unknown): boolean {
  const one = readPartial(raw);
  if (one === undefined) return false;
  for (const f of USAGE_FIELDS) {
    const v = one.fields[f];
    if (v !== undefined) target.fields[f] = (target.fields[f] ?? 0) + v;
    else target.missing.add(f);
  }
  for (const [k, v] of Object.entries(one.other)) target.other[k] = (target.other[k] ?? 0) + v;
  return true;
}

function finishPartial(p: PartialUsage, hasUsage: boolean): { usage: CodexUsage; otherUsage: Record<string, number> } {
  const usage = {} as CodexUsage;
  for (const f of USAGE_FIELDS) {
    const v = p.fields[f];
    usage[f] = !hasUsage || p.missing.has(f) || v === undefined ? NOT_REPORTED : v;
  }
  return { usage, otherUsage: p.other };
}

function sessionIdOf(e: Record<string, unknown>): string | undefined {
  for (const key of ["session_id", "thread_id", "sessionId"]) {
    if (typeof e[key] === "string" && e[key] !== "") return e[key] as string;
  }
  const payload = isRecord(e.payload) ? e.payload : undefined;
  if (payload !== undefined) {
    for (const key of ["id", "session_id", "thread_id"]) {
      if (typeof payload[key] === "string" && payload[key] !== "") return payload[key] as string;
    }
  }
  const message = isRecord(e.message) ? e.message : undefined;
  if (message !== undefined && typeof message.session_id === "string" && message.session_id !== "") return message.session_id;
  return undefined;
}

/** Reads one session file's text and returns its usage. Never throws on bad lines. */
export function parseSessionUsage(text: string): ParsedSessionUsage {
  let sessionId: string | undefined;
  let sawRollout = false;
  let sawEvents = false;
  let sawClaude = false;
  let total: PartialUsage | undefined;
  const last = emptyPartial();
  let hasLast = false;
  const events = emptyPartial();
  let hasEvents = false;
  const claude = emptyPartial();
  let hasClaude = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    sessionId ??= sessionIdOf(parsed);
    const payload = isRecord(parsed.payload) ? parsed.payload : undefined;

    if (parsed.type === "session_meta" || payload?.type === "session_meta") {
      sawRollout = true;
      continue;
    }
    if (payload?.type === "token_count") {
      sawRollout = true;
      const info = isRecord(payload.info) ? payload.info : undefined;
      if (info !== undefined) {
        // total_token_usage is cumulative for the session: the last one wins.
        const nextTotal = readPartial(info.total_token_usage);
        if (nextTotal !== undefined) total = nextTotal;
        else if (addRecord(last, info.last_token_usage)) hasLast = true;
      }
      continue;
    }
    if (parsed.type === "turn.completed") {
      sawEvents = true;
      if (addRecord(events, parsed.usage)) hasEvents = true;
      continue;
    }
    const message = isRecord(parsed.message) ? parsed.message : undefined;
    const messageUsage = message !== undefined && isRecord(message.usage) ? message.usage : undefined;
    if (messageUsage !== undefined) {
      sawClaude = true;
      const input = typeof messageUsage.input_tokens === "number" && Number.isFinite(messageUsage.input_tokens) ? messageUsage.input_tokens : 0;
      const read = typeof messageUsage.cache_read_input_tokens === "number" && Number.isFinite(messageUsage.cache_read_input_tokens) ? messageUsage.cache_read_input_tokens : 0;
      const created = typeof messageUsage.cache_creation_input_tokens === "number" && Number.isFinite(messageUsage.cache_creation_input_tokens) ? messageUsage.cache_creation_input_tokens : 0;
      const output = typeof messageUsage.output_tokens === "number" && Number.isFinite(messageUsage.output_tokens) ? messageUsage.output_tokens : 0;
      const reasoning = typeof messageUsage.reasoning_output_tokens === "number" && Number.isFinite(messageUsage.reasoning_output_tokens) ? messageUsage.reasoning_output_tokens : 0;
      // Claude's input_tokens excludes cached input; our input_tokens includes it.
      addRecord(claude, {
        input_tokens: input + read,
        cached_input_tokens: read,
        output_tokens: output,
        reasoning_output_tokens: reasoning,
        ...(created > 0 ? { cache_write_input_tokens: created } : {}),
      });
      hasClaude = true;
    }
  }

  if (total !== undefined) {
    return { sessionId, ...finishPartial(total, true), hasUsage: true, format: "codex-rollout" };
  }
  if (hasEvents) {
    return { sessionId, ...finishPartial(events, true), hasUsage: true, format: "codex-events" };
  }
  if (hasLast) {
    return { sessionId, ...finishPartial(last, true), hasUsage: true, format: "codex-rollout" };
  }
  if (hasClaude) {
    return { sessionId, ...finishPartial(claude, true), hasUsage: true, format: "claude-transcript" };
  }
  const format: SessionFormat = sawRollout ? "codex-rollout" : sawEvents ? "codex-events" : sawClaude ? "claude-transcript" : "codex-rollout";
  return { sessionId, ...finishPartial(emptyPartial(), false), hasUsage: false, format };
}

function jsonlFiles(root: string): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number): void => {
    if (depth > MAX_SESSION_DEPTH) return;
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      const file = join(dir, name);
      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(file);
      } catch {
        continue;
      }
      if (stat.isDirectory()) visit(file, depth + 1);
      else if (stat.isFile() && name.endsWith(".jsonl") && stat.size <= MAX_SESSION_FILE_BYTES) out.push(file);
    }
  };
  visit(root, 0);
  return out;
}

export interface CollectSubagentOptions {
  /** Session ids to leave out (the main session's thread id). */
  excludeSessionIds?: readonly string[];
  /** Session files to leave out. */
  excludeFiles?: readonly string[];
}

/**
 * Usage of every session file under `roots`, except the excluded main session.
 * A missing root is not an error. Files are read in sorted order.
 */
export function collectSubagentUsage(roots: readonly string[], opts: CollectSubagentOptions = {}): SessionUsage[] {
  const excludedIds = new Set((opts.excludeSessionIds ?? []).filter((id) => id !== ""));
  const excludedFiles = new Set(opts.excludeFiles ?? []);
  const out: SessionUsage[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const file of jsonlFiles(root)) {
      if (excludedFiles.has(file)) continue;
      const name = file.replace(/\\/g, "/").split("/").at(-1) ?? "";
      if ([...excludedIds].some((id) => name.includes(id))) continue;
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        continue;
      }
      const parsed = parseSessionUsage(text);
      if (!parsed.hasUsage) continue;
      if (parsed.sessionId !== undefined && excludedIds.has(parsed.sessionId)) continue;
      const entry: SessionUsage = { file, usage: parsed.usage, otherUsage: parsed.otherUsage, format: parsed.format };
      if (parsed.sessionId !== undefined) entry.sessionId = parsed.sessionId;
      out.push(entry);
    }
  }
  return out;
}

export interface MergedUsage {
  usage: CodexUsage;
  otherUsage: Record<string, number>;
  /** Number of sub-agent sessions whose usage was added. */
  sessions: number;
}

/** Adds the sub-agent sessions to the main session's usage. A missing field stays "not reported". */
export function mergeUsage(
  base: { usage: CodexUsage; otherUsage: Record<string, number> },
  extras: readonly SessionUsage[],
): MergedUsage {
  if (extras.length === 0) return { usage: base.usage, otherUsage: base.otherUsage, sessions: 0 };
  const usage = {} as CodexUsage;
  for (const f of USAGE_FIELDS) {
    let total: number | typeof NOT_REPORTED = base.usage[f];
    if (total !== NOT_REPORTED) {
      for (const extra of extras) {
        const v = extra.usage[f];
        if (v === NOT_REPORTED) {
          total = NOT_REPORTED;
          break;
        }
        total += v;
      }
    }
    usage[f] = total;
  }
  const otherUsage: Record<string, number> = { ...base.otherUsage };
  for (const extra of extras) {
    for (const [k, v] of Object.entries(extra.otherUsage)) otherUsage[k] = (otherUsage[k] ?? 0) + v;
  }
  return { usage, otherUsage, sessions: extras.length };
}
