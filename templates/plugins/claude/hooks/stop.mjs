// {{product}} Stop hook. It runs the gate only when the project opted in with
// `{{cli}} setup --hooks`, which writes .rewa/hook.json; otherwise it returns at once.
// The hook argv holds fixed tokens only, so the Windows shell (npx is a .cmd shim) sees no user text.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const clients = ["claude-code", "codex"];
const client = clients.includes(process.argv[2]) ? process.argv[2] : "claude-code";
let raw = "";
for await (const chunk of process.stdin) raw += chunk;
let cwd = process.cwd();
try {
  const payload = JSON.parse(raw);
  if (typeof payload.cwd === "string" && isAbsolute(payload.cwd)) cwd = payload.cwd;
} catch {
  // no payload: use the working directory
}
if (!existsSync(join(cwd, ".rewa", "hook.json"))) {
  process.stdout.write("{}\n");
} else {
  const argv = ["-y", "{{npmPackage}}@{{version}}", "hook", "--client", client, "--event", "stop", "--opt-in"];
  const result = spawnSync("npx", argv, { cwd, input: raw, stdio: ["pipe", "inherit", "inherit"], shell: process.platform === "win32" });
  process.exitCode = result.status === null ? 1 : result.status;
}
