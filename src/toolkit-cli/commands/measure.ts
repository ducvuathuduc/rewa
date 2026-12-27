// `rewa measure`: how fast and how light the port is, next to its original.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { currentKeyValues } from "../../config.js";
import { saveLast } from "../../rewa/http/report.js";
import { DEFAULT_RUNS, MOST_RUNS, measure } from "../../rewa/measure/measure.js";
import { measureMarkdown, measureText } from "../../rewa/measure/report.js";
import { LEAST_RUNS } from "../../rewa/measure/stats.js";
import { paint } from "../../ui.js";
import type { CommandContext, CommandSpec, FlagValues } from "../command.js";
import { CliStop } from "../shared.js";
import { rewaRunId } from "./check.js";
import { approveFlag, document, print, withProgress } from "./http.js";

const CONFIGS = ["rewa.http.json", "rewa.app.json"];

function configOf(flags: FlagValues, ctx: CommandContext): string {
  if (flags.config !== undefined) return flags.config as string;
  const here = CONFIGS.filter((c) => existsSync(join(ctx.cwd, c)));
  if (here.length === 1) return join(ctx.cwd, here[0]!);
  throw new CliStop(2, here.length === 0 ? `there is no ${CONFIGS.join(" and no ")} in this folder. Name the configuration of your check with --config <file>` : `this folder has ${CONFIGS.join(" and ")}. Name one of them with --config <file>`);
}

export const measureCommand: CommandSpec = {
  name: "measure",
  summary: "check the port, then compare time, start, memory, size and requests per second with the original; exit 0 measured, 1 the port does not pass its check, 3 not possible",
  usesLlm: false,
  flags: [
    { name: "config", kind: "file", value: "<file>", description: "The configuration of http check (rewa.http/1) or app replay (rewa.app/1). Default: the one in this folder.", example: "--config rewa.http.json" },
    { name: "runs", kind: "int", value: "<n>", description: `Runs of each side, ${LEAST_RUNS} to ${MOST_RUNS}. Default: ${DEFAULT_RUNS}. More runs make small differences clear.`, example: "--runs 20" },
    approveFlag,
    { name: "json", kind: "boolean", description: "Print one JSON document and no progress." },
  ],
  examples: ["measure --config rewa.http.json", "measure --config rewa.app.json --runs 20 --json"],
  async run(flags, ctx) {
    const config = configOf(flags, ctx);
    const r = await withProgress(flags, ctx, (log) => measure(config, { ...(flags.runs === undefined ? {} : { runs: flags.runs as number }), runId: rewaRunId(ctx, "measure"), log }));
    const saved = r.decision === "measured" && saveLast(ctx.cwd, "measure.json", document(r), currentKeyValues()) && saveLast(ctx.cwd, "measure.md", measureMarkdown(r), currentKeyValues());
    print(ctx, flags.json === true ? document(r) : measureText(r, { paint, saved }));
    return r.exitCode;
  },
};
