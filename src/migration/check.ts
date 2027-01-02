// Checks the exit criteria of one migration stage against the files on disk.
// A missing or malformed artifact is never an exception: the criterion is unmet
// and its line says why. A REWA command runs in process through the existing
// dispatcher, and a command that runs project code needs approval.

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createDefaultRegistry } from "../adapters/index.js";
import { REWA } from "../product.js";
import { type OriginalDiff, type Plan, type Rewrite, compareOriginal } from "../rewrite/state.js";
import { withLocalPaths } from "../setup/launch.js";
import { REWA_COMMANDS, packageVersion, run } from "../toolkit-cli.js";
import { defaultRunsDir } from "../toolkit-cli/shared.js";
import type { MigrationRecord, Signature } from "./record.js";
import { type ArtifactCriterion, type Criterion, type RewaCriterion, type StageName, criteriaOf } from "./stages.js";

const REWRITE_DIR = ".rewa/rewrite";
const PLAN_PATH = `${REWRITE_DIR}/plan.json`;
const STATE_PATH = `${REWRITE_DIR}/state.json`;
const ORIGINAL_PATH = `${REWRITE_DIR}/original.json`;
const REWRITE_CHECKS = `${REWRITE_DIR}/checks`;
const REWRITE_FIXED = ["plan.json", "state.json", "original.json", "notes.md", "known.json", "skipped.json", "units.json", "report.md", "report.json", "results.json"].map((file) => `${REWRITE_DIR}/${file}`);

export interface CheckOptions {
  /** Allows the checks that run code of the project. */
  approve?: boolean;
  /** Home folder for the toolchain check. Default: the user's home. */
  home?: string;
  /** Environment for the toolchain check and the REWA commands. Default: the current one. */
  env?: NodeJS.ProcessEnv;
  /** Platform for the toolchain check. Default: this one. */
  platform?: NodeJS.Platform;
  /** Replaces the version probe of the toolchain check (tests). */
  probe?: (command: string, args: string[], env: NodeJS.ProcessEnv) => string | undefined | Promise<string | undefined>;
  /** Replaces the link probe of a Rust toolchain (tests). */
  linkProbe?: () => Promise<string | undefined>;
  /** Replaces the in-process REWA command runner (tests). */
  run?: (argv: readonly string[], cwd: string) => Promise<number>;
  /** Parent folder of run directories for REWA commands. */
  runsDir?: string;
}

export interface CriterionResult {
  id: string;
  /** The exit criterion is met by the files and facts now. */
  met: boolean;
  /** One line: why it is unmet, or a short note when met. */
  line: string;
  /** Who does the work. */
  manual: string;
  /** A signature on this stage covers a file of this criterion, and the file changed since signing. */
  changedSinceSigning: boolean;
  changedFiles: string[];
  /** Files this criterion covers, by path from the project root. */
  files: string[];
}

export interface SignatureState {
  by: string;
  why: string;
  at: string;
  /** False when a covered file changed or is missing since signing. */
  intact: boolean;
  changedFiles: string[];
}

export interface StageCheck {
  stage: StageName;
  /** 0 when every criterion is met and no signed criterion changed; else 3. */
  exitCode: 0 | 3;
  /** Criteria met now, in stage order. */
  met: CriterionResult[];
  /** Criteria not met now, each with one clear line. */
  unmet: CriterionResult[];
  /** Criteria that a signature covered and whose file changed since signing. */
  changed: CriterionResult[];
  /** SHA-256 of every artifact and evidence file the check covered, by path from the project root. */
  files: Record<string, string>;
  /** Signatures on record for this stage, and whether their files still match. */
  signatures: SignatureState[];
}

export async function checkStage(root: string, record: MigrationRecord, stage: StageName, options: CheckOptions = {}): Promise<StageCheck> {
  const criteria = criteriaOf(stage);
  const evaluated: { criterion: Criterion; result: CriterionResult }[] = [];
  for (const criterion of criteria) {
    let outcome: { met: boolean; line: string };
    try {
      outcome = await evaluateCriterion(root, record, criterion, options);
    } catch (error) {
      outcome = { met: false, line: `could not be checked: ${firstLine(message(error))}.` };
    }
    evaluated.push({
      criterion,
      result: { id: criterion.id, met: outcome.met, line: outcome.line, manual: criterion.manual, changedSinceSigning: false, changedFiles: [], files: [] },
    });
  }
  const files = stageFiles(root, stage);
  const signatures = signaturesOf(record, stage);
  for (const { criterion, result } of evaluated) {
    result.files = coveredFiles(root, criterion);
    const changed = criterionChangedFiles(root, criterion, signatures);
    if (changed.length > 0) {
      result.changedSinceSigning = true;
      result.changedFiles = changed;
      result.line = `${result.line.replace(/\.$/, "")}; changed since signing: ${changed.join(", ")}.`;
    }
  }
  const met = evaluated.filter((item) => item.result.met).map((item) => item.result);
  const unmet = evaluated.filter((item) => !item.result.met).map((item) => item.result);
  const changed = evaluated.filter((item) => item.result.changedSinceSigning).map((item) => item.result);
  return {
    stage,
    exitCode: unmet.length === 0 && changed.length === 0 ? 0 : 3,
    met,
    unmet,
    changed,
    files,
    signatures: signatures.map((signature) => {
      const changedFiles = signatureChangedFiles(root, stage, signature);
      return { by: signature.by, why: signature.why, at: signature.at, intact: changedFiles.length === 0, changedFiles };
    }),
  };
}

/** The SHA-256 of every existing file the stage covers, by path from the project root. */
export function stageFiles(root: string, stage: StageName): Record<string, string> {
  const paths = new Set<string>();
  for (const criterion of criteriaOf(stage)) for (const path of coveredFiles(root, criterion)) paths.add(path);
  const out: Record<string, string> = {};
  for (const path of [...paths].sort()) {
    const digest = digestFile(absPath(root, path));
    if (digest !== undefined) out[path] = digest;
  }
  return out;
}

/** Files whose digest differs between the current stage and a signature. */
export function signatureChangedFiles(root: string, stage: StageName, signature: Signature): string[] {
  const current = stageFiles(root, stage);
  const changed: string[] = [];
  for (const path of [...new Set([...Object.keys(signature.files), ...Object.keys(current)])].sort()) {
    if (signature.files[path] !== current[path]) changed.push(path);
  }
  return changed;
}

async function evaluateCriterion(root: string, record: MigrationRecord, criterion: Criterion, options: CheckOptions): Promise<{ met: boolean; line: string }> {
  if (criterion.kind === "artifact") return checkArtifact(root, criterion);
  if (criterion.kind === "rewa") return await checkRewa(root, criterion, options);
  switch (criterion.check) {
    case "toolchains":
      return await checkToolchains(record, options);
    case "rewrite-packages":
      return checkRewritePackages(root);
    case "original-digest":
      return checkOriginalDigest(root);
    case "two-signatures":
      return checkTwoSignatures(root, record);
  }
}

function checkArtifact(root: string, criterion: ArtifactCriterion): { met: boolean; line: string } {
  const path = absPath(root, criterion.path);
  let text: string;
  try {
    if (!statSync(path).isFile()) return { met: false, line: `${criterion.path} is not a file.` };
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { met: false, line: `${criterion.path} is missing.` };
    return { met: false, line: `${criterion.path} cannot be read: ${firstLine(message(error))}.` };
  }
  if (text.trim() === "") return { met: false, line: `${criterion.path} is empty.` };
  if (criterion.json === true || criterion.validate !== undefined) {
    let value: unknown;
    try {
      value = JSON.parse(text.replace(/^\uFEFF/, "")) as unknown;
    } catch (error) {
      return { met: false, line: `${criterion.path} is not valid JSON: ${firstLine(message(error))}.` };
    }
    const why = criterion.validate?.(value);
    if (why !== undefined) return { met: false, line: `${criterion.path} is invalid: ${why}.` };
  }
  return { met: true, line: `${criterion.path} is present.` };
}

async function checkRewa(root: string, criterion: RewaCriterion, options: CheckOptions): Promise<{ met: boolean; line: string }> {
  const command = `rewa ${criterion.args.join(" ")}`;
  if (criterion.needsApproval && options.approve !== true) {
    return { met: false, line: `${command} needs approval: it runs code of the project. Run it again with approval.` };
  }
  const argv = [...criterion.args];
  let code: number;
  let output = "";
  try {
    if (options.run !== undefined) {
      code = await options.run(argv, root);
    } else {
      const out: string[] = [];
      const err: string[] = [];
      const io = { out: (text: string) => void out.push(text), err: (text: string) => void err.push(text) };
      const env = options.env ?? process.env;
      const runsDir = options.runsDir ?? defaultRunsDir(REWA);
      const result = run(argv, io, REWA, packageVersion, { commands: REWA_COMMANDS, context: { cwd: root, env, runsDir } });
      code = await result;
      output = [...out, ...err].join("").trim();
    }
  } catch (error) {
    return { met: false, line: `${command} could not run: ${firstLine(message(error))}.` };
  }
  if (code === 0) return { met: true, line: `${command} exited 0.` };
  const detail = output === "" ? "" : `: ${firstLine(output)}`;
  return { met: false, line: `${command} exited with code ${code}${detail}.` };
}

async function checkToolchains(record: MigrationRecord, options: CheckOptions): Promise<{ met: boolean; line: string }> {
  const name = `${record.from}->${record.to}`;
  const registry = createDefaultRegistry();
  try {
    if (!registry.has(name)) return { met: false, line: `no language pair is registered for ${name}.` };
    const pair = registry.get(name);
    const home = options.home ?? homedir();
    const env = withLocalPaths({ home, env: options.env ?? process.env, platform: options.platform ?? process.platform });
    const probe = options.probe ?? defaultProbe;
    const missing: string[] = [];
    for (const toolchain of pair.toolchains) {
      let version: string | undefined;
      try {
        version = await probe(toolchain.versionQuery.command, toolchain.versionQuery.args, env);
      } catch {
        version = undefined;
      }
      if (version === undefined || version.trim() === "") {
        missing.push(`${toolchain.name} (not found)`);
        continue;
      }
      if (toolchain.probe !== undefined) {
        let failure: string | undefined;
        try {
          failure = options.linkProbe !== undefined && toolchain.name === "rustc" ? await options.linkProbe() : await toolchain.probe();
        } catch (error) {
          failure = message(error);
        }
        if (failure !== undefined) missing.push(`${toolchain.name} (${firstLine(failure)})`);
      }
    }
    const names = pair.toolchains.map((toolchain) => toolchain.name).join(", ");
    if (missing.length === 0) return { met: true, line: `the toolchains of ${name} are ready: ${names}.` };
    return { met: false, line: `the toolchains of ${name} are not ready: ${missing.join(", ")}.` };
  } finally {
    try {
      registry.disposeAll();
    } catch {
      // No adapter was created.
    }
  }
}

function defaultProbe(command: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | undefined> {
  // npx is a .cmd shim on Windows; it needs the shell. The arguments are fixed strings.
  const shell = process.platform === "win32" && command === "npx";
  return new Promise((resolve) => {
    execFile(command, args, { env, encoding: "utf8", timeout: 10_000, windowsHide: true, shell }, (error, stdout, stderr) =>
      resolve(error ? undefined : (stdout || stderr).trim().split(/\r?\n/)[0] || undefined),
    );
  });
}

function checkRewritePackages(root: string): { met: boolean; line: string } {
  const read = readPlan(root);
  if (!read.ok) return { met: false, line: `${read.why}.` };
  const packages = read.plan.packages;
  if (packages.length === 0) return { met: false, line: "the rewrite plan has no packages." };
  let rawState: unknown;
  try {
    rawState = JSON.parse(readFileSync(absPath(root, STATE_PATH), "utf8").replace(/^\uFEFF/, "")) as unknown;
  } catch {
    rawState = undefined;
  }
  const states = isObject(rawState) ? rawState : {};
  const unfinished: string[] = [];
  for (const p of packages) {
    const state = states[p.id];
    if (!isObject(state)) {
      unfinished.push(`${p.id} (not started)`);
      continue;
    }
    if (state.status === "passed") continue;
    if (state.status === "blocked" && typeof state.reason === "string" && state.reason.trim() !== "") continue;
    if (state.status === "blocked") unfinished.push(`${p.id} (blocked without a reason)`);
    else unfinished.push(`${p.id} (${typeof state.status === "string" ? state.status : "unknown"})`);
  }
  if (unfinished.length === 0) return { met: true, line: "every package of the rewrite is passed or blocked with a reason." };
  return { met: false, line: `packages not finished: ${unfinished.join(", ")}.` };
}

function checkOriginalDigest(root: string): { met: boolean; line: string } {
  const read = readPlan(root);
  if (!read.ok) return { met: false, line: `${read.why}.` };
  const plan = read.plan;
  const rewrite: Rewrite = { root, dir: join(root, ...REWRITE_DIR.split("/")), port: join(root, ...plan.out.split("/")), plan };
  let diff: OriginalDiff;
  try {
    diff = compareOriginal(rewrite);
  } catch (error) {
    return { met: false, line: `the original could not be compared: ${firstLine(message(error))}.` };
  }
  if (!diff.recorded) return { met: false, line: "no digest of the original was recorded at rewrite start." };
  const parts: string[] = [];
  if (diff.changed.length > 0) parts.push(`changed: ${diff.changed.join(", ")}`);
  if (diff.added.length > 0) parts.push(`new: ${diff.added.join(", ")}`);
  if (diff.missing.length > 0) parts.push(`missing: ${diff.missing.join(", ")}`);
  if (parts.length > 0) return { met: false, line: `the original changed since rewrite start (${parts.join("; ")}).` };
  return { met: true, line: `the original matches the digest recorded at rewrite start${diff.capped ? " (capped)" : ""}.` };
}

function checkTwoSignatures(root: string, record: MigrationRecord): { met: boolean; line: string } {
  const signatures = signaturesOf(record, "verify");
  if (signatures.length === 0) return { met: false, line: "no one has signed verify yet; two different people must sign it." };
  const intact = signatures.filter((signature) => signatureChangedFiles(root, "verify", signature).length === 0);
  const people = [...new Set(intact.map((signature) => signature.by))];
  if (people.length >= 2) return { met: true, line: `verify is signed by ${people.join(", ")}.` };
  if (people.length === 1) return { met: false, line: `only ${people[0]} has signed verify; a second person must sign it.` };
  return { met: false, line: "no signature on verify is intact; a covered file changed after signing." };
}

type PlanRead = { ok: true; plan: Plan } | { ok: false; why: string };

function readPlan(root: string): PlanRead {
  const path = absPath(root, PLAN_PATH);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, "")) as unknown;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { ok: false, why: "no rewrite is open: .rewa/rewrite/plan.json is missing" };
    return { ok: false, why: `.rewa/rewrite/plan.json cannot be read: ${firstLine(message(error))}` };
  }
  if (!isObject(raw) || raw.schema !== "rewa.rewrite/1") return { ok: false, why: ".rewa/rewrite/plan.json is not a rewa.rewrite/1 plan" };
  if (typeof raw.out !== "string" || raw.out === "" || !Array.isArray(raw.packages)) return { ok: false, why: ".rewa/rewrite/plan.json has no out folder or packages" };
  return { ok: true, plan: raw as unknown as Plan };
}

function coveredFiles(root: string, criterion: Criterion): string[] {
  if (criterion.kind === "artifact") return isFile(absPath(root, criterion.path)) ? [criterion.path] : [];
  if (criterion.kind === "rewa") return rewaEvidence(root);
  if (criterion.check === "rewrite-packages") return [PLAN_PATH, STATE_PATH].filter((path) => isFile(absPath(root, path)));
  if (criterion.check === "original-digest") return [PLAN_PATH, ORIGINAL_PATH].filter((path) => isFile(absPath(root, path)));
  return [];
}

function coversPath(criterion: Criterion, path: string): boolean {
  if (criterion.kind === "artifact") return path === criterion.path;
  if (criterion.kind === "rewa") return REWRITE_FIXED.includes(path) || path.startsWith(`${REWRITE_CHECKS}/`);
  if (criterion.check === "rewrite-packages") return path === PLAN_PATH || path === STATE_PATH;
  if (criterion.check === "original-digest") return path === PLAN_PATH || path === ORIGINAL_PATH;
  return false;
}

function criterionChangedFiles(root: string, criterion: Criterion, signatures: readonly Signature[]): string[] {
  if (signatures.length === 0) return [];
  const current = new Map<string, string | undefined>();
  for (const path of coveredFiles(root, criterion)) current.set(path, digestFile(absPath(root, path)));
  const changed = new Set<string>();
  for (const signature of signatures) {
    for (const [path, digest] of current) if (signature.files[path] !== digest) changed.add(path);
    for (const [path, digest] of Object.entries(signature.files)) {
      if (!coversPath(criterion, path)) continue;
      if (digestFile(absPath(root, path)) !== digest) changed.add(path);
    }
  }
  return [...changed].sort();
}

function rewaEvidence(root: string): string[] {
  const out = new Set<string>();
  for (const path of REWRITE_FIXED) if (isFile(absPath(root, path))) out.add(path);
  const found: string[] = [];
  walkFiles(root, REWRITE_CHECKS, found);
  for (const path of found) out.add(path);
  return [...out].sort();
}

function walkFiles(root: string, rel: string, out: string[]): void {
  let items;
  try {
    items = readdirSync(absPath(root, rel), { withFileTypes: true });
  } catch {
    return;
  }
  items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const item of items) {
    const child = `${rel}/${item.name}`;
    if (item.isSymbolicLink()) continue;
    if (item.isDirectory()) {
      walkFiles(root, child, out);
      continue;
    }
    if (item.isFile()) out.push(child);
  }
}

function signaturesOf(record: MigrationRecord, stage: StageName): readonly Signature[] {
  return record.stages[stage]?.signatures ?? [];
}

function digestFile(path: string): string | undefined {
  try {
    return createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch {
    return undefined;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const absPath = (root: string, rel: string): string => join(root, ...rel.split("/"));
const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const firstLine = (text: string): string => text.split(/\r?\n/).find((line) => line.trim() !== "")?.trim() ?? "";
