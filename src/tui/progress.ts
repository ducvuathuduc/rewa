// Where a long check is. On a terminal each step has one line that changes in
// place and goes away for the result; in a pipe, a file or CI each step leaves
// one plain line once it ended.

import { type PartialSettings, loadSettings } from "../settings.js";
import { paint } from "../ui.js";
import { Screen } from "./frame.js";
import { SPIN_MS, bar, duration, spinner } from "./parts.js";
import { type Output, type Terminal, sizeOf, terminalOf } from "./terminal.js";
import { clean, clip, fit, widthOf } from "./text.js";

export interface Step {
  /** "Building the port" */
  name: string;
  /** How it ended; missing while it runs. */
  ended?: "good" | "bad";
  /** `done` of `total` are through: the step has a bar. */
  done?: number;
  total?: number;
  /** Stands at the end: "2 differ so far". */
  note?: string;
  /** Milliseconds it took so far. Measured when missing. */
  ms?: number;
}

export interface LiveProgress {
  /** Begins a step, or changes the one with this name. One that ended begins anew. */
  step(name: string, change?: Omit<Step, "name">): void;
  /** A line that stays, above the steps. */
  log(text: string): void;
  /** Takes the steps away, so that only the result stays. */
  end(): void;
}

/** Shortest time between two pictures. */
const FRAME_MS = 33;
const WIDEST = 100;
/** Shorter names are filled up to this: most times stand in one column, and no step moves another. */
const NAMES = 20;

/** The steps as lines. `turn`: milliseconds that turn the spinner; without it nothing moves. */
export function stepLines(steps: readonly Step[], t: Terminal, turn?: number): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  const barWidth = width >= NAMES + 60 ? 24 : width >= NAMES + 40 ? 10 : 0;
  const { good, bad, dot, more } = t.signs;
  return steps.map((s) => {
    const sign =
      s.ended !== undefined ? paint(s.ended, s.ended === "good" ? good : bad, t.depth)
      // A step that just began has a dot: when it blocks this process, no spinner stands still.
      : turn === undefined || (s.ms ?? SPIN_MS) < SPIN_MS ? paint("accent", dot, t.depth)
      : spinner(t, turn);
    const parts: string[] = [];
    if (s.total !== undefined) {
      const [done, total] = [s.done ?? 0, s.total].map((n) => n.toLocaleString("en-US")) as [string, string];
      if (barWidth > 0) parts.push(bar(t, s.done ?? 0, s.total, barWidth));
      const padded = done.padStart(total.length);
      parts.push(`${paint("bold", padded, t.depth)} of ${total}`);
    }
    // Whole seconds while it runs: tenths would only flicker.
    const time = s.ms === undefined ? "" : s.ended !== undefined ? duration(s.ms) : s.ms < 1_000 ? "" : duration(s.ms, false);
    if (time !== "" || s.note !== undefined) parts.push(paint("dim", time.padStart(s.note === undefined ? 0 : 4), t.depth));
    if (s.note !== undefined) parts.push(paint("warn", clean(s.note), t.depth));
    const rest = parts.map((p) => `  ${p}`).join("");
    const title = clean(s.name);
    const name = fit(title, Math.max(10, Math.min(Math.max(NAMES, widthOf(title)), width - 2 - widthOf(rest))), more);
    // The step that runs is in bold, so the eye finds it among the steps that ended.
    const shown = s.ended === undefined ? paint("bold", name, t.depth) : name;
    return clip(`${sign} ${shown}${rest}`.trimEnd(), width, more);
  });
}

class Moving implements LiveProgress {
  private readonly steps: (Step & { from: number })[] = [];
  private readonly screen: Screen;
  private readonly timer: NodeJS.Timeout | undefined;
  private drawn = -Infinity;

  constructor(
    private readonly output: Output,
    private readonly env: NodeJS.ProcessEnv,
    private readonly t: Terminal,
  ) {
    this.screen = new Screen((text) => void output.write(text));
    if (t.moves) this.timer = setInterval(this.draw, SPIN_MS).unref();
    output.on?.("resize", this.draw);
  }

  step(name: string, change: Omit<Step, "name"> = {}): void {
    const now = performance.now();
    let step = this.steps.find((s) => s.name === name);
    if (step?.ended !== undefined && change.ended === undefined) {
      this.steps.splice(this.steps.indexOf(step), 1);
      step = undefined;
    }
    const fresh = step === undefined;
    if (step === undefined) this.steps.push((step = { name, from: now }));
    const ends = step.ended === undefined && change.ended !== undefined;
    Object.assign(step, change, ends ? { ms: change.ms ?? now - step.from } : {});
    if (fresh || ends || now - this.drawn >= FRAME_MS) this.draw();
  }

  log(text: string): void {
    this.screen.leave(text.replaceAll("\t", "    ").split("\n"), this.terminal());
    this.draw();
  }

  end(): void {
    clearInterval(this.timer);
    this.output.off?.("resize", this.draw);
    this.screen.leave([], this.terminal());
    this.steps.length = 0;
  }

  private terminal(): Terminal {
    return { ...this.t, ...sizeOf(this.output, this.env) };
  }

  private readonly draw = (): void => {
    if (this.steps.length === 0) return;
    const t = this.terminal();
    const now = (this.drawn = performance.now());
    const steps = this.steps.map((s) => (s.ended === undefined ? { ...s, ms: now - s.from } : s));
    // The cursor waits on the line below: a process that is killed leaves a clean prompt.
    const lines = stepLines(steps, t, t.moves ? now : undefined).slice(-Math.max(1, t.rows - 2));
    this.screen.draw({ lines: [...lines, ""] }, t);
  };
}

function plain(output: Output): LiveProgress {
  const began = new Map<string, number>();
  const told = new Set<string>();
  return {
    step(name, change = {}) {
      const now = performance.now();
      if (told.has(name) ? change.ended === undefined && told.delete(name) : !began.has(name)) began.set(name, now);
      if (change.ended === undefined || told.has(name)) return;
      told.add(name);
      output.write(`${name} ... ${change.ended === "good" ? "ok" : "failed"}, ${duration(change.ms ?? now - began.get(name)!)}\n`);
    },
    log: (text) => void output.write(`${text}\n`),
    end() {},
  };
}

/** Progress of a long check on `output`, in the way that `output` can show. The settings of the folder and of the user decide colour and movement. */
export function liveProgress(output: Output, env: NodeJS.ProcessEnv = process.env, settings?: PartialSettings): LiveProgress {
  const chosen = settings ?? loadSettings({ cwd: process.cwd(), env }).settings;
  const t = terminalOf(output, env, undefined, undefined, undefined, chosen);
  return t.live ? new Moving(output, env, t) : plain(output);
}
