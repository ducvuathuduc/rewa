// Projects whose hooks the user allowed REWA to run. A hook file inside a
// repository says what to check; only this record, kept in the user's home
// folder, says that the user agreed to run it there.
//
// `rewa setup --hooks` records the project and the digest of its
// `.rewa/hook.json`, and `rewa setup --uninstall` removes the record. The
// plugin Stop hook runs a check only when the record matches the file it
// finds, so a repository that ships a hook file cannot start one by itself.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const TRUST_SCHEMA = "rewa.trusted-hooks/1";
const TRUST_FILE = join(".rewa", "trusted-hooks.json");

export interface Trust {
  schema: typeof TRUST_SCHEMA;
  /** Real path of the project, then the SHA-256 of its `.rewa/hook.json`. */
  projects: Record<string, string>;
}

/** The home folder of the user who started the command. */
export function homeOf(env: NodeJS.ProcessEnv): string {
  const home = process.platform === "win32" ? env.USERPROFILE || env.HOME : env.HOME;
  return resolve(home || homedir());
}

export const trustFile = (home: string): string => join(home, TRUST_FILE);

const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

const object = (input: unknown): Record<string, unknown> => (input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {});

/** The record, or an empty one when it is missing or unreadable. */
export function readTrust(home: string): Trust {
  try {
    const value = object(JSON.parse(readFileSync(trustFile(home), "utf8")));
    const projects: Record<string, string> = {};
    for (const [project, sha256] of Object.entries(object(value.projects))) {
      if (typeof sha256 === "string") projects[project] = sha256;
    }
    return { schema: TRUST_SCHEMA, projects };
  } catch {
    return { schema: TRUST_SCHEMA, projects: {} };
  }
}

export type TrustFileRead =
  | { state: "missing"; path: string }
  | { state: "invalid"; path: string; problem: string }
  | { state: "ok"; path: string; trust: Trust };

/** Reads the trust file and tells a missing file from one that cannot be parsed. */
export function readTrustState(home: string): TrustFileRead {
  const path = trustFile(home);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { state: "missing", path };
    return { state: "invalid", path, problem: "cannot read the file" };
  }
  let value: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { state: "invalid", path, problem: "expected a JSON object" };
    value = parsed as Record<string, unknown>;
  } catch {
    return { state: "invalid", path, problem: "not valid JSON" };
  }
  if (value.schema !== TRUST_SCHEMA) return { state: "invalid", path, problem: "expected schema " + TRUST_SCHEMA };
  const raw = value.projects;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { state: "invalid", path, problem: "projects must be an object" };
  const projects: Record<string, string> = {};
  for (const [project, sha256] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof sha256 !== "string") return { state: "invalid", path, problem: "a project digest is not a string" };
    projects[project] = sha256;
  }
  return { state: "ok", path, trust: { schema: TRUST_SCHEMA, projects } };
}

export type TrustedProjectState = "ok" | "changed" | "missing";

export interface TrustedProject {
  /** The project folder, as the record names it. */
  path: string;
  state: TrustedProjectState;
}

/** For each allowed project: is its hook file still the one that was allowed, or is the folder gone? */
export function trustedProjectStates(trust: Trust): TrustedProject[] {
  return Object.entries(trust.projects).map(([project, allowed]) => {
    let folder = false;
    try { folder = existsSync(project) && statSync(project).isDirectory(); } catch { folder = false; }
    if (!folder) return { path: project, state: "missing" };
    try {
      const bytes = readFileSync(join(project, ".rewa", "hook.json"));
      return { path: project, state: digest(bytes) === allowed ? "ok" : "changed" };
    } catch {
      return { path: project, state: "changed" };
    }
  });
}

function save(home: string, trust: Trust): void {
  const file = trustFile(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(trust, null, 2) + "\n");
}

/**
 * The real path of a project in the spelling of the disk. A shell and a file
 * manager name one folder with different letters on Windows and on a default
 * Mac disk, and the record must hold one name for both.
 */
export function projectKey(project: string): string {
  try {
    return realpathSync.native(project);
  } catch {
    return realpathSync(project);
  }
}

/** The key under which the project is stored; on Windows a record written with another spelling is the same project. */
function keyOf(projects: Record<string, string>, key: string): string | undefined {
  if (key in projects) return key;
  if (process.platform !== "win32") return undefined;
  const folded = key.toLowerCase();
  return Object.keys(projects).find((stored) => stored.toLowerCase() === folded);
}

export function trustProject(home: string, project: string, hookJson: Uint8Array): void {
  const trust = readTrust(home);
  const old = keyOf(trust.projects, project);
  if (old !== undefined && old !== project) delete trust.projects[old];
  trust.projects[project] = digest(hookJson);
  save(home, trust);
}

export function untrustProject(home: string, project: string): void {
  const trust = readTrust(home);
  const old = keyOf(trust.projects, project);
  if (old === undefined) return;
  delete trust.projects[old];
  save(home, trust);
}

/** True when the user allowed this project's hooks and the file is the one that was allowed. */
export function isTrusted(home: string, project: string, hookJson: Uint8Array): boolean {
  const projects = readTrust(home).projects;
  const key = keyOf(projects, project);
  return key !== undefined && projects[key] === digest(hookJson);
}
