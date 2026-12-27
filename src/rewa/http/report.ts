// What a person or an agent reads after `rewa http check`, `record` and
// `verify`, in the style of the function gate: the verdict first, then for
// each cause the request, both answers and the place where they part, then
// what was only compared by kind, then what to do now. The text stays short
// however much differs; `.rewa/last/http.json` has everything.

import { existsSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { redact } from "../../redact.js";
import type { Style } from "../../ui.js";
import type { HttpCheckResult } from "./check.js";
import { TRACE, nearTexts } from "./compare.js";
import type { HttpRequest } from "./config.js";
import { OUTSIDE } from "./odd-paths.js";
import type { HttpVerifyResult } from "./receipt.js";
import { type HttpRecordOutcome, defaultHttpRecordDir, plural } from "./record.js";
import { type ChangingGroup, type Group, isSpare } from "./runs.js";
import type { ShadowReport } from "./shadow.js";

/** Causes shown in full; the others are named. */
const SHOWN = 5;
/** Longest value and request body shown. */
const VALUE_MAX = 160;
const WIDTH = 100;
const PLACES = 12;
/** Names of requests in one line. */
const NAMED = 3;
const LOG_LINES = 12;

export const LAST_FILE = ".rewa/last/http.json";

export type Paint = (style: Style, text: string) => string;

export interface ReportFacts {
  /** Current directory: paths are shown from here. */
  cwd: string;
  paint: Paint;
  /** The full result stands in `.rewa/last/http.json`. */
  saved: boolean;
}

/** `path` as seen from the current directory, with forward slashes. */
export function seenFrom(cwd: string, path: string): string {
  const rel = relative(cwd, path);
  if (rel === "") return ".";
  return rel.startsWith("..") || isAbsolute(rel) ? path : rel.replaceAll("\\", "/");
}

const cut = (s: string, max: number): string => nearTexts(s, "", max)[0];
const indent = (lines: readonly string[], by = "    "): string[] => lines.map((l) => (l === "" ? "" : by + l));
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const andMore = (names: readonly string[], max = NAMED): string => {
  if (names.length <= max) return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
};

/** Words in lines of `WIDTH` columns. */
export function wrap(text: string): string[] {
  const lines = [""];
  for (const word of text.split(" ")) {
    if (lines.at(-1)!.length + word.length > WIDTH && lines.at(-1) !== "") lines.push("");
    lines[lines.length - 1] += `${lines.at(-1) === "" ? "" : " "}${word}`;
  }
  return lines;
}

const spell = (sign: string): string => ({ "\n": "\\n", "\r": "\\r", "\t": "\\t" })[sign] ?? `\\u${sign.codePointAt(0)!.toString(16).padStart(4, "0")}`;
/** A text of a server for the terminal: in one line and without control signs. */
const oneLine = (s: string): string => s.replace(/\s*\n\s*/g, " ").replace(/\p{Cc}/gu, spell);

/** Signs that look like nothing or like a common space, and accents that stand alone. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{M}]|(?! )\p{Z}/gu;
const looks = (s: string): string => s.normalize("NFC").replace(/[\s\p{Z}]+/gu, " ").replace(HIDDEN, "").trim();
const spelled = (s: string): string => {
  const text = s.replace(HIDDEN, spell);
  return /^".*"$/.test(text) ? text : `"${text}"`;
};

/** Both values in one line each. Two that would look alike are spelled out. */
function pair(original: string, port: string): [string, string] {
  const alike = original !== port && looks(original) === looks(port);
  const text = (s: string): string => (alike || (s !== "" && looks(s) === "") ? spelled(s) : oneLine(s) || "(empty)");
  return nearTexts(text(original), text(port), VALUE_MAX);
}

/** `POST /posts {"title":"a"}` */
export function requestText(r: HttpRequest): string {
  if (r.raw !== undefined) return cut(oneLine(r.raw.trim()), VALUE_MAX);
  const body = r.body === undefined ? "" : "json" in r.body ? JSON.stringify(r.body.json) : "text" in r.body ? oneLine(r.body.text) || "(empty body)" : `(${Buffer.from(r.body.base64, "base64").length} bytes)`;
  return cut(`${r.method} ${r.path}${body === "" ? "" : ` ${body}`}`, VALUE_MAX);
}

// ---------------------------------------------------------------------------
// The check

/** `3 of 13 requests, 1 file and 4 of 60 extra requests differ` */
export function whatDiffers(r: Pick<HttpCheckResult, "counts">): string {
  const c = r.counts;
  const parts = [
    ...(c.differing === 0 ? [] : [`${c.differing} of ${plural(c.requests, "request")}`]),
    ...(c.differingFiles === 0 ? [] : [plural(c.differingFiles, "file")]),
    ...(c.differingExtra === 0 ? [] : [`${c.differingExtra} of ${plural(c.extra, "extra request")}`]),
  ];
  return `${andMore(parts)} ${parts.length === 1 && c.differing + c.differingFiles + c.differingExtra === 1 ? "differs" : "differ"}`;
}

function headline(r: HttpCheckResult): [Style, string] {
  const c = r.counts;
  if (r.decision === "passed") {
    const parts = [plural(c.requests, "request"), ...(r.calls === undefined ? [] : [`${plural(r.calls, "call")} to other services`]), ...(c.extra === 0 ? [] : [plural(c.extra, "extra request")])];
    return ["good", `✓ PASSED   ${andMore(parts)} ${parts.length === 1 && c.requests === 1 ? "matches" : "match"}`];
  }
  if (r.build !== undefined && !r.build.ok) return ["bad", "✗ The port does not build, so nothing was compared"];
  if (r.decision === "failed") return ["bad", `✗ ${whatDiffers(r)}`];
  return ["warn", c.compared === 0 ? "! INCOMPLETE   nothing was compared" : "! INCOMPLETE   not everything was compared"];
}

/** The causes in order: the first request that shows each one, both values, and where else it stands. */
function causes(groups: readonly Group[], paint: Paint): string[] {
  return groups.flatMap((g, i) => {
    const request = g.requests[0]!;
    if (request === groups[i - 1]?.requests[0]) return cause(g);
    return [`${paint("bad", "✗")} ${paint("bold", request)}${g.request === undefined ? "" : `   ${requestText(g.request)}`}`, ...cause(g)];
  });
}

/** As many names as fit into one line. */
function sameIn(names: readonly string[]): string {
  let n = 0;
  for (let used = 0; n < Math.min(names.length, 5) && (used += names[n]!.length + 2) <= WIDTH; ) n++;
  return n === 0 ? plural(names.length, "more request") : andMore(names, n);
}

const isTrace = (c: { kind: string }): boolean => c.kind === TRACE;

/** `body /user/id` */
const placeText = (g: { part: string; place: string }): string => oneLine(`${g.part}${g.place === "" ? "" : ` ${g.place}`}`);

function cause(g: Group): string[] {
  const out: string[] = [];
  const place = placeText(g);
  const why = g.why === undefined ? "" : oneLine(g.why);
  const [original, port] = pair(g.original, g.port);
  if (place.length + original.length + port.length + why.length <= WIDTH) out.push(`    ${place}   original ${original}, port ${port}${why === "" ? "" : `   (${why})`}`);
  else out.push(`    ${place}${why === "" ? "" : `   ${cut(why, 2 * VALUE_MAX)}`}`, `      original ${original}`, `      port     ${port}`);
  if (g.log !== undefined && g.log.length > 0) out.push("    last lines of the port:", ...indent(g.log.slice(-LOG_LINES).map((l) => cut(l, 200)), "      "));
  if (g.requests.length > 1) out.push(`    the same in ${sameIn(g.requests.slice(1))}`);
  return out;
}

/** The causes beyond the first ones, one short text each. */
const named = (groups: readonly Group[]): string[] => wrap(cut(groups.map((g) => `${g.requests[0]}: ${placeText(g)}`).join("; "), 1_200));

/** Places and kinds in columns. */
function places(list: readonly ChangingGroup[], max = PLACES): string[] {
  const rows = list.slice(0, max).map((c) => [placeText(c), cut(oneLine(c.kind), 80), andMore(c.requests)] as const);
  const width = (i: 0 | 1): number => Math.min(50, Math.max(...rows.map((r) => r[i].length)));
  return [...rows.map(([a, b, c]) => `    ${a.padEnd(width(0))}   ${b.padEnd(width(1))}   ${c}`), ...(list.length > max ? [`    and ${list.length - max} more`] : [])];
}

/** What differs and does not count, one line for each kind with the first request that shows it. */
function seenLines(list: readonly ChangingGroup[]): string[] {
  const lines = list.slice(0, SHOWN).map((c) => {
    const [original, port] = nearTexts(oneLine(c.seen!.original), oneLine(c.seen!.port), 60);
    return `    ${c.requests[0]}${c.requests.length === 1 ? "" : ` and ${c.requests.length - 1} more`}: ${placeText(c)}   original ${original}, port ${port}   (${c.kind})`;
  });
  return ["Seen and not compared, because a library or the language decides it:", ...lines, ...(list.length > SHOWN ? [`    and ${list.length - SHOWN} more`] : [])];
}

/** Each way in which the servers were started, with its own result. */
function variantLines(variants: NonNullable<HttpCheckResult["variants"]>): string[] {
  const width = Math.max(...variants.map((v) => v.name.length));
  return ["Both servers were also started in these ways:", ...variants.map((v) => `    ${v.name.padEnd(width)}   ${cut(v.how, 80)}   ${v.matching === v.requests ? plural(v.requests, "request") : `${v.matching} of ${plural(v.requests, "request")}`} ${v.matching === 1 ? "matches" : "match"}`)];
}

/** What the configuration takes out of the comparison: never without a word. */
function leftOut(r: HttpCheckResult): string[] {
  const { headers, json, files, bodies, extra } = r.ignore;
  const parts = [
    ...(headers.length === 0 ? [] : [`the headers ${headers.join(", ")}`]),
    ...(json.length === 0 ? [] : [`${json.join(", ")} in JSON`]),
    ...(files.length === 0 ? [] : [`the files ${files.join(", ")}`]),
    ...(bodies.length === 0 ? [] : [`the bodies of ${bodies.join(", ")}`]),
    ...(extra.length === 0 ? [] : [`extra requests with ${extra.join(", ")}`]),
  ];
  return parts.length === 0 ? [] : [`! Not compared, as ${basename(r.config)} says: ${parts.join("; ")}`];
}

/**
 * How a difference that no client needs is taken out of the comparison. Only
 * for the ones where that is a sound answer: a wrong value has to be repaired,
 * and so has a server that stops or that answers a hidden request.
 */
function exception(r: HttpCheckResult): string | undefined {
  const spare = [...new Set(r.differences.filter(isSpare).map((d) => d.part))];
  if (spare.length > 0) return `When no client needs the ${andMore(spare)}, a person can leave ${spare.length === 1 ? "it" : "them"} out with "ignore": {"headers": ${JSON.stringify(spare.map((p) => p.replace(/^header /, "")))}} in ${basename(r.config)}.`;
  const kinds = [...new Set(r.differences.map((d) => d.kind))];
  if (kinds.length > 3 || !kinds.every((k) => k !== undefined) || r.differences.some((d) => ["broken", "raw", OUTSIDE].includes(d.cause))) return undefined;
  return `Only requests that REWA made up differ. When no client sends such ones, a person can leave them out with "ignore": {"extra": ${JSON.stringify(kinds)}} in ${basename(r.config)}.`;
}

function nextStep(r: HttpCheckResult): string | undefined {
  if (r.next !== undefined) return r.next;
  if (r.decision !== "failed") return undefined;
  return r.differences.length === 1 ? "Fix this in the port, then run the same command again." : "Fix the first one first, because later ones may follow from it. Then run the same command again.";
}

export const nextLines = (next: string): string[] => wrap(`Next: ${next.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`);

/** The result of a check as text. */
export function checkText(r: HttpCheckResult, f: ReportFacts): string {
  const { paint } = f;
  const [style, said] = headline(r);
  const out = [`${paint(style, said)}   ${seconds(r.ms)}`];
  if (r.reason !== undefined && !(r.build !== undefined && !r.build.ok)) out.push("", ...wrap(r.reason));
  if (r.log !== undefined) out.push("", ...indent(r.log.map((l) => cut(l, 200))));
  const shown = r.differences.slice(0, SHOWN);
  if (shown.length > 0) out.push("", ...causes(shown, paint));
  const more = r.differences.slice(SHOWN);
  if (more.length > 0) out.push("", `  and ${more.length} more, not shown:`, ...indent(named(more)));

  if (r.variants !== undefined && r.counts.compared > 0) out.push("", ...variantLines(r.variants));
  const notes = [...leftOut(r)];
  if (r.decision === "failed" && r.counts.extra === 0 && r.extra > 0 && r.differences.length > 0) notes.push(`! The ${plural(r.extra, "extra request")} ${r.extra === 1 ? "was" : "were"} not sent: the recorded ones come first.`);
  const traced = [...new Set(r.changing.filter(isTrace).flatMap((c) => c.requests))];
  if (traced.length > 0) notes.push(`! Stack traces were left out in ${andMore(traced)}: each language writes its own.`);
  if (r.borrowed !== undefined) notes.push(`! The port sends a line of the original's runtime in ${r.borrowed.request}: ${oneLine(r.borrowed.line)}`, "  Remove such lines from the port: no client needs an imitated stack trace.");
  if (r.counts.leftOut > 0) notes.push(`! ${plural(r.counts.leftOut, "extra request")} did not count: the original itself has no steady answer to ${r.counts.leftOut === 1 ? "it" : "them"}.`);
  if (r.calls !== undefined && r.counts.extra > 0) notes.push("! The calls to other services were compared for the recorded requests only.");
  // The reason of an incomplete check names the first one already.
  const open = r.decision === "incomplete" && r.reason?.includes(r.notCompared[0]?.what ?? "\n") ? r.notCompared.slice(1) : r.notCompared;
  for (const n of open.slice(0, SHOWN)) notes.push(`! ${n.request}: not compared: ${n.what}`);
  if (open.length > SHOWN) notes.push(`! and ${open.length - SHOWN} more that were not compared`);
  if (r.decision === "passed") notes.push(...r.hints.map((h) => `! ${h}`));
  if (notes.length > 0) out.push("", ...notes.map((n) => n.replace(/^!/, paint("warn", "!"))));

  const seen = r.changing.filter((c) => c.seen !== undefined);
  if (seen.length > 0) out.push("", ...seenLines(seen));
  const changing = r.changing.filter((c) => !isTrace(c) && c.seen === undefined);
  if (changing.length > 0 && r.decision === "passed") out.push("", "Compared by kind and not by value, because the original changes them too:", ...places(changing));
  else if (changing.length > 0 && r.differences.length > 0) out.push("", `${plural(changing.length, "place")} ${changing.length === 1 ? "was" : "were"} compared by kind and not by value, because the original changes ${changing.length === 1 ? "it" : "them"} too.`);
  if (r.decision === "passed") out.push("", `${r.counts.extra === 0 ? "The requests of the file only" : "These requests only"}: this is strong evidence, not a proof.`);

  const next = nextStep(r);
  if (next !== undefined) out.push("", ...nextLines(next));
  const wanted = r.decision === "failed" ? exception(r) : undefined;
  if (wanted !== undefined) out.push(paint("dim", wanted));
  const files = [...(f.saved ? [`Everything: ${LAST_FILE}`] : []), ...(r.receiptFile === undefined || r.decision !== "passed" ? [] : [`Receipt: ${seenFrom(f.cwd, r.receiptFile)}`])];
  if (files.length > 0) out.push(...(r.decision === "passed" ? [""] : []), paint("dim", files.join("   ")));
  return `${out.join("\n")}\n`;
}

/** Causes in the JSON on stdout; the file has all of them. */
const JSON_GROUPS = 20;
const JSON_VALUE = 500;

/** The result for `--json`, small enough for the context of an agent. */
export function checkJson(r: HttpCheckResult): object {
  const { differences, changing, build, ...rest } = r;
  return {
    ...rest,
    ...(build === undefined ? {} : { build: { ok: build.ok, exit: build.exit, ms: build.ms } }),
    differences: differences.slice(0, JSON_GROUPS).map(({ step: _step, asks: _asks, cause: _cause, ...g }) => {
      const [original, port] = nearTexts(g.original, g.port, JSON_VALUE);
      return { ...g, original, port };
    }),
    ...(differences.length > JSON_GROUPS ? { moreDifferences: differences.length - JSON_GROUPS } : {}),
    changing: changing.slice(0, 2 * JSON_GROUPS),
    ...(changing.length > 2 * JSON_GROUPS ? { moreChanging: changing.length - 2 * JSON_GROUPS } : {}),
  };
}

// ---------------------------------------------------------------------------
// The record and the receipt

/** What was recorded, as text. */
export function recordText(r: HttpRecordOutcome, f: Pick<ReportFacts, "cwd" | "paint">, config: string): string {
  const { paint } = f;
  const out: string[] = [];
  if (r.status === "incomplete") {
    out.push(`${paint("warn", `! INCOMPLETE   ${r.recorded === 0 ? "nothing was" : `${r.recorded} of ${plural(r.total, "request")}`} recorded`)}   ${seconds(r.ms)}`);
    for (const p of r.problems.slice(0, SHOWN)) {
      out.push("", ...wrap(p.text));
      if (p.log !== undefined && p.log.length > 0) out.push("", ...indent(p.log.map((l) => cut(l, 200))));
      if (p.next !== undefined) out.push("", ...nextLines(p.next));
    }
    if (r.problems.length > SHOWN) out.push("", `and ${r.problems.length - SHOWN} more problems of this kind`);
    if (r.recorded > 0) out.push("", `The other answers are kept, and rewa http check --config ${seenFrom(f.cwd, config)} compares them.`);
    return `${out.join("\n")}\n`;
  }
  const answers = Object.entries(r.statuses).map(([status, n]) => `${n} with ${status}`);
  out.push(`${paint("good", `✓ Recorded ${plural(r.total, "request")}${r.calls === undefined ? "" : ` and ${plural(r.calls, "call")} to other services`}`)}   answers: ${answers.join(", ")}   ${seconds(r.ms)}`);
  if (r.changing.length > 0) out.push("", "These places change between two runs of the original, so the port is held to their kind only:", ...places(r.changing));
  if (r.notCompared.length > 0) out.push("", ...r.notCompared.slice(0, SHOWN).map((n) => `${paint("warn", "!")} ${n.request}: cannot be compared: ${n.what}`));
  if (r.hints.length > 0) out.push("", ...r.hints.map((h) => `${paint("warn", "!")} ${h}`));
  const file = resolve(f.cwd, config);
  const elsewhere = r.dir === defaultHttpRecordDir({ dir: dirname(file), file }) ? "" : ` --recorded ${seenFrom(f.cwd, r.dir)}`;
  out.push("", `Next: rewa http check --config ${seenFrom(f.cwd, config)}${elsewhere}`, paint("dim", `Record: ${seenFrom(f.cwd, r.recordFile)}`));
  return `${out.join("\n")}\n`;
}

export const SHADOW_FILE = ".rewa/last/http-shadow.json";
const SHADOW_KINDS = 20;

/** 0: no difference in what was compared, 1: differences, 3: nothing was compared. */
export const shadowExit = (r: ShadowReport): 0 | 1 | 3 => (r.counts.differing > 0 ? 1 : r.counts.compared > 0 ? 0 : 3);

/** What live requests have shown so far, as text. */
export function shadowText(r: ShadowReport, { paint }: Pick<ReportFacts, "paint">): string {
  const c = r.counts;
  const out: string[] = [];
  if (c.compared === 0) out.push(paint("warn", c.requests === 0 ? "! INCOMPLETE   no request came in" : `! INCOMPLETE   none of ${plural(c.requests, "request")} was compared`));
  else if (c.differing === 0) out.push(paint("good", `✓ No difference in the ${c.compared} of ${plural(c.requests, "request")} that were compared`));
  else out.push(paint("bad", `✗ ${c.differing} of ${plural(c.compared, "compared request")} ${c.differing === 1 ? "differs" : "differ"}, in ${plural(r.kinds.length + r.moreKinds, "way")}`));
  const shown = r.kinds.slice(0, SHADOW_KINDS);
  if (shown.length > 0) out.push("");
  for (const k of shown) {
    out.push(`${paint("bad", "✗")} ${paint("bold", oneLine(k.route))}   ${placeText(k)}   ${oneLine(k.what)}`);
    if (k.example !== undefined) {
      const [original, port] = pair(k.example.original, k.example.port);
      out.push(`      ${cut(oneLine(k.example.path), VALUE_MAX)}`, `      original ${original}`, `      port     ${port}`);
    }
    out.push(paint("dim", `    ${plural(k.times, "time")}, first at ${k.first}`));
  }
  if (r.kinds.length + r.moreKinds > shown.length) out.push(`  and ${r.kinds.length + r.moreKinds - shown.length} more, not shown`);
  const notes = [
    ...(c.writes === 0 ? [] : [`${plural(c.writes, "request")} can change data, so the port did not get ${c.writes === 1 ? "it" : "them"}. When the port has data of its own, add --writes.`]),
    ...(c.leftOut === 0 ? [] : [`${plural(c.leftOut, "request")} ${c.leftOut === 1 ? "was" : "were"} left out, because both servers were still busy with others or the body was too large.`]),
    ...(c.withoutBody === 0 ? [] : [`${plural(c.withoutBody, "answer")} ${c.withoutBody === 1 ? "was" : "were"} compared without the body, which is too large or has no end.`]),
    ...(c.unsure === 0 ? [] : [`${plural(c.unsure, "request")} could not be compared, because one of the servers gave no second answer.`]),
  ];
  if (notes.length > 0) out.push("", ...notes.map((n) => `${paint("warn", "!")} ${n}`));
  if (r.kinds.length > 0) out.push("", ...nextLines("Add a request for each route above to requests.jsonl, then run rewa http check. It shows both values and repeats them while you repair the port."));
  else if (c.compared === 0) out.push("", ...nextLines(`Let your app use the address that REWA listens on instead of ${r.original}.`));
  return `${out.join("\n")}\n`;
}

/** What a receipt is worth now, as text. */
export function verifyText(r: HttpVerifyResult, { paint }: Pick<ReportFacts, "paint">): string {
  const [style, sign, word]: [Style, string, string] = r.decision === "passed" ? ["good", "✓", "PASSED"] : r.decision === "failed" ? ["bad", "✗", "FAILED"] : r.decision === "invalid" ? ["bad", "✗", "NOT VALID"] : ["warn", "!", "INCOMPLETE"];
  const fields = r.invalid.slice(0, 10).map((i) => `    ${i.field}   in the receipt ${cut(i.expected, 80)}, now ${cut(i.actual, 80)}`);
  return `${[paint(style, `${sign} ${word}`), "", ...wrap(r.reason), ...(fields.length === 0 ? [] : ["", ...fields])].join("\n")}\n`;
}

/**
 * Writes the full result to `.rewa/last/http.json` below `cwd` and tells
 * whether that worked: a folder that cannot be written changes no answer.
 */
export function saveLast(cwd: string, name: string, text: string, keyValues: readonly string[]): boolean {
  const root = join(cwd, ".rewa");
  const dir = join(root, "last");
  // Replaces the file itself, so a link in a checkout cannot send the write elsewhere.
  const write = (path: string, body: string): void => {
    rmSync(path, { force: true });
    writeFileSync(path, redact(body, [...keyValues]), { flag: "wx" });
  };
  try {
    mkdirSync(dir, { recursive: true });
    if (lstatSync(root).isSymbolicLink() || lstatSync(dir).isSymbolicLink()) return false;
    if (!existsSync(join(root, ".gitignore"))) write(join(root, ".gitignore"), "*\n");
    write(join(dir, name), text);
    return true;
  } catch {
    return false;
  }
}
