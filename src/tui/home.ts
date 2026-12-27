// The home screen: it reads keys, draws, and lends the terminal to the commands
// it starts. The terminal belongs to this screen or to one command, never to
// both, and every way out gives it back as it was.

import { homedir } from "node:os";
import { type Style, paint } from "../ui.js";
import { type Ask, type Ends, type Facts, type HomeCommand, answered, argvOf, lineOf, nextAsk } from "./commands.js";
import { type Field, edit, fieldOf } from "./field.js";
import { Screen } from "./frame.js";
import { type Key, Keys } from "./keys.js";
import { type Item, type Offer, type OwnName, answersOf, hintsOf, offerOf } from "./offer.js";
import { duration } from "./parts.js";
import { HOME_COMMANDS } from "./table.js";
import { type Output, type Terminal, sizeOf, terminalOf } from "./terminal.js";
import { clean, clip } from "./text.js";
import { type HomeState, type Plan, helpLines, homeFrame, planOf, topOf } from "./view.js";

type Listener = (...args: any[]) => void;

/** The part of a terminal's input stream that is needed here. */
export interface Input {
  isTTY?: boolean;
  setRawMode?(raw: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: string, f: Listener): unknown;
  off(event: string, f: Listener): unknown;
}

/** The part of `process` that is needed here. */
export interface Host {
  on(event: string, f: Listener): unknown;
  off(event: string, f: Listener): unknown;
  exit(code: number): unknown;
}

/**
 * Finds out what this folder holds and what is ready on this computer, and calls
 * `tell` with each part as soon as it is known. `again`: a command ran, so the
 * folder may have changed. Returns how to stop it.
 */
export type FactSource = (tell: (part: Facts) => void, again: boolean) => () => void;

export interface HomeOptions {
  input: Input;
  output: Output;
  env: NodeJS.ProcessEnv;
  cwd: string;
  version: string;
  /** Default: the commands of REWA. */
  commands?: readonly HomeCommand[];
  /** Runs one command, as `rewa <argv>` would, and gives its exit code. Ctrl+C fires `stop`. */
  run: (argv: string[], stop: AbortSignal) => Promise<number>;
  facts?: FactSource;
  host?: Host;
}

/** Opens the home screen and gives the exit code once the person leaves. Without a terminal it prints the start text. */
export async function openHome(options: HomeOptions): Promise<number> {
  const t = terminalOf(options.output, options.env);
  if (t.live && options.input.isTTY === true && options.input.setRawMode !== undefined) return new Home(options, t).open();
  const { startScreen } = await import("../toolkit-cli/help.js");
  // `rewa | head -1`: whoever reads has seen enough, which is no error.
  options.output.on?.("error", () => {});
  options.output.write(startScreen((style, text) => paint(style, text, t.depth)));
  return 0;
}

/** The light needs 0.9 s to cross the logo, 30 pictures per second. The clock of Windows ticks each 15.6 ms: 33 ms would become 47 there. */
const LIGHT_MS = 900;
const FRAME_MS = 30;
/** How long the second Ctrl+C may take. */
const AGAIN_MS = 2_000;
const HISTORY_MAX = 100;

/** Exit codes of a process that a signal ends. SIGBREAK is Ctrl+Break on Windows. */
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143, SIGBREAK: 149 } as const;
/** Ctrl+C ended the command: on Linux and macOS, and on Windows. */
const STOPPED = new Set([130, 0xc000013a]);
/** What an exit code of REWA says. */
const ENDS: Ends = {
  0: ["good", "Done"],
  1: ["bad", "Not passed"],
  2: ["warn", "The command was not right, see above"],
  3: ["warn", "Not finished, see above"],
};

const PASTE_ON = "\u001b[?2004h";
const PASTE_OFF = "\u001b[?2004l";
const CLEAN_SCREEN = "\u001b[2J\u001b[H";
/** No colour, a cursor that can be seen and lines that go on in the next row: a command that was killed may have changed them. */
const USUAL = "\u001b[0m\u001b[?25h\u001b[?7h";

interface Question {
  command: HomeCommand;
  words: readonly string[];
  ask: Ask;
  /** The words before each answer that was given already, for a way back. */
  before: readonly (readonly string[])[];
  /** Values in the order in which they were shown first. */
  order: readonly string[];
}

/** Where the arrow keys are; each change of the text starts it anew. */
interface Place {
  row?: number;
  /** Esc closed the list: nothing is shown and nothing can be chosen until the next letter or arrow key. */
  closed?: true;
  /** The text is this entry of the history, unchanged. */
  past?: number;
}

/** A path as people write it: "~" is the home folder. */
export function shortFolder(cwd: string, home: string): string {
  const inside = cwd.startsWith(home) && /^([\\/]|$)/.test(cwd.slice(home.length));
  return clean(inside && home !== "" ? `~${cwd.slice(home.length)}` : cwd);
}

const plain = (name: string): boolean => clean(name) === name;

/**
 * Facts without codes for the terminal: the names come from a folder that anybody
 * may have made. A command needs a name as it is, so one with such codes is left out.
 */
const shownFacts = (part: Facts): Facts => ({
  ...part,
  ...(part.holds === undefined ? {} : { holds: clean(part.holds) }),
  ...(part.open === undefined ? {} : { open: clean(part.open) }),
  ...(part.ports === undefined ? {} : { ports: part.ports.filter((p) => plain(p.folder)) }),
  ...(part.configs === undefined ? {} : { configs: part.configs.filter(plain) }),
});

/** A command as it is typed here: "/gate --port-dir go-port". */
const typedLine = (command: HomeCommand, words: readonly string[]): string => `/${command.name} ${lineOf(words)}`.trimEnd();

class Home {
  private readonly screen: Screen;
  private readonly keys = new Keys();
  private readonly commands: readonly HomeCommand[];
  private readonly host: Host;
  private readonly folder: string;
  private readonly offs: (() => void)[] = [];
  private done: (code: number) => void = () => {};

  private facts: Facts = {};
  private stopLooking: (() => void) | undefined;
  private first = true;
  private opened = false;
  private field: Field = fieldOf();
  private place: Place = {};
  private question: Question | undefined;
  private note: HomeState["note"];
  private readonly history: string[] = [];
  /** What was in the input line before the arrow keys went into the history. */
  private draft = "";

  private light: number | undefined;
  private lightTimer: NodeJS.Timeout | undefined;
  private keyTimer: NodeJS.Timeout | undefined;
  /** Runs after the first Ctrl+C: a second one leaves. */
  private againTimer: NodeJS.Timeout | undefined;

  /** The command that has the terminal now. */
  private running: { stop: AbortController; presses: number; end: (result: number | Error) => void } | undefined;
  private closed = false;
  /** Asking for the size may fire "resize"; whoever asks draws anyway. */
  private measuring = false;
  /** The terminal went away: nothing can be written any more. */
  private gone = false;

  constructor(
    private readonly o: HomeOptions,
    private readonly t: Terminal,
  ) {
    this.commands = o.commands ?? HOME_COMMANDS;
    this.host = o.host ?? process;
    this.folder = shortFolder(o.cwd, homedir());
    this.screen = new Screen((text) => this.put(text));
  }

  open(): Promise<number> {
    return new Promise((done) => {
      this.done = done;
      this.listen();
      this.o.input.setRawMode!(true);
      this.put(PASTE_ON);
      this.draw();
      this.o.input.on("data", this.data);
      this.o.input.resume();
      this.shine();
      setImmediate(() => this.look(false));
    });
  }

  // --- the terminal ---------------------------------------------------------

  private readonly put = (text: string): void => {
    if (!this.gone) this.o.output.write(text);
  };

  /** The terminal with the size it has now. */
  private terminal(): Terminal {
    this.measuring = true;
    const size = sizeOf(this.o.output, this.o.env);
    this.measuring = false;
    return { ...this.t, ...size };
  }

  private plan(): Plan {
    return planOf(this.terminal(), { first: this.first, opened: this.opened });
  }

  private listen(): void {
    const on = (target: Pick<Host, "on" | "off">, event: string, f: Listener): void => {
      target.on(event, f);
      this.offs.push(() => target.off(event, f));
    };
    const { input, output } = this.o;
    const lost = (): void => {
      this.gone = true;
      this.leave(0);
    };
    on(input, "end", lost);
    on(input, "close", lost);
    on(input, "error", lost);
    // Stays to the end: a write that was under way when the terminal went away fails later.
    output.on?.("error", lost);
    if (output.on !== undefined && output.off !== undefined) on(output as Pick<Host, "on" | "off">, "resize", () => this.measuring || this.draw());
    for (const [name, code] of Object.entries(SIGNALS)) on(this.host, name, () => this.signal(code));
    on(this.host, "exit", () => this.close());
    on(this.host, "uncaughtException", (e: unknown) => this.crash(e));
  }

  private signal(code: number): void {
    if (code === SIGNALS.SIGINT && this.running !== undefined) return this.stopCommand(this.running);
    this.close();
    this.host.exit(code);
  }

  /** An error that nobody caught: of the command when one runs, else a mistake in this screen. */
  private crash(e: unknown): void {
    const error = e instanceof Error ? e : new Error(String(e));
    if (this.running !== undefined) {
      // It must not go on writing when this screen has the terminal again.
      this.running.stop.abort();
      return this.running.end(error);
    }
    this.close();
    this.put(`REWA had to stop: ${error.stack ?? error.message}\n`);
    this.done(3);
  }

  private leave(code: number): void {
    if (this.closed) return;
    this.close(false);
    setImmediate(() => {
      this.lineMode();
      this.done(code);
    });
  }

  /** Gives the terminal back. Also the last thing that happens when the process ends in the middle of something: `now`. */
  private close(now = true): void {
    if (this.closed) return;
    this.closed = true;
    this.still();
    clearTimeout(this.keyTimer);
    clearTimeout(this.againTimer);
    this.stopLooking?.();
    for (const off of this.offs) off();
    if (this.running !== undefined) return this.running.stop.abort();
    const t = this.terminal();
    try {
      this.screen.leave(this.first ? topOf(this.state(), t, true) : [], t);
    } finally {
      // Also when the mistake that ends this screen is in its picture.
      this.rest();
      if (now) this.lineMode();
    }
  }

  /**
   * Stops reading keys. Node ends the read that waits for a key a moment later;
   * only then `lineMode` may follow, else the Windows console sees an Enter that
   * nobody pressed.
   */
  private rest(): void {
    this.put(PASTE_OFF);
    this.o.input.off("data", this.data);
    this.o.input.pause();
  }

  private lineMode(): void {
    try {
      this.o.input.setRawMode!(false);
    } catch {
      // The terminal went away.
    }
  }

  /** Takes the keys and the screen back, on a line of its own: the output of a command may end inside a line. */
  private regain(): void {
    this.o.input.setRawMode!(true);
    this.o.input.on("data", this.data);
    this.o.input.resume();
    this.put(`${PASTE_ON}${USUAL}${" ".repeat(this.terminal().columns)}\r\u001b[K`);
  }

  // --- drawing --------------------------------------------------------------

  private state(): HomeState {
    const offer = this.offer();
    const chosen = this.row(offer);
    const q = this.asked();
    if (chosen !== undefined || this.question !== undefined || this.field.text !== "") this.opened = true;
    return {
      version: this.o.version,
      folder: this.folder,
      facts: this.facts,
      first: this.first,
      opened: this.opened,
      field: this.field,
      rows: this.place.closed ? [] : offer.items,
      ...(chosen === undefined ? {} : { chosen }),
      ...(offer.empty === undefined ? {} : { empty: offer.empty }),
      ...(offer.instead === undefined ? {} : { instead: offer.instead }),
      ...(q === undefined ? {} : { question: q.ask.question, asker: typedLine(q.command, q.words) }),
      hints: q === undefined ? hintsOf(this.facts) : ["type, or choose with the arrow keys", "type or choose"],
      ...(this.note === undefined ? {} : { note: this.note }),
      ...(this.light === undefined ? {} : { light: this.light }),
    };
  }

  private draw(): void {
    if (this.closed || this.running !== undefined) return;
    const t = this.terminal();
    this.screen.draw(homeFrame(this.state(), t), t);
  }

  /** Lets the light run over the logo. */
  private shine(): void {
    const { logo } = this.plan();
    if (!this.t.moves || this.t.depth < 8 || logo === undefined || logo === "line") return;
    const started = performance.now();
    this.lightTimer = setInterval(() => {
      const share = (performance.now() - started) / LIGHT_MS;
      if (share < 1) this.light = share;
      else this.still();
      this.draw();
    }, FRAME_MS);
  }

  private still(): void {
    clearInterval(this.lightTimer);
    this.light = undefined;
  }

  // --- what is known --------------------------------------------------------

  private look(again: boolean): void {
    if (this.closed || this.o.facts === undefined) return;
    this.stopLooking?.();
    this.stopLooking = this.o.facts((part) => {
      const q = this.question;
      if (q !== undefined && q.order.length === 0) this.question = { ...q, order: q.ask.choices(this.facts).map((c) => c.value) };
      this.facts = { ...this.facts, ...shownFacts(part) };
      this.draw();
    }, again);
  }

  /** The question that the text answers. A slash begins a command also there, unless a path may be typed. */
  private asked(): Question | undefined {
    const q = this.question;
    return q !== undefined && q.ask.other === undefined && this.field.text.startsWith("/") ? undefined : q;
  }

  private offer(): Offer {
    const q = this.asked();
    return q === undefined ? offerOf(this.field.text, this.commands, this.facts) : answersOf(q.ask, this.field.text, this.facts, q.order);
  }

  /** The row with the pointer. */
  private row(offer: Offer): number | undefined {
    const { row, closed, past } = this.place;
    if (offer.items.length === 0 || closed) return undefined;
    const at = row ?? (offer.ready && past === undefined ? 0 : undefined);
    return at === undefined ? undefined : Math.min(at, offer.items.length - 1);
  }

  // --- keys -----------------------------------------------------------------

  private readonly data = (chunk: Buffer | string): void => {
    this.still();
    this.press(this.keys.push(chunk));
    clearTimeout(this.keyTimer);
    if (this.keys.wait > 0 && !this.closed) this.keyTimer = setTimeout(() => this.press(this.keys.flush()), this.keys.wait);
  };

  private press(keys: readonly Key[]): void {
    for (const key of keys) {
      // A second Enter that came with the first one is not for the next input line.
      if (this.closed || this.running !== undefined) return;
      this.note = undefined;
      this.act(key);
    }
    this.draw();
  }

  private act(key: Key): void {
    if (key.ctrl && key.name === "c") return this.interrupt();
    clearTimeout(this.againTimer);
    this.againTimer = undefined;
    if (key.ctrl && key.name === "d" && this.field.text === "") return this.leave(0);
    if (key.ctrl && key.name === "l") return this.wipe();
    if (key.name === "enter") return this.enter();
    if (key.name === "escape") return this.back();
    if (key.name === "tab") return key.shift ? this.move(-1) : this.complete();
    if (key.name === "up" || (key.ctrl && key.name === "p")) return this.move(-1);
    if (key.name === "down" || (key.ctrl && key.name === "n")) return this.move(1);
    if (key.name === "pageup" || key.name === "pagedown") return this.page(key.name === "pageup" ? -1 : 1);
    const next = edit(this.field, key);
    if (next === undefined) return;
    if (next.text !== this.field.text) this.place = {};
    this.field = next;
  }

  /** Puts `text` into the input line. */
  private fill(text: string, place: Place = {}): void {
    this.field = fieldOf(text);
    this.place = place;
  }

  private say(style: Style, text: string): void {
    this.note = { style, text };
  }

  private interrupt(): void {
    if (this.field.text !== "" || this.question !== undefined || this.place.row !== undefined) {
      this.question = undefined;
      return this.fill("");
    }
    if (this.againTimer !== undefined) return this.leave(0);
    this.say("dim", "Press Ctrl+C again to leave.");
    this.againTimer = setTimeout(() => {
      this.againTimer = undefined;
      this.note = undefined;
      this.draw();
    }, AGAIN_MS);
  }

  private back(): void {
    const q = this.question;
    if (this.field.text === "" && q !== undefined) {
      this.question = undefined;
      return q.before.length === 0 ? this.fill("") : this.begin(q.command, q.before.at(-1)!, q.before.slice(0, -1));
    }
    if (this.field.text !== "" && this.asked() === undefined && this.row(this.offer()) !== undefined) this.place = { closed: true };
    else this.fill("");
  }

  private move(by: 1 | -1): void {
    const offer = this.offer();
    const row = this.row(offer);
    const count = offer.items.length;
    if (this.question === undefined && (this.place.past !== undefined || (row === undefined && by < 0))) return this.browse(by);
    if (count === 0) return;
    if (row === undefined) this.place = { row: by > 0 ? 0 : count - 1 };
    // From the first row back to the empty input line.
    else if (row + by < 0 && this.field.text === "" && this.question === undefined) this.place = {};
    else this.place = { row: (row + by + count) % count };
  }

  private page(by: 1 | -1): void {
    const offer = this.offer();
    const row = this.row(offer);
    const { list } = this.plan();
    if (offer.items.length > 0) this.place = { row: Math.max(0, Math.min((row ?? 0) + by * Math.max(1, list - 1), offer.items.length - 1)) };
  }

  /** Older and newer entries of the history. */
  private browse(by: 1 | -1): void {
    const { past } = this.place;
    const at = (past ?? this.history.length) + by;
    if (at < 0) return;
    if (past === undefined) this.draft = this.field.text;
    if (at >= this.history.length) this.fill(this.draft);
    else this.fill(this.history[at]!, { past: at });
  }

  private complete(): void {
    const offer = this.offer();
    const row = this.row(offer);
    if (row === undefined && this.field.text === "") return this.move(1);
    const fills = offer.items[row ?? 0]?.fills ?? offer.instead;
    if (fills !== undefined) this.fill(fills);
  }

  private enter(): void {
    const offer = this.offer();
    const row = this.row(offer);
    const text = this.field.text.trim();
    if (row === undefined && text === "") return;
    // Without a pointer only what is written in full runs, the rest is a suggestion.
    const item = row !== undefined ? offer.items[row] : offer.items.find((i) => i.fills.trim() === text);
    if (item !== undefined) return this.take(item);
    const instead = offer.instead ?? offer.items[0]?.fills.trim();
    if (instead !== undefined) this.fill(instead);
    this.say("warn", this.asked() !== undefined ? "Esc shows the list again." : instead !== undefined ? (offer.empty ?? `Press Enter to run ${instead}.`) : "There is no command in this text.");
  }

  private take({ take }: Item): void {
    const asked = this.question;
    this.question = undefined;
    if (take.does === "own") return this.own(take.name);
    if (take.does === "words") return this.launch(take.words, lineOf(["rewa", ...take.words]));
    if (take.does === "command") return this.begin(take.command, take.words);
    const { command, words, ask, before } = asked!;
    if (!ask.confirm || take.value === "yes") return this.begin(command, answered(words, ask, take.value), [...before, words]);
    this.fill("");
    this.say("dim", "Nothing ran.");
  }

  private own(name: OwnName): void {
    this.fill("");
    if (name === "exit") return this.leave(0);
    if (name === "clear") return this.wipe();
    this.above(helpLines(this.commands, this.terminal()));
  }

  /** Cleans the screen. What is typed or asked stays. */
  private wipe(): void {
    this.first = false;
    this.opened = false;
    this.screen.leave([], this.terminal());
    this.put(CLEAN_SCREEN);
  }

  /** Asks for the next missing value, or starts the command when it has them all. */
  private begin(command: HomeCommand, words: readonly string[], before: readonly (readonly string[])[] = []): void {
    const ask = nextAsk(command, words);
    if (ask === undefined) return this.launch(argvOf(command, words), typedLine(command, words), command.ends);
    this.question = { command, words, ask, before, order: [] };
    this.fill("");
  }

  // --- commands -------------------------------------------------------------

  /** Leaves lines on the screen for good. The picture stays above them. */
  private above(lines: readonly string[]): void {
    const t = this.terminal();
    this.screen.leave([...(this.first ? topOf(this.state(), t, true) : [""]), ...lines], t);
    this.first = false;
    this.opened = false;
  }

  private launch(argv: readonly string[], line: string, ends: Ends = {}): void {
    if (this.history.at(-1) !== line) this.history.push(line);
    if (this.history.length > HISTORY_MAX) this.history.shift();
    this.fill("");
    const { signs, depth } = this.t;
    this.above([clip(`${paint("accent", signs.pointer, depth)} ${paint("bold", clean(lineOf(["rewa", ...argv])), depth)}`, this.terminal().columns - 1, signs.more)]);
    this.rest();
    const started = performance.now();
    void new Promise<number | Error>((end) => {
      const stop = new AbortController();
      this.running = { stop, presses: 0, end };
      const start = async (): Promise<number> => {
        this.lineMode();
        return this.o.run([...argv], stop.signal);
      };
      setImmediate(() => void start().then(end, (e: unknown) => end(e instanceof Error ? e : new Error(String(e)))));
    }).then((result) => this.ended(result, performance.now() - started, { ...ENDS, ...ends }));
  }

  private stopCommand(running: NonNullable<Home["running"]>): void {
    running.presses++;
    if (running.presses === 1) return running.stop.abort();
    if (running.presses === 2) return this.put("\nThe command is still stopping. Ctrl+C once more leaves REWA.\n");
    this.close();
    this.host.exit(SIGNALS.SIGINT);
  }

  private ended(result: number | Error, ms: number, ends: Ends): void {
    const stopped = this.running!.presses > 0 || (typeof result === "number" && STOPPED.has(result));
    if (this.closed) return;
    this.regain();
    this.running = undefined;
    const [style, text]: readonly [Style, string] =
      stopped ? ["warn", "Stopped"]
      : result instanceof Error ? ["bad", `The command crashed: ${clean(result.message)}`]
      : (ends[result] ?? ["warn", `The command broke off with code ${result}`]);
    const { signs, depth } = this.t;
    const sign = style === "good" ? signs.good : style === "bad" ? signs.bad : signs.warn;
    const line = ms < 1_000 ? text : `${text}, ${duration(ms)}`;
    this.above([clip(`${paint(style, sign, depth)} ${paint("dim", line, depth)}`, this.terminal().columns - 1, signs.more)]);
    this.look(true);
    this.draw();
  }
}
