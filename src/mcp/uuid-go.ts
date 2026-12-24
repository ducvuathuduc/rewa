import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { withLocalPaths } from "../setup/launch.js";
import { homedir } from "node:os";
import type { ToolOutcome } from "./tools.js";

export const uuidRevision = "4337511b5539394296d45d1ce3e07daa51ce968a";
export const uuidTool = "verify_uuid_go";

export function atUuidRevision(root: string): boolean {
  const r = spawnSync("git", ["-C", root, "rev-parse", "--show-toplevel", "HEAD"], {
    encoding: "utf8", timeout: 5000, windowsHide: true,
  });
  if (r.status !== 0) return false;
  const [path, revision] = r.stdout.trim().split(/\r?\n/);
  return revision === uuidRevision && realpathSync(path) === realpathSync(root);
}

// User consent is bound to the canonical working directory at server startup.
// No caller-controlled paths, commands, environment, or approval arguments.
export function uuidEnabled(cwd: string, authorized?: string) {
  if (!authorized) return false;
  try {
    return realpathSync(cwd) === authorized && atUuidRevision(cwd);
  } catch {
    return false;
  }
}

export function verifyUuid(cwd: string, authorized: string, args: unknown): ToolOutcome {
  const outcome: ToolOutcome = {
    actions: [], ignoredApprovalFields: [],
    result: { tool: uuidTool, status: "denied", accepted: false },
  };
  if (args !== undefined && (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length)) {
    outcome.result = {tool: uuidTool, status:"invalid arguments", accepted:false, message:"This tool takes no arguments."};
    return outcome;
  }
  if (!uuidEnabled(cwd, authorized)) return outcome;
  const env: NodeJS.ProcessEnv = {};
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMFILES|GOCACHE|GO_BIN|LANG|LC_ALL)$/i;
  for (const [key,value] of Object.entries(process.env)) if (allowed.test(key)) env[key]=value;
  const checker = fileURLToPath(new URL("../../examples/uuid-go/check.mjs", import.meta.url));
  outcome.actions.push({kind:"exec",action:"Run the fixed UUID Go checks for "+join(cwd,"go-port"),decision:"allowed",ruleId:"setup-uuid-go"});
  const child = spawnSync(process.execPath, [checker, authorized], {
    cwd, env: withLocalPaths({home:homedir(),env}), windowsHide:true,
    timeout: 240000, maxBuffer: 1024*1024, encoding:"utf8",
  });
  const accepted = child.status === 0;
  const log = ((child.stdout ?? "") + (child.stderr ?? "") + (child.error?.message ?? "")).slice(0,9000);
  outcome.result = {
    tool: uuidTool, status: accepted?"ok":"error", accepted, exitCode:child.status, log,
    next: accepted ? "Report the observed coverage and remaining limits." :
      "Fix the failing code in go-port/ and call verify_uuid_go again. Preserve source tests and the external verifier.",
  };
  return outcome;
}
