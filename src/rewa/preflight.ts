// Project preflight: everything a rewa.project/1 run needs that can be checked
// without executing source or candidate code. A blocked manifest would only
// end as incomplete after the candidate ran; the preflight names each gap first.
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { readGitCommit } from "../mcp/tools.js";
import { parseTrace } from "../engine/trace-codec.js";
import { matchExclusion } from "./classify.js";
import { loadContract } from "./contract.js";
import { fileSha256 } from "./digest.js";
import { projectPin, uncovered } from "./project.js";

export type BlockerCode =
  | "missing-contract" | "contract-invalid" | "contract-digest" | "uncovered-entry"
  | "missing-oracle" | "oracle-file" | "oracle-sha" | "oracle-parse" | "oracle-unit" | "oracle-no-cases"
  | "candidate-missing" | "candidate-empty" | "outside-project" | "source-checkout";

export interface Blocker {
  contract: string;
  obligation?: string;
  entry?: string;
  code: BlockerCode;
  detail: string;
}

export interface Preflight {
  ready: boolean;
  blockers: Blocker[];
}

function within(root: string, path: string): boolean {
  for (const p of [path, ...(existsSync(path) ? [realpathSync(path)] : [])]) {
    const rel = relative(root, p);
    if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return false;
  }
  return true;
}

function hasFiles(dir: string): boolean {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile()) return true;
    if (e.isDirectory() && e.name !== ".git" && hasFiles(resolve(dir, e.name))) return true;
  }
  return false;
}

/**
 * Checks the pinned manifest and every contract it names. Throws when the pin
 * itself is wrong (digest or schema), like `rewa project`.
 */
export function preflightProject(o: { root: string; manifest: string; sha256: string }): Preflight {
  const root = realpathSync(o.root);
  const pins = projectPin(readFileSync(o.manifest), o.sha256);
  const blockers: Blocker[] = [];
  for (const pin of pins) {
    const block = (code: BlockerCode, detail: string, extra: { obligation?: string; entry?: string } = {}) =>
      blockers.push({ contract: pin.contract, ...extra, code, detail });
    const contractPath = resolve(root, pin.contract);
    if (!existsSync(contractPath)) {
      block("missing-contract", "Contract file not found: " + pin.contract);
      continue;
    }
    if (!within(root, contractPath)) {
      block("outside-project", "Contract is outside the project: " + pin.contract);
      continue;
    }
    let loaded: ReturnType<typeof loadContract>;
    try {
      loaded = loadContract(contractPath);
    } catch (e) {
      block("contract-invalid", e instanceof Error ? e.message.slice(0, 300) : String(e));
      continue;
    }
    const { contract, digest } = loaded;
    if (digest !== pin.digest) {
      block("contract-digest", "Contract digest " + digest + " differs from the pin " + pin.digest);
      continue;
    }
    for (const entry of uncovered(pin, contract)) block("uncovered-entry", "No required obligation covers this pinned entry.", { entry });

    const candidate = resolve(root, pin.candidate);
    if (!existsSync(candidate) || !lstatSync(candidate).isDirectory()) block("candidate-missing", "Candidate directory not found: " + pin.candidate);
    else if (!within(root, candidate)) block("outside-project", "Candidate is outside the project: " + pin.candidate);
    else if (!hasFiles(candidate)) block("candidate-empty", "Candidate directory has no files: " + pin.candidate);

    const source = resolve(root, contract.source.repo);
    if (!existsSync(source)) block("source-checkout", "Source checkout not found: " + contract.source.repo);
    else if (!within(root, source)) block("outside-project", "Source checkout is outside the project: " + contract.source.repo);
    else {
      const head = readGitCommit(source);
      if (head !== contract.source.commit) block("source-checkout", "Source checkout is at " + head + ", the contract pins " + contract.source.commit);
    }

    for (const ob of contract.obligations) {
      if (ob.criticality !== "required") continue;
      const at = { obligation: ob.id, entry: ob.entry };
      if (ob.oracle === null) {
        block("missing-oracle", "Required obligation has no oracle trace.", at);
        continue;
      }
      const file = resolve(root, ob.oracle.path);
      if (!existsSync(file)) {
        block("oracle-file", "Oracle trace not found: " + ob.oracle.path, at);
        continue;
      }
      if (!within(root, file)) {
        block("outside-project", "Oracle trace is outside the project: " + ob.oracle.path, at);
        continue;
      }
      if (fileSha256(file) !== ob.oracle.sha256) {
        block("oracle-sha", "Oracle trace bytes differ from the contract's sha256.", at);
        continue;
      }
      const parsed = parseTrace(readFileSync(file));
      if (!parsed.ok) {
        block("oracle-parse", parsed.error.message, at);
        continue;
      }
      if (parsed.meta.unit !== ob.entry || parsed.meta.commit !== contract.source.commit) {
        block("oracle-unit", "Oracle trace was recorded for " + parsed.meta.unit + " at " + parsed.meta.commit, at);
        continue;
      }
      const usable = parsed.entries.filter((e) => "obs" in e && matchExclusion(contract, ob.id, e.args) === undefined);
      if (usable.length === 0) block("oracle-no-cases", "Oracle trace has no recorded case outside the exclusions.", at);
    }
  }
  return { ready: blockers.length === 0, blockers };
}
