// `rewa app record | replay | verify`: whole-program checks of a command-line
// app with its exit code, output and file effects.

import { relative } from "node:path";
import { AppUsageError, loadAppConfig } from "../../rewa/app/config.js";
import { resolveCommand } from "../../rewa/app/run.js";
import { appJUnit } from "../../rewa/junit.js";
import { appSarif, writeCiFiles } from "../../rewa/sarif.js";
import { recordApp } from "../../rewa/app/record.js";
import { verifyAppReceipt } from "../../rewa/app/receipt.js";
import { replayApp } from "../../rewa/app/replay.js";
import { driftApp } from "../../rewa/app/drift.js";
import { AppRefusal } from "../../rewa/app/snapshot.js";
import type { CommandContext, CommandSpec } from "../command.js";
import { CliStop } from "../shared.js";
import { rewaRunId, rewaRunsDir } from "./check.js";

/** Most bytes of the human summary on stdout; the full detail is on disk. */
export const SUMMARY_LIMIT = 1024;
const LINE_LIMIT = 200;

/** The lines, each cut to 200 characters, as many as fit in 1 KB with a count of the rest. */
export function boundedSummary(head: readonly string[], items: readonly string[], tail: readonly string[]): string {
  const cut = (l: string) => (l.length > LINE_LIMIT ? l.slice(0, LINE_LIMIT - 1) + "…" : l);
  const fixed = [...head, ...tail].map(cut);
  let used = fixed.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0);
  const shown: string[] = [];
  for (const [i, item] of items.entries()) {
    const line = cut(item);
    const more = `… ${items.length - i} more in the detail file`;
    const reserve = i + 1 < items.length ? Buffer.byteLength(more) + 1 : 0;
    if (used + Buffer.byteLength(line) + 1 + reserve > SUMMARY_LIMIT) {
      shown.push(more);
      break;
    }
    shown.push(line);
    used += Buffer.byteLength(line) + 1;
  }
  return [...head.map(cut), ...shown, ...tail.map(cut)].join("\n") + "\n";
}

const display = (ctx: CommandContext, p: string): string => {
  const r = relative(ctx.cwd, p).replaceAll("\\", "/");
  return r === "" ? "." : r.startsWith("..") ? p : r;
};

async function guarded<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof AppUsageError) throw new CliStop(2, e.message);
    if (e instanceof AppRefusal) throw new CliStop(3, e.message);
    throw e;
  }
}

const configFlag = { name: "config", kind: "file", value: "<file>", description: "rewa.app/1 configuration (JSON).", required: true, example: "--config rewa.app.json" } as const;
const jsonFlag = { name: "json", kind: "boolean", description: "Print one JSON document on stdout; progress goes to stderr." } as const;

export const appRecordCommand: CommandSpec = {
  name: "app record",
  summary: "run a command-line source twice per case and record exit code, output and file effects; exit 0 recorded, 3 unstable or refused",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "out", kind: "path", value: "<dir>", description: "Record folder. Default: .rewa/app-record next to the configuration.", example: "--out .rewa/app-record" },
    jsonFlag,
  ],
  examples: ["app record --config rewa.app.json", "app record --config rewa.app.json --out .rewa/app-record --json"],
  async run(flags, ctx) {
    const r = await guarded(() => recordApp({ configPath: flags.config as string, ...(flags.out === undefined ? {} : { out: flags.out as string }), log: (l) => ctx.io.err(l + "\n") }));
    if (flags.json) {
      ctx.io.out(JSON.stringify({ schema: "rewa.app-record-result/1", ...r }, null, 2) + "\n");
      return r.exitCode;
    }
    const items = [
      ...r.unstable.flatMap((u) => [`unstable   ${u.case}   ${u.witness}`, ...(u.hint ? [`  hint   ${u.hint}`] : [])]),
      ...r.refused.map((x) => `refused   ${x.case}   ${x.reason}`),
    ];
    ctx.io.out(boundedSummary(
      [`REWA app record   ${r.status.toUpperCase()}   ${r.recorded}/${r.total} cases recorded in ${r.ms} ms`],
      items,
      [`Record   ${display(ctx, r.recordFile)}`],
    ));
    return r.exitCode;
  },
};

export const appReplayCommand: CommandSpec = {
  name: "app replay",
  summary: "build the candidate once, run it on every recorded case and compare exit code, output and file effects; exit 0 passed, 1 failed, 3 incomplete",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "recorded", kind: "dir", value: "<dir>", description: "Record folder from app record. Default: .rewa/app-record next to the configuration.", example: "--recorded .rewa/app-record" },
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Parent of the run directory. Default: runs/ under the working directory.", example: "--runs-dir runs" },
    { name: "junit", kind: "path", value: "<file>", description: "Also write JUnit XML of the result here. Never changes the exit code.", example: "--junit rewa.junit.xml" },
    { name: "sarif", kind: "path", value: "<file>", description: "Also write SARIF 2.1.0 of the result here. Never changes the exit code.", example: "--sarif rewa.sarif" },
    jsonFlag,
  ],
  examples: ["app replay --config rewa.app.json", "app replay --config rewa.app.json --json"],
  async run(flags, ctx) {
    const r = await guarded(() => replayApp({
      configPath: flags.config as string,
      ...(flags.recorded === undefined ? {} : { recorded: flags.recorded as string }),
      runsDir: rewaRunsDir(flags, ctx),
      runId: rewaRunId(ctx, "app"),
      log: (l) => ctx.io.err(l + "\n"),
    }));
    const candidateFile = (): string | undefined => {
      try {
        const config = loadAppConfig(flags.config as string);
        return Object.values(resolveCommand(config.dir, config.candidate.run, "candidate.run").files)[0];
      } catch {
        return undefined;
      }
    };
    writeCiFiles({
      junit: flags.junit as string | undefined, sarif: flags.sarif as string | undefined, cwd: ctx.cwd,
      suites: () => appJUnit(r), findings: () => appSarif(r, candidateFile()), warn: (l) => ctx.io.err(l + "\n"),
    });
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    const items = r.cases.filter((c) => c.status === "failed").map((c) => `${c.name}   ${c.differences[0]?.witness ?? "differs"}${c.differences.length > 1 ? `   (+${c.differences.length - 1} more)` : ""}`);
    ctx.io.out(boundedSummary(
      [`REWA app replay   ${r.decision.toUpperCase()}   ${r.passed}/${r.total} cases matched in ${r.ms} ms`, ...(r.reason ? [r.reason] : [])],
      items,
      [`Detail    ${display(ctx, r.reportFile)}`, ...(r.receiptFile ? [`Receipt   ${display(ctx, r.receiptFile)}`] : [])],
    ));
    return r.exitCode;
  },
};

export const appVerifyCommand: CommandSpec = {
  name: "app verify",
  summary: "recompute every digest of an app receipt and replay a pass again; exit 0 passed, 1 failed, 3 incomplete, 4 invalid",
  usesLlm: false,
  flags: [
    { name: "receipt", kind: "file", value: "<file>", description: "rewa.app-receipt/1 file written by app replay.", required: true, example: "--receipt runs/app-ID/receipt.json" },
    jsonFlag,
  ],
  examples: ["app verify --receipt runs/app-ID/receipt.json"],
  async run(flags, ctx) {
    const r = await guarded(() => verifyAppReceipt(flags.receipt as string, (l) => ctx.io.err(l + "\n")));
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    ctx.io.out(boundedSummary(
      [`REWA app verify   ${r.decision.toUpperCase()}`, r.reason],
      r.invalid.map((f) => `${f.field}   expected ${f.expected}   actual ${f.actual}`),
      [],
    ));
    return r.exitCode;
  },
};

export const appDriftCommand: CommandSpec = {
  name: "app drift",
  summary: "run the source and the candidate on every recorded case and list the cases whose answers changed since recording; exit 0 no drift, 1 drift, 3 incomplete",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "recorded", kind: "dir", value: "<dir>", description: "Record folder from app record. Default: .rewa/app-record next to the configuration.", example: "--recorded .rewa/app-record" },
    { name: "source-only", kind: "boolean", description: "Run only the source, not the candidate." },
    jsonFlag,
  ],
  examples: ["app drift --config rewa.app.json", "app drift --config rewa.app.json --source-only --json"],
  async run(flags, ctx) {
    const r = await guarded(() => driftApp({
      configPath: flags.config as string,
      ...(flags.recorded === undefined ? {} : { recorded: flags.recorded as string }),
      sourceOnly: flags["source-only"] === true,
      log: (l) => ctx.io.err(l + "\n"),
    }));
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    const items = [...r.changed.map((d) => `changed   ${d.case}   ${d.verdict}   ${d.witness}`), ...r.failing.filter((d) => d.verdict === "candidate regression").map((d) => `failing   ${d.case}   ${d.verdict}   ${d.witness}`)];
    ctx.io.out(boundedSummary(
      [`REWA app drift   ${r.decision === "passed" ? "NO DRIFT" : r.decision.toUpperCase()}   ${r.changed.length} of ${r.cases} cases changed in the source${r.candidateChecked ? `, ${r.failing.length} differ in the candidate` : ""}`, ...(r.reason ? [r.reason] : []), ...(r.stale ? ["The record is stale: replay and verify refuse it until you record again."] : [])],
      items,
      r.changed.length > 0 ? ["If the source change is intended, record again (rewa app record) and port it."] : [],
    ));
    return r.exitCode;
  },
};

export const APP_COMMANDS: readonly CommandSpec[] = [appRecordCommand, appReplayCommand, appVerifyCommand, appDriftCommand];
