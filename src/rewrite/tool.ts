// The rewrite as one function: the command line and the MCP tool give it the
// same arguments and print the same text.

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { currentKeyValues } from "../config.js";
import { redact, redactValue } from "../redact.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import { type ProgressLine, progressLine } from "../toolkit-cli/gate-progress.js";
import { CliStop } from "../toolkit-cli/shared.js";
import type { Answer } from "./answer.js";
import { type BriefArgs, brief } from "./brief.js";
import { check } from "./check.js";
import { checkAll } from "./finish.js";
import { guardHook } from "./guard-hook.js";
import { reset, restore, undo } from "./history.js";
import { patch } from "./patch.js";
import { block, next, note, status } from "./progress.js";
import { type StartArgs, start } from "./start.js";
import { HOME, logCommand, openRewrite } from "./state.js";

export interface RewriteArgs extends Partial<StartArgs>, BriefArgs {
  action: "start" | "next" | "brief" | "check" | "status" | "note" | "block" | "undo" | "restore" | "reset" | "patch" | "guard";
  /** `guard`: read a PreToolUse hook payload on standard input. */
  hook?: boolean;
  /** `check`: the whole port and the finished program. */
  all?: boolean;
  /** `check` with `all`: also what has not changed since an earlier check. */
  fresh?: boolean;
  /** `next`: how many packages it names. */
  count?: number;
  /** `note`. */
  text?: string;
  /** `note`: the package whose writer tells this to the writers of the packages that use it. */
  for?: string;
  /** `note`: a route, a command or an option that nobody has to compare. */
  skip?: string;
  /** `note`: a difference that stays, for the final report. */
  known?: string;
  /** `block`, and `note` with `skip` or `known`. */
  why?: string;
  /** `reset`: remove without asking. Required when this is not a terminal. */
  yes?: boolean;
}

export async function rewriteTool(args: RewriteArgs, ctx: CommandContext): Promise<Answer> {
  // A hook writes one line to stderr or nothing at all: no progress line on a terminal.
  if (args.action === "guard") {
    try {
      return await guardHook(args, ctx);
    } catch (error) {
      if (!(error instanceof CliStop)) throw error;
      return { exitCode: error.exitCode, text: `${ctx.product.cliName} rewrite guard: ${error.message}\n`, json: { error: error.message } };
    }
  }
  const line = progressLine(ctx.io.err, process.stderr.isTTY === true && ctx.env.TERM !== "dumb");
  const began = Date.now();
  let dir = args.action === "start" ? join(resolve(ctx.cwd, args.repo ?? "."), HOME) : undefined;
  let answer: Answer;
  try {
    answer = await run(args, ctx, line, (found) => (dir = found));
  } catch (error) {
    if (!(error instanceof CliStop)) throw error;
    answer = { exitCode: error.exitCode, text: `${ctx.product.cliName} rewrite ${args.action}: ${error.message}\n`, json: { error: error.message } };
  } finally {
    line.end();
  }
  // What a program printed may hold a key of this computer. A brief has only declarations, where `authorization: string` is none.
  if (args.action === "check") answer = { ...answer, text: redact(answer.text, currentKeyValues()), json: redactValue(answer.json, currentKeyValues()) };
  if (dir !== undefined && existsSync(join(dir, "plan.json"))) logCommand(dir, { command: [args.action, args.all === true ? "--all" : args.package].filter((w) => w !== undefined).join(" "), exit: answer.exitCode, result: answer.text.split("\n")[0]!, ms: Date.now() - began });
  return answer;
}

async function run(args: RewriteArgs, ctx: CommandContext, line: ProgressLine, opened: (dir: string) => void): Promise<Answer> {
  if (args.action === "start") return start(ctx, args as StartArgs, line);
  const r = openRewrite(ctx.cwd, args.repo, ctx.product.cliName);
  opened(r.dir);
  switch (args.action) {
    case "next":
      return next(ctx, r, args);
    case "brief":
      return brief(ctx, r, args);
    case "check":
      return args.all === true ? checkAll(ctx, r, args, line) : check(ctx, r, args, line);
    case "status":
      return status(ctx, r);
    case "note":
      return note(ctx, r, args);
    case "block":
      return block(ctx, r, args);
    case "undo":
      return undo(ctx, r, args);
    case "restore":
      return restore(ctx, r, args);
    case "reset":
      return reset(ctx, r, args);
    case "patch":
      return patch(ctx, r);
    case "guard":
      return guardHook(args, ctx);
  }
}
