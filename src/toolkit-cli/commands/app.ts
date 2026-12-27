// `rewa app record | replay | verify`: whole-program checks of a command-line
// app with its exit code, output and file effects.

import { basename, join, relative } from "node:path";
import { AppUsageError, exampleConfig, loadAppConfig } from "../../rewa/app/config.js";
import { type BuildResult, resolveCommand } from "../../rewa/app/run.js";
import { lastLines } from "../../rewa/http/record.js";
import { appJUnit } from "../../rewa/junit.js";
import { appSarif, writeCiFiles } from "../../rewa/sarif.js";
import { recordApp } from "../../rewa/app/record.js";
import { verifyAppReceipt } from "../../rewa/app/receipt.js";
import { USUAL_EXTRA } from "../../rewa/app/extra.js";
import { type ReplayOutcome, replayApp, withExtraCases } from "../../rewa/app/replay.js";
import { driftApp } from "../../rewa/app/drift.js";
import { AppRefusal } from "../../rewa/app/snapshot.js";
import type { CommandContext, CommandSpec, FlagValues } from "../command.js";
import { CliStop, configInFolder } from "../shared.js";
import { rewaRunId, rewaRunsDir } from "./check.js";
import { approveFlag } from "./http.js";

/** Most bytes of the human summary on stdout; the full detail is on disk. */
export const SUMMARY_LIMIT = 1024;
const LINE_LIMIT = 200;

/** The lines, each cut to 200 characters, as many as fit in 1 KB with a count of the rest. */
export function boundedSummary(head: readonly string[], items: readonly string[], tail: readonly string[], limit = SUMMARY_LIMIT): string {
  const cut = (l: string) => (l.length > LINE_LIMIT ? l.slice(0, LINE_LIMIT - 1) + "…" : l);
  const fixed = [...head, ...tail].map(cut);
  let used = fixed.reduce((n, l) => n + Buffer.byteLength(l) + 1, 0);
  const shown: string[] = [];
  for (const [i, item] of items.entries()) {
    const line = cut(item);
    const more = `… ${items.length - i} more in the detail file`;
    const reserve = i + 1 < items.length ? Buffer.byteLength(more) + 1 : 0;
    if (used + Buffer.byteLength(line) + 1 + reserve > limit) {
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

/** The last lines of a compiler that refused the port. */
const buildLines = (build: BuildResult | undefined): string[] => (build === undefined || build.ok ? [] : lastLines(build.output, 8).map((l) => `  ${l.slice(0, 110)}`));

const CONFIG = "rewa.app.json";
const RECORD_DEFAULT = "Default: .rewa/app-record next to the configuration, or .rewa/app-record-admin for one named rewa.app.admin.json.";
const configOf = (flags: FlagValues, ctx: CommandContext): string => configInFolder(flags, ctx, CONFIG, exampleConfig(ctx.cwd));
const configFlag = { name: "config", kind: "file", value: "<file>", description: `rewa.app/1 configuration (JSON). Default: ${CONFIG} in this folder.`, example: `--config ${CONFIG}` } as const;
const jsonFlag = { name: "json", kind: "boolean", description: "Print one JSON document on stdout; progress goes to stderr." } as const;

const CLEAR = "\r\u001b[K";
const COUNT_MS = 10_000;

/** How many cases are recorded, in one line: it changes in place on a terminal, and a log gets one every ten seconds. */
function caseCounter(ctx: CommandContext): { onCase(done: number, total: number): void; log(line: string): void; end(): void } {
  const live = process.stderr.isTTY === true && ctx.env.TERM !== "dumb";
  let last = 0;
  const end = (): void => {
    if (live && last !== 0) ctx.io.err(CLEAR);
  };
  return {
    onCase(done, total) {
      if (!live && Date.now() - last < COUNT_MS) return;
      last = Date.now();
      ctx.io.err(live ? `${CLEAR}${done} of ${total} cases recorded` : `${done} of ${total} cases recorded\n`);
    },
    log(line) {
      end();
      ctx.io.err(`${line}\n`);
    },
    end,
  };
}

export const appRecordCommand: CommandSpec = {
  name: "app record",
  summary: "run the original program twice for each new case, once for each old one, and keep its exit code, output and files; exit 0 recorded, 3 unstable or refused",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "out", kind: "path", value: "<dir>", description: `Record folder. ${RECORD_DEFAULT}`, example: "--out .rewa/app-record" },
    { name: "fresh", kind: "boolean", description: "Record every case again. Without it, an earlier answer stays when the original still gives it." },
    approveFlag,
    jsonFlag,
  ],
  examples: ["app record --config rewa.app.json", "app record --config rewa.app.json --fresh", "app record --config rewa.app.json --out .rewa/app-record --json"],
  async run(flags, ctx) {
    const counter = caseCounter(ctx);
    const r = await guarded(() => recordApp({ configPath: configOf(flags, ctx), ...(flags.out === undefined ? {} : { out: flags.out as string }), fresh: flags.fresh === true, onCase: counter.onCase, log: counter.log })).finally(counter.end);
    if (flags.json) {
      ctx.io.out(JSON.stringify({ schema: "rewa.app-record-result/1", ...r }, null, 2) + "\n");
      return r.exitCode;
    }
    const items = [
      ...(r.kept === 0 ? [] : [`${r.kept} earlier ${r.kept === 1 ? "answer was" : "answers were"} kept, because the original still gives ${r.kept === 1 ? "it" : "them"}. --fresh records every case again.`]),
      ...(r.changed.length === 0 ? [] : [`The original has another answer now in ${r.changed.length} ${r.changed.length === 1 ? "case" : "cases"}: ${r.changed.join(", ")}`]),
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

const MOST_EXTRA = 100_000;
/** Bytes of a replay summary, which also has the extra cases. */
const REPLAY_LIMIT = 2 * SUMMARY_LIMIT;
const many = (n: number): string => `${n} extra ${n === 1 ? "case" : "cases"}`;

/** What REWA did with the extra cases, and what it did not compare. */
function extraNotes(r: ReplayOutcome, wanted: boolean): string[] {
  const e = r.extra;
  if (e === undefined) return wanted && r.failed > 0 ? ["No extra cases ran, because most of the recorded ones differ. Repair those first."] : [];
  const out = r.ignore === undefined ? [] : [`Not tried, as ${basename(r.config)} says: ${r.ignore.extra.join(", ")}`];
  if (e.words.length > 0) out.push(`Not compared in ${many(e.words.length)}: the words of an error. They count when a recorded case has that error.`);
  if (e.bytes.length > 0) out.push(`Not compared in ${many(e.bytes.length)}: the sign for a byte that is no text. Each language writes its own.`);
  if (e.leftOut.length > 0) out.push(`${many(e.leftOut.length)} did not count: the original did not end, printed too much, or changed its answer.`);
  if (e.more > 0) out.push(`${many(e.more).replace("extra", "more extra")} ${e.more === 1 ? "is" : "are"} possible: --extra ${e.asked + e.more} runs all.`);
  return out;
}

/** The lines of a runtime that were left out. */
function ofRuntime({ traced = [], warned = [] }: ReplayOutcome): string[] {
  const n = new Set([...traced, ...warned]).size;
  if (n === 0) return [];
  const what = traced.length === 0 ? "Warnings of the runtime" : warned.length === 0 ? "Stack traces" : "Stack traces and warnings of the runtime";
  return [`${what} were left out in ${n} ${n === 1 ? "case" : "cases"}: there REWA compares ${traced.length === 0 ? "all other lines" : "the error and its message"}`];
}

/** The extra cases that differ, one line each. The first of each kind comes first. */
function extraItems(r: ReplayOutcome): string[] {
  const cases = r.extra?.cases ?? [];
  const isFirst = (i: number): boolean => cases.findIndex((c) => c.kind === cases[i]!.kind) === i;
  return [...cases.filter((_, i) => isFirst(i)), ...cases.filter((_, i) => !isFirst(i))].map((c) => `${c.name}   ${c.words}: ${c.differences[0]?.witness ?? "differs"}`);
}

/** How to look at one extra case, and what to do when nobody needs its kind. */
function extraNext(r: ReplayOutcome, config: string): string[] {
  const cases = r.extra?.cases ?? [];
  if (cases.length === 0) return [];
  const kinds = [...new Set(cases.map((c) => c.kind))];
  return [
    `Look at one: rewa app replay${config === CONFIG ? "" : ` --config ${config}`} --case ${cases[0]!.name}`,
    ...(r.failed === 0 && kinds.length <= 3 ? [`When no user does this, a person can leave it out: "ignore": {"extra": ${JSON.stringify(kinds)}} in ${basename(r.config)}`] : []),
  ];
}

const LINES = 15;
const said = (text: string): string[] => ((all) => [...all.slice(0, LINES).map((l) => `  ${l.length > 160 ? `${l.slice(0, 159)}…` : l}`), ...(all.length > LINES ? [`  … ${all.length - LINES} more lines`] : [])])(text.replace(/\r?\n$/, "").split(/\r?\n/));

/** One case with both answers, for somebody who looks into it. */
function answersText(ctx: CommandContext, r: ReplayOutcome): string {
  const a = r.answers!;
  const cut = (text: string): string => (text.length > 400 ? `${text.slice(0, 399)}…` : text);
  const [x, y] = [a.source, a.candidate];
  const files = Object.entries(a.files ?? {}).map(([path, what]) => (what === "folder" ? `${path} is a folder` : `${path} has the bytes of ${display(ctx, join(r.runDir, "cases", `${a.name}.files`, path))}`));
  const both = (["stdout", "stderr"] as const).flatMap((s) => (x === undefined || y === undefined ? [] : x[s] === y[s] ? (x[s] === "" ? [] : [`${s} of both:`, ...said(x[s])]) : [`${s} of the original:`, ...said(x[s] || "(empty)"), `${s} of the port:`, ...said(y[s] || "(empty)")]));
  const { name, args, stdin, stdinBase64 } = a;
  const differences = [...r.cases, ...(r.extra?.cases ?? [])].flatMap((c) => c.differences.map((d) => d.witness));
  return `${[
    `REWA app replay   ${r.decision.toUpperCase()}   ${name} ${r.decision === "passed" ? "matches" : "differs"} in ${r.ms} ms`,
    ...(a.words === undefined ? [] : [`Case        ${a.words}`]),
    `Arguments   ${cut(JSON.stringify(args))}`,
    ...(stdinBase64 !== undefined ? [`Input       ${cut(stdinBase64)} (base64)`] : stdin ? [`Input       ${cut(JSON.stringify(stdin))}`] : []),
    ...files.map((f) => `File        ${f}`),
    `Exit code   original ${x?.exit ?? "none"}, port ${y?.exit ?? "none"}`,
    ...both,
    ...(differences.length === 0 ? [] : ["Differs:", ...differences.map((d) => `  ${cut(d)}`)]),
    ...(a.words === undefined || a.files !== undefined ? [] : [`To keep it, add this line to the cases file: ${cut(JSON.stringify({ name: name.replace("+", "-"), args, stdin, stdinBase64 }))}`]),
  ].join("\n")}\n`;
}

export const appReplayCommand: CommandSpec = {
  name: "app replay",
  summary: "build the port, compare exit code, output and files in every recorded case and in extra ones that REWA makes; exit 0 passed, 1 failed, 3 incomplete",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "extra", kind: "int", value: "<n>", description: `Extra cases that REWA makes from the recorded ones: an empty value, an option twice, a missing file. Default: up to ${USUAL_EXTRA.most}, as many as the original answers in a few seconds; 0 for none.`, example: "--extra 1000" },
    { name: "case", kind: "string", value: "<name>", description: "Run only this case, recorded or extra, and print both answers. Writes no receipt.", example: "--case help+3" },
    { name: "recorded", kind: "dir", value: "<dir>", description: `Record folder from app record. ${RECORD_DEFAULT}`, example: "--recorded .rewa/app-record" },
    { name: "runs-dir", kind: "path", value: "<dir>", description: "Where the files of each run go. Default: runs/ in this folder.", example: "--runs-dir runs" },
    { name: "junit", kind: "path", value: "<file>", description: "Also write JUnit XML of the result here. Never changes the exit code.", example: "--junit rewa.junit.xml" },
    { name: "sarif", kind: "path", value: "<file>", description: "Also write SARIF 2.1.0 of the result here. Never changes the exit code.", example: "--sarif rewa.sarif" },
    approveFlag,
    jsonFlag,
  ],
  examples: ["app replay --config rewa.app.json", "app replay --config rewa.app.json --extra 1000 --json"],
  async run(flags, ctx) {
    const extra = flags.extra as number | undefined;
    if (extra !== undefined && (extra < 0 || extra > MOST_EXTRA)) throw new CliStop(2, `--extra must be a number from 0 to ${MOST_EXTRA}`);
    const counter = caseCounter(ctx);
    const r = await guarded(() => replayApp({
      configPath: configOf(flags, ctx),
      ...(extra === undefined ? {} : { extra }),
      ...(flags.case === undefined ? {} : { only: flags.case as string }),
      ...(flags.recorded === undefined ? {} : { recorded: flags.recorded as string }),
      runsDir: rewaRunsDir(flags, ctx),
      runId: rewaRunId(ctx, "app"),
      onCase: counter.onCase,
      log: counter.log,
    })).finally(counter.end);
    const candidateFile = (): string | undefined => {
      try {
        const config = loadAppConfig(configOf(flags, ctx));
        return Object.values(resolveCommand(config.dir, config.candidate.run, "candidate.run").files)[0];
      } catch {
        return undefined;
      }
    };
    writeCiFiles({
      junit: flags.junit as string | undefined, sarif: flags.sarif as string | undefined, cwd: ctx.cwd,
      suites: () => appJUnit(withExtraCases(r)), findings: () => appSarif(withExtraCases(r), candidateFile()), warn: (l) => ctx.io.err(l + "\n"),
    });
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    if (r.answers !== undefined) {
      ctx.io.out(answersText(ctx, r));
      return r.exitCode;
    }
    const items = [...buildLines(r.build), ...r.cases.filter((c) => c.status === "failed").map((c) => `${c.name}   ${c.differences[0]?.witness ?? "differs"}${c.differences.length > 1 ? `   (+${c.differences.length - 1} more)` : ""}`), ...extraItems(r)];
    const extras = r.extra === undefined ? "" : ` and ${r.extra.compared - r.extra.differing}/${r.extra.compared} extra cases`;
    ctx.io.out(boundedSummary(
      [`REWA app replay   ${r.decision.toUpperCase()}   ${r.passed}/${r.total} cases${extras} matched in ${r.ms} ms`, ...(r.reason ? [r.reason] : [])],
      items,
      [...extraNext(r, display(ctx, r.config)), ...extraNotes(r, extra !== 0), ...ofRuntime(r), ...(r.borrowed === undefined ? [] : [`Warning: the port prints a line of the original's runtime in ${r.borrowed.case}: ${r.borrowed.line}`, "Remove such lines from the port. No user needs an imitated stack trace, and REWA does not compare them."]), `Detail    ${display(ctx, r.reportFile)}`, ...(r.receiptFile ? [`Receipt   ${display(ctx, r.receiptFile)}`] : [])],
      REPLAY_LIMIT,
    ));
    return r.exitCode;
  },
};

export const appVerifyCommand: CommandSpec = {
  name: "app verify",
  summary: "check the receipt of app replay: every file is unchanged, and the port passes again; exit 0 passed, 1 failed, 3 incomplete, 4 invalid",
  usesLlm: false,
  flags: [
    { name: "receipt", kind: "file", value: "<file>", description: "rewa.app-receipt/1 file written by app replay.", required: true, example: "--receipt runs/app-ID/receipt.json" },
    approveFlag,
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
  summary: "run both programs on every recorded case and name the cases that changed since the recording; exit 0 no drift, 1 drift, 3 incomplete",
  usesLlm: false,
  flags: [
    configFlag,
    { name: "recorded", kind: "dir", value: "<dir>", description: `Record folder from app record. ${RECORD_DEFAULT}`, example: "--recorded .rewa/app-record" },
    { name: "source-only", kind: "boolean", description: "Run only the original." },
    approveFlag,
    jsonFlag,
  ],
  examples: ["app drift --config rewa.app.json", "app drift --config rewa.app.json --source-only --json"],
  async run(flags, ctx) {
    const r = await guarded(() => driftApp({
      configPath: configOf(flags, ctx),
      ...(flags.recorded === undefined ? {} : { recorded: flags.recorded as string }),
      sourceOnly: flags["source-only"] === true,
      log: (l) => ctx.io.err(l + "\n"),
    }));
    if (flags.json) {
      ctx.io.out(JSON.stringify(r, null, 2) + "\n");
      return r.exitCode;
    }
    const items = [...buildLines(r.build), ...r.changed.map((d) => `changed   ${d.case}   ${d.verdict}   ${d.witness}`), ...r.failing.filter((d) => d.verdict === "candidate regression").map((d) => `failing   ${d.case}   ${d.verdict}   ${d.witness}`)];
    ctx.io.out(boundedSummary(
      [`REWA app drift   ${r.decision === "passed" ? "NO DRIFT" : r.decision.toUpperCase()}   ${r.changed.length} of ${r.cases} cases changed in the source${r.candidateChecked ? `, ${r.failing.length} differ in the candidate` : ""}`, ...(r.reason ? [r.reason] : []), ...(r.stale ? ["The record is stale: replay and verify refuse it until you record again."] : [])],
      items,
      r.changed.length > 0 ? ["If the source change is intended, record again (rewa app record) and port it."] : [],
    ));
    return r.exitCode;
  },
};

export const APP_COMMANDS: readonly CommandSpec[] = [appRecordCommand, appReplayCommand, appVerifyCommand, appDriftCommand];
