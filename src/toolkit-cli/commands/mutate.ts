// `rewa mutate`: plant small changes in a copy of a passing candidate and
// report which ones the gate cannot tell apart from it.

import { DEFAULT_LIMIT, DEFAULT_SEED, DEFAULT_TIMEOUT_S, MAX_LIMIT, type Gate, MutateRefusal, runMutate } from "../../rewa/mutate.js";
import type { CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";
import { boundedSummary } from "./app.js";

export const mutateCommand: CommandSpec = {
  name: "mutate",
  summary: "plant small changes in a copy of a passing candidate and list the ones the gate still passes; exit 0 every mutant killed, 1 a mutant survived, 3 incomplete",
  usesLlm: false,
  flags: [
    { name: "candidate", kind: "dir", value: "<dir>", description: "Candidate that passes the gate. Only a temporary copy is changed.", required: true, example: "--candidate port" },
    { name: "contract", kind: "file", value: "<file>", description: "Check mutants with `rewa check` against this Contract (a one-unit check writes it into its run directory as contract.json).", example: "--contract runs/check-ID/contract.json" },
    { name: "suite", kind: "string", value: "<id>", description: "Check mutants with `rewa review` on this bundled suite instead: date, escape, integer or float.", example: "--suite escape" },
    { name: "target", kind: "string", value: "<language>", description: "Review target with --suite: go (default), rust, python or cargo.", example: "--target python" },
    { name: "member", kind: "string", value: "<name>", description: "Cargo workspace package name with --suite.", example: "--member frontend" },
    { name: "challenge", kind: "file", value: "<file>", description: "Reviewer challenge file with --suite.", example: "--challenge review/more.json" },
    { name: "limit", kind: "int", value: "<n>", description: `Mutants to try, 1 to ${MAX_LIMIT}. Default ${DEFAULT_LIMIT}.`, example: "--limit 10" },
    { name: "seed", kind: "int", value: "<n>", description: `Seed of the site selection. Default ${DEFAULT_SEED}.`, example: "--seed 1" },
    { name: "timeout", kind: "int", value: "<seconds>", description: `Time for all mutants together. Default ${DEFAULT_TIMEOUT_S}.`, example: "--timeout 300" },
    { name: "json", kind: "boolean", description: "Print one rewa.mutate/1 JSON document; progress goes to stderr." },
  ],
  examples: ["mutate --candidate port --suite escape", "mutate --candidate ts-port --contract runs/check-ID/contract.json --limit 10 --json"],
  async run(flags, ctx) {
    const contract = flags.contract as string | undefined;
    const suite = flags.suite as string | undefined;
    if ((contract === undefined) === (suite === undefined)) throw new CliStop(2, "pass --contract <file> or --suite <id>, not both", true);
    if (contract !== undefined && (flags.target !== undefined || flags.member !== undefined || flags.challenge !== undefined)) {
      throw new CliStop(2, "--target, --member and --challenge go with --suite", true);
    }
    const gate: Gate = contract !== undefined
      ? { kind: "check", contract }
      : { kind: "review", suite: suite!, ...(flags.target ? { target: flags.target as string } : {}), ...(flags.member ? { member: flags.member as string } : {}), ...(flags.challenge ? { challenge: flags.challenge as string } : {}) };
    const timeout = flags.timeout as number | undefined;
    if (timeout !== undefined && timeout < 1) throw new CliStop(2, "--timeout must be at least 1 second");
    let r;
    try {
      r = runMutate({
        gate, candidate: flags.candidate as string, cwd: ctx.cwd,
        ...(flags.limit === undefined ? {} : { limit: flags.limit as number }),
        ...(flags.seed === undefined ? {} : { seed: flags.seed as number }),
        ...(timeout === undefined ? {} : { timeoutSeconds: timeout }),
        log: (l) => ctx.io.err(l + "\n"),
      });
    } catch (e) {
      if (e instanceof MutateRefusal) throw new CliStop(/^--limit/.test(e.message) ? 2 : 3, e.message);
      throw e;
    }
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    const survivors = r.mutants.filter((m) => m.status === "survived").map((m) => `survived   ${m.file}:${m.line}:${m.column}   ${m.description}`);
    ctx.io.out(boundedSummary(
      [
        `REWA mutate   ${r.decision.toUpperCase()}   ${r.killed} killed, ${r.survived} survived, ${r.invalid} invalid, ${r.inconclusive} inconclusive of ${r.tested} tried (${r.sites} sites, seed ${r.seed})`,
        ...(r.timedOut ? ["Stopped early: the --timeout was reached."] : []),
      ],
      survivors,
      r.survived > 0 ? ["Add recorded cases that tell each survivor apart from the candidate, or check whether the change is equivalent."] : [],
    ));
    return r.exitCode;
  },
};
