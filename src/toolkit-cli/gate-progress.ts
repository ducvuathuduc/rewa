// Where a running gate is: one line per step that changes in place on a
// terminal, else one line per phase, so a log shows what took the time.

import type { GateProgress } from "../port-project/package-gate.js";
import { liveProgress } from "../tui/progress.js";
import { type Output, terminalOf } from "../tui/terminal.js";
import { inCi } from "../ui.js";

export interface ProgressLine {
  tell(p: GateProgress): void;
  /** A step without counts. It ends when the next one begins. */
  say(text: string): void;
  /** Clears the changing lines, so that only the result stays on a terminal. */
  end(): void;
}

const CLEAR = "\r\u001b[K";
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const differing = (n: number): string => (n === 0 ? "" : `${n} ${n === 1 ? "differs" : "differ"} so far`);

/** `live`: text that `write` shows may change in place. `terminal` is where it shows; when its cursor can move, each step gets a line of its own. */
export function progressLine(write: (text: string) => void, live: boolean, terminal: Output = process.stderr, env: NodeJS.ProcessEnv = process.env): ProgressLine {
  if (live && terminalOf(terminal, env).live) return stepByStep(write, terminal, env);
  // Some CI systems run a job on a terminal, but its text ends in a log.
  return oneLine(write, live && !(terminal.isTTY === true && inCi(env)));
}

function stepByStep(write: (text: string) => void, terminal: Output, env: NodeJS.ProcessEnv): ProgressLine {
  const steps = liveProgress(
    {
      // It prints nothing with --json, so everything goes through it.
      write,
      isTTY: true,
      get columns() {
        return terminal.columns;
      },
      get rows() {
        return terminal.rows;
      },
      on: (event, f) => terminal.on?.(event, f),
      off: (event, f) => terminal.off?.(event, f),
      _refreshSize: () => terminal._refreshSize?.(),
    },
    env,
  );
  let said: string | undefined;
  return {
    say(text) {
      const name = text.replace(/ \.\.\.$/, "");
      if (name === said) return;
      if (said !== undefined) steps.step(said, { ended: "good" });
      steps.step((said = name));
    },
    tell(p) {
      steps.step("Running the original", p.phase === "original" ? {} : { ended: "good" });
      if (p.phase === "original") return;
      steps.step("Building the port", p.built === undefined ? {} : { ended: p.built.ok ? "good" : "bad", ms: p.built.ms });
      if (p.phase === "compare") steps.step("Comparing", { done: p.done, total: p.total, ...(p.differ === 0 ? {} : { note: differing(p.differ) }) });
    },
    end: () => steps.end(),
  };
}

function oneLine(write: (text: string) => void, live: boolean): ProgressLine {
  let last = "";
  let builtShown = false;
  const show = (text: string): void => {
    if (text === last) return;
    last = text;
    write(live ? `${CLEAR}${text}` : `${text}\n`);
  };
  return {
    say: show,
    tell(p) {
      const built = p.built === undefined ? "" : `Building the port ... ${p.built.ok ? "ok" : "failed"}, ${seconds(p.built.ms)}`;
      if (live) {
        const so = p.differ === 0 ? "" : ` ${differing(p.differ)}`;
        show(p.phase === "original" ? "Running the original ..." : p.phase === "build" ? built || "Building the port ..." : `Comparing ${p.done} of ${p.total} ...${so}`);
      } else if (p.built !== undefined && !builtShown) {
        builtShown = true;
        show(built);
        if (p.built.ok) show(`Comparing ${p.total} ${p.total === 1 ? "function" : "functions"} ...`);
      }
    },
    end: () => live && last !== "" && write(CLEAR),
  };
}
