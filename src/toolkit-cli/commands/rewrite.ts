// `rewa rewrite ...`: a whole project in another language, package by package.
// src/rewrite/ does the work, and the MCP tool runs the same functions.

import { type RewriteArgs, rewriteTool } from "../../rewrite/tool.js";
import type { CommandContext, CommandSpec, FlagSpec, FlagValues } from "../command.js";
import { REWRITE_MAP } from "./rewrite-map.js";

const REPO: FlagSpec = { name: "repo", kind: "dir", value: "<dir>", description: "The project. Default: this folder, or the nearest one above it with an open rewrite.", example: "--repo ." };
const JSON_FLAG: FlagSpec = { name: "json", kind: "boolean", description: "Print one JSON document and no progress.", example: "--json" };
const PACKAGE: FlagSpec = { name: "package", kind: "string", value: "<package>", description: "The package, as rewrite next names it. It can stand without the flag.", example: "--package cart" };
const approve = (what: string): FlagSpec => ({ name: "approve", kind: "boolean", description: `Allow REWA to run code on this computer: ${what}` });

async function run(action: RewriteArgs["action"], flags: FlagValues, ctx: CommandContext): Promise<number> {
  const json = flags.json === true;
  const { exitCode, text, json: data } = await rewriteTool({ ...flags, action } as RewriteArgs, json ? { ...ctx, io: { ...ctx.io, err: () => undefined } } : ctx);
  if (json) ctx.io.out(`${JSON.stringify(data, null, 1)}\n`);
  else if ("error" in data) ctx.io.err(text);
  else ctx.io.out(text);
  return exitCode;
}

const spec = (action: RewriteArgs["action"], summary: string, flags: readonly FlagSpec[], examples: readonly string[], positional?: string): CommandSpec => ({
  name: `rewrite ${action}`,
  summary,
  flags: [...flags, REPO, JSON_FLAG],
  ...(positional === undefined ? {} : { positional }),
  examples: examples.map((e) => `rewrite ${action}${e === "" ? "" : ` ${e}`}`),
  usesLlm: false,
  run: (given, ctx) => run(action, given, ctx),
});

export const REWRITE_COMMANDS: readonly CommandSpec[] = [
  spec(
    "start",
    "plan the rewrite of a whole project and create the empty project of the new language",
    [
      { name: "to", kind: "string", value: "<language>", description: "The new language, for example rust, go, typescript or python.", required: true, example: "--to rust" },
      { name: "out", kind: "path", value: "<dir>", description: "Folder of the new project. Default: a folder in the project with the name of the language.", example: "--out rust" },
      { name: "only", kind: "path", value: "<dir>", description: "Rewrite one folder of the project, for example one part of a large one. When a rewrite of other folders is open, this one is added to it. A dot adds everything that is left.", example: "--only packages/core" },
      { name: "pages", kind: "boolean", description: "Rewrite web pages too. Without it they stay, because they work with a server in any language." },
      { name: "continue", kind: "boolean", description: "Accept files in the output folder that are not part of the plan." },
      { name: "again", kind: "boolean", description: "Start over when a rewrite is open here. The files written so far stay." },
      approve("loading a C#, PHP or Ruby original to list its functions, and calling functions without types to see what they take."),
    ],
    ["--to rust", "--to go --only packages/core --out go-core"],
  ),
  spec(
    "guard",
    "check a write before an agent's file tool makes it, from a PreToolUse hook payload on standard input",
    [{ name: "hook", kind: "boolean", description: "Read a PreToolUse hook payload on standard input. Required.", example: "--hook" }],
    ["--hook"],
  ),
  spec("next", "name the packages that can be written now, one line for each writer", [{ name: "count", kind: "int", value: "<n>", description: "How many packages. Default: 5.", example: "--count 3" }], ["", "--count 3"]),
  spec(
    "brief",
    "take a package and print everything its writer needs",
    [
      PACKAGE,
      { name: "by", kind: "string", value: "<name>", description: "Who takes it, for the status.", example: "--by writer-1" },
      { name: "again", kind: "boolean", description: "Print the brief of a package that is in work already." },
      approve("calling functions without types to see what they take."),
    ],
    ["cart", "cart --by writer-1"],
    "package",
  ),
  spec(
    "check",
    "build a package of the port and compare its functions with the original; exit 0 passed, 1 a difference or a build error, 3 not compared",
    [PACKAGE, { name: "all", kind: "boolean", description: "Check the whole port and the finished program, and write the report." }, { name: "fresh", kind: "boolean", description: "With --all: also compare the packages that have not changed since their last check." }, approve("the check runs the original and the port with the same values.")],
    ["cart --approve", "--all --approve"],
    "package",
  ),
  spec("status", "show how far the rewrite is, who works on what and what comes next", [], ["", "--json"]),
  spec(
    "note",
    "write down a decision that every writer has to follow, tell the writers who use one package, or take something out of the final check",
    [
      { name: "text", kind: "string", value: "<text>", description: "The decision in one sentence. It can stand without the flag.", example: '--text "Use tokio for async code"' },
      { name: "for", kind: "string", value: "<package>", description: "Tell this only the writers of the packages that use this one: what its declarations do not show.", example: '--for cart "total returns cents, not euros"' },
      { name: "skip", kind: "string", value: "<name>", description: "A route, command or option of the original that nobody has to compare, as the check names it. The name of a file takes out everything it declares.", example: '--skip "POST /orders"' },
      { name: "known", kind: "string", value: "<what differs>", description: "A difference that stays, for example one whose case you left out. The final check names it and changes no result because of it.", example: '--known "words of a JSON error"' },
      { name: "why", kind: "string", value: "<reason>", description: "With --skip or --known: the reason. It stays in the report.", example: '--why "the shop takes no orders any more"' },
    ],
    ['"Use tokio for async code"', '--for cart "total returns cents, not euros"', '--skip "POST /orders" --why "the shop takes no orders any more"'],
    "text",
  ),
  spec(
    "block",
    "give a package up for now, so that the others go on; it stays open in the final report",
    [PACKAGE, { name: "why", kind: "string", value: "<text>", description: "What is in the way.", example: '--why "needs a Rust library for PDF files"' }],
    ['cart --why "needs a Rust library for PDF files"'],
    "package",
  ),
  spec(
    "undo",
    "put a package's files and state back to a snapshot that brief or undo took",
    [PACKAGE, { name: "to", kind: "string", value: "<n>", description: "The snapshot number, from 1. Snapshots are in .rewa/rewrite/history/<package>/<n>/.", example: "--to 1" }],
    ["cart --to 1"],
    "package",
  ),
  spec("restore", "copy the last good version of a package back into the port", [PACKAGE], ["cart"], "package"),
  spec(
    "reset",
    "remove the files of the port that REWA wrote and set every package open again, keeping the plan and the records",
    [{ name: "yes", kind: "boolean", description: "Remove without asking. Required when this is not a terminal.", example: "--yes" }],
    ["--yes"],
  ),
  spec("patch", "write the port as a patch and a pull request description for a person to apply", [], [""]),
  REWRITE_MAP,
];
