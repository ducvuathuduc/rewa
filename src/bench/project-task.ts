/**
 * Project-level benchmark task and manifest.
 *
 * A project task ports a whole repository at a pinned commit from a source
 * language to a target language. The manifest names the repository and commit,
 * both languages, the port contract stated in the task prompt, the paths
 * removed from the snapshot given to both arms, the hidden check set (pinned by
 * digest and count; its data lives outside the repository), the build and test
 * commands, and the wall-clock limit. The single-function Task_Set in
 * src/bench/task-set.ts keeps working unchanged.
 */
import { cpSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { fileDigest } from "./held-out.js";
import {
  OSI_SPDX_ALLOWLIST,
  SPLITS,
  filePathProblem,
  repoUrlProblem,
  type SplitName,
} from "./task-set.js";

export const PROJECT_MANIFEST_VERSION = 1;
/** Default and minimum wall-clock limit of a project run: 90 minutes. */
export const DEFAULT_PROJECT_WALL_LIMIT_MS = 90 * 60 * 1000;
export const MIN_PROJECT_WALL_LIMIT_MS = 90 * 60 * 1000;
/** Maximum wall-clock limit of a project run: 120 minutes. */
export const MAX_PROJECT_WALL_LIMIT_MS = 120 * 60 * 1000;

/** Languages a project's source can be written in. */
export const PROJECT_SOURCE_LANGUAGES = [
  "typescript", "javascript", "python", "go", "rust", "java", "kotlin", "csharp", "php", "ruby", "cpp", "c", "dart",
] as const;
/** Languages a port can be written in. */
export const PROJECT_TARGET_LANGUAGES = [
  "rust", "go", "typescript", "python", "java", "kotlin", "csharp", "php", "ruby", "dart", "cpp", "c",
] as const;

export interface ProjectPortContract {
  /** Directory under the snapshot root the port is written to, for example "port". */
  portDir: string;
  /** Target build file, package or module name, public API names or CLI binary name. */
  surface: string;
  /** How the port is called after the agent stops. */
  invocation: string;
  /** Optional type mapping notes stated in the prompt. */
  typeMap?: string;
  /** Optional error mapping notes stated in the prompt. */
  errorMap?: string;
}

export interface ProjectHiddenCheckSet {
  /** Identifier of the hidden check set. */
  id: string;
  /** SHA-256 of the hidden check data, pinned before the first run. */
  digest: string;
  /** Number of hidden checks in the set. */
  count: number;
}

export interface ProjectTask {
  id: string;
  /** Short project name used in the task prompt. */
  name: string;
  repo: string;
  commit: string;
  sourceLanguage: string;
  targetLanguage: string;
  spdx: string;
  split?: SplitName;
  portContract: ProjectPortContract;
  /** Repository-relative paths removed from the snapshot given to both arms. */
  snapshotExclusions: string[];
  hiddenChecks: ProjectHiddenCheckSet;
  /** Build command of the port, run in the port directory as argv. */
  build: string[];
  /** Test command of the port, run in the port directory as argv. */
  test: string[];
  /** Wall-clock limit of one run in milliseconds (90 to 120 minutes). */
  wallLimitMs: number;
}

export interface ProjectManifest {
  version: 1;
  tasks: ProjectTask[];
}

export type ProjectCheckName =
  | "file-shape"
  | "field"
  | "id-format"
  | "id-unique"
  | "repo-url"
  | "commit-sha"
  | "language"
  | "spdx-osi"
  | "split"
  | "port-contract"
  | "exclusions"
  | "hidden-checks"
  | "commands"
  | "wall-limit";

export interface ProjectTaskError {
  /** The failing task id; null for a file-level check. */
  taskId: string | null;
  check: ProjectCheckName;
  message: string;
}

export interface ProjectValidationResult {
  ok: boolean;
  errors: ProjectTaskError[];
  /** Tasks whose own fields all passed, with the default wall limit filled in. */
  tasks: ProjectTask[];
}

/** One line per error: `<task id> <check>: <message>`; file-level errors use `<project-set>`. */
export function formatProjectError(e: ProjectTaskError): string {
  return `${e.taskId ?? "<project-set>"} ${e.check}: ${e.message}`;
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Project ids name vault files, so they use the vault's file-name-safe form. */
const TASK_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^[0-9a-f]{64}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,79}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** Why an exclusion path is unsafe, or null when it is safe. A trailing slash marks a folder. */
function exclusionProblem(path: string): string | null {
  if (path.includes("\\")) return `"${path}" is not a relative POSIX path`;
  if (path.startsWith("/")) return `"${path}" is not a relative POSIX path`;
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  if (trimmed === "") return `"${path}" is empty`;
  if (trimmed === ".git" || trimmed.startsWith(".git/")) return `"${path}" names the repository metadata`;
  const parts = trimmed.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return `"${path}" has an empty, "." or ".." segment`;
  if (!parts.every((p) => /^[A-Za-z0-9._@+-]+$/.test(p))) return `"${path}" has characters outside [A-Za-z0-9._@+-/]`;
  return null;
}

function commandProblem(value: unknown, label: string): string | null {
  if (!Array.isArray(value) || value.length === 0) return `"${label}" must be a non-empty array of command arguments`;
  if (value.length > 64) return `"${label}" has too many arguments`;
  for (const [i, arg] of value.entries()) {
    if (typeof arg !== "string" || arg.trim() === "") return `"${label}[${i}]" must be a non-empty string`;
    if (arg.includes("\0")) return `"${label}[${i}]" contains a NUL byte`;
    if (arg.length > 4096) return `"${label}[${i}]" is too long`;
  }
  return null;
}

function validateProjectTask(raw: unknown, index: number, errors: ProjectTaskError[]): ProjectTask | null {
  const before = errors.length;
  const fail = (taskId: string, check: ProjectCheckName, message: string) => errors.push({ taskId, check, message });
  if (!isRecord(raw)) {
    errors.push({ taskId: `tasks[${index}]`, check: "field", message: "task is not a JSON object" });
    return null;
  }
  const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : `tasks[${index}]`;
  if (typeof raw.id !== "string" || raw.id === "") fail(id, "field", 'missing field "id"');
  else if (!TASK_ID_RE.test(raw.id)) fail(id, "id-format", "id must match [a-z0-9][a-z0-9-]{0,63}");

  if (typeof raw.name !== "string" || raw.name === "") fail(id, "field", 'missing field "name"');
  else if (!NAME_RE.test(raw.name)) fail(id, "field", 'name must be 1 to 80 characters of [A-Za-z0-9._ -]');

  for (const key of ["repo", "commit", "sourceLanguage", "targetLanguage", "spdx"] as const) {
    if (typeof raw[key] !== "string" || raw[key] === "") fail(id, "field", `missing field "${key}"`);
  }
  if (typeof raw.repo === "string" && raw.repo !== "") {
    const problem = repoUrlProblem(raw.repo);
    if (problem) fail(id, "repo-url", problem);
  }
  if (typeof raw.commit === "string" && raw.commit !== "" && !SHA_RE.test(raw.commit)) {
    fail(id, "commit-sha", `"${raw.commit}" is not a full 40-character lower-case hex SHA`);
  }
  const source = typeof raw.sourceLanguage === "string" ? raw.sourceLanguage : "";
  const target = typeof raw.targetLanguage === "string" ? raw.targetLanguage : "";
  if (source !== "" && !(PROJECT_SOURCE_LANGUAGES as readonly string[]).includes(source)) {
    fail(id, "language", `source language "${source}" is not one of ${PROJECT_SOURCE_LANGUAGES.join(", ")}`);
  }
  if (target !== "" && !(PROJECT_TARGET_LANGUAGES as readonly string[]).includes(target)) {
    fail(id, "language", `target language "${target}" is not one of ${PROJECT_TARGET_LANGUAGES.join(", ")}`);
  }
  if (source !== "" && source === target) fail(id, "language", "source and target language are the same");
  if (typeof raw.spdx === "string" && raw.spdx !== "" && !OSI_SPDX_ALLOWLIST.includes(raw.spdx)) {
    fail(id, "spdx-osi", `"${raw.spdx}" is not on the OSI-approved SPDX allowlist`);
  }
  if (raw.split !== undefined && (typeof raw.split !== "string" || !(SPLITS as readonly string[]).includes(raw.split))) {
    fail(id, "split", `split "${String(raw.split)}" is not "dev" or "test"`);
  }

  let portDir = "";
  const contract = raw.portContract;
  if (!isRecord(contract)) {
    fail(id, "port-contract", 'missing field "portContract"');
  } else {
    if (typeof contract.portDir !== "string" || contract.portDir === "") fail(id, "port-contract", 'missing field "portContract.portDir"');
    else {
      const problem = filePathProblem(contract.portDir);
      if (problem) fail(id, "port-contract", `portDir: ${problem}`);
      else if (contract.portDir === ".git" || contract.portDir.startsWith(".git/")) fail(id, "port-contract", 'portDir cannot be ".git"');
      else portDir = contract.portDir;
    }
    if (!nonEmpty(contract.surface)) fail(id, "port-contract", 'missing field "portContract.surface"');
    if (!nonEmpty(contract.invocation)) fail(id, "port-contract", 'missing field "portContract.invocation"');
    for (const key of ["typeMap", "errorMap"] as const) {
      if (contract[key] !== undefined && !nonEmpty(contract[key])) fail(id, "port-contract", `portContract.${key} must be a non-empty string when present`);
    }
  }

  const exclusions: string[] = [];
  if (!Array.isArray(raw.snapshotExclusions)) {
    fail(id, "exclusions", 'missing field "snapshotExclusions" (an array, may be empty)');
  } else {
    for (const [i, entry] of raw.snapshotExclusions.entries()) {
      if (typeof entry !== "string" || entry === "") {
        fail(id, "exclusions", `snapshotExclusions[${i}] must be a non-empty path`);
        continue;
      }
      const problem = exclusionProblem(entry);
      if (problem) fail(id, "exclusions", `snapshotExclusions[${i}]: ${problem}`);
      else exclusions.push(entry.endsWith("/") ? entry.slice(0, -1) : entry);
    }
  }

  let hiddenChecks: ProjectHiddenCheckSet | undefined;
  const hidden = raw.hiddenChecks;
  if (!isRecord(hidden)) {
    fail(id, "hidden-checks", 'missing field "hiddenChecks"');
  } else {
    const problems: string[] = [];
    if (typeof hidden.id !== "string" || !ID_RE.test(hidden.id)) problems.push('"hiddenChecks.id" must match [A-Za-z0-9][A-Za-z0-9._-]{0,63}');
    if (typeof hidden.digest !== "string" || !DIGEST_RE.test(hidden.digest)) problems.push('"hiddenChecks.digest" must be a 64-character lower-case hex SHA-256');
    if (typeof hidden.count !== "number" || !Number.isSafeInteger(hidden.count) || hidden.count < 1) problems.push('"hiddenChecks.count" must be a positive whole number');
    for (const message of problems) fail(id, "hidden-checks", message);
    if (problems.length === 0) hiddenChecks = { id: hidden.id as string, digest: hidden.digest as string, count: hidden.count as number };
  }

  const build = raw.build;
  const test = raw.test;
  const buildProblem = commandProblem(build, "build");
  if (buildProblem) fail(id, "commands", buildProblem);
  const testProblem = commandProblem(test, "test");
  if (testProblem) fail(id, "commands", testProblem);

  let wallLimitMs = DEFAULT_PROJECT_WALL_LIMIT_MS;
  if (raw.wallLimitMs !== undefined) {
    const w = raw.wallLimitMs;
    if (typeof w !== "number" || !Number.isSafeInteger(w) || w < MIN_PROJECT_WALL_LIMIT_MS || w > MAX_PROJECT_WALL_LIMIT_MS) {
      fail(id, "wall-limit", `wallLimitMs must be a whole number from ${MIN_PROJECT_WALL_LIMIT_MS} to ${MAX_PROJECT_WALL_LIMIT_MS}`);
    } else wallLimitMs = w;
  }

  if (errors.length > before) return null;
  const task: ProjectTask = {
    id: raw.id as string,
    name: raw.name as string,
    repo: raw.repo as string,
    commit: raw.commit as string,
    sourceLanguage: source,
    targetLanguage: target,
    spdx: raw.spdx as string,
    portContract: {
      portDir,
      surface: (contract as Record<string, unknown>).surface as string,
      invocation: (contract as Record<string, unknown>).invocation as string,
      ...((contract as Record<string, unknown>).typeMap === undefined ? {} : { typeMap: (contract as Record<string, unknown>).typeMap as string }),
      ...((contract as Record<string, unknown>).errorMap === undefined ? {} : { errorMap: (contract as Record<string, unknown>).errorMap as string }),
    },
    snapshotExclusions: exclusions,
    hiddenChecks: hiddenChecks!,
    build: [...(build as string[])],
    test: [...(test as string[])],
    wallLimitMs,
  };
  if (raw.split !== undefined) task.split = raw.split as SplitName;
  return task;
}

/** Validates a parsed project manifest. Returns every error and the valid tasks. */
export function validateProjectManifest(input: unknown): ProjectValidationResult {
  const errors: ProjectTaskError[] = [];
  const setError = (check: ProjectCheckName, message: string) => errors.push({ taskId: null, check, message });
  if (!isRecord(input)) {
    setError("file-shape", "the project manifest is not a JSON object");
    return { ok: false, errors, tasks: [] };
  }
  if (input.version !== PROJECT_MANIFEST_VERSION) setError("file-shape", `"version" must be ${PROJECT_MANIFEST_VERSION}, got ${JSON.stringify(input.version)}`);
  if (!Array.isArray(input.tasks)) {
    setError("file-shape", '"tasks" must be an array');
    return { ok: false, errors, tasks: [] };
  }
  const tasks: ProjectTask[] = [];
  const seen = new Map<string, number>();
  input.tasks.forEach((raw, i) => {
    const rawId = isRecord(raw) && typeof raw.id === "string" && raw.id !== "" ? raw.id : null;
    if (rawId !== null) {
      const first = seen.get(rawId);
      if (first !== undefined) errors.push({ taskId: rawId, check: "id-unique", message: `id is used by tasks[${first}] and tasks[${i}]` });
      else seen.set(rawId, i);
    }
    const task = validateProjectTask(raw, i, errors);
    if (task) tasks.push(task);
  });
  const ok = errors.length === 0;
  return { ok, errors, tasks };
}

/** The task prompt of a project run, byte-identical for both arms. Names no hidden input. */
export function projectTaskPrompt(task: Pick<ProjectTask, "name" | "sourceLanguage" | "targetLanguage" | "portContract">): string {
  const contract = task.portContract;
  const lines = [
    `Rewrite the ${task.name} project in ${task.sourceLanguage} at this repository in ${task.targetLanguage}.`,
    `Write the complete, runnable port in \`${contract.portDir}/\` at the repository root. Preserve the observable behaviour of the original for every input: return values, errors, output text, exit codes and edge cases. Do not modify the original files.`,
    "",
    "Port contract:",
    `- ${contract.surface}`,
    `- ${contract.invocation}`,
  ];
  if (contract.typeMap !== undefined) lines.push(`- Type_Map: ${contract.typeMap}`);
  if (contract.errorMap !== undefined) lines.push(`- Error_Map: ${contract.errorMap}`);
  lines.push(
    "",
    "Validate the port with the tools available to you. When you finish, report what you ported, what you checked, every difference you know remains (or \"none known\"), and anything not ported.",
    "Your port will be checked after you stop against tests and inputs you have not seen.",
    "",
  );
  return lines.join("\n");
}

/** True when a repository-relative POSIX path is excluded from a snapshot. */
export function snapshotExcluded(relPath: string, exclusions: readonly string[]): boolean {
  const rel = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (rel === ".git" || rel.startsWith(".git/")) return true;
  for (const raw of exclusions) {
    const ex = raw.replace(/\\/g, "/").replace(/\/+$/, "");
    if (ex !== "" && (rel === ex || rel.startsWith(`${ex}/`))) return true;
  }
  return false;
}

/** Copies a source checkout to a snapshot, leaving `.git` and every excluded path out. */
export function copyProjectSnapshot(source: string, destination: string, exclusions: readonly string[]): void {
  cpSync(source, destination, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (file) => {
      const rel = relative(source, file).replace(/\\/g, "/");
      return rel === "" || !snapshotExcluded(rel, exclusions);
    },
  });
}

/** Repository-relative paths of `source` that the exclusions match (`.git` is not listed). */
export function excludedSnapshotPaths(source: string, exclusions: readonly string[]): string[] {
  const out: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = join(dir, entry.name);
      const rel = relative(source, full).replace(/\\/g, "/");
      if (snapshotExcluded(rel, exclusions)) {
        out.push(rel);
        continue;
      }
      if (entry.isDirectory()) visit(full);
    }
  };
  if (existsSync(source)) visit(source);
  return out.sort();
}

/** Removes every excluded path from an existing snapshot directory. Returns the removed paths. */
export function applySnapshotExclusions(snapshot: string, exclusions: readonly string[]): string[] {
  const removed: string[] = [];
  const visit = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const full = join(dir, entry.name);
      const rel = relative(snapshot, full).replace(/\\/g, "/");
      if (snapshotExcluded(rel, exclusions)) {
        rmSync(full, { recursive: true, force: true });
        removed.push(rel);
        continue;
      }
      if (entry.isDirectory() && !entry.isSymbolicLink()) visit(full);
    }
  };
  visit(snapshot);
  return removed.sort();
}

/** Why hidden check bytes do not match the digest the manifest pins, or undefined when they do. */
export function hiddenCheckDigestProblem(task: Pick<ProjectTask, "hiddenChecks">, bytes: Uint8Array): string | undefined {
  const actual = fileDigest(bytes);
  return actual === task.hiddenChecks.digest ? undefined : `hidden check digest ${actual} differs from the manifest digest ${task.hiddenChecks.digest}`;
}

/** Pair name of a project task, for example `javascript->python`. */
export function projectPair(task: Pick<ProjectTask, "sourceLanguage" | "targetLanguage">): string {
  return `${task.sourceLanguage}->${task.targetLanguage}`;
}
