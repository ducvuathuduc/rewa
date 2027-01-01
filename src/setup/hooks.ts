import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { removeTemp } from "../temp.js";
import type { CommandSpec } from "../toolkit-cli/command.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { withLocalPaths } from "./launch.js";
import { homeOf, isTrusted, projectKey } from "./trust.js";
import type { SetupContext, Target } from "./installer.js";

const CLIENTS = ["claude-code", "codex", "cursor", "gemini-cli", "kiro"] as const;
type Client = (typeof CLIENTS)[number];
type Event = "post-edit" | "stop";
type Suite = "date" | "escape";
/** What the hook checks: a bundled suite on port/, or an owner-pinned rewa.project/1 manifest. */
export type HookMode = { suite: Suite } | { manifest: string; sha256: string };
type Review = { decision: string; receipt?: string; verified?: boolean; reason?: string };
type Reviewer = (extra: string[]) => Review;
const clients: readonly string[] = CLIENTS;
export const supportsHooks = (client: string): client is Client => clients.includes(client);

/** Every command REWA writes into a hook file ends with this argument, so merge and undo find REWA's handlers. */
export const HOOK_MARKER = "rewa-hook";
/** The opt-in file `setup --hooks` writes; the plugin Stop hook runs only when it exists and the user allowed the project. */
export const HOOK_CONFIG = join(".rewa", "hook.json");
/** Hook runs live here and are deleted when the hook returns. */
export const HOOK_RUNS = join(".rewa", "hook-runs");

const SAFE_TOKEN = /^[A-Za-z0-9._/@=:+-]+$/;
const SHA256 = /^[0-9a-f]{64}$/;

/** `rewa-agents@<exact version>` from this package's own package.json. */
export function packageSpec(): string {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { name: string; version: string };
  return pkg.name + "@" + pkg.version;
}

function modeArgs(mode: HookMode): string[] {
  return "suite" in mode ? ["--suite", mode.suite] : ["--manifest", mode.manifest, "--sha256", mode.sha256];
}

/**
 * The argv a project hook runs: `npx -y rewa-agents@<version> hook ...`. It
 * holds no absolute path and no machine path, so the hook file can be shared;
 * the hook takes the project from the client's payload or its working directory.
 */
export function hookArgv(client: Client, event: Event, mode: HookMode, spec = packageSpec()): string[] {
  const argv = ["npx", "-y", spec, "hook", "--client", client, "--event", event, ...modeArgs(mode)];
  for (const token of argv) if (!SAFE_TOKEN.test(token)) throw new Error("unsafe hook argument: " + token);
  return argv;
}

/**
 * One fixed shell expression that works in cmd, PowerShell and POSIX shells.
 * The argv is base64 encoded so no argument becomes shell syntax. On Windows
 * `npx` is a .cmd shim, so it is spawned through the shell; every token was
 * checked against SAFE_TOKEN first. The trailing marker lets setup find REWA's
 * handler in a shared hooks array.
 */
export function shellCommand(argv: readonly string[]): string {
  const data = Buffer.from(JSON.stringify(argv), "utf8").toString("base64");
  const program = "const a=JSON.parse(Buffer.from('" + data
    + "','base64')); const r=require('node:child_process').spawnSync(a[0],a.slice(1),{stdio:'inherit',shell:process.platform==='win32'}); process.exitCode=r.status===null?1:r.status";
  return 'node -e "' + program + '" ' + HOOK_MARKER;
}

const writeMatcher = "Write|Edit|MultiEdit|apply_patch";

/** The relative, safe manifest path for a project hook, or a usage error. */
export function projectManifest(ctx: SetupContext, file: string, sha256: string): { manifest: string; sha256: string } {
  if (!SHA256.test(sha256)) throw new CliStop(2, "--hook-sha256 must be the 64 lowercase hexadecimal characters of the manifest SHA-256.", true);
  const absolute = resolve(ctx.cwd, file);
  const rel = relative(ctx.cwd, absolute).split(sep).join("/");
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || !SAFE_TOKEN.test(rel)) {
    throw new CliStop(2, "--hook-manifest must be a file inside the project whose path uses letters, digits, '.', '_', '-' and '/'.", true);
  }
  if (!existsSync(absolute)) throw new CliStop(2, "--hook-manifest " + rel + " does not exist.", true);
  return { manifest: rel, sha256 };
}

export function hookTargets(ctx: SetupContext, client: Client, mode: HookMode): Target[] {
  const id = client;
  const after = shellCommand(hookArgv(client, "post-edit", mode));
  const stop = shellCommand(hookArgv(client, "stop", mode));
  const handler = (text: string, timeout: number) => ({ type: "command", command: text, timeout });
  const optIn: Target = {
    id, file: join(ctx.cwd, HOOK_CONFIG), kind: "text", standalone: true, label: "REWA hook opt-in",
    text: JSON.stringify({ schema: "rewa.hook/1", ...mode }, null, 2) + "\n",
  };
  if (client === "claude-code" || client === "codex") {
    const file = client === "claude-code" ? join(ctx.cwd, ".claude", "settings.local.json") : join(ctx.cwd, ".codex", "hooks.json");
    const value = {
      PostToolUse: [{ matcher: writeMatcher, hooks: [handler(after, 120)] }],
      Stop: [{ hooks: [handler(stop, 210)] }],
    };
    return [{ id, file, kind: "config", format: "json", path: ["hooks"], value, merge: HOOK_MARKER }, optIn];
  }
  if (client === "gemini-cli") {
    const value = {
      AfterTool: [{ matcher: "write_file|replace|apply_patch", hooks: [handler(after, 120000)] }],
      AfterAgent: [{ hooks: [handler(stop, 210000)] }],
    };
    return [{ id, file: join(ctx.cwd, ".gemini", "settings.json"), kind: "config", format: "json", path: ["hooks"], value, merge: HOOK_MARKER }, optIn];
  }
  if (client === "cursor") {
    const content = { version: 1, hooks: { afterFileEdit: [{ command: after, timeout: 120 }], stop: [{ command: stop, timeout: 210 }] } };
    return [{
      id, file: join(ctx.cwd, ".cursor", "hooks.json"), kind: "text", standalone: true, label: "REWA review hooks",
      text: JSON.stringify(content, null, 2) + "\n",
    }, optIn];
  }
  const content = {
    version: "v1",
    hooks: [
      { name: "REWA review after edit", trigger: "PostFileSave", timeout: 120, matcher: "(^|[/\\\\])port[/\\\\]", action: { type: "command", command: after } },
      { name: "REWA verify at turn end", trigger: "Stop", timeout: 210, action: { type: "command", command: stop } },
    ],
  };
  return [{
    id, file: join(ctx.cwd, ".kiro", "hooks", "rewa.json"), kind: "text", standalone: true, label: "REWA review hooks",
    text: JSON.stringify(content, null, 2) + "\n",
  }, optIn];
}

function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !!rel && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function object(input: unknown): Record<string, unknown> {
  return input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function editedPort(payload: unknown, project: string): boolean {
  const input = object(payload);
  const params = object(input.tool_input);
  const candidate = join(project, "port");
  const cwd = typeof input.cwd === "string" && isAbsolute(input.cwd) && inside(project, input.cwd) ? input.cwd : project;
  const supplied = [input.file_path, input.filePath, input.path, params.file_path, params.filePath, params.path];
  for (const value of supplied) {
    if (typeof value === "string" && inside(candidate, resolve(cwd, value))) return true;
  }
  // Codex's apply_patch supplies a patch body rather than individual paths.
  const patch = typeof input.tool_input === "string" ? input.tool_input : params.patch ?? params.command;
  if (input.tool_name === "apply_patch" && typeof patch === "string") {
    for (const row of patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/mg)) {
      if (inside(candidate, resolve(cwd, row[1].trim()))) return true;
    }
  }
  return false;
}

/**
 * True when the client says this Stop already followed a blocking Stop:
 * `stop_hook_active` (Claude Code, Codex, Gemini CLI) or a Cursor `loop_count`
 * above 0. Blocking again would keep the agent in a loop it cannot leave.
 */
export function stopAlreadyActive(payload: unknown): boolean {
  const input = object(payload);
  return input.stop_hook_active === true || (typeof input.loop_count === "number" && input.loop_count > 0);
}

/** A decision that REWA could not reach because a toolchain is missing. */
const MISSING_TOOLCHAIN = /toolchain|not installed|not found|ENOENT|executable file not found|is not recognized|rewa doctor/i;

/** The hook's answer: a reason, and whether the client should block on it. */
export type HookVerdict = { reason: string; block: boolean } | undefined;

export function checkHook(event: Event, payload: unknown, project: string, reviewer: Reviewer, mode: HookMode = { suite: "escape" }): HookVerdict {
  if (event === "post-edit" && "suite" in mode && !editedPort(payload, project)) return;
  const quick = "suite" in mode ? ["--budget", "12", "--sessions", "3", "--random-calls", "0", "--shrink-runs", "0"] : ["--preflight"];
  const review = reviewer(event === "post-edit" ? quick : "suite" in mode ? ["--schedule", "full"] : []);
  const target = "suite" in mode ? "port/" : "the pinned project";
  if (review.decision === "incomplete" && MISSING_TOOLCHAIN.test(review.reason ?? "")) {
    return { reason: "REWA could not run the check because a toolchain is missing. Run rewa doctor. " + (review.reason ?? "").slice(0, 200), block: false };
  }
  const message = "REWA " + review.decision + ". " + (review.reason ? review.reason.slice(0, 300) + " " : "") + "Review " + target + " before ending this turn.";
  if (event === "stop" && stopAlreadyActive(payload)) {
    if (review.decision === "passed" && "manifest" in mode) return;
    if (review.decision !== "passed") return { reason: message + " REWA will not block this stop again.", block: false };
  }
  if (review.decision !== "passed") return { reason: message, block: true };
  if (event === "post-edit" || "manifest" in mode) return;
  if (!review.receipt) return { reason: "REWA reported a pass without a receipt. Run a new review of port/.", block: !stopAlreadyActive(payload) };
  const replay = reviewer(["--schedule", "full", "--verify", review.receipt]);
  if (replay.decision !== "passed" || replay.verified !== true) {
    return { reason: "REWA receipt did not replay successfully. Review port/ again.", block: !stopAlreadyActive(payload) };
  }
}

export function hookOutput(client: Client, event: Event, reason: string, block = true): string {
  if (client === "kiro") return reason;
  if (client === "cursor") return event === "stop" && block ? JSON.stringify({ followup_message: reason }) : reason;
  if (event === "stop") {
    if (!block) return JSON.stringify({ systemMessage: reason });
    return JSON.stringify({ decision: client === "gemini-cli" ? "deny" : "block", reason });
  }
  return JSON.stringify({
    hookSpecificOutput: { hookEventName: client === "gemini-cli" ? "AfterTool" : "PostToolUse", additionalContext: reason },
  });
}

async function stdinPayload(): Promise<unknown> {
  if (process.stdin.isTTY) return {};
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.byteLength;
    if (size > 2 * 1024 * 1024) return {};
    chunks.push(bytes);
  }
  if (!size) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return {}; }
}

/** The project root: `--project`, else an absolute `cwd` from the client payload, else the working directory. */
function projectRoot(flag: unknown, payload: unknown, cwd: string): string {
  if (typeof flag === "string") return projectKey(flag);
  const input = object(payload);
  if (typeof input.cwd === "string" && isAbsolute(input.cwd) && existsSync(input.cwd)) return projectKey(input.cwd);
  return projectKey(cwd);
}

/** A manifest path that stays inside the project: relative, with no `..`, no drive letter and no backslash. */
const insideProject = (file: string): boolean => SAFE_TOKEN.test(file) && !isAbsolute(file) && !file.includes(":") && !file.split("/").includes("..");

/** The mode a `.rewa/hook.json` holds. */
export function parseHookMode(bytes: Uint8Array): HookMode {
  let value: Record<string, unknown>;
  try {
    value = object(JSON.parse(Buffer.from(bytes).toString("utf8")));
  } catch {
    throw new CliStop(2, HOOK_CONFIG + " is not a JSON object");
  }
  if (value.suite === "date" || value.suite === "escape") return { suite: value.suite };
  if (typeof value.manifest === "string" && insideProject(value.manifest) && typeof value.sha256 === "string" && SHA256.test(value.sha256)) {
    return { manifest: value.manifest, sha256: value.sha256 };
  }
  throw new CliStop(2, HOOK_CONFIG + " must hold a suite, or a manifest inside the project and its sha256");
}

/**
 * Reads `.rewa/hook.json` for the plugin Stop hook. Undefined when the project
 * has no hook file. A file that the user did not allow is not read further:
 * nothing of it is parsed.
 */
function optInMode(project: string, home: string): { mode: HookMode; allowed: true } | { allowed: false } | undefined {
  const file = join(project, HOOK_CONFIG);
  if (!existsSync(file)) return undefined;
  const bytes = readFileSync(file);
  if (!isTrusted(home, project, bytes)) return { allowed: false };
  return { mode: parseHookMode(bytes), allowed: true };
}

/** True when the project's own hook file already runs REWA, so the plugin hook would run it twice. */
function projectHookInstalled(project: string, client: Client): boolean {
  const files: Partial<Record<Client, string>> = { "claude-code": join(".claude", "settings.local.json"), codex: join(".codex", "hooks.json") };
  const file = files[client];
  if (!file) return false;
  try { return readFileSync(join(project, file), "utf8").includes(HOOK_MARKER); }
  catch { return false; }
}

export const hookCommand: CommandSpec = {
  name: "hook",
  summary: "check a port from the hook of a coding agent, when the project asks for it",
  usesLlm: false,
  flags: [
    { name: "project", kind: "dir", value: "<directory>", description: "Project root. Default: the client payload cwd, else the working directory." },
    { name: "client", kind: "string", value: "<agent>", required: true, description: "Client hook protocol." },
    { name: "event", kind: "string", value: "<post-edit|stop>", required: true, description: "Client event." },
    { name: "suite", kind: "string", value: "<date|escape>", description: "Bundled source oracle for port/." },
    { name: "manifest", kind: "string", value: "<file>", description: "Owner-pinned rewa.project/1 manifest, relative to the project." },
    { name: "sha256", kind: "string", value: "<digest>", description: "Owner SHA-256 of the manifest bytes." },
    { name: "opt-in", kind: "boolean", description: "Plugin hook: run only when .rewa/hook.json exists and the user allowed this project." },
  ],
  examples: ["hook --client codex --event stop --suite escape", "hook --client claude-code --event stop --opt-in"],
  async run(flags, ctx) {
    const client = String(flags.client), event = flags.event;
    if (!supportsHooks(client) || (event !== "post-edit" && event !== "stop")) throw new CliStop(2, "invalid hook client or event");
    const input = await stdinPayload();
    const project = projectRoot(flags.project, input, ctx.cwd);
    const feedback = (verdict?: HookVerdict) => {
      if (verdict && client === "cursor" && (event === "post-edit" || !verdict.block)) ctx.io.err(verdict.reason + "\n");
      if (verdict && !(client === "cursor" && event === "post-edit")) ctx.io.out(hookOutput(client, event, verdict.reason, verdict.block) + "\n");
      else if (!verdict && client !== "kiro") ctx.io.out("{}\n");
      return 0;
    };
    let mode: HookMode | undefined;
    if (flags["opt-in"] === true) {
      const optIn = optInMode(project, homeOf(ctx.env));
      if (!optIn || projectHookInstalled(project, client)) {
        if (client !== "kiro") ctx.io.out("{}\n");
        return 0;
      }
      if (!optIn.allowed) {
        return feedback({ reason: "REWA did not run a check in this project. Its .rewa/hook.json asks for one, and nobody allowed it on this computer. Run `rewa setup --hooks` in the project to allow it.", block: false });
      }
      mode = optIn.mode;
    } else if (flags.suite === "date" || flags.suite === "escape") {
      mode = { suite: flags.suite };
    } else if (typeof flags.manifest === "string" && typeof flags.sha256 === "string" && SHA256.test(flags.sha256) && insideProject(flags.manifest)) {
      mode = { manifest: flags.manifest, sha256: flags.sha256 };
    } else {
      throw new CliStop(2, "pass --suite date|escape, or --manifest <file> with --sha256 <64 hex>, or --opt-in");
    }
    // Kiro applies the port path matcher before invoking this event.
    const payload = client === "kiro" && event === "post-edit" ? { file_path: "port/_changed" } : input;
    if ("suite" in mode) {
      if (event === "post-edit" && !editedPort(payload, project)) return feedback();
      if (client === "cursor" && event === "stop" && object(payload).status === "aborted") return feedback();
      const candidate = join(project, "port");
      let stats;
      try { stats = lstatSync(candidate); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return feedback({ reason: "REWA needs a Go candidate in port/ before ending this turn.", block: !stopAlreadyActive(payload) });
      }
      if (!stats.isDirectory() || stats.isSymbolicLink()) {
        return feedback({ reason: "REWA cannot review port/. Use a regular candidate directory inside the project.", block: !stopAlreadyActive(payload) });
      }
    }
    const cli = fileURLToPath(new URL("../rewa-cli.js", import.meta.url));
    const env = withLocalPaths({ home: homedir(), env: ctx.env });
    // Each run gets its own directory under the project, deleted when the hook
    // returns. The receipt the Stop hook replays is read before the cleanup.
    const runs = join(project, HOOK_RUNS, randomUUID());
    mkdirSync(runs, { recursive: true });
    try {
      const base = "suite" in mode
        ? [cli, "review", "--suite", mode.suite, "--candidate", join(project, "port"), "--runs-dir", runs, "--json"]
        : [cli, "project", "--manifest", resolve(project, mode.manifest), "--sha256", mode.sha256, "--runs-dir", runs, "--json"];
      const verdict = checkHook(event, payload, project, (extra) => {
        const result = spawnSync(process.execPath, [...base, ...extra], { cwd: project, env, encoding: "utf8", timeout: 95000, windowsHide: true });
        try {
          const review = JSON.parse(result.stdout) as Review & { ready?: boolean; blockers?: unknown[] };
          if (extra.includes("--preflight")) {
            return result.status === 0 ? { decision: "passed" } : { decision: "incomplete", reason: review.reason ?? JSON.stringify(review.blockers ?? []).slice(0, 300) };
          }
          if (result.status === 0 && review.decision === "passed") return review;
          if (result.status === 1 && review.decision === "failed") return review;
          return { decision: "incomplete", reason: review.reason };
        } catch {
          return { decision: "incomplete", reason: (result.error ? String(result.error.message) + ". " : "") + "The review did not finish. Run rewa doctor and retry." };
        }
      }, mode);
      return feedback(verdict);
    } finally {
      removeTemp(runs);
      // Leave .rewa/hook-runs only when another hook run is still using it.
      try { rmdirSync(join(project, HOOK_RUNS)); rmdirSync(join(project, ".rewa")); } catch { /* not empty or already gone */ }
    }
  },
};
