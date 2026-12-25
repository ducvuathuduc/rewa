// JUnit XML for CI from REWA results: one testsuite per contract or review
// suite, one testcase per obligation, contract row or review check. A failed
// case carries the witness summary; an incomplete or invalid one is an
// <error>, so CI never shows it as green. Writing these files never changes a
// command's exit code.

import type { CheckResult, Witness } from "./check.js";

export interface JUnitCase {
  name: string;
  classname: string;
  failure?: { type: string; message: string; body?: string };
  error?: { type: string; message: string };
}

export interface JUnitSuite {
  name: string;
  cases: JUnitCase[];
}

/** Escapes text for XML attributes and content and drops characters XML 1.0 cannot hold. */
export function xmlEscape(text: string): string {
  return text
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

const MESSAGE_LIMIT = 1000;
const cap = (s: string): string => (s.length > MESSAGE_LIMIT ? s.slice(0, MESSAGE_LIMIT - 1) + "…" : s);

/** JSON text of a value that may hold bigints. */
export function showValue(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x)) ?? String(v);
  } catch {
    return String(v);
  }
}

/** One line for a check witness: obligation, input, expected, actual. */
export function witnessSummary(w: Witness): string {
  const side = (o: Witness["actual"]) => (o.kind === "return" ? showValue(o.value) : o.kind === "throw" ? `throw ${o.error?.kind ?? ""}${o.error?.message ? ": " + o.error.message : ""}` : `missing${o.reason ? " (" + o.reason + ")" : ""}`);
  return cap(`${w.obligation} ${w.class}: input ${showValue(w.input)} expected ${side(w.expected)} actual ${side(w.actual)} (${w.count} ${w.count === 1 ? "case" : "cases"})`);
}

export function junitXml(suites: readonly JUnitSuite[]): string {
  const count = (s: JUnitSuite, k: "failure" | "error") => s.cases.filter((c) => c[k] !== undefined).length;
  const total = (k: "failure" | "error") => suites.reduce((n, s) => n + count(s, k), 0);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="REWA" tests="${suites.reduce((n, s) => n + s.cases.length, 0)}" failures="${total("failure")}" errors="${total("error")}">`,
  ];
  for (const s of suites) {
    lines.push(`  <testsuite name="${xmlEscape(s.name)}" tests="${s.cases.length}" failures="${count(s, "failure")}" errors="${count(s, "error")}" skipped="0">`);
    for (const c of s.cases) {
      const open = `    <testcase name="${xmlEscape(c.name)}" classname="${xmlEscape(c.classname)}"`;
      if (c.failure) {
        lines.push(open + ">", `      <failure type="${xmlEscape(c.failure.type)}" message="${xmlEscape(cap(c.failure.message))}">${xmlEscape(cap(c.failure.body ?? c.failure.message))}</failure>`, "    </testcase>");
      } else if (c.error) {
        lines.push(open + ">", `      <error type="${xmlEscape(c.error.type)}" message="${xmlEscape(cap(c.error.message))}"/>`, "    </testcase>");
      } else lines.push(open + "/>");
    }
    lines.push("  </testsuite>");
  }
  lines.push("</testsuites>");
  return lines.join("\n") + "\n";
}

/** One testsuite for the contract, one testcase per checked obligation. */
export function checkJUnit(r: CheckResult): JUnitSuite[] {
  const classname = "rewa.check." + r.contract.id;
  return [{
    name: r.contract.id,
    cases: r.obligations.map((o): JUnitCase => {
      const witnesses = r.witnesses.filter((w) => w.obligation === o.id).map(witnessSummary);
      const reasons = o.reasons.join(", ");
      if (o.status === "failed")
        return { name: o.id, classname, failure: { type: reasons || "failed", message: witnesses[0] ?? `${o.id} failed: ${reasons}${o.detail ? "; " + o.detail : ""}`, body: [...witnesses, ...(o.detail ? [o.detail] : [])].join("\n") || reasons } };
      if (o.status === "incomplete") return { name: o.id, classname, error: { type: "incomplete", message: `${reasons}${o.detail ? ": " + o.detail : ""}` } };
      return { name: o.id, classname };
    }),
  }];
}

/** The parts of a `rewa project` result the CI files read. */
export interface ProjectRows {
  contracts: { contract: string; decision: string; reason: string; witness?: Witness }[];
}

/** One testsuite for the project, one testcase per pinned contract. */
export function projectJUnit(r: ProjectRows): JUnitSuite[] {
  return [{
    name: "project",
    cases: r.contracts.map((row): JUnitCase => {
      const classname = "rewa.project";
      if (row.decision === "passed") return { name: row.contract, classname };
      if (row.decision === "failed") return { name: row.contract, classname, failure: { type: "failed", message: row.witness ? witnessSummary(row.witness) : row.reason, body: row.reason } };
      return { name: row.contract, classname, error: { type: row.decision, message: row.reason } };
    }),
  }];
}

/** The parts of a `rewa review` result the CI files read. */
export interface ReviewFacts {
  suite: string;
  target: string;
  decision: string;
  reason?: unknown;
  failure?: { kind: string; detail: string };
  checked?: number;
  failures?: number;
  sequenceChecked?: number;
  sequenceFailures?: number;
  sideEffectCount?: number;
  crashCount?: number;
  witness?: { op: string; value: unknown; expected: unknown; actual: unknown };
}

export function reviewWitness(r: ReviewFacts): string | undefined {
  const w = r.witness;
  return w && cap(`${w.op} ${showValue(w.value)}: expected ${showValue(w.expected)} actual ${showValue(w.actual)}`);
}

/** One testsuite for the suite and target: table rows, ordered calls, side effects and crashes. */
export function reviewJUnit(r: ReviewFacts): JUnitSuite[] {
  const name = `review ${r.suite} ${r.target}`;
  const classname = `rewa.review.${r.suite}.${r.target}`;
  if (r.decision !== "passed" && r.decision !== "failed") {
    const message = r.failure?.detail ?? (typeof r.reason === "string" ? r.reason : r.decision);
    return [{ name, cases: [{ name: "review", classname, error: { type: r.decision + (r.failure ? " " + r.failure.kind : ""), message } }] }];
  }
  const failsIf = (bad: boolean, caseName: string, message: string): JUnitCase => (bad ? { name: caseName, classname, failure: { type: "divergence", message } } : { name: caseName, classname });
  const failures = Number(r.failures ?? 0);
  const seq = Number(r.sequenceFailures ?? 0);
  const fx = Number(r.sideEffectCount ?? 0);
  const crashes = Number(r.crashCount ?? 0);
  const cases = [
    failsIf(failures > 0, "table rows", `${failures}/${r.checked ?? 0} table rows differ${reviewWitness(r) ? "; smallest: " + reviewWitness(r) : ""}`),
    failsIf(seq > 0, "ordered calls", `${seq}/${r.sequenceChecked ?? 0} ordered calls differ`),
    failsIf(fx > 0, "side effects", `${fx} side effects on stdout or stderr`),
    failsIf(crashes > 0, "crashes", `${crashes} crashed processes`),
  ];
  // A failed review always shows as failed, even when no count says why (a build failure).
  if (r.decision === "failed" && cases.every((c) => c.failure === undefined))
    cases.push({ name: "review", classname, failure: { type: r.failure?.kind ?? "failed", message: r.failure?.detail ?? "The review failed." } });
  return [{ name, cases }];
}

/** The parts of an `app replay` result the CI files read. */
export interface AppFacts {
  decision: string;
  reason?: string;
  config: string;
  cases: { name: string; status: string; differences: { witness: string }[] }[];
}

/** One testsuite for the app configuration, one testcase per recorded case. */
export function appJUnit(r: AppFacts): JUnitSuite[] {
  const classname = "rewa.app";
  if (r.decision === "incomplete") return [{ name: "app " + r.config, cases: [{ name: "replay", classname, error: { type: "incomplete", message: r.reason ?? "incomplete" } }] }];
  const cases: JUnitCase[] = r.cases.map((c) =>
    c.status === "passed" ? { name: c.name, classname } : { name: c.name, classname, failure: { type: "divergence", message: c.differences[0]?.witness ?? "differs", body: c.differences.map((d) => d.witness).join("\n") } });
  if (r.decision === "failed" && cases.every((c) => c.failure === undefined)) cases.push({ name: "build", classname, failure: { type: "build", message: r.reason ?? "failed" } });
  return [{ name: "app " + r.config, cases }];
}