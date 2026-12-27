// `record`: record what the source Unit returns, throws and prints into a
// Trace_File (task 20.2; Requirements 3, 6.8, 7.10, 18.8).
//
// Mirrors the MCP `record` tool: pair lookup, Unit resolution, run
// configuration, Sandbox with no allowed host, write pre-check through the
// Guard, toolchain version queries, signature, source scan -> Refuse_Path,
// Fuzzer plan, Recorder. Makes no LLM or SIE call and needs no key. The only
// write is the Trace_File in the run's sandbox output directory; without
// `--approve` the Guard gates it and the command stops before any adapter or
// toolchain runs.

import { readFileSync } from "node:fs";
import { currentKeyValues } from "../../config.js";
import { fixtureEvidence } from "../../engine/fixture-file.js";
import { sourceOutcomes } from "../../engine/engine-run.js";
import { cannotHold } from "../../adapters/limits.js";
import { planForSource } from "../../engine/fuzzer.js";
import { record, traceFileName } from "../../engine/recorder.js";
import { fromRun, fromScan, mustRefuse, refuse } from "../../engine/refuse.js";
import { unitId } from "../../engine/run-config.js";
import type { UnitSignature } from "../../engine/types.js";
import { EXIT } from "../../rewa/status.js";
import type { CommandSpec, Io } from "../command.js";
import { CliStop, checkToolchains, loadRunConfigFile, lookupPair, openRunSandbox, requireWrites, resolveUnit, sourceCommit } from "../shared.js";

export const RECORD_COMMAND = "record";

function printRefused(io: Io, id: string, reason: string, auditPath: string): void {
  io.out(`unit: ${id}\nverdict: refused\nreason: ${reason}\naudit log: ${auditPath}\n`);
}

export const recordCommand: CommandSpec = {
  name: RECORD_COMMAND,
  summary: "run one function of the original and keep what it returns, throws and prints",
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
      name: "config",
      kind: "file",
      value: "<file>",
      description: "Settings file (JSON): clock, time zone, number of inputs, tolerance for numbers, how error texts are matched. Default: the built-in values.",
      example: "--config {cli}.config.json",
    },
    {
      name: "fixture",
      kind: "file",
      value: "<file>",
      description: "File with inputs for the function.",
      example: "--fixture fixtures/addDays.json",
    },
    {
      name: "repo",
      kind: "dir",
      value: "<dir>",
      description: "Folder of the original; only read. Default: this folder.",
      example: "--repo .",
    },
    { name: "seed", kind: "int", value: "<n>", description: "Another number gives other random inputs, 0 to 4294967295. It wins over the settings file.", example: "--seed 1" },
    { name: "budget", kind: "int", value: "<n>", description: "How many random inputs, 0 to 100000. It wins over the settings file.", example: "--budget 200" },
    {
      name: "runs-dir",
      kind: "path",
      value: "<dir>",
      description: "Where the files of each run go. Default: ~/.{cli}/runs.",
      example: "--runs-dir runs",
    },
    { name: "approve", kind: "boolean", description: "Allow the run: it executes the original on this computer and writes the recording.", example: "--approve" },
  ],
  examples: [
    'record --pair "typescript->go" --unit addDays --repo . --budget 200 --approve',
    'record --pair "javascript->typescript" --unit "src/pricing.js#lineTotal" --repo . --fixture fixtures/lineTotal.json --approve',
  ],
  async run(flags, ctx) {
    const { io } = ctx;
    const registry = ctx.registry();
    const pair = lookupPair(registry, flags.pair as string);
    const repoRoot = (flags.repo as string | undefined) ?? ctx.cwd;
    const unit = await resolveUnit(pair, repoRoot, flags.unit as string, flags.approve === true);
    const id = unitId(unit);
    const keyValues = currentKeyValues();
    const config = loadRunConfigFile(flags.config as string | undefined, unit, keyValues, {
      ...(flags.budget === undefined ? {} : { caseBudget: flags.budget as number }),
      ...(flags.seed === undefined ? {} : { fuzzSeed: flags.seed as number }),
    });
    const fixturePath = flags.fixture as string | undefined;
    const sandbox = openRunSandbox(ctx, repoRoot, { approved: flags.approve === true, allowedHosts: [], engine: "toolkit-cli" });
    sandbox.audit.append("toolkit-cli", "run_start", { command: RECORD_COMMAND, pair: pair.pair, unit: id });
    let code: number = EXIT.incomplete;
    try {
      const tracePath = traceFileName(unit);
      requireWrites(sandbox, [tracePath]);
      if (fixturePath !== undefined) sandbox.require({ kind: "read", path: fixturePath });
      const fixture = fixturePath === undefined ? undefined : { path: fixturePath, text: readFileSync(fixturePath) };
      const toolchain = await checkToolchains(registry, pair, sandbox);
      const source = pair.source();
      let signature: UnitSignature;
      try {
        signature = await source.readSignature(repoRoot, unit, fixture === undefined ? undefined : fixtureEvidence(fixture.text), true);
      } catch (e) {
        throw new CliStop(EXIT.incomplete, `${id}: ${(e as Error).message}`);
      }
      if (pair.scanner !== undefined) {
        const signals = (await pair.scanner(repoRoot, signature)).map(fromScan);
        if (mustRefuse(signals)) {
          const r = refuse(id, signals, sandbox.audit);
          printRefused(io, id, r.reason, sandbox.audit.filePath);
          return code;
        }
      }
      const fuzzPlan = await planForSource(source, repoRoot, signature, { seed: config.fuzzSeed, caseBudget: config.caseBudget, typeMap: pair.typeMap, cannotHold: cannotHold(pair.pair) });
      const rec = await record({
        repoRoot,
        unit,
        adapter: source,
        env: config.pinned,
        seed: config.fuzzSeed,
        commit: sourceCommit(repoRoot),
        toolchain,
        sandbox,
        generated: fuzzPlan.cases,
        sortedTables: pair.sortedTables,
        tracePath,
        keyValues,
        ...(fixture === undefined ? {} : { fixture }),
      });
      switch (rec.status) {
        case "recorded": {
          const { returned, threw } = sourceOutcomes(rec.entries);
          const lines = [
            `unit: ${id}`,
            `trace: ${rec.tracePath}`,
            `digest: ${rec.digest}`,
            `cases: real ${rec.counts.real}, generated ${rec.counts.generated}, unrecordable ${rec.counts.unrecordable}`,
            `source: ${returned} returned, ${threw} threw${returned === 0 && signature.params.length > 0 ? " (the gate needs inputs that return a value: add --fixture)" : ""}`,
            `audit log: ${sandbox.audit.filePath}`,
          ];
          io.out(`${lines.join("\n")}\n`);
          code = 0;
          return code;
        }
        case "guard blocked":
          throw new CliStop(EXIT.incomplete, `${rec.message} [${rec.ruleId}]`);
        case "fixture error":
          throw new CliStop(EXIT.usage, rec.message);
        case "nondeterminism": {
          const r = refuse(id, [fromRun(rec.signal, unit.file, "source")], sandbox.audit);
          printRefused(io, id, r.reason, sandbox.audit.filePath);
          return code;
        }
        default:
          throw new CliStop(EXIT.incomplete, rec.message);
      }
    } catch (e) {
      code = e instanceof CliStop ? e.exitCode : EXIT.incomplete;
      throw e;
    } finally {
      sandbox.audit.append("toolkit-cli", "run_done", { command: RECORD_COMMAND, unit: id, exitCode: code });
    }
  },
};
