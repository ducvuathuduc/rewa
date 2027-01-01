// Projects whose hooks the user allowed REWA to run. A hook file inside a
// repository says what to check; only this record, kept in the user's home
// folder, says that the user agreed to run it there.
//
// `rewa setup --hooks` records the project and the digest of its
// `.rewa/hook.json`, and `rewa setup --uninstall` removes the record. The
// plugin Stop hook runs a check only when the record matches the file it
// finds, so a repository that ships a hook file cannot start one by itself.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

function save(home: string, trust: Trust): void {
  const file = trustFile(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(trust, null, 2) + "\n");
}

export function trustProject(home: string, project: string, hookJson: Uint8Array): void {
  const trust = readTrust(home);
  trust.projects[project] = digest(hookJson);
  save(home, trust);
}

export function untrustProject(home: string, project: string): void {
  const trust = readTrust(home);
  if (!(project in trust.projects)) return;
  delete trust.projects[project];
  save(home, trust);
}

/** True when the user allowed this project's hooks and the file is the one that was allowed. */
export function isTrusted(home: string, project: string, hookJson: Uint8Array): boolean {
  return readTrust(home).projects[project] === digest(hookJson);
}
