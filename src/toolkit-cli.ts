#!/usr/bin/env node
/**
 * Toolkit_CLI entry (`twinport`; task 1.2, dispatch in task 20.1;
 * Requirements 18.1, 18.2, 18.4, 18.6).
 *
 * `COMMANDS` is the dispatch table: one `CommandSpec` per line, in the order
 * the top-level `--help` lists them. A new command is one import and one line
 * in the table. The dispatcher answers `--help` / `--version`, picks the
 * command by its leading words ("audit verify" is two words), answers the
 * command's `--help` from its spec, parses its flags (usage error: exit 2 with
 * the reason and the usage line on stderr, before the command runs), then runs
 * it with one adapter registry whose adapters are disposed afterwards.
 *
 * `run` returns a number for help, version and usage errors and a promise for
 * a command run. Every name it prints comes from `PRODUCT` (Requirement 23.3).
 * The Legacy_CLI `migration-agent` stays in `src/cli.ts` (Requirement 23.8).
 */
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDefaultRegistry, type DefaultRegistry } from "./adapters/index.js";
import { currentKeyValues } from "./config.js";
import { GuardBlockedError } from "./engine/sandbox.js";
import { LEGACY_PRODUCT, PRODUCT, type Product } from "./product.js";
import { redact } from "./redact.js";
import { EXIT } from "./rewa/status.js";
import { EXIT_USAGE, type CommandContext, type CommandSpec, type Io, commandHelp, commandUsage, findCommand, parseFlags } from "./toolkit-cli/command.js";
import { MCP_ROW, groupedHelp, renderHelp, renderUsageLine, startScreen } from "./toolkit-cli/help.js";
import { closest } from "./toolkit-cli/suggest.js";
import { auditVerifyCommand } from "./toolkit-cli/commands/audit-verify.js";
import { benchCommand } from "./toolkit-cli/commands/bench.js";
import { fuzzCommand } from "./toolkit-cli/commands/fuzz.js";
import { gateCommand } from "./toolkit-cli/commands/gate.js";
import { initCommand } from "./toolkit-cli/commands/init.js";
import { pairsCommand, pairsErrorsCommand, pairsMatrixCommand, pairsTypesCommand } from "./toolkit-cli/commands/pairs.js";
import { commandsCommand, completionCommand } from "./toolkit-cli/commands/catalog.js";
import { inspectCommand, languagesCommand } from "./toolkit-cli/commands/discovery.js";
import { doctorFixCommand, doctorToolsCommand } from "./toolkit-cli/commands/doctor-extra.js";
import { keysCommand } from "./toolkit-cli/commands/keys.js";
import { setupStatusCommand, setupVerifyCommand } from "./toolkit-cli/commands/setup-extra.js";
import { STATUSLINE_COMMAND, runStatusline, statuslineCommand } from "./toolkit-cli/commands/statusline.js";
import { planCommand } from "./toolkit-cli/commands/plan.js";
import { portCommand } from "./toolkit-cli/commands/port.js";
import { recordCommand } from "./toolkit-cli/commands/record.js";
import { replayCommand } from "./toolkit-cli/commands/replay.js";
import { reportCommand } from "./toolkit-cli/commands/report.js";
import { CliStop, defaultRunsDir, newRunId } from "./toolkit-cli/shared.js";
import { reviewCommand } from "./toolkit-cli/commands/review.js";
import { guardCommand } from "./toolkit-cli/commands/guard.js";
import { upgradeCommand } from "./toolkit-cli/commands/upgrade.js";
import { handoffCommand } from "./toolkit-cli/commands/handoff.js";
import { checkCommand } from "./toolkit-cli/commands/check.js";
import { evidenceCommand } from "./toolkit-cli/commands/evidence.js";
import { verifyCommand } from "./toolkit-cli/commands/verify.js";
import { projectCommand } from "./toolkit-cli/commands/project.js";
import { graphBuildCommand, graphNextCommand } from "./toolkit-cli/commands/graph.js";
import { APP_COMMANDS } from "./toolkit-cli/commands/app.js";
import { WEB_COMMANDS } from "./toolkit-cli/commands/web.js";
import { HTTP_COMMANDS } from "./toolkit-cli/commands/http.js";
import { measureCommand } from "./toolkit-cli/commands/measure.js";
import { REWRITE_COMMANDS } from "./toolkit-cli/commands/rewrite.js";
import { checkHttp } from "./rewa/http/check.js";
import { selftestCommand } from "./toolkit-cli/commands/selftest.js";
import { coverageCommand } from "./toolkit-cli/commands/coverage.js";
import { mutateCommand } from "./toolkit-cli/commands/mutate.js";
import { driftCommand } from "./toolkit-cli/commands/drift.js";
import { configCommand, runConfig } from "./toolkit-cli/commands/config.js";
import { skillsListCommand } from "./toolkit-cli/commands/skills.js";
import { cacheClearCommand, cacheShowCommand } from "./toolkit-cli/commands/cache.js";

export { EXIT_USAGE, type CommandContext, type CommandSpec, type Io };

/**
 * The dispatch table, in the order the top-level `--help` lists the commands.
 * Task 20.2 adds `init`, `pairs`, `plan`, `record`, `replay`, `fuzz`, `report`
 * and `audit verify`; task 23.8 adds `bench`.
 */
export const COMMANDS: readonly CommandSpec[] = [
  initCommand,
  pairsCommand,
  planCommand,
  recordCommand,
  replayCommand,
  fuzzCommand,
  gateCommand,
  portCommand,
  benchCommand,
  reportCommand,
  auditVerifyCommand,
];

/**
 * The REWA dispatch table: the REWA commands first, then every Twinport
 * command unchanged. The `twinport` bin keeps COMMANDS, so its output stays
 * byte-identical (task 1.1).
 */
export const REWA_COMMANDS: readonly CommandSpec[] = [...REWRITE_COMMANDS, guardCommand, reviewCommand, projectCommand, upgradeCommand, handoffCommand, checkCommand, verifyCommand, evidenceCommand, graphNextCommand, graphBuildCommand, ...APP_COMMANDS, ...WEB_COMMANDS, ...HTTP_COMMANDS, measureCommand, selftestCommand, coverageCommand, mutateCommand, driftCommand, ...COMMANDS, configCommand, skillsListCommand, cacheShowCommand, cacheClearCommand, commandsCommand, inspectCommand, languagesCommand, pairsMatrixCommand, pairsTypesCommand, pairsErrorsCommand, doctorToolsCommand, doctorFixCommand, setupStatusCommand, setupVerifyCommand, statuslineCommand, keysCommand, completionCommand];

export function usageLine(product: Product = PRODUCT): string {
  return renderUsageLine(product);
}

export function helpText(product: Product = PRODUCT, commands: readonly CommandSpec[] = COMMANDS): string {
  return friendly(product) ? groupedHelp(product, commands) : renderHelp(product, commands);
}

/** REWA words its help and errors for people new to it; `twinport` keeps its output. */
const friendly = (product: Product): boolean => product.cliName === "rewa";

const inQuotes = (names: readonly string[]): string => names.map((n) => `"${n}"`).join(names.length === 2 ? " or " : ", ");

/** `unknown command "gte". Did you mean "gate"?` and the command that explains it. */
function unknownCommand(product: Product, commands: readonly CommandSpec[], argv: readonly string[]): string {
  const names = [...commands, MCP_ROW].map((c) => c.name);
  const [first = "", second = ""] = argv;
  const group = names.filter((n) => n.startsWith(`${first} `));
  const typed = group.length > 0 && !second.startsWith("-") ? `${first} ${second}`.trim() : first;
  const near = closest(typed, names) ?? closest(first, names);
  const meant = near !== undefined ? [near] : group;
  const help = near === undefined ? "--help" : `${near} --help`;
  return `${product.cliName}: unknown command "${typed}".${meant.length === 0 ? "" : ` Did you mean ${inQuotes(meant)}?`}\n  ${product.cliName} ${help}\n`;
}

/** `rewa app --help`: the commands whose first word is `app`. */
function groupHelp(product: Product, commands: readonly CommandSpec[], word: string): string | undefined {
  const group = commands.filter((c) => c.name.startsWith(`${word} `));
  if (group.length === 0) return undefined;
  const width = Math.max(...group.map((c) => c.name.length));
  return [...group.map((c) => `  ${product.cliName} ${c.name.padEnd(width)}  ${c.summary}`), "", `Flags and examples of one command: ${product.cliName} ${group[0]!.name} --help`, ""].join("\n");
}

/** Why the flags of a command are wrong, and the command that explains them. */
function wrongFlags(product: Product, spec: CommandSpec, bad: { reason: string; unknown?: string; missing?: string[] }): string {
  const near = bad.unknown === undefined ? undefined : closest(bad.unknown, spec.flags.map((f) => f.name));
  const reason =
    bad.unknown !== undefined ? `unknown flag --${bad.unknown}.${near === undefined ? "" : ` Did you mean --${near}?`}`
    : bad.missing !== undefined ? `missing ${bad.missing.map((n) => `--${n}`).join(", ")}`
    : bad.reason;
  return `${product.cliName} ${spec.name}: ${reason}\n${hint(product, spec)}\n`;
}

/** The line under a usage error. */
const hint = (product: Product, spec: CommandSpec): string => (friendly(product) ? `  ${product.cliName} ${spec.name} --help` : commandUsage(product, spec));

export function versionText(version: string, product: Product = PRODUCT): string {
  return `${product.cliName} ${version}\n`;
}

/** Reads `version` from the package.json next to `src/` or `dist/`. */
export function packageVersion(): string {
  const path = fileURLToPath(new URL("../package.json", import.meta.url));
  const pkg = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown };
  if (typeof pkg.version !== "string") {
    throw new Error(`no "version" string in ${path}`);
  }
  return pkg.version;
}

/** Replaceable parts of a command run (tests). */
export interface RunDeps {
  commands?: readonly CommandSpec[];
  context?: Partial<Omit<CommandContext, "io" | "product">>;
}

/** Runs the CLI on `argv` (without node and script path); returns the exit code, or a promise of it for a command run. */
export function run(
  argv: readonly string[],
  io: Io,
  product: Product = PRODUCT,
  version: () => string = packageVersion,
  deps: RunDeps = {},
): number | Promise<number> {
  const commands = deps.commands ?? COMMANDS;
  const [first] = argv;
  if (first === "--help" || first === "-h") {
    io.out(helpText(product, commands));
    return 0;
  }
  if (first === "--version" || first === "-V") {
    io.out(versionText(version(), product));
    return 0;
  }
  if (first === undefined && friendly(product)) {
    io.out(startScreen());
    return 0;
  }
  const found = first === undefined || first.startsWith("-") ? undefined : findCommand(commands, argv);
  const group = found === undefined && first !== undefined && argv.some((a) => a === "--help" || a === "-h") ? groupHelp(product, commands, first) : undefined;
  if (group !== undefined) {
    io.out(group);
    return 0;
  }
  if (found === undefined) {
    if (friendly(product)) {
      io.err(first!.startsWith("-") ? `${product.cliName}: unknown flag ${first}.\n  ${product.cliName} --help\n` : unknownCommand(product, commands, argv));
      return EXIT_USAGE;
    }
    const reason =
      first === undefined ? "missing command" : first.startsWith("-") ? `unknown flag: ${first}` : `unknown command: ${first}`;
    io.err(`${product.cliName}: ${reason}\n${usageLine(product)}\n`);
    return EXIT_USAGE;
  }
  const { spec, rest } = found;
  if (rest.includes("--help") || rest.includes("-h")) {
    io.out(commandHelp(product, spec));
    return 0;
  }
  const cwd = deps.context?.cwd ?? process.cwd();
  // `config set` takes two words; the command parses its own subcommands.
  if (spec.name === configCommand.name) {
    const configCtx: CommandContext = {
      io,
      product,
      cwd,
      env: deps.context?.env ?? process.env,
      registry: deps.context?.registry ?? (() => createDefaultRegistry()),
      runsDir: deps.context?.runsDir ?? defaultRunsDir(product),
      newRunId: deps.context?.newRunId ?? (() => newRunId()),
      services: { ...(deps.context?.services ?? { checkHttp }), commandTable: commands },
    };
    return runConfig(rest, configCtx);
  }
  // `statusline` takes any number of item words; it parses them itself.
  if (spec.name === STATUSLINE_COMMAND) {
    const statusCtx: CommandContext = {
      io,
      product,
      cwd,
      env: deps.context?.env ?? process.env,
      registry: deps.context?.registry ?? (() => createDefaultRegistry()),
      runsDir: deps.context?.runsDir ?? defaultRunsDir(product),
      newRunId: deps.context?.newRunId ?? (() => newRunId()),
      services: { ...(deps.context?.services ?? { checkHttp }), commandTable: commands },
    };
    return runStatusline(rest, statusCtx);
  }
  const parsed = parseFlags(spec, rest, cwd);
  if (!parsed.ok) {
    io.err(friendly(product) ? wrongFlags(product, spec, parsed) : `${product.cliName} ${spec.name}: ${parsed.reason}\n${commandUsage(product, spec)}\n`);
    return EXIT_USAGE;
  }
  const runsFlag = parsed.flags["runs-dir"];
  const ctx: CommandContext = {
    io,
    product,
    cwd,
    env: deps.context?.env ?? process.env,
    registry: deps.context?.registry ?? (() => createDefaultRegistry()),
    runsDir: typeof runsFlag === "string" ? runsFlag : (deps.context?.runsDir ?? defaultRunsDir(product)),
    newRunId: deps.context?.newRunId ?? (() => newRunId()),
    services: { ...(deps.context?.services ?? { checkHttp }), commandTable: commands },
  };
  return runCommand(spec, parsed.flags, ctx);
}

async function runCommand(spec: CommandSpec, flags: Record<string, string | number | boolean | undefined>, ctx: CommandContext): Promise<number> {
  const { io, product } = ctx;
  let registry: DefaultRegistry | undefined;
  const once: CommandContext = { ...ctx, registry: () => (registry ??= ctx.registry()) };
  const say = (text: string): string => redact(text, currentKeyValues());
  try {
    return await spec.run(flags, once);
  } catch (e) {
    if (e instanceof CliStop) {
      io.err(`${product.cliName} ${spec.name}: ${say(e.message)}\n${e.usage ? `${hint(product, spec)}\n` : ""}`);
      return e.exitCode;
    }
    if (e instanceof GuardBlockedError) {
      io.err(`${product.cliName} ${spec.name}: ${say(e.message)}\n`);
      return EXIT.incomplete;
    }
    // Exit 1 says that a port differs, so an unexpected stop is "nothing was compared".
    io.err(`${product.cliName} ${spec.name}: error: ${say(e instanceof Error ? e.message : String(e))}\n`);
    return EXIT.incomplete;
  } finally {
    try {
      registry?.disposeAll();
    } catch (e) {
      io.err(`${product.cliName} ${spec.name}: cleanup: ${say((e as Error).message)}\n`);
    }
  }
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

export function runMain(product: Product, commands: readonly CommandSpec[] = COMMANDS): void {
  Promise.resolve(
    run(process.argv.slice(2), {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    }, product, packageVersion, { commands }),
  ).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      process.stderr.write(`${product.cliName}: ${(e as Error).message}\n`);
      process.exitCode = EXIT.incomplete;
    },
  );
}

if (isMain()) runMain(LEGACY_PRODUCT);
