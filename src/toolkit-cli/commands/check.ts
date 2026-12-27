// `rewa check` (task 2.3; Requirements 3, 4). Contract mode, or the
// one-Obligation mode of Requirement 3.2 from --pair/--unit/--repo/--trace.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { readGitCommit } from "../../mcp/tools.js";
import { CheckUsageError, runCheck } from "../../rewa/check.js";
import { type Contract, ContractError, contractDigest, contractPair, loadContract, parseContract } from "../../rewa/contract.js";
import { fileSha256 } from "../../rewa/digest.js";
import { checkJUnit } from "../../rewa/junit.js";
import { type KnownFailures, KnownFailuresError, applyKnownFailures, loadKnownFailures } from "../../rewa/known-failures.js";
import { renderSummary, statusLine } from "../../rewa/report.js";
import { checkSarif, writeCiFiles } from "../../rewa/sarif.js";
import { exitCodeFor } from "../../rewa/status.js";
import { parseTrace } from "../../engine/trace-codec.js";
import { readFileSync } from "node:fs";
import type { CommandContext, CommandSpec, FlagValues } from "../command.js";
import { CliStop } from "../shared.js";

export const CHECK_COMMAND = "check";

/** argv prefix that reruns this CLI from the repository root. */
export function cliArgv(ctx: CommandContext): string[] {
  return ctx.product.cliName === "rewa" ? ["node", "dist/rewa-cli.js"] : ["node", "dist/toolkit-cli.js"];
}

/** Run directory parent for REWA commands: --runs-dir, else `runs/` under the working directory. */
export function rewaRunsDir(flags: FlagValues, ctx: CommandContext): string {
  return (flags["runs-dir"] as string | undefined) ?? join(ctx.cwd, "runs");
}

/** `check-20261211-051535-a1b2c3`. */
export function rewaRunId(ctx: CommandContext, prefix: string): string {
  return ctx.newRunId().replace(/^cli-/, `${prefix}-`);
}

/** The one-Obligation Contract of Requirement 3.2, built from --pair/--unit/--repo/--trace (also used by the MCP check tool). */
export function oneObligationContract(flags: FlagValues, ctx: Pick<CommandContext, "cwd">): { contract: Contract; raw: unknown } {
  const pair = flags.pair as string | undefined;
  const unit = flags.unit as string | undefined;
  const repo = flags.repo as string | undefined;
  const trace = flags.trace as string | undefined;
  if (pair === undefined || unit === undefined || repo === undefined || trace === undefined) {
    throw new CliStop(2, "pass --contract <file>, or all of --pair, --unit, --repo and --trace to check one function", true);
  }
  const [src, tgt] = pair.split("->");
  const parsed = parseTrace(readFileSync(trace));
  if (!parsed.ok) throw new CliStop(2, `--trace ${trace} is not a valid recording`);
  // The working directory itself is "." (an empty source.repo fails the Contract schema).
  const rel = (p: string): string => relative(ctx.cwd, p).split(/[\\/]/).join("/") || ".";
  const raw = {
    schema: "rewa.contract/1",
    id: `adhoc.${unit.replace(/[^A-Za-z0-9]+/g, "-")}`,
    version: 1,
    job: "port",
    owner: { name: "adhoc", may: [] },
    source: { repo: rel(repo), commit: readGitCommit(repo), language: src },
    target: { language: tgt, toolchain: { name: tgt, min: "0" } },
    replaceSource: true,
    policy: {
      id: "adhoc",
      version: 1,
      setOn: new Date().toISOString().slice(0, 10),
      numeric: { mode: "exact", nanEqualsNan: true, signedZero: true, typeTagObservable: tgt === "go" || tgt === "python" },
      errorMap: "pair-default",
      messages: "ignore",
      rationale: "Built from command-line flags for a one-Obligation check (Requirement 3.2).",
    },
    env: { zones: parsed.meta.env.zones, locales: parsed.meta.env.locales, clock: `fixed:${parsed.meta.env.instant}`, seed: parsed.meta.env.seed },
    obligations: [
      {
        id: "ADHOC-TRACE-001",
        criticality: "required",
        surface: "function",
        entry: parsed.meta.unit,
        observe: ["outcome", "return.value", "throw.class"],
        oracle: { kind: "trace", path: rel(trace), sha256: fileSha256(trace) },
        check: "replay",
      },
    ],
    exclude: [],
    deltas: [],
  };
  const r = parseContract(raw);
  if (!r.ok) throw new CliStop(2, `cannot build a contract from the flags: ${r.issues.map((i) => `${i.pointer}: ${i.message}`).join("; ")}`);
  return { contract: r.contract, raw };
}

export const checkCommand: CommandSpec = {
  name: CHECK_COMMAND,
  summary: "check a port against a contract, which lists what has to stay the same; exit 0 passed, 1 failed, 3 incomplete",
  usesLlm: false,
  flags: [
    { name: "contract", kind: "file", value: "<file>", description: "The contract file (rewa.contract/1).", example: "--contract examples/date-fns-isvalid/rewa.contract.json" },
    { name: "candidate", kind: "dir", value: "<dir>", description: "Folder of the port; only read.", required: true, example: "--candidate examples/date-fns-isvalid/ports/corrected" },
    { name: "only", kind: "string", value: "<id>[,<id>]", description: "Check only these points of the contract. The result then covers only them.", example: "--only ISVALID-YEAR1-001" },
    { name: "json", kind: "boolean", description: "Print one JSON document on stdout; progress goes to stderr." },
    { name: "quiet", kind: "boolean", description: "Print only the Status line (ignored with --json)." },
    { name: "verbose", kind: "boolean", description: "Also print the full report and the paths of the recordings on stderr." },
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Where the files of each run go. Default: runs/ in this folder.", example: "--runs-dir runs" },
    { name: "run-id", kind: "string", value: "<id>", description: "Run directory name. Default: check-<UTC time>-<random>.", example: "--run-id corrected-1" },
    { name: "pair", kind: "string", value: "<source->target>", description: "Without a contract: the two languages.", example: '--pair "typescript->go"' },
    { name: "unit", kind: "string", value: "<file>#<symbol>", description: "Without a contract: the function.", example: "--unit pkgs/core/src/isValid/index.ts#isValid" },
    { name: "repo", kind: "dir", value: "<dir>", description: "Without a contract: the folder of the original.", example: "--repo vendor/date-fns" },
    { name: "trace", kind: "file", value: "<file>", description: "Without a contract: the recording of the original.", example: "--trace examples/date-fns-isvalid/range.trace" },
    { name: "known-failures", kind: "file", value: "<file>", description: "Failures that you know already, one {obligation, input} on each line. They are listed as known, and the result stays failed.", example: "--known-failures known.jsonl" },
    { name: "known-sha256", kind: "string", value: "<digest>", description: "Owner-pinned SHA-256 of the known-failures file. Required with --known-failures.", example: "--known-sha256 <digest>" },
    { name: "junit", kind: "path", value: "<file>", description: "Also write JUnit XML of the result here. Never changes the exit code.", example: "--junit rewa.junit.xml" },
    { name: "sarif", kind: "path", value: "<file>", description: "Also write SARIF 2.1.0 of the result here. Never changes the exit code.", example: "--sarif rewa.sarif" },
  ],
  examples: [
    "check --contract examples/date-fns-isvalid/rewa.contract.json --candidate examples/date-fns-isvalid/ports/corrected",
    "check --contract examples/date-fns-isvalid/rewa.contract.json --candidate examples/date-fns-isvalid/ports/corrected --only ISVALID-YEAR1-001 --json",
  ],
  async run(flags, ctx) {
    const { io } = ctx;
    const json = flags.json === true;
    let contract: Contract;
    let digest: string;
    let contractPath: string;
    let adhocRaw: unknown;
    const runsDir = rewaRunsDir(flags, ctx);
    const runId = (flags["run-id"] as string | undefined) ?? rewaRunId(ctx, "check");
    if (!/^[A-Za-z0-9._-]+$/.test(runId)) throw new CliStop(2, `--run-id must be letters, digits, ".", "_" or "-": ${runId}`, true);
    if (flags.contract !== undefined) {
      try {
        const l = loadContract(flags.contract as string);
        contract = l.contract;
        digest = l.digest;
      } catch (e) {
        if (e instanceof ContractError) throw new CliStop(2, e.message);
        throw e;
      }
      contractPath = flags.contract as string;
    } else {
      const b = oneObligationContract(flags, ctx);
      contract = b.contract;
      adhocRaw = b.raw;
      digest = contractDigest(b.raw);
      contractPath = join(runsDir, runId, "contract.json");
    }
    if ((flags["known-failures"] === undefined) !== (flags["known-sha256"] === undefined))
      throw new CliStop(2, "pass --known-failures and --known-sha256 together", true);
    let known: KnownFailures | undefined;
    try {
      if (flags["known-failures"] !== undefined) known = loadKnownFailures(flags["known-failures"] as string, flags["known-sha256"] as string);
    } catch (e) {
      if (e instanceof KnownFailuresError) throw new CliStop(2, e.message);
      throw e;
    }
    const only = flags.only === undefined ? undefined : (flags.only as string).split(",").map((s) => s.trim()).filter((s) => s !== "");
    if (adhocRaw !== undefined) {
      mkdirSync(join(runsDir, runId), { recursive: true });
      writeFileSync(contractPath, `${JSON.stringify(adhocRaw, null, 2)}\n`);
    }
    try {
      const out = await runCheck({
        contract,
        contractDigest: digest,
        contractPath: resolve(ctx.cwd, contractPath),
        candidateDir: flags.candidate as string,
        root: ctx.cwd,
        ...(only === undefined ? {} : { only }),
        runsDir,
        runId,
        registry: ctx.registry,
        cliArgv: cliArgv(ctx),
        log: (line) => io.err(`${line}\n`),
        allowExistingRunDir: adhocRaw !== undefined,
      });
      if (flags.verbose === true) for (const f of out.files) io.err(`file: ${f}\n`);
      writeCiFiles({
        junit: flags.junit as string | undefined, sarif: flags.sarif as string | undefined, cwd: ctx.cwd,
        suites: () => checkJUnit(out.result), findings: () => checkSarif(out.result, resolve(ctx.cwd, flags.candidate as string)),
        warn: (line) => io.err(`${line}\n`),
      });
      const pair = contractPair(contract);
      const knownSummary = known === undefined ? undefined : applyKnownFailures(out, known);
      if (json) io.out(`${JSON.stringify(knownSummary === undefined ? out.result : { ...out.result, known: knownSummary }, null, 2)}\n`);
      else if (flags.quiet === true) io.out(`${statusLine(out.result, pair)}\n`);
      else io.out(renderSummary(out.result, pair));
      if (knownSummary !== undefined && !json && flags.quiet !== true)
        io.out(`Known failures   ${knownSummary.matched}/${knownSummary.failing} failing cases are listed${knownSummary.knownOnly ? "; every failure is known, the Status stays failed" : ""}\n`);
      return exitCodeFor(out.result.status);
    } catch (e) {
      if (e instanceof CheckUsageError) throw new CliStop(2, e.message);
      throw e;
    }
  },
};
