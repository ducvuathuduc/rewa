// `gate`: the definition of done (task 20.1; Requirements 5.6, 10.1, 18.2, 18.8).
//
// Replays a Trace_File (or records the source first when `--trace` is not
// given) against the port, fuzzes, runs the Stub_Gate and decides the
// Parity_Gate verdict from exit codes and Differ output only. Prints one
// summary (`../gate-summary.ts`; the `twinport` bin keeps its lines for one
// Unit) and exits 0 when everything matches, 1 when the port differs or does
// not build, 2 for a wrong command and 3 when something could not be compared.
// Makes no LLM and no SIE call and no network call (Requirement 18.8): the
// Sandbox allows no host.
//
// The run's writes (Parity_Report, Cost_Ledger summary, Trace_File when it
// records, Patch_Artifact at "parity") all go to the run's sandbox output
// directory and need `--approve`; without it the Guard gates them (G-GATE-7)
// and the command stops before any adapter or toolchain runs.

import { join } from "node:path";
import { detectPair } from "../../adapters/detect.js";
import { runEngine } from "../../engine/engine-run.js";
import { traceFileName } from "../../engine/recorder.js";
import { currentKeyValues } from "../../config.js";
import type { AdapterPair } from "../../adapters/types.js";
import type { Sandbox } from "../../engine/sandbox.js";
import type { UnitRef } from "../../engine/types.js";
import { type PackageGateResult, checkSingleGate, gateGoPackage, gatePackage, gateResult, gateUnits, isGoPackage, oneByOne, trackGate, watchBuild } from "../../port-project/package-gate.js";
import { redact } from "../../redact.js";
import { gateCard } from "../../tui/card.js";
import { terminalOf } from "../../tui/terminal.js";
import { paint } from "../../ui.js";
import type { CommandContext, CommandSpec } from "../command.js";
import { type ProgressLine, progressLine } from "../gate-progress.js";
import { FAILED_BEFORE, type GateFacts, gateAfter, gateJson, gateText, nothingToCall, saveGateResult } from "../gate-summary.js";
import {
  CliStop,
  checkToolchains,
  loadRunConfigFile,
  lookupPair,
  openRunSandbox,
  printEngineResult,
  reportFiles,
  requireListing,
  requireWrites,
  resolveUnit,
  sourceCommit,
} from "../shared.js";

export const GATE_COMMAND = "gate";

export const gateCommand: CommandSpec = {
  name: GATE_COMMAND,
  summary: "check every public function of a port against the original in one call; exit 0 passed, 1 failed, 2 wrong command, 3 incomplete",
  usesLlm: false,
  flags: [
    { name: "port-dir", kind: "dir", value: "<dir>", description: "Directory of the port: a Go module, a Cargo package or port files; only read.", required: true },
    { name: "pair", kind: "string", value: "<source->target>", description: 'The two languages, as `pairs` lists them, e.g. "typescript->go". Default: read from the files of --repo and --port-dir.' },
    { name: "unit", kind: "string", value: "<file>#<symbol>", description: "Check one function: its file below --repo and its name, or only the name when one function has it. Default: every public function." },
    { name: "trace", kind: "file", value: "<file>", description: "A recording to compare with. Default: run the original first." },
    { name: "repo", kind: "dir", value: "<dir>", description: "Folder of the original; only read. Default: this folder." },
    { name: "config", kind: "file", value: "<file>", description: "Settings file (JSON): clock, time zone, number of inputs, tolerance for numbers, how error texts are matched. Default: the built-in values." },
    { name: "seed", kind: "int", value: "<n>", description: "Another number gives other random inputs, 0 to 4294967295. It wins over the settings file." },
    { name: "budget", kind: "int", value: "<n>", description: "How many random inputs, 0 to 100000. It wins over the settings file." },
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Where the files of each run go. Default: ~/.{cli}/runs." },
    { name: "json", kind: "boolean", description: "Print one JSON document. Every differing call is in .rewa/last/report.json." },
    { name: "approve", kind: "boolean", description: "Allow the run: it executes the original and the port on this computer and writes reports into a folder of its own." },
  ],
  examples: [
    "gate --port-dir rust-port --approve",
    'gate --pair "typescript->go" --unit addDays --trace traces/addDays.trace.jsonl --port-dir port --approve',
    'gate --pair "javascript->typescript" --unit "src/pricing.js#lineTotal" --port-dir port --repo . --seed 1 --budget 200 --approve',
  ],
  async run(flags, ctx) {
    const registry = ctx.registry();
    const repoRoot = (flags.repo as string | undefined) ?? ctx.cwd;
    const pair = lookupPair(registry, (flags.pair as string | undefined) ?? detected(registry.names(), repoRoot, flags["port-dir"] as string));
    const keyValues = currentKeyValues();
    if (flags.unit === undefined) return gateWholePackage(flags, ctx, pair, repoRoot, keyValues);
    const unit = await resolveUnit(pair, repoRoot, flags.unit as string, flags.approve === true);
    const config = loadRunConfigFile(flags.config as string | undefined, unit, keyValues, {
      ...(flags.budget === undefined ? {} : { caseBudget: flags.budget as number }),
      ...(flags.seed === undefined ? {} : { fuzzSeed: flags.seed as number }),
    });
    const tracePath = flags.trace as string | undefined;
    const sandbox = openRunSandbox(ctx, repoRoot, { approved: flags.approve === true, allowedHosts: [], engine: "toolkit-cli" });
    sandbox.audit.append("toolkit-cli", "run_start", { command: GATE_COMMAND, pair: pair.pair, unit: `${unit.file}#${unit.symbol}`, ...(tracePath === undefined ? {} : { tracePath }) });
    requireWrites(sandbox, [...(tracePath === undefined ? [traceFileName(unit)] : []), ...reportFiles(unit)]);
    if (tracePath !== undefined) sandbox.require({ kind: "read", path: tracePath });
    const toolchain = await checkToolchains(registry, pair, sandbox);
    const started = Date.now();
    let build: string | undefined;
    const line = progress(flags, ctx);
    const source = pair.source();
    const target = watchBuild(pair.target(), trackGate(1, line.tell), (output) => (build = output));
    const r = await runEngine({
      unit,
      repoRoot,
      source,
      target,
      portDir: flags["port-dir"] as string,
      pair,
      config,
      sandbox,
      commit: sourceCommit(repoRoot),
      toolchain,
      ...(tracePath === undefined ? {} : { tracePath }),
      ...(pair.scanner === undefined ? {} : { scanner: pair.scanner }),
      keyValues,
      shrink: false,
    }).finally(line.end);
    const checked = await checkSingleGate({ pair, repoRoot, portDir: flags["port-dir"] as string, unit, run: r, source, target, config });
    const gated = gateResult(pair, [{ api: unit.symbol, unit, run: checked.run, ...(checked.failure === undefined ? {} : { failure: checked.failure }), ...(build === undefined ? {} : { build }) }]);
    const withNotes = checked.notes.length === 0 ? gated : { ...gated, notes: [...(gated.notes ?? []), ...checked.notes] };
    const code =
      ctx.product.cliName === "rewa" || flags.json === true
        ? printGate(flags, ctx, pair, repoRoot, withNotes, started)
        : printEngineResult(ctx, GATE_COMMAND, checked.run, sandbox);
    sandbox.audit.append("toolkit-cli", "run_done", { command: GATE_COMMAND, unit: checked.run.unit, ...(checked.run.status === "verdict" ? { verdict: checked.run.verdict } : { error: checked.run.message }), exitCode: code });
    return code;
  },
};

function detected(names: readonly string[], repoRoot: string, portDir: string): string {
  try {
    return detectPair(names, repoRoot, portDir);
  } catch (e) {
    throw new CliStop(2, `${(e as Error).message}.`);
  }
}

/** Progress on stderr; `--json` and the `twinport` bin print none. */
function progress(flags: Readonly<Record<string, unknown>>, ctx: CommandContext): ProgressLine {
  const live = process.stderr.isTTY === true && ctx.env.TERM !== "dumb";
  return progressLine(ctx.product.cliName === "rewa" && flags.json !== true ? ctx.io.err : () => {}, live);
}

/** Differing calls per function in `--json`; `.rewa/last/report.json` has them all. */
const JSON_CALLS = 3;

/** Saves the full result under `.rewa/last/` and prints the summary, or JSON. Returns the exit code. */
function printGate(flags: Readonly<Record<string, unknown>>, ctx: CommandContext, pair: AdapterPair, repoRoot: string, result: PackageGateResult, started: number): number {
  const ranWith = pair.source().ranWith?.(repoRoot);
  const r = ranWith === undefined ? result : { ...result, ranWith };
  const facts: GateFacts = { pair: pair.pair, ms: Date.now() - started, cwd: ctx.cwd, portDir: flags["port-dir"] as string, again: "run the same command again" };
  const keyValues = currentKeyValues();
  const saved = saveGateResult(r, facts, keyValues);
  const t = terminalOf(process.stdout, ctx.env);
  const text = (): string => (t.live && ctx.product.cliName === "rewa" ? `${[...gateCard(t, r, facts), "", ...gateAfter(r, facts, paint, saved)].join("\n").trimEnd()}\n` : gateText(r, facts, paint, saved));
  ctx.io.out(redact(flags.json === true ? `${JSON.stringify(gateJson(r, facts, JSON_CALLS), null, 1)}\n` : text(), keyValues));
  return r.exitCode;
}

/** `gate` without `--unit`: every public function. */
async function gateWholePackage(flags: Readonly<Record<string, unknown>>, ctx: CommandContext, pair: AdapterPair, repoRoot: string, keyValues: string[]): Promise<number> {
  if (flags.trace !== undefined) throw new CliStop(2, "--trace needs --unit: a recording holds one function", true);
  const portDir = flags["port-dir"] as string;
  const started = Date.now();
  const print = (r: PackageGateResult): number => printGate(flags, ctx, pair, repoRoot, r, started);
  const open = (unit: UnitRef): Sandbox => {
    const sandbox = openRunSandbox(ctx, repoRoot, { approved: flags.approve === true, allowedHosts: [], engine: "toolkit-cli" });
    sandbox.audit.append("toolkit-cli", "run_start", { command: GATE_COMMAND, pair: pair.pair, unit: `${unit.file}#${unit.symbol}` });
    requireWrites(sandbox, [traceFileName(unit), ...reportFiles(unit)]);
    return sandbox;
  };
  if (isGoPackage(pair, repoRoot)) {
    const sandbox = open({ file: "package.json", symbol: "package" });
    await checkToolchains(ctx.registry(), pair, sandbox);
    const line = progress(flags, ctx);
    line.say("Running the original, then building and testing the port ...");
    // The run blocks this process: let the line out first.
    await new Promise((done) => setImmediate(done));
    const r = gateGoPackage({ repoRoot, portDir, seed: flags.seed as number | undefined, runsDir: sandbox.dir });
    line.end();
    if (!oneByOne(r, repoRoot)) return print(r);
  }
  const source = pair.source();
  requireListing(source, flags.approve === true);
  const found = await gateUnits(pair, source, repoRoot, portDir).finally(() => source.dispose?.());
  if (found.units.length === 0) throw new CliStop(3, nothingToCall(found.notChecked));
  const first = { unit: found.units[0].unit, sandbox: open(found.units[0].unit) };
  const toolchain = await checkToolchains(ctx.registry(), pair, first.sandbox);
  const line = progress(flags, ctx);
  return print(await gatePackage(
    {
      repoRoot,
      portDir,
      pair,
      commit: sourceCommit(repoRoot),
      toolchain,
      keyValues,
      config: (unit) =>
        loadRunConfigFile(flags.config as string | undefined, unit, keyValues, {
          ...(flags.budget === undefined ? {} : { caseBudget: flags.budget as number }),
          ...(flags.seed === undefined ? {} : { fuzzSeed: flags.seed as number }),
        }),
      sandbox: (unit) => (unit === first.unit ? first.sandbox : open(unit)),
      onProgress: line.tell,
      memory: join(ctx.cwd, FAILED_BEFORE),
    },
    found,
  ).finally(line.end));
}
