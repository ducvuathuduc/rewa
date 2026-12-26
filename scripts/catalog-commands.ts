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
const FLAGS = new Set(["help", ...COMMANDS.flatMap((spec) => spec.flags.map((f) => f.name))]);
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
