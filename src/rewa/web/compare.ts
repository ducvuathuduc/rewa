// Field-by-field comparison of two flow runs, with one short witness per
// differing field and checkpoint, such as
// `list/list aria line 2: "- paragraph: 2 việc" (source) vs "- paragraph: 3 việc" (candidate)`.

import { canonicalJson } from "../canonical.js";
import { textWitness } from "../app/compare.js";
import type { Body, Checkpoint, Exchange, FlowRun } from "./capture.js";

export type WebField = "steps" | "checkpoints" | "server" | "url" | "title" | "aria" | "dom" | "network" | "pageErrors";

export interface Difference {
  flow: string;
  checkpoint?: string;
  field: WebField;
  witness: string;
}

const SHOW = 120;
const show = (s: string): string => (s.length > SHOW ? s.slice(0, SHOW) + "…" : s);
const quote = (s: string): string => JSON.stringify(s.length > SHOW ? s.slice(0, SHOW) + "…" : s);

function bodyText(b: Body | null): string {
  if (b === null) return "no body";
  if (b.type === "bytes") return `bytes sha256 ${b.sha256.slice(0, 12)} (${b.size} bytes)`;
  return b.type === "json" ? show(b.value) : quote(b.value);
}

/** The first exchange present on one side only, or the first field that differs in a pair with the same method and URL. */
function networkWitness(a: readonly Exchange[], b: readonly Exchange[], labels: readonly [string, string]): string | undefined {
  const [la, lb] = labels;
  const left = a.map((e) => ({ e, key: canonicalJson(e) }));
  const right = b.map((e) => ({ e, key: canonicalJson(e) }));
  const restA: Exchange[] = [];
  const pool = [...right];
  for (const x of left) {
    const at = pool.findIndex((y) => y.key === x.key);
    if (at === -1) restA.push(x.e);
    else pool.splice(at, 1);
  }
  const restB = pool.map((y) => y.e);
  if (restA.length === 0 && restB.length === 0) return undefined;
  for (const x of restA) {
    const y = restB.find((e) => e.method === x.method && e.url === x.url);
    if (y === undefined) continue;
    const name = `${x.method} ${x.url}`;
    if (canonicalJson(x.request) !== canonicalJson(y.request)) return `${name} request ${bodyText(x.request)} (${la}) vs ${bodyText(y.request)} (${lb})`;
    if (x.status !== y.status) return `${name} status ${x.status} (${la}) vs ${y.status} (${lb})`;
    return `${name} response ${bodyText(x.response)} (${la}) vs ${bodyText(y.response)} (${lb})`;
  }
  if (restA.length > 0) return `${restA[0].method} ${restA[0].url} sent (${la}) vs not sent (${lb})`;
  return `${restB[0].method} ${restB[0].url} not sent (${la}) vs sent (${lb})`;
}

function compareCheckpoint(flow: string, a: Checkpoint, b: Checkpoint, labels: readonly [string, string]): Difference[] {
  const [la, lb] = labels;
  const at = `${flow}/${a.name}`;
  const out: Difference[] = [];
  const push = (field: WebField, witness: string) => out.push({ flow, checkpoint: a.name, field, witness: `${at} ${witness}` });
  if (a.url !== b.url) push("url", `url: ${quote(a.url)} (${la}) vs ${quote(b.url)} (${lb})`);
  if (a.title !== b.title) push("title", `title: ${quote(a.title)} (${la}) vs ${quote(b.title)} (${lb})`);
  const aria = textWitness(Buffer.from(a.aria, "utf8"), Buffer.from(b.aria, "utf8"), labels);
  if (aria !== undefined) push("aria", `aria ${aria}`);
  if (a.dom !== undefined || b.dom !== undefined) {
    if (a.dom === undefined || b.dom === undefined) push("dom", `dom: ${a.dom === undefined ? "not captured" : "captured"} (${la}) vs ${b.dom === undefined ? "not captured" : "captured"} (${lb})`);
    else {
      const w = textWitness(Buffer.from(a.dom, "utf8"), Buffer.from(b.dom, "utf8"), labels);
      if (w !== undefined) push("dom", `dom ${w}`);
    }
  }
  if (a.network !== undefined || b.network !== undefined) {
    const w = networkWitness(a.network ?? [], b.network ?? [], labels);
    if (w !== undefined) push("network", `network: ${w}`);
  }
  if (a.pageErrors !== b.pageErrors) push("pageErrors", `pageErrors: ${a.pageErrors} (${la}) vs ${b.pageErrors} (${lb})`);
  // Timing and size (Checkpoint.perf) are not compared: a slower page is not a behaviour difference.
  return out;
}

/** Every difference between two runs of one flow, in field order. `labels` name the two sides. */
export function compareFlowRuns(a: FlowRun, b: FlowRun, labels: readonly [string, string]): Difference[] {
  const [la, lb] = labels;
  const flow = a.flow;
  const out: Difference[] = [];
  const failure = (r: FlowRun, label: string) => {
    const f = r.stepFailure!;
    if (f.index === -1) out.push({ flow, field: "server", witness: `${flow} ${f.step}: ${f.message} (${label})` });
    else out.push({ flow, field: "steps", witness: `${flow} step ${f.index + 1} ${f.step}: ${f.message} (${label})` });
  };
  if (a.stepFailure !== undefined || b.stepFailure !== undefined) {
    const same = a.stepFailure !== undefined && b.stepFailure !== undefined && canonicalJson(a.stepFailure) === canonicalJson(b.stepFailure);
    if (!same) {
      if (b.stepFailure !== undefined) failure(b, lb);
      else failure(a, la);
    }
  }
  const namesB = new Set(b.checkpoints.map((c) => c.name));
  const namesA = new Set(a.checkpoints.map((c) => c.name));
  for (const c of a.checkpoints)
    if (!namesB.has(c.name)) out.push({ flow, checkpoint: c.name, field: "checkpoints", witness: `${flow} checkpoint ${c.name}: present (${la}) vs missing (${lb})` });
  for (const c of b.checkpoints)
    if (!namesA.has(c.name)) out.push({ flow, checkpoint: c.name, field: "checkpoints", witness: `${flow} checkpoint ${c.name}: missing (${la}) vs present (${lb})` });
  for (const x of a.checkpoints) {
    const y = b.checkpoints.find((c) => c.name === x.name);
    if (y !== undefined) out.push(...compareCheckpoint(flow, x, y, labels));
  }
  return out;
}
