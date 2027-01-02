// `rewa web pairs | record | check | verify`: whole-app checks of a web app
// port in a browser, with the accessibility tree, the canonical DOM and the
// API exchanges of every checkpoint.

import { relative } from "node:path";
import { WebRefusal } from "../../rewa/web/browser.js";
import { checkWeb } from "../../rewa/web/check.js";
import { EXAMPLE_WEB_CONFIG, WebUsageError } from "../../rewa/web/config.js";
import { formatWebSeries, measureWeb } from "../../rewa/web/measure.js";
import { WEB_PAIRS } from "../../rewa/web/pairs.js";
import { verifyWebReceipt } from "../../rewa/web/receipt.js";
import { recordWeb } from "../../rewa/web/record.js";
import type { CommandContext, CommandSpec, FlagValues } from "../command.js";
import { CliStop, configInFolder } from "../shared.js";
import { boundedSummary } from "./app.js";
import { rewaRunId, rewaRunsDir } from "./check.js";

const display = (ctx: CommandContext, p: string): string => {
  const r = relative(ctx.cwd, p).replaceAll("\\", "/");
  return r === "" ? "." : r.startsWith("..") ? p : r;
};

async function guarded<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof WebUsageError) throw new CliStop(2, e.message);
    if (e instanceof WebRefusal) throw new CliStop(3, e.message);
    throw e;
  }
}

const CONFIG = "rewa.web.json";
const configOf = (flags: FlagValues, ctx: CommandContext): string => configInFolder(flags, ctx, CONFIG, EXAMPLE_WEB_CONFIG);
const configFlag = { name: "config", kind: "file", value: "<file>", description: `rewa.web/1 configuration (JSON). Default: ${CONFIG} in this folder.`, example: `--config ${CONFIG}` } as const;
const jsonFlag = { name: "json", kind: "boolean", description: "Print one JSON document on stdout; progress goes to stderr." } as const;

export const webPairsCommand: CommandSpec = {
  name: "web pairs",
  summary: "list the web frameworks that REWA compares in a browser",
  usesLlm: false,
  flags: [jsonFlag],
  examples: ["web pairs", "web pairs --json"],
  async run(flags, ctx) {
    if (flags.json) {
      ctx.io.out(JSON.stringify({ schema: "rewa.web-pairs/1", pairs: WEB_PAIRS }, null, 2) + "\n");
      return 0;
    }
    ctx.io.out(WEB_PAIRS.map((p) => `${p.pair}  ${p.source} -> ${p.target}  ${p.status}: ${p.note}\n`).join(""));
    return 0;
  },
};

export const webRecordCommand: CommandSpec = {
  name: "web record",
  summary: "use the original web app twice in Chromium and keep each page; exit 0 recorded, 3 unstable or refused",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "out", kind: "path", value: "<dir>", description: "Record folder. Default: .rewa/web-record next to the configuration.", example: "--out .rewa/web-record" },
    jsonFlag,
  ],
  examples: ["web record --config rewa.web.json", "web record --config rewa.web.json --out .rewa/web-record --json"],
  async run(flags, ctx) {
    const r = await guarded(() => recordWeb({ configPath: configOf(flags, ctx), ...(flags.out === undefined ? {} : { out: flags.out as string }), log: (l) => ctx.io.err(l + "\n") }));
    if (flags.json) {
      ctx.io.out(JSON.stringify({ schema: "rewa.web-record-result/1", ...r }, null, 2) + "\n");
      return r.exitCode;
    }
    const items = [
      ...r.unstable.flatMap((u) => [`unstable   ${u.flow}   ${u.witness}`, ...(u.hint ? [`  hint   ${u.hint}`] : [])]),
      ...r.refused.map((x) => `refused   ${x.flow}   ${x.reason}`),
    ];
    ctx.io.out(boundedSummary(
      [`REWA web record   ${r.status.toUpperCase()}   ${r.recorded}/${r.total} flows recorded in ${r.ms} ms`],
      items,
      [`Record   ${display(ctx, r.recordFile)}`],
    ));
    return r.exitCode;
  },
};

export const webCheckCommand: CommandSpec = {
  name: "web check",
  summary: "build the port, use it the same way in Chromium and compare each page; exit 0 passed, 1 failed, 3 incomplete",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "recorded", kind: "dir", value: "<dir>", description: "Record folder from web record. Default: .rewa/web-record next to the configuration.", example: "--recorded .rewa/web-record" },
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Where the files of each run go. Default: runs/ in this folder.", example: "--runs-dir runs" },
    jsonFlag,
  ],
  examples: ["web check --config rewa.web.json", "web check --config rewa.web.json --json"],
  async run(flags, ctx) {
    const r = await guarded(() => checkWeb({
      configPath: configOf(flags, ctx),
      ...(flags.recorded === undefined ? {} : { recorded: flags.recorded as string }),
      runsDir: rewaRunsDir(flags, ctx),
      runId: rewaRunId(ctx, "web"),
      log: (l) => ctx.io.err(l + "\n"),
    }));
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    const items = r.flows
      .filter((f) => f.status !== "passed")
      .map((f) => `${f.name}   ${f.status}   ${f.differences[0]?.witness ?? f.uncomparable[0] ?? "differs"}${f.differences.length > 1 ? `   (+${f.differences.length - 1} more)` : ""}`);
    ctx.io.out(boundedSummary(
      [`REWA web check   ${r.decision.toUpperCase()}   ${r.totals.passed}/${r.totals.flows} flows, ${r.totals.checkpointsMatched}/${r.totals.checkpoints} checkpoints matched in ${r.ms} ms`, ...(r.reason ? [r.reason] : [])],
      items,
      [`Detail    ${display(ctx, r.reportFile)}`, ...(r.receiptFile ? [`Receipt   ${display(ctx, r.receiptFile)}`] : [])],
    ));
    return r.exitCode;
  },
};

export const webMeasureCommand: CommandSpec = {
  name: "web measure",
  summary: "check behaviour, then measure how fast the original and the port load in Chromium; exit 0 passed, 1 slower, larger or over a limit, 3 not possible",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "recorded", kind: "dir", value: "<dir>", description: "Record folder from web record. Default: .rewa/web-record next to the configuration.", example: "--recorded .rewa/web-record" },
    { name: "runs", kind: "int", value: "<n>", description: "Runs of each side, at least 5. Default: 10. More runs make small differences clear.", example: "--runs 20" },
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Where the files of each run go. Default: runs/ in this folder.", example: "--runs-dir runs" },
    jsonFlag,
  ],
  examples: ["web measure --config rewa.web.json", "web measure --config rewa.web.json --runs 20 --json"],
  async run(flags, ctx) {
    const r = await guarded(() => measureWeb({
      configPath: configOf(flags, ctx),
      ...(flags.recorded === undefined ? {} : { recorded: flags.recorded as string }),
      ...(flags.runs === undefined ? {} : { runs: flags.runs as number }),
      runsDir: rewaRunsDir(flags, ctx),
      runId: rewaRunId(ctx, "web"),
      log: (l) => ctx.io.err(l + "\n"),
    }));
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    const items = r.metrics.map((m) => {
      if (!m.measured) return `${m.name}   not measured`;
      const note = m.note === undefined ? "" : `   ${m.note}`;
      return `${m.name}   ${formatWebSeries(m.original, m.unit)} -> ${formatWebSeries(m.candidate, m.unit)}   ${m.said}${note}`;
    });
    for (const m of r.metrics) for (const t of m.thresholds) if (t.exceeded) items.push(`threshold   ${t.detail}`);
    ctx.io.out(boundedSummary(
      [
        `REWA web measure   ${r.decision.toUpperCase()}   ${r.runs} runs per side, lab values, ${r.ms} ms`,
        "Lab values: measured in the browser on this computer, not field data.",
        ...(r.reason ? [r.reason] : []),
      ],
      items,
      [
        ...(r.check ? [`Check     ${r.check.decision}`] : []),
        `Detail    ${display(ctx, r.reportFile)}`,
        ...(r.receiptFile ? [`Receipt   ${display(ctx, r.receiptFile)}`] : []),
      ],
    ));
    return r.exitCode;
  },
};

export const webVerifyCommand: CommandSpec = {
  name: "web verify",
  summary: "check the receipt of web check: every file is unchanged, and the port passes again; exit 0 passed, 1 failed, 3 incomplete, 4 invalid",
  usesLlm: false,
  flags: [
    { name: "receipt", kind: "file", value: "<file>", description: "rewa.web-receipt/1 file written by web check.", required: true, example: "--receipt runs/web-ID/receipt.json" },
    jsonFlag,
  ],
  examples: ["web verify --receipt runs/web-ID/receipt.json"],
  async run(flags, ctx) {
    const r = await guarded(() => verifyWebReceipt(flags.receipt as string, (l) => ctx.io.err(l + "\n")));
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    ctx.io.out(boundedSummary(
      [`REWA web verify   ${r.decision.toUpperCase()}`, r.reason],
      r.invalid.map((f) => `${f.field}   expected ${f.expected}   actual ${f.actual}`),
      [],
    ));
    return r.exitCode;
  },
};

export const WEB_COMMANDS: readonly CommandSpec[] = [webPairsCommand, webRecordCommand, webCheckCommand, webMeasureCommand, webVerifyCommand];
