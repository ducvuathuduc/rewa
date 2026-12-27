// `fuzz`: record the source on the Edge_Set and seeded random Cases, replay
// them against the port and shrink each diverging Case (task 20.2;
// Requirements 7, 18.8).
//
// Mirrors the MCP `fuzz` tool: like `gate` but it records the source first
// (no `--trace`), shrinking stays on, and `--seed`/`--budget` override the run
// configuration. Makes no LLM or SIE call: the Sandbox allows no host. Writes
// the Trace_File, the report and the Cost_Ledger summary into the run's
// sandbox output directory; without `--approve` the Guard gates them and the
// command stops before any adapter or toolchain runs.

import { currentKeyValues } from "../../config.js";
import { runEngine } from "../../engine/engine-run.js";
import { traceFileName } from "../../engine/recorder.js";
import type { CommandSpec } from "../command.js";
import { checkToolchains, loadRunConfigFile, lookupPair, openRunSandbox, printEngineResult, reportFiles, requireWrites, resolveUnit, sourceCommit } from "../shared.js";

export const FUZZ_COMMAND = "fuzz";

export const fuzzCommand: CommandSpec = {
  name: FUZZ_COMMAND,
  summary: "compare one function with edge cases and random inputs, and make each failing input as small as possible",
  usesLlm: false,
  flags: [
    {
      name: "pair",
      kind: "string",
      value: "<source->target>",
      description: 'The two languages, as `pairs` lists them, e.g. "typescript->go".',
      required: true,
      example: '--pair "typescript->go"',
    },
    {
      name: "unit",
      kind: "string",
      value: "<file>#<symbol>",
      description: 'The function: its file below --repo and its name, or only the name when one function has it.',
      required: true,
      example: "--unit addDays",
    },
    {
      name: "port-dir",
      kind: "dir",
      value: "<dir>",
      description: "Folder of the port; only read.",
      required: true,
      example: "--port-dir port",
    },
    { name: "seed", kind: "int", value: "<n>", description: "Another number gives other random inputs, 0 to 4294967295. It wins over the settings file.", example: "--seed 1" },
    { name: "budget", kind: "int", value: "<n>", description: "How many random inputs, 0 to 100000. It wins over the settings file.", example: "--budget 200" },
    {
      name: "repo",
      kind: "dir",
      value: "<dir>",
      description: "Folder of the original; only read. Default: this folder.",
      example: "--repo .",
    },
    {
      name: "config",
      kind: "file",
      value: "<file>",
      description: "Settings file (JSON): clock, time zone, number of inputs, tolerance for numbers, how error texts are matched. Default: the built-in values.",
      example: "--config {cli}.config.json",
    },
    {
      name: "runs-dir",
      kind: "path",
      value: "<dir>",
      description: "Where the files of each run go. Default: ~/.{cli}/runs.",
      example: "--runs-dir runs",
    },
    { name: "approve", kind: "boolean", description: "Allow the run: it executes the original and the port on this computer and writes the reports.", example: "--approve" },
  ],
  examples: [
    'fuzz --pair "typescript->go" --unit addDays --port-dir port --seed 1 --budget 200 --approve',
    'fuzz --pair "javascript->typescript" --unit "src/pricing.js#lineTotal" --port-dir port --repo . --budget 50 --approve',
  ],
  async run(flags, ctx) {
    const registry = ctx.registry();
    const pair = lookupPair(registry, flags.pair as string);
    const repoRoot = (flags.repo as string | undefined) ?? ctx.cwd;
    const unit = await resolveUnit(pair, repoRoot, flags.unit as string, flags.approve === true);
    const keyValues = currentKeyValues();
    const config = loadRunConfigFile(flags.config as string | undefined, unit, keyValues, {
      ...(flags.budget === undefined ? {} : { caseBudget: flags.budget as number }),
      ...(flags.seed === undefined ? {} : { fuzzSeed: flags.seed as number }),
    });
    const sandbox = openRunSandbox(ctx, repoRoot, { approved: flags.approve === true, allowedHosts: [], engine: "toolkit-cli" });
    sandbox.audit.append("toolkit-cli", "run_start", { command: FUZZ_COMMAND, pair: pair.pair, unit: `${unit.file}#${unit.symbol}` });
    requireWrites(sandbox, [traceFileName(unit), ...reportFiles(unit)]);
    const toolchain = await checkToolchains(registry, pair, sandbox);
    const r = await runEngine({
      unit,
      repoRoot,
      source: pair.source(),
      target: pair.target(),
      portDir: flags["port-dir"] as string,
      pair,
      config,
      sandbox,
      commit: sourceCommit(repoRoot),
      toolchain,
      ...(pair.scanner === undefined ? {} : { scanner: pair.scanner }),
      keyValues,
    });
    const code = printEngineResult(ctx, FUZZ_COMMAND, r, sandbox);
    sandbox.audit.append("toolkit-cli", "run_done", { command: FUZZ_COMMAND, unit: r.unit, ...(r.status === "verdict" ? { verdict: r.verdict } : { error: r.message }), exitCode: code });
    return code;
  },
};
