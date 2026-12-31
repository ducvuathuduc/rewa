// Steps the engine commands share (gate and port in task 20.1; record, replay
// and fuzz reuse them in task 20.2): Language_Pair lookup before any toolchain
// query, Unit resolution, run configuration, the run's Sandbox, the write
// pre-check through the Guard, and the result lines.
//
// A failed step throws CliStop with its exit code; the dispatcher prints the
// message on stderr. Order inside a command: pair lookup (Requirement 2.5),
// Unit and run configuration (Requirement 6.8, 7.10, 8.7), Sandbox and the
// Guard pre-check of every output write (Requirement 10.9), toolchain version
// queries (Requirement 2.3, 2.4), then the engine.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ToolchainMissingError, UnknownPairError } from "../adapters/registry.js";
import type { AdapterPair, SourceAdapter } from "../adapters/types.js";
import type { DefaultRegistry } from "../adapters/index.js";
import { currentKeyValues } from "../config.js";
import { redact } from "../redact.js";
import { type EngineRunResult, unitFileStem } from "../engine/engine-run.js";
import { ConfigError, createSecretTest } from "../engine/pinned-env.js";
import { type RunConfig, resolveRunConfig, unitId } from "../engine/run-config.js";
import { Sandbox } from "../engine/sandbox.js";
import type { Toolchain } from "../engine/trace-codec.js";
import type { UnitRef } from "../engine/types.js";
import { envSupport, readGitCommit } from "../mcp/env.js";
import { gateExamples, scriptSource } from "../port-project/package-gate.js";
import type { Product } from "../product.js";
import { EXIT } from "../rewa/status.js";
import { EXIT_USAGE, type CommandContext, type FlagValues } from "./command.js";
import { exampleLines } from "./gate-summary.js";

/** Stops a command with an exit code and a message for stderr. */
export class CliStop extends Error {
  constructor(
    readonly exitCode: number,
    message: string,
    /** Print the command's usage line after the message (usage errors). */
    readonly usage = false,
  ) {
    super(message);
    this.name = "CliStop";
  }
}

/** The configuration that --config names, or `name` in the current folder; without one the user gets a complete example. */
export function configInFolder(flags: FlagValues, ctx: Pick<CommandContext, "cwd">, name: string, example: string): string {
  if (flags.config !== undefined) return flags.config as string;
  const path = join(ctx.cwd, name);
  if (!existsSync(path)) throw new CliStop(EXIT_USAGE, `there is no ${name} in this folder. Write one, for example:\n  ${example}\nOr name another file with --config <file>`);
  return path;
}

/** Default parent of run directories: outside any source checkout, as for the MCP_Server. */
export function defaultRunsDir(product: Product): string {
  return join(homedir(), `.${product.cliName}`, "runs");
}

/** `cli-20261204-153000-a1b2c3`: UTC time plus 3 random bytes. */
export function newRunId(now: Date = new Date()): string {
  const t = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  return `cli-${t}-${randomBytes(3).toString("hex")}`;
}

/** The pair, or exit 2 naming close ones, before any toolchain query (Requirement 2.5). */
export function lookupPair(registry: DefaultRegistry, name: string): AdapterPair {
  try {
    return registry.get(name);
  } catch (e) {
    if (e instanceof UnknownPairError) throw new CliStop(e.exitCode, e.message);
    throw e;
  }
}

/** `<file>#<symbol>` with a relative file; undefined for any other shape. */
export function parseUnitRef(text: string): UnitRef | undefined {
  const i = text.lastIndexOf("#");
  if (i <= 0 || i === text.length - 1) return undefined;
  const file = text.slice(0, i).replace(/\\/g, "/");
  const symbol = text.slice(i + 1);
  if (file.startsWith("/") || /^[A-Za-z]:/.test(file) || file.split("/").includes("..")) return undefined;
  return { file, symbol };
}

/**
 * The Unit named by `--unit`: `<file>#<symbol>` (the file must exist, else a
 * usage error), or a bare symbol that matches exactly one Unit the Source_Adapter
 * discovers in the checkout (the form the plugin templates print).
 */
export async function resolveUnit(pair: AdapterPair, repoRoot: string, text: string, approved: boolean): Promise<UnitRef> {
  const ref = parseUnitRef(text);
  if (ref !== undefined) {
    const abs = join(repoRoot, ...ref.file.split("/"));
    if (!existsSync(abs) || !statSync(abs).isFile()) throw new CliStop(EXIT_USAGE, `--unit: path does not exist: ${abs}`, true);
    return ref;
  }
  if (text.includes("#") || text.includes("/") || text.includes("\\")) {
    throw new CliStop(EXIT_USAGE, `--unit must be "<file>#<symbol>" with a relative <file>, or a symbol name; got ${JSON.stringify(text)}`, true);
  }
  const source = pair.source();
  requireListing(source, approved);
  const units = (await source.discoverUnits(repoRoot)).filter((u) => u.symbol === text);
  if (units.length === 1) return units[0];
  if (units.length === 0) throw new CliStop(EXIT_USAGE, `no function named ${JSON.stringify(text)} in ${repoRoot}; pass --unit "<file>#<symbol>"`);
  throw new CliStop(EXIT_USAGE, `${units.length} Units are named ${JSON.stringify(text)}: ${units.map(unitId).join(", ")}; pass --unit "<file>#<symbol>"`);
}

/** Stops before the functions are listed when that runs code of the repository and nobody approved it. */
export function requireListing(source: SourceAdapter, approved: boolean): void {
  if (source.listingRuns && !approved)
    throw new CliStop(EXIT.incomplete, "approval required: listing the functions of this original loads its files, which runs code in them; rerun with --approve");
}

/** Reads and validates the run configuration (defaults when `path` is undefined); exit 2 listing every issue. */
export function loadRunConfigFile(
  path: string | undefined,
  unit: UnitRef,
  keyValues: readonly string[],
  overrides: { caseBudget?: number; fuzzSeed?: number } = {},
): RunConfig {
  let raw: unknown;
  if (path !== undefined) {
    const text = readFileSync(path, "utf8");
    try {
      raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch (e) {
      throw new CliStop(EXIT_USAGE, `run configuration ${path} is not valid JSON: ${(e as Error).message}`);
    }
  }
  const r = resolveRunConfig(raw, {
    support: envSupport(raw),
    secret: createSecretTest([...keyValues]),
    units: [unitId(unit)],
    overrides: {
      ...(overrides.caseBudget === undefined ? {} : { caseBudget: overrides.caseBudget }),
      ...(overrides.fuzzSeed === undefined ? {} : { fuzzSeed: overrides.fuzzSeed }),
    },
  });
  if (!r.ok) {
    const err = new ConfigError(r.issues);
    throw new CliStop(EXIT_USAGE, path === undefined ? err.message : err.message.replace("invalid run configuration", `invalid run configuration ${path}`));
  }
  return r.config;
}

/** Opens the run's Sandbox under `ctx.runsDir`; exit 2 when it would overlap the source checkout. */
export function openRunSandbox(ctx: CommandContext, repoRoot: string, opts: { approved: boolean; allowedHosts: string[]; engine: string }): Sandbox {
  try {
    return Sandbox.open({
      runId: ctx.newRunId(),
      runsDir: ctx.runsDir,
      sourceDir: repoRoot,
      allowedHosts: opts.allowedHosts,
      approved: opts.approved,
      dryRun: false,
      engine: opts.engine,
    });
  } catch (e) {
    throw new CliStop(EXIT_USAGE, (e as Error).message);
  }
}

/** Output files of an engine run for one Unit, relative to the sandbox output directory. */
export function reportFiles(unit: UnitRef): string[] {
  const stem = unitFileStem(unit);
  return [`reports/${stem}.parity.json`, `reports/${stem}.parity.md`, "cost-ledger.json"];
}

/**
 * Passes every planned output write to the Guard before anything runs, so a
 * run without `--approve` stops here with the rule id and writes no file
 * (Requirement 10.9). Each check is recorded in the run's Audit_Log.
 */
export function requireWrites(sandbox: Sandbox, rel: readonly string[]): void {
  for (const r of rel) {
    const c = sandbox.check({ kind: "write", path: sandbox.resolvePath(r) });
    if (c.outcome === "gated") throw new CliStop(EXIT.incomplete, `approval required: ${c.action} [${c.ruleId}] ${c.reason}; rerun with --approve`);
    if (c.outcome === "denied") throw new CliStop(EXIT.incomplete, `denied: ${c.action} [${c.ruleId}] ${c.reason}`);
  }
}

/** Toolchain version queries of the pair, recorded in the Audit_Log (Requirement 2.3); exit 3 naming each missing toolchain and its install hint (Requirement 2.4). Returns the source toolchain. */
export async function checkToolchains(registry: DefaultRegistry, pair: AdapterPair, sandbox: Sandbox): Promise<Toolchain> {
  try {
    const results = await registry.checkToolchains(pair.pair, { audit: sandbox.audit });
    const src = results.find((r) => r.adapter === "source");
    return { name: src?.toolchain ?? "unknown", version: src?.version ?? "unknown" };
  } catch (e) {
    if (e instanceof ToolchainMissingError) throw new CliStop(e.exitCode, e.message);
    throw e;
  }
}

/** The checkout's HEAD commit, read without running git. */
export function sourceCommit(repoRoot: string): string {
  return readGitCommit(repoRoot);
}

/** 0 only at "parity", 1 when the port differs or does not build, 3 when nothing could be compared. */
export function engineExitCode(r: EngineRunResult): number {
  if (r.status === "verdict" && r.verdict === "parity") return EXIT.passed;
  return r.status === "verdict" && r.verdict === "failed" && r.failingCheck !== "no cases" ? EXIT.failed : EXIT.incomplete;
}

/** Prints the verdict and the Parity_Report path on stdout (Requirement 18.2), or the stop on stderr. Returns the exit code. */
export function printEngineResult(ctx: CommandContext, command: string, r: EngineRunResult, sandbox: Sandbox): number {
  const { io, product } = ctx;
  if (r.status === "error") {
    io.err(`${product.cliName} ${command}: ${r.message}${r.ruleId === undefined ? "" : ` [${r.ruleId}]`}\n`);
    if (r.report !== undefined) io.err(`verdict: ${r.report.verdict}\n`);
    io.err(`audit log: ${sandbox.audit.filePath}\n`);
    return engineExitCode(r);
  }
  const examples = r.report.divergences.length === 0 ? [] : gateExamples(r.report, scriptSource(r.report.pair)).flatMap((e) => exampleLines(e));
  const lines = [
    `unit: ${r.unit}`,
    `verdict: ${r.verdict}${r.failingCheck === undefined ? "" : ` (${r.failingCheck})`}`,
    `reason: ${r.report.reason}`,
    ...(r.report.buildTail ? [`build diagnostics:\n${redact(r.report.buildTail, currentKeyValues())}`] : []),
    `divergences: ${r.report.divergenceCount}`,
    ...examples,
    `report: ${r.files.reportJson}`,
    `report (markdown): ${r.files.reportMarkdown}`,
    ...(r.tracePath === undefined ? [] : [`trace: ${r.tracePath}`]),
    `cost ledger: ${r.files.costLedger}`,
    `audit log: ${sandbox.audit.filePath}`,
    ...(r.files.patch === undefined ? [] : [`patch: ${r.files.patch.patchPath}`, `pull-request body: ${r.files.patch.prBodyPath}`]),
  ];
  io.out(`${lines.join("\n")}\n`);
  return engineExitCode(r);
}
