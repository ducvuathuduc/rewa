/**
 * Finds what REWA would reject in a shipped text: a `rewa` command or flag that
 * its own parser does not accept, and an MCP tool that the server does not show
 * by default. An agent copies both from the text without checking them.
 */
import { DEFAULT_PACKAGE_NAME } from "../src/catalog/generator.js";
import { parseMcpArgs } from "../src/mcp/main.js";
import { CORE_TOOLS, TOOL_NAMES } from "../src/mcp/tools.js";
import { projectTools } from "../src/port-project/run.js";
import { REWA } from "../src/product.js";
import { FOOTER_ITEMS } from "../src/settings.js";
import { demoCommand, doctorCommand, setupCommand } from "../src/setup/commands.js";
import { hookCommand } from "../src/setup/hooks.js";
import { REWA_COMMANDS } from "../src/toolkit-cli.js";
import { findCommand, parseFlags, type CommandSpec } from "../src/toolkit-cli/command.js";
import { repoCommand } from "../src/toolkit-cli/repo.js";

/** The table of src/rewa-cli.ts. A path in a text is an example, so it does not have to exist. */
const COMMANDS: readonly CommandSpec[] = [demoCommand, doctorCommand, setupCommand, hookCommand, repoCommand, ...REWA_COMMANDS].map((spec) => ({
  ...spec,
  flags: spec.flags.map((f) => (f.kind === "file" || f.kind === "dir" ? { ...f, kind: "path" as const } : f)),
}));
// "no-animation" is accepted by every command in src/toolkit-cli/args.ts, not by a spec.
const FLAGS = new Set(["help", "no-animation", ...COMMANDS.flatMap((spec) => spec.flags.map((f) => f.name))]);
const HIDDEN: readonly string[] = [...TOOL_NAMES, ...projectTools].filter((name) => !(CORE_TOOLS as readonly string[]).includes(name));

const START = new RegExp(`^(?:npx -y ${DEFAULT_PACKAGE_NAME}(?:@\\S+)?|${REWA.cliName})\\s+`);
const FENCE = /```[a-z]*\n([\s\S]*?)```/g;

/** Code of a text: every line of a fenced block and every inline span. */
function codeOf(text: string): string[] {
  const blocks = [...text.matchAll(FENCE)].flatMap((m) => m[1]!.split("\n"));
  const spans = [...text.replace(FENCE, "").matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!);
  return [...blocks, ...spans].map((code) => code.trim());
}

/** Arguments of a command as a shell reads them; a `<placeholder>` becomes 1, which every kind of flag takes. */
const argvOf = (code: string): string[] => (code.match(/(?:"[^"]*"|<[^>]*>|[^\s"<])+/g) ?? []).map((word) => word.replace(/<[^>]*>/g, "1").replace(/"/g, ""));

/** The actions of `rewa config`, which reads its own words in src/toolkit-cli.ts; its spec holds only the flags. */
const CONFIG_ACTIONS: readonly string[] = ["list", "get", "set", "unset", "path", "validate", "schema", "reset"];

/** Why `rewa config ...` is not accepted: an unknown action or flag, or a wrong number of keys. */
function configProblem(rest: readonly string[]): string | undefined {
  const keys: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]!;
    if (word === "--json") continue;
    if (word === "--scope") {
      if (rest[++i] === undefined) return "--scope needs user, project or local";
      continue;
    }
    if (word.startsWith("--scope=")) continue;
    if (word.startsWith("-")) return `no flag ${word}`;
    keys.push(word);
  }
  const [action, ...after] = keys;
  if (action === undefined) return undefined;
  if (!CONFIG_ACTIONS.includes(action)) return `there is no action "${action}"`;
  if (action === "validate") return undefined; // any number of files
  const takes = action === "set" ? [1, 2] : action === "get" || action === "unset" ? [1] : [0];
  return takes.includes(after.length) ? undefined : `${action} takes ${takes.join(" or ")} words after it, not ${after.length}`;
}

/** Why `rewa statusline ...` is not accepted: a flag it does not take, or an item the footer does not know. */
function statuslineProblem(rest: readonly string[]): string | undefined {
  for (const word of rest) {
    if (word === "--json") continue;
    if (word.startsWith("-")) return `no flag ${word}`;
    if (word === "none" || word === "[]") continue;
    for (const item of word.split(/[\s,]+/).filter((w) => w !== "")) {
      if (!(FOOTER_ITEMS as readonly string[]).includes(item)) return `there is no footer item "${item}"`;
    }
  }
  return undefined;
}

function rejected(argv: readonly string[]): string | undefined {
  if (argv[0] === "mcp") {
    try {
      return void parseMcpArgs(argv.slice(1));
    } catch (err) {
      return (err as Error).message;
    }
  }
  const found = findCommand(COMMANDS, argv);
  if (found === undefined) return `there is no command "${argv.slice(0, 2).join(" ")}"`;
  // A name alone is a mention, and the dispatcher answers --help before it reads the flags.
  if (found.rest.length === 0 || found.rest.includes("--help")) return undefined;
  if (found.spec.name === "config") return configProblem(found.rest);
  // `statusline` reads its own item words in src/toolkit-cli.ts; its spec holds only the flags.
  if (found.spec.name === "statusline") return statuslineProblem(found.rest);
  const parsed = parseFlags(found.spec, found.rest, process.cwd());
  return parsed.ok ? undefined : parsed.reason;
}

/** One line per command, flag or tool of `text` that REWA does not accept. */
export function commandProblems(text: string): string[] {
  const code = codeOf(text);
  const commands = code.filter((c) => START.test(c)).flatMap((c) => {
    const reason = rejected(argvOf(c.replace(START, "")));
    return reason === undefined ? [] : [`\`${c}\`: ${reason}`];
  });
  const flags = code.filter((c) => c.startsWith("--")).flatMap((c) =>
    argvOf(c).filter((word) => word.startsWith("--") && !FLAGS.has(word.slice(2))).map((word) => `\`${c}\`: no command takes ${word}`),
  );
  const tools = HIDDEN.filter((name) => code.includes(name) || new RegExp(`\\bmcp__${REWA.cliName}__${name}\\b|\\bMCP (?:tool )?${name}\\b`).test(text));
  return [...commands, ...flags, ...tools.map((name) => `the MCP server does not show the tool ${name} by default`)];
}
