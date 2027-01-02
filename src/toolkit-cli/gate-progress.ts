// Where a running gate is: one line per step that changes in place on a
// terminal, else one line per phase, so a log shows what took the time.

import type { GateProgress } from "../port-project/package-gate.js";
import { liveProgress } from "../tui/progress.js";
import { type Output, terminalOf } from "../tui/terminal.js";
import { type StepWord, stepOf } from "../tui/words.js";

export interface ProgressLine {
  tell(p: GateProgress): void;
  /** A step without counts. It ends when the next one begins. */
  say(text: string): void;
  /** Clears the changing lines, so that only the result stays on a terminal. */
  end(): void;
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const differing = (n: number): string => (n === 0 ? "" : `${n} ${n === 1 ? "differs" : "differ"} so far`);
const GATE_WORDS: readonly StepWord[] = ["Recording the original", "Building the port", "Comparing the port"];

/** `live`: text that `write` shows may change in place. `terminal` is where it shows; only a terminal that a person looks at gets moving lines. */
export function progressLine(write: (text: string) => void, live: boolean, terminal: Output = process.stderr, env: NodeJS.ProcessEnv = process.env): ProgressLine {
  if (live && terminalOf(terminal, env).live) return stepByStep(write, terminal, env);
  // A pipe, CI, a dumb terminal or a file gets one plain line per step, without moving the cursor.
  return oneLine(write);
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
  let saidWord: StepWord | undefined;
  let saidRaw: string | undefined;
  let saidEnded = false;
  const endSaid = (): void => {
    if (saidWord !== undefined && !saidEnded) steps.step(saidWord, { ended: "good" });
    saidWord = undefined;
    saidRaw = undefined;
    saidEnded = false;
  };
  return {
    say(text) {
      const raw = text.replace(/ \.\.\.$/, "");
      if (raw === saidRaw) return;
      const { word, detail } = stepOf(text);
      if (saidWord !== undefined && saidWord !== word) endSaid();
      saidWord = word;
      saidRaw = raw;
      saidEnded = false;
      steps.step(word, { note: detail });
    },
    tell(p) {
      // A step that `say` began ends when the gate starts its own steps.
      if (saidWord !== undefined && !GATE_WORDS.includes(saidWord)) endSaid();
      if (saidWord === undefined) {
        saidWord = "Recording the original";
        saidEnded = p.phase !== "original";
        steps.step(saidWord, p.phase === "original" ? {} : { ended: "good" });
      } else if (saidWord === "Recording the original" && p.phase !== "original" && !saidEnded) {
        saidEnded = true;
        steps.step("Recording the original", { ended: "good" });
      }
      if (p.phase === "original") return;
      saidWord = "Building the port";
      saidEnded = p.built !== undefined;
      steps.step("Building the port", p.built === undefined ? {} : { ended: p.built.ok ? "good" : "bad", ms: p.built.ms });
      if (p.phase === "compare") {
        saidWord = "Comparing the port";
        saidEnded = false;
        steps.step("Comparing the port", { done: p.done, total: p.total, ...(p.differ === 0 ? {} : { note: differing(p.differ) }) });
      }
    },
    end: () => steps.end(),
  };
}

function oneLine(write: (text: string) => void): ProgressLine {
  let last = "";
  let builtShown = false;
  const show = (text: string): void => {
    if (text === last) return;
    last = text;
    write(`${text}\n`);
  };
  return {
    say: show,
    tell(p) {
      const built = p.built === undefined ? "" : `Building the port ... ${p.built.ok ? "ok" : "failed"}, ${seconds(p.built.ms)}`;
      if (p.built !== undefined && !builtShown) {
        builtShown = true;
        show(built);
        if (p.built.ok) show(`Comparing ${p.total} ${p.total === 1 ? "function" : "functions"} ...`);
      }
    },
    end: () => {},
  };
}
