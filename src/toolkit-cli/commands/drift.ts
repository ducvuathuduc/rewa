// `rewa drift`: record the source again on a trace's inputs and list the
// recorded answers that changed.

import { DriftUsageError, runDrift } from "../../rewa/drift.js";
import type { CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";
import { boundedSummary } from "./app.js";

export const driftCommand: CommandSpec = {
  name: "drift",
  summary: "record the original again with the same inputs and name the answers that changed; exit 0 nothing changed, 1 something changed, 3 incomplete",
  usesLlm: false,
  flags: [
    { name: "pair", kind: "string", value: "<source->target>", description: "The two languages of the recording.", required: true, example: '--pair "javascript->typescript"' },
    { name: "unit", kind: "string", value: "<file>#<symbol>", description: "The function of the recording.", required: true, example: '--unit "src/api.js#add"' },
    { name: "repo", kind: "dir", value: "<dir>", description: "Folder of the original as it is now; only read.", required: true, example: "--repo source" },
    { name: "trace", kind: "file", value: "<file>", description: "The recording that `record` wrote.", required: true, example: "--trace runs/rec-ID/out/traces/add.trace" },
    { name: "candidate", kind: "dir", value: "<dir>", description: "Folder of the port: compare it with the old and the new recording too.", example: "--candidate port" },
    { name: "out", kind: "path", value: "<file>", description: "Keep the new recording here.", example: "--out traces/add.new.trace" },
    { name: "json", kind: "boolean", description: "Print one rewa.drift/1 JSON document; progress goes to stderr." },
  ],
  examples: ['drift --pair "javascript->typescript" --unit "src/api.js#add" --repo source --trace add.trace', 'drift --pair "typescript->go" --unit "src/dates.ts#addDays" --repo source --trace addDays.trace --candidate port --json'],
  async run(flags, ctx) {
    let r;
    try {
      r = runDrift({
        pair: flags.pair as string, unit: flags.unit as string, repo: flags.repo as string, trace: flags.trace as string,
        ...(flags.candidate === undefined ? {} : { candidate: flags.candidate as string }),
        ...(flags.out === undefined ? {} : { out: flags.out as string }),
        cwd: ctx.cwd, log: (l) => ctx.io.err(l + "\n"),
      });
    } catch (e) {
      if (e instanceof DriftUsageError) throw new CliStop(2, e.message);
      throw e;
    }
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    ctx.io.out(boundedSummary(
      [
        `REWA drift   ${r.decision === "passed" ? "NO DRIFT" : r.decision.toUpperCase()}   ${r.changed.length} of ${r.cases} recorded cases changed${r.unrecorded ? `, ${r.unrecorded} not observed again` : ""}`,
        ...(r.reason ? [r.reason] : []),
        ...(r.commit.changed ? [`Source commit ${r.commit.recorded.slice(0, 12)} -> ${r.commit.now.slice(0, 12)}: receipts of the old recording verify as stale.`] : []),
        ...(r.candidate ? [`Candidate   ${r.candidate.verdict}   (${r.candidate.old} on the old recording, ${r.candidate.new} on the new one)`] : []),
      ],
      r.changed.map((c) => `changed   (${c.input})   ${c.recorded}  ->  ${c.now}`),
      r.newTrace ? [`New recording   ${r.newTrace}`] : r.changed.length > 0 ? ["If the change is intended, record again and port it."] : [],
    ));
    return r.exitCode;
  },
};
