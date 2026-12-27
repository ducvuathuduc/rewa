// {{product}} Stop hook. It keeps the agent that leads a rewrite going while there is
// work it can hand out, and only while the last round brought progress. A turn that
// did nothing for the rewrite ends as usual.
// It also runs the check of a project that opted in with `{{cli}} setup --hooks`, which
// writes .rewa/hook.json. The argv of that command holds fixed tokens only, so the
// Windows shell (npx is a .cmd shim) sees no user text.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { answer, finished, openRewrite, payload, tail } from "./rewrite.mjs";

const clients = ["claude-code", "codex"];
const client = clients.includes(process.argv[2]) ? process.argv[2] : "claude-code";
const { cwd, data, raw } = await payload();

/** The lines of the transcript since the user wrote last. */
function thisTurn() {
  const lines = tail(data.transcript_path).split("\n");
  return lines.slice(lines.findLastIndex((line) => /"origin":\{"kind":"human"|"type":"user_message"/.test(line)) + 1);
}

/** A call of a tool, not a text that only names the command. */
const works = (line) =>
  /"type":"(?:tool_use|function_call|custom_tool_call|local_shell_call)"/.test(line) && /\brewrite (?:start|next|brief|check)\b|__rewrite"/.test(line);

function goOn() {
  if (Array.isArray(data.background_tasks) && data.background_tasks.length > 0) return undefined;
  const r = openRewrite(cwd);
  if (r === undefined || finished(r)) return undefined;
  const turn = thisTurn();
  if (!turn.some(works)) return undefined;
  const all = r.done + r.blocked === r.total;
  const stands = `${r.done} of ${r.total} parts of the rewrite are done${r.blocked > 0 ? ` and ${r.blocked} are blocked` : ""}`;
  // The same sentence in this turn: nothing moved since the last time.
  if (turn.some((line) => line.includes(stands))) return undefined;
  return `${stands}. ${all ? "Compare the whole program now: `{{cli}} rewrite check --all --approve`" : "Go on without asking: `{{cli}} rewrite next`"}. When only the user can decide what comes next, say what you need from them and stop.`;
}

const reason = goOn();
if (reason !== undefined) answer({ decision: "block", reason });
else if (!existsSync(join(cwd, ".rewa", "hook.json"))) answer({});
else {
  const argv = ["-y", "{{npmPackage}}@{{version}}", "hook", "--client", client, "--event", "stop", "--opt-in"];
  const result = spawnSync("npx", argv, { cwd, input: raw, stdio: ["pipe", "inherit", "inherit"], shell: process.platform === "win32" });
  process.exitCode = result.status === null ? 1 : result.status;
}
