// The other end of facts-main.ts: starts it and passes on what it prints.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Facts } from "./commands.js";
import type { FactSource } from "./home.js";

/** Words that start a script of this package the way this process was started: built, or from its source. */
export function script(path: string, base: string = import.meta.url): string[] {
  return [...process.execArgv, fileURLToPath(new URL(`${path}${base.endsWith(".ts") ? ".ts" : ".js"}`, base))];
}

/** Asks another process about `cwd`. Which tools work is asked only once: it takes a second and does not change. */
export const factsOf = (cwd: string, env: NodeJS.ProcessEnv): FactSource => {
  let ready = false;
  return (tell) => {
    let stopped = false;
    const child = spawn(process.execPath, [...script("./facts-main"), cwd, ...(ready ? ["--folder-only"] : [])], { env, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    const say = (part: Facts): void => {
      if (!stopped) tell(part);
    };
    createInterface({ input: child.stdout }).on("line", (line) => {
      let part: Facts;
      try {
        part = JSON.parse(line) as Facts;
      } catch {
        return; // A warning of a tool, not a fact.
      }
      ready ||= part.ready !== undefined;
      say(part);
    });
    child.once("error", () => say({ over: true }));
    child.once("close", () => say({ over: true }));
    return () => {
      stopped = true;
      child.kill();
    };
  };
};
