// Where a long check is. On a terminal each step has one line that changes in
// place and goes away for the result; in a pipe, a file or CI each step leaves
// one plain line once it ended.

import { type PartialSettings, loadSettings } from "../settings.js";
import { paint } from "../ui.js";
import { stepTitle, synced, tabProgress, titleCode } from "./effects.js";
import { Screen } from "./frame.js";
import { type Colour, colourCode, mix } from "./palette.js";
import { SPIN_MS, bar, duration, mark } from "./parts.js";
import { type Output, type Terminal, sizeOf, terminalOf } from "./terminal.js";
import { clean, clip, fit, widthOf } from "./text.js";
import { stepLabel, stepOf } from "./words.js";

export interface Step {
  /** "Comparing the port" */
  name: string;
  /** How it ended; missing while it runs. */
  ended?: "good" | "bad";
  /** `done` of `total` are through: the step has a bar. */
  done?: number;
  total?: number;
  /** Where the bar is while it eases into place; `done` is where it is going. */
  shownDone?: number;
  /** Stands at the end: "2 differ so far". */
  note?: string;
  /** Milliseconds it took so far. Measured when missing. */
  ms?: number;
  /** Blocked on a person's answer or on a missing tool: the mark stays still and no stop key shows. */
  blocked?: boolean;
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

/** How long the bar takes to ease from one count to the next. */
const EASE_MS = 240;
/** One pulse of the running step: accent to brand and back. */
const PULSE_MS = 1_200;
/** Shown under the steps while a running step can be stopped with Ctrl+C. */
export const STOP_HINT = "Ctrl+C stops";

/** A note that asks for attention is coloured as a warning; a count or a name stays quiet. */
const WARN_NOTE = /(?:differ|miss|unstable|refused|failed|error|invalid|wrong|broken|stopped)/i;

/** The steps as lines. `turn`: milliseconds that light the blocks of the mark; without it nothing moves. */
export function stepLines(steps: readonly Step[], t: Terminal, turn?: number): string[] {
  const width = Math.min(t.columns - 1, WIDEST);
  const barWidth = width >= NAMES + 60 ? 24 : width >= NAMES + 40 ? 10 : 0;
  const { good, bad, dot, more } = t.signs;
  // The step that runs pulses between the accent and the brand colour.
  const pulse = turn === undefined ? 0 : (Math.sin((turn / PULSE_MS) * Math.PI * 2) + 1) / 2;
  const pulseCode = t.depth >= 8 ? colourCode(mix(t.palette.accent as Colour, t.palette.brand as Colour, pulse), t.depth) : "";
  return steps.map((s) => {
    const mapped = stepOf(s.name);
    const title = clean(stepLabel(s.name));
    const detail = title === mapped.word ? mapped.detail : undefined;
    const note = s.note ?? detail;
    const running = s.ended === undefined;
    const moving = running && s.blocked !== true;
    const waited = s.ms ?? (turn === undefined ? 0 : SPIN_MS);
    const baseSign =
      s.ended !== undefined ? paint(s.ended, s.ended === "good" ? good : bad, t.depth)
      // A step that just began or waits on a person has a dot: no mark stands still.
      : !moving || turn === undefined || waited < SPIN_MS ? paint("accent", dot, t.depth)
      : mark(t, s.ms ?? turn);
    const parts: string[] = [];
    if (s.total !== undefined) {
      const [done, total] = [s.done ?? 0, s.total].map((n) => n.toLocaleString("en-US")) as [string, string];
      if (barWidth > 0) parts.push(bar(t, s.shownDone ?? s.done ?? 0, s.total, barWidth));
      const padded = done.padStart(total.length);
      parts.push(`${paint("bold", padded, t.depth)} of ${total}`);
    }
    // Whole seconds while it runs: tenths would only flicker.
    const time = s.ms === undefined ? "" : s.ended !== undefined ? duration(s.ms) : s.ms < 1_000 ? "" : duration(s.ms, false);
    if (time !== "" || note !== undefined) parts.push(paint("dim", time.padStart(note === undefined ? 0 : 4), t.depth));
    if (note !== undefined) parts.push(paint(WARN_NOTE.test(note) ? "warn" : "dim", clean(note).replace(/thinking/gi, "working"), t.depth));
    const rest = parts.map((p) => `  ${p}`).join("");
    const name = fit(title, Math.max(10, Math.min(Math.max(NAMES, widthOf(title)), width - 2 - widthOf(rest))), more);
    // The step that runs is in bold, so the eye finds it among the steps that ended.
    const shown = running
      ? (moving && turn !== undefined && pulseCode !== "" ? `\u001b[${pulseCode}m${paint("bold", name, t.depth)}\u001b[39m` : paint("bold", name, t.depth))
      : name;
    return clip(`${baseSign} ${shown}${rest}`.trimEnd(), width, more);
  });
}

interface MovingStep extends Step {
  from: number;
  easeFrom: number;
  easeTo: number;
  changedAt: number;
}

class Moving implements LiveProgress {
  private readonly steps: MovingStep[] = [];
  private readonly screen: Screen;
  private readonly timer: NodeJS.Timeout | undefined;
  private drawn = -Infinity;
  private effectTitle = "";
  private effectProgress = "";
  private effectsOn = false;
  /** OSC codes that go out with the next frame, so they add no write of their own. */
  private pending = "";

  constructor(
    private readonly output: Output,
    private readonly env: NodeJS.ProcessEnv,
    private readonly t: Terminal,
  ) {
    this.screen = new Screen((text) => void output.write(text), (text) => {
      const before = this.pending;
      this.pending = "";
      return before + synced(this.t, text);
    });
    // A moving terminal gets a picture every 80 ms; a still one only updates the elapsed seconds.
    if (t.moves) this.timer = setInterval(this.draw, SPIN_MS).unref();
    else if (t.live) this.timer = setInterval(this.draw, 1_000).unref();
    output.on?.("resize", this.draw);
  }

  private shownOf(step: MovingStep, now: number): number {
    if (!this.t.moves) return step.easeTo;
    const share = Math.min(1, Math.max(0, (now - step.changedAt) / EASE_MS));
    return step.easeFrom + (step.easeTo - step.easeFrom) * share;
  }

  /** The window title names the running step, and the tab shows its share when there is one. */
  private showEffects(step: MovingStep): void {
    const title = titleCode(this.t, stepTitle(stepOf(step.name).word));
    if (title !== "" && title !== this.effectTitle) {
      this.pending += title;
      this.effectTitle = title;
      this.effectsOn = true;
    }
    const progress = step.ended !== undefined
      ? tabProgress(this.t, 0)
      : step.total !== undefined ? tabProgress(this.t, 1, ((step.done ?? 0) / step.total) * 100) : tabProgress(this.t, 3);
    if (progress !== "" && progress !== this.effectProgress) {
      this.pending += progress;
      this.effectProgress = progress;
      this.effectsOn = true;
    }
  }

  step(name: string, change: Omit<Step, "name"> = {}): void {
    const now = performance.now();
    const mapped = stepOf(name);
    const label = stepLabel(name);
    let step = this.steps.find((s) => s.name === label);
    if (step?.ended !== undefined && change.ended === undefined) {
      this.steps.splice(this.steps.indexOf(step), 1);
      step = undefined;
    }
    const fresh = step === undefined;
    if (step === undefined) {
      const done = change.done ?? 0;
      step = { name: label, from: now, easeFrom: done, easeTo: done, changedAt: now };
      this.steps.push(step);
    }
    const current = this.shownOf(step, now);
    if (change.done !== undefined && (fresh || change.done !== step.easeTo)) {
      step.easeFrom = this.t.moves && !fresh ? current : change.done;
      step.easeTo = change.done;
      step.changedAt = now;
    }
    const ends = step.ended === undefined && change.ended !== undefined;
    Object.assign(step, change, ends ? { ms: change.ms ?? now - step.from } : {});
    if (!("note" in change) && label === mapped.word && mapped.detail !== undefined) step.note = mapped.detail;
    if (ends && step.done !== undefined) {
      step.easeFrom = step.done;
      step.easeTo = step.done;
      step.changedAt = now;
    }
    this.showEffects(step);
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
    if (this.effectsOn) {
      const codes = tabProgress(this.t, 0) + titleCode(this.t, "rewa");
      if (codes !== "") this.output.write(codes);
      this.effectsOn = false;
      this.effectTitle = "";
      this.effectProgress = "";
      this.pending = "";
    }
  }

  private terminal(): Terminal {
    return { ...this.t, ...sizeOf(this.output, this.env) };
  }

  private readonly draw = (): void => {
    if (this.steps.length === 0) return;
    const t = this.terminal();
    const now = (this.drawn = performance.now());
    const steps = this.steps.map((s) => {
      const shownDone = s.ended === undefined ? this.shownOf(s, now) : (s.done ?? s.easeTo);
      return s.ended === undefined ? { ...s, ms: now - s.from, shownDone } : { ...s, shownDone };
    });
    const lines = stepLines(steps, t, t.moves ? now : undefined);
    // The stop key stands only while a running step can be stopped with Ctrl+C.
    if (t.rows >= 4 && steps.some((s) => s.ended === undefined && s.blocked !== true)) lines.push(`  ${paint("dim", STOP_HINT, t.depth)}`);
    // The cursor waits on the line below: a process that is killed leaves a clean prompt.
    const shown = lines.slice(-Math.max(1, t.rows - 2));
    this.screen.draw({ lines: [...shown, ""] }, t);
  };
}

function plain(output: Output): LiveProgress {
  const began = new Map<string, number>();
  const told = new Set<string>();
  return {
    step(name, change = {}) {
      const mapped = stepOf(name);
      const label = stepLabel(name);
      const detail = label === mapped.word ? mapped.detail : undefined;
      const shown = detail === undefined ? label : `${label} ${detail}`;
      const now = performance.now();
      if (told.has(name) ? change.ended === undefined && told.delete(name) : !began.has(name)) began.set(name, now);
      if (change.ended === undefined || told.has(name)) return;
      told.add(name);
      output.write(`${shown} ... ${change.ended === "good" ? "ok" : "failed"}, ${duration(change.ms ?? now - began.get(name)!)}\n`);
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
