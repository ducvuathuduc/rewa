// Opens the home screen for `rewa` without a command. Each command runs as a
// process of its own on the same terminal: Ctrl+C can end it at any moment, also
// in the middle of a long build, and a crash in it leaves this screen alone.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { constants } from "node:os";
import type { HomeCommand } from "./commands.js";
import { factsOf, script } from "./facts.js";
import { openHome } from "./home.js";

const version = (): string => (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

/** Runs `rewa <argv>` on this terminal and gives its exit code. */
export async function runApart(argv: string[], stop: AbortSignal): Promise<number> {
  const { KILL_GRACE_MS, killTree } = await import("../engine/child-runner.js");
  if (stop.aborted) return 130;
  const child = spawn(process.execPath, [...script("../rewa-cli"), ...argv], { stdio: "inherit" });
  const kill = (): void => killTree(child);
  let timer: NodeJS.Timeout | undefined;
  // The terminal sends Ctrl+C to the command as well, so it can clean up first.
  stop.addEventListener("abort", () => (timer = setTimeout(kill, KILL_GRACE_MS)), { once: true });
  process.once("exit", kill);
  try {
    return await new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve(code ?? 128 + (signal === null ? 0 : constants.signals[signal])));
    });
  } finally {
    clearTimeout(timer);
    process.off("exit", kill);
  }
}

/** Gives the exit code once the person leaves. In a pipe, in CI or on a dumb terminal it prints the start text instead. `commands`: another table than the usual one. */
export const startHome = (commands?: readonly HomeCommand[]): Promise<number> =>
  openHome({ input: process.stdin, output: process.stdout, env: process.env, cwd: process.cwd(), version: version(), commands, run: runApart, facts: factsOf(process.cwd(), process.env) });
