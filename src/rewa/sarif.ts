// SARIF 2.1.0 for code scanning from REWA results: one `error` result per
// witness (and per failed obligation, row or review check without one), with
// the candidate as the location when REWA knows it. Writing the file never
// changes a command's exit code. Layout after Rust Anything src/sarif.rs (MIT).

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import type { CheckResult } from "./check.js";
import { type AppFacts, type JUnitSuite, type ProjectRows, type ReviewFacts, junitXml, reviewWitness, witnessSummary } from "./junit.js";

export interface SarifFinding {
  ruleId: string;
  message: string;
  /** Path of the candidate file or folder, relative to the working folder when inside it. */
  location?: string;
}

const RULES: Record<string, string> = {
  "rewa/divergence": "The candidate's observed behavior differs from the recorded source.",
  "rewa/failed": "The candidate failed a REWA check without a single witness (build, stub or nondeterminism).",
};

function packageVersion(): string {
  try {
    return (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;
  } catch {
    return "unknown";
  }
}

/** A relative, `/`-separated URI with each segment percent-encoded. */
export function artifactUri(path: string, cwd: string): string {
  const rel = relative(cwd, path);
  const shown = rel === "" ? "." : rel.startsWith("..") ? path : rel;
  return shown.split(/[\\/]/).map((s) => encodeURIComponent(s)).join("/");
}

export function sarifLog(findings: readonly SarifFinding[], cwd: string): object {
  const ids = [...new Set(findings.map((f) => f.ruleId))].sort();
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: {
        driver: {
          name: "REWA",
          version: packageVersion(),
          informationUri: "https://rewriteanything.tech/",
          rules: ids.map((id) => ({ id, shortDescription: { text: RULES[id] ?? id }, defaultConfiguration: { level: "error" } })),
        },
      },
      results: findings.map((f) => ({
        ruleId: f.ruleId,
        ruleIndex: ids.indexOf(f.ruleId),
        level: "error",
        message: { text: f.message },
        ...(f.location ? { locations: [{ physicalLocation: { artifactLocation: { uri: artifactUri(f.location, cwd) } } }] } : {}),
      })),
    }],
  };
}

export function checkSarif(r: CheckResult, candidateDir: string): SarifFinding[] {
  const out: SarifFinding[] = r.witnesses.map((w) => ({ ruleId: "rewa/divergence", message: witnessSummary(w), location: candidateDir }));
  for (const o of r.obligations)
    if (o.status === "failed" && !r.witnesses.some((w) => w.obligation === o.id))
      out.push({ ruleId: "rewa/failed", message: `${o.id} failed: ${o.reasons.join(", ")}${o.detail ? "; " + o.detail : ""}`, location: candidateDir });
  return out;
}

export function projectSarif(r: ProjectRows): SarifFinding[] {
  return r.contracts
    .filter((row) => row.decision === "failed")
    .map((row) => ({ ruleId: row.witness ? "rewa/divergence" : "rewa/failed", message: `${row.contract}: ${row.witness ? witnessSummary(row.witness) : row.reason}` }));
}

export function reviewSarif(r: ReviewFacts, candidateDir: string): SarifFinding[] {
  if (r.decision !== "failed") return [];
  const out: SarifFinding[] = [];
  const w = reviewWitness(r);
  if (Number(r.failures ?? 0) > 0) out.push({ ruleId: "rewa/divergence", message: `review ${r.suite}: ${r.failures}/${r.checked} table rows differ${w ? "; smallest: " + w : ""}`, location: candidateDir });
  if (Number(r.sequenceFailures ?? 0) > 0) out.push({ ruleId: "rewa/divergence", message: `review ${r.suite}: ${r.sequenceFailures}/${r.sequenceChecked} ordered calls differ`, location: candidateDir });
  if (Number(r.sideEffectCount ?? 0) > 0) out.push({ ruleId: "rewa/divergence", message: `review ${r.suite}: ${r.sideEffectCount} side effects on stdout or stderr`, location: candidateDir });
  if (Number(r.crashCount ?? 0) > 0) out.push({ ruleId: "rewa/divergence", message: `review ${r.suite}: ${r.crashCount} crashed processes`, location: candidateDir });
  if (out.length === 0) out.push({ ruleId: "rewa/failed", message: `review ${r.suite}: ${r.failure?.detail ?? "failed"}`, location: candidateDir });
  return out;
}

export interface CiFiles {
  junit?: string;
  sarif?: string;
  cwd: string;
  suites: () => JUnitSuite[];
  findings: () => SarifFinding[];
  /** Where a write error is reported; the command's exit code stays as it is. */
  warn: (line: string) => void;
}

/** Writes the requested JUnit and SARIF files after a run. Never throws. */
export function writeCiFiles(o: CiFiles): void {
  const put = (file: string, text: () => string, kind: string) => {
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text());
    } catch (e) {
      o.warn(`could not write the ${kind} file ${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (o.junit !== undefined) put(o.junit, () => junitXml(o.suites()), "JUnit");
  if (o.sarif !== undefined) put(o.sarif, () => JSON.stringify(sarifLog(o.findings(), o.cwd), null, 2) + "\n", "SARIF");
}
export function appSarif(r: AppFacts, candidateFile?: string): SarifFinding[] {
  const out: SarifFinding[] = r.cases.filter((c) => c.status === "failed").map((c) => ({ ruleId: "rewa/divergence", message: `app case ${c.name}: ${c.differences.map((d) => d.witness).join("; ")}`, ...(candidateFile ? { location: candidateFile } : {}) }));
  if (r.decision === "failed" && out.length === 0) out.push({ ruleId: "rewa/failed", message: `app replay failed: ${r.reason ?? "failed"}` });
  return out;
}