// The numbers of `rewa measure` for a person: a table in the terminal, and
// the same as Markdown for a pull request. Every number stands with its
// spread, and no word goes further than the numbers do.

import { type Paint, nextLines, wrap } from "../http/report.js";
import type { SideName } from "../http/config.js";
import { MOST_BUSY } from "./calm.js";
import type { MeasureResult } from "./measure.js";
import { type Metric, type MetricId, isWaiting } from "./metric.js";
import type { Shipment } from "./ship.js";
import { value, withSpread } from "./stats.js";

export const LAST_JSON = ".rewa/last/measure.json";
export const LAST_MARKDOWN = ".rewa/last/measure.md";

/** The number of one side; a bound says so. */
function cell(m: Metric, side: SideName): string {
  const text = withSpread(side === "source" ? m.original : m.candidate, m.unit);
  return m.bound?.sides.includes(side) ? `at ${m.bound.true === "higher" ? "least" : "most"} ${text}` : text;
}

const isBusy = (r: MeasureResult): boolean => r.busy > MOST_BUSY;
const share = (r: MeasureResult): string => `Other programs used ${Math.round(100 * r.busy)} % of the processors`;

/** `4.6x more requests per second, starts 9x faster, 7.9x less memory, 38x smaller to ship` */
function headline(r: MeasureResult): string {
  const find = (id: MetricId): Metric | undefined => r.metrics.find((m) => m.id === id);
  const of = (m: Metric | undefined, clear: (said: string) => string, unclear?: string): string[] => (m === undefined || (m.port === "same" && unclear === undefined) ? [] : [m.port === "same" ? unclear! : clear(m.said)]);
  const works = (m: Metric | undefined): m is Metric => m !== undefined && !isWaiting(m);
  const rate = [find("rate32"), find("rate1")].filter(works);
  const speed = isBusy(r)
    ? []
    : rate.length > 0
      ? of(rate.find((m) => m.port !== "same") ?? rate[0], (said) => `${said} requests per second`, "no clear difference in requests per second")
      : of([find("time"), find("requests")].find(works), (said) => said, "no clear difference in time");
  return [...speed, ...of(find("start"), (said) => `starts ${said}`), ...of(find("memory"), (said) => `${said} memory`, "no clear difference in memory"), ...of(find("size"), (said) => `${said} to ship`)].join(", ");
}

const shipped = (who: string, s: Shipment | undefined): string => `${who}: ${(s?.parts ?? []).map((p) => `${p.what} ${value(p.bytes, "bytes")}${p.from === undefined || p.from === "" ? "" : ` (${p.from})`}`).join(", ")}${s?.missing === undefined ? "" : `; ${s.missing} not counted`}.`;

/** What a reader needs to judge the numbers, one sentence each. */
function facts(r: MeasureResult): string[] {
  const c = r.computer;
  const spread = r.runs >= 10 ? `without the ${r.runs >= 20 ? `${Math.floor(r.runs / 10)} lowest and highest` : "lowest and the highest"}` : "from the lowest to the highest";
  return [
    `${r.runs} runs of each side in turn. In brackets: their spread, ${spread}. A difference is named only when the two spreads do not touch.`,
    `Original: ${r.versions.original}. Port: ${r.versions.port}.`,
    `Computer: ${c.processor}, ${c.threads} threads, ${Math.round(c.memory / 2 ** 30)} GB memory, ${c.system}.${isBusy(r) ? "" : ` ${share(r)}.`}`,
    `To ship. ${shipped("Original", r.shipped.original)} ${shipped("Port", r.shipped.port)}`,
  ];
}

/** What a port that does not pass its check was measured with. */
function inPart(r: MeasureResult): string[] {
  if (r.part === undefined) return [];
  const { reason, measured, of } = r.part;
  const what = r.kind === "server" ? "requests" : "cases";
  return [`The port does not pass its check: ${reason[0]!.toLowerCase()}${reason.slice(1)} ${measured === of ? `The ${of} recorded ${what} match, and they were measured.` : `Only ${measured} of ${of} ${what} were measured, the ones that match.`}`];
}

/** Why a result says nothing about speed, and what to do. */
const disturbance = (r: MeasureResult): string[] => (isBusy(r) ? [`${share(r)}, so the times and the requests per second say nothing about the port. Close those programs, then run the same command again.`] : []);

export function measureText(r: MeasureResult, { paint, saved }: { paint: Paint; saved: boolean }): string {
  const seconds = `${(r.ms / 1000).toFixed(0)} s`;
  if (r.decision !== "measured") {
    const [style, sign] = r.decision === "failed" ? (["bad", "✗ Not measured"] as const) : (["warn", "! Not measured"] as const);
    const log = r.log === undefined || r.log.length === 0 ? [] : ["", ...r.log.map((l) => `    ${l.slice(0, 200)}`)];
    return `${[`${paint(style, sign)}   ${seconds}`, "", ...wrap(r.reason!), ...log, "", ...nextLines(r.next!)].join("\n")}\n`;
  }
  const rows = [["", "original", "port", ""], ...r.metrics.map((m) => [m.name, cell(m, "source"), cell(m, "candidate"), m.said])];
  const width = [0, 1, 2].map((i) => Math.max(...rows.map((x) => x[i]!.length)));
  const line = (x: readonly string[], i: number): string => {
    const m = r.metrics[i - 1];
    const said = m === undefined ? "" : paint(m.port === "better" ? "good" : m.port === "worse" ? "bad" : "dim", x[3]!);
    return `  ${x[0]!.padEnd(width[0]!)}   ${x[1]!.padEnd(width[1]!)}   ${m === undefined ? x[2]! : x[2]!.padEnd(width[2]!)}${m === undefined ? "" : `   ${said}`}`;
  };
  const out = [
    `${isBusy(r) || r.part !== undefined ? paint("warn", `! Measured in part: ${headline(r)}`) : paint("good", `✓ Measured: ${headline(r)}`)}   ${seconds}`,
    "",
    ...[...inPart(r), ...disturbance(r)].flatMap((d) => [...wrap(d), ""]),
    ...rows.map(line),
    "",
    ...facts(r).flatMap((f) => wrap(f)),
    ...(r.notes.length === 0 ? [] : ["", ...r.notes.flatMap((n) => wrap(`! ${n}`))].map((n) => n.replace(/^!/, paint("warn", "!")))),
    ...(r.next === undefined ? [] : ["", ...nextLines(r.next)]),
    ...(saved ? ["", paint("dim", `For a pull request: ${LAST_MARKDOWN}   Everything: ${LAST_JSON}`)] : []),
  ];
  return `${out.join("\n")}\n`;
}

/** A table for a pull request. */
export function measureMarkdown(r: MeasureResult): string {
  const safe = (s: string): string => s.trim().replace(/\|/g, "\\|");
  const connections = (m: Metric): string => (/^(?:half|most)/.test(m.id) ? `${m.id.startsWith("half") ? "Half of the answers within (p50)" : "99 of 100 answers within (p99)"}, ${/32$/.test(m.id) ? "32 connections" : "1 connection"}` : safe(m.name));
  return `${[
    `**The port compared with the original:** ${headline(r)}.`,
    "",
    "| | Original | Port | |",
    "|---|---|---|---|",
    ...r.metrics.map((m) => `| ${connections(m)} | ${safe(cell(m, "source"))} | ${safe(cell(m, "candidate"))} | ${m.port === "same" ? m.said : `**${m.said}**`} |`),
    "",
    ...[...inPart(r), ...disturbance(r), ...facts(r), ...r.notes].map((n) => `- ${n}`),
    `- ${r.part === undefined ? `The port passed \`${r.check.command}\` right before.` : `Checked with \`${r.check.command}\` right before.`} REWA ${r.rewa}, ${r.createdAt.slice(0, 10)}.`,
  ].join("\n")}\n`;
}
