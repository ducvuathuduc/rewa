// What a person reads below the output of a command, by its exit code. The same
// words in every terminal, in a pipe, in CI and on a dumb terminal.

import type { Style } from "../ui.js";
import type { Ends } from "./commands.js";
import { clean } from "./text.js";

export const VERDICTS: Ends = {
  0: ["good", "Done"],
  1: ["bad", "Not passed"],
  2: ["warn", "The command was not right, see above"],
  3: ["warn", "Not finished, see above. /doctor shows what is missing."],
  4: ["bad", "Invalid receipt, see above"],
};

/** The style and the word of one command result. Ctrl+C stops a run: it is never done. */
export function verdictOf(result: number | Error, stopped: boolean, ends: Ends = VERDICTS): readonly [Style, string] {
  if (stopped) return ["warn", "Stopped"];
  if (result instanceof Error) return ["bad", `The command crashed: ${clean(result.message)}`];
  return ends[result] ?? ["warn", `The command broke off with code ${result}`];
}
