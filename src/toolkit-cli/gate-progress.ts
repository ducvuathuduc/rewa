// Where a running gate is: one changing line on a terminal, else one line per
// phase, so a log shows what took the time.

import type { GateProgress } from "../port-project/package-gate.js";

export interface ProgressLine {
  tell(p: GateProgress): void;
  /** A step without counts. */
  say(text: string): void;
  /** Clears the changing line, so that only the result stays on a terminal. */
  end(): void;
}

const CLEAR = "\r\u001b[K";
const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

export function progressLine(write: (text: string) => void, live: boolean): ProgressLine {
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
        const so = p.differ === 0 ? "" : ` ${p.differ} ${p.differ === 1 ? "differs" : "differ"} so far`;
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
