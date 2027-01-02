// The home screen: it reads keys, draws, and lends the terminal to the commands
// it starts. The terminal belongs to this screen or to one command, never to
// both, and every way out gives it back as it was.

import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import {
  type LayerName,
  type LoadedSettings,
  type SettingKey,
  LAYERS,
  SETTING_KEYS,
  homeOf,
  isSettingKey,
  loadSettings,
  pathsOf,
  setSetting,
  shownValue,
  unsetSetting,
  validateSetting,
  valueFromText,
} from "../settings.js";
import { closest } from "../toolkit-cli/suggest.js";
import { type Style, paint } from "../ui.js";
import { type Ask, type Ends, type Facts, type HomeCommand, answered, argvOf, lineOf, nextAsk } from "./commands.js";
import { CLI_NAMES } from "./cli-names.js";
import { copyCode, stepTitle, synced, tabProgress, titleCode } from "./effects.js";
import { type Field, edit, fieldOf } from "./field.js";
import { Screen } from "./frame.js";
import { type Key, Keys } from "./keys.js";
import { type Item, type Offer, OWN, type OwnName, type PaletteItem, type Take, answersOf, filterPalette, hintsOf, offerOf, paletteItems, starterOffer } from "./offer.js";
import { duration } from "./parts.js";
import { HOME_COMMANDS } from "./table.js";
import { type Output, type Terminal, sizeOf, terminalOf } from "./terminal.js";
import { clean, clip } from "./text.js";
import { VERDICTS, verdictOf } from "./verdict.js";
import {
  type HomeState,
  type Plan,
  configHelpLines,
  configLines,
  helpLines,
  homeFrame,
  messageLines,
  planOf,
  themeLines,
  topOf,
  versionLines,
} from "./view.js";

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

/** The first facts of the folder, for the plain start text of a pipe. */
function plainFacts(source: FactSource | undefined): Promise<Facts> {
  if (source === undefined) return Promise.resolve({});
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    let timer: NodeJS.Timeout | undefined;
    let done = false;
    const finish = (facts: Facts): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      stop?.();
      resolve(facts);
    };
    timer = setTimeout(() => finish({}), 1_500);
    timer.unref?.();
    stop = source((part) => {
      if (part.holds !== undefined || part.over === true) finish(part);
    }, false);
    if (done) stop();
  });
}

/** Opens the home screen and gives the exit code once the person leaves. Without a terminal it prints the start text. */
export async function openHome(options: HomeOptions): Promise<number> {
  const loaded = loadSettings({ cwd: options.cwd, env: options.env });
  const t = terminalOf(options.output, options.env, undefined, undefined, undefined, loaded.settings);
  if (t.live && options.input.isTTY === true && options.input.setRawMode !== undefined) return new Home(options, t, loaded).open();
  const { startScreen } = await import("../toolkit-cli/help.js");
  // `rewa | head -1`: whoever reads has seen enough, which is no error.
  options.output.on?.("error", () => {});
  const folder = shortFolder(options.cwd, homedir());
  const facts = await plainFacts(options.facts);
  options.output.write(startScreen((style, text) => paint(style, text, t.depth), { folder, facts }));
  return 0;
}

/** The light needs 0.9 s to cross the logo, 30 pictures per second. The clock of Windows ticks each 15.6 ms: 33 ms would become 47 there. */
const LIGHT_MS = 900;
/** One breath of the input frame border: brand to accent and back. */
const BREATH_MS = 2_400;
const FRAME_MS = 30;
/** How long the second Ctrl+C may take. */
const AGAIN_MS = 2_000;
const HISTORY_MAX = 100;

/** Exit codes of a process that a signal ends. SIGBREAK is Ctrl+Break on Windows. */
const SIGNALS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143, SIGBREAK: 149 } as const;
/** Ctrl+C ended the command: on Linux and macOS, and on Windows. */
const STOPPED = new Set([130, 0xc000013a]);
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

const unknownKey = (key: string): string => `unknown key ${JSON.stringify(clean(key))}. Allowed keys: ${SETTING_KEYS.join(", ")}.`;

type Scoped = { ok: true; rest: string[]; scope: LayerName } | { ok: false; reason: string };

/** Pulls `--scope <layer>` (or `--scope=<layer>`) out of the words of `/config set` and `/config unset`. */
function parseScope(words: readonly string[]): Scoped {
  const rest: string[] = [];
  let scope: LayerName | undefined;
  const check = (v: string): string | undefined =>
    (LAYERS as readonly string[]).includes(v) ? undefined : `scope must be one of ${LAYERS.join(", ")}; got ${JSON.stringify(v)}.`;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w === "--scope") {
      const v = words[++i];
      if (v === undefined) return { ok: false, reason: "--scope needs user, project or local." };
      const bad = check(v);
      if (bad !== undefined) return { ok: false, reason: bad };
      scope = v as LayerName;
    } else if (w.startsWith("--scope=")) {
      const v = w.slice("--scope=".length);
      const bad = check(v);
      if (bad !== undefined) return { ok: false, reason: bad };
      scope = v as LayerName;
    } else rest.push(w);
  }
  return { ok: true, rest, scope: scope ?? "project" };
}

/**
 * Facts without codes for the terminal: the names come from a folder that anybody
 * may have made. A command needs a name as it is, so one with such codes is left out.
 */
const shownFacts = (part: Facts): Facts => ({
  ...part,
  ...(part.holds === undefined ? {} : { holds: clean(part.holds) }),
  ...(part.open === undefined ? {} : { open: clean(part.open) }),
  ...(part.report === undefined ? {} : { report: clean(part.report) }),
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
  private breath: number | undefined;
  /** Milliseconds when the screen opened, for the mark that shows while the folder is read. */
  private openedAt = 0;
  private motionTimer: NodeJS.Timeout | undefined;
  private keyTimer: NodeJS.Timeout | undefined;
  /** Runs after the first Ctrl+C: a second one leaves. */
  private againTimer: NodeJS.Timeout | undefined;
  /** Milliseconds that the last command took, for the status footer. */
  private elapsedMs = 0;
  /** The command palette, when it is open. */
  private palette: { savedField: Field; savedPlace: Place; chosen?: number; items: readonly PaletteItem[] } | undefined;
  /** The title and tab progress of a running command are on the terminal. */
  private effectsOn = false;

  /** The command that has the terminal now. */
  private running: { stop: AbortController; presses: number; end: (result: number | Error) => void; argv: readonly string[] } | undefined;
  private closed = false;
  /** Asking for the size may fire "resize"; whoever asks draws anyway. */
  private measuring = false;
  /** The terminal went away: nothing can be written any more. */
  private gone = false;
  private loaded: LoadedSettings;
  private settings: LoadedSettings["settings"];

  constructor(
    private readonly o: HomeOptions,
    private t: Terminal,
    loaded: LoadedSettings,
  ) {
    this.commands = o.commands ?? HOME_COMMANDS;
    this.host = o.host ?? process;
    this.folder = shortFolder(o.cwd, homedir());
    this.screen = new Screen((text) => this.put(text), (text) => synced(this.t, text));
    this.loaded = loaded;
    this.settings = loaded.settings;
    // A settings file that is wrong is said once, on the first frame; the bad layer fell back to its defaults.
    const [first, ...more] = loaded.problems;
    if (first !== undefined) {
      const home = homeOf(o.env) ?? "";
      const file = first.layer === "user" ? shortFolder(first.file, home) : relative(o.cwd, first.file).replaceAll("\\", "/");
      this.note = { style: "warn", text: `${file}: ${first.reason}${more.length === 0 ? "" : ` (and ${more.length} more)`}` };
    }
  }

  /** Reads the settings again and takes their look for the next frame. */
  private reload(): void {
    this.loaded = loadSettings({ cwd: this.o.cwd, env: this.o.env });
    this.settings = this.loaded.settings;
    this.t = terminalOf(this.o.output, this.o.env, undefined, undefined, undefined, this.settings);
    this.still();
    this.startMotion();
  }

  open(): Promise<number> {
    return new Promise((done) => {
      this.done = done;
      this.openedAt = performance.now();
      this.listen();
      this.o.input.setRawMode!(true);
      this.put(PASTE_ON);
      this.draw();
      this.o.input.on("data", this.data);
      this.o.input.resume();
      this.startMotion();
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
    return planOf(this.terminal(), {
      first: this.first,
      opened: this.opened,
      footer: this.settings.footer,
      footerItems: this.settings["footer.items"],
    });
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
    this.clearCommandEffects();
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
    if (chosen !== undefined || this.question !== undefined || this.field.text !== "" || this.palette !== undefined) this.opened = true;
    const rows = this.palette !== undefined || !this.place.closed ? offer.items : [];
    return {
      version: this.o.version,
      folder: this.folder,
      facts: this.facts,
      first: this.first,
      opened: this.opened,
      field: this.field,
      rows,
      ...(chosen === undefined ? {} : { chosen }),
      ...(offer.empty === undefined ? {} : { empty: offer.empty }),
      ...(offer.instead === undefined ? {} : { instead: offer.instead }),
      ...(q === undefined ? {} : { question: q.ask.question, asker: typedLine(q.command, q.words) }),
      hints: this.palette !== undefined ? ["Type to filter commands, settings and themes", "Type to filter", "Filter"]
        : q === undefined ? hintsOf(this.facts) : ["type, or choose with the arrow keys", "type or choose"],
      ...(this.note === undefined ? {} : { note: this.note }),
      // Nothing moves while a person is asked a question.
      ...(this.light === undefined || this.question !== undefined ? {} : { light: this.light }),
      ...(this.breath === undefined || this.question !== undefined ? {} : { breath: this.breath }),
      // The mark beside "Looking at the folder" starts after 80 ms, and nothing moves while a person is asked.
      ...(this.question === undefined && (this.facts.holds === undefined || this.facts.ready === undefined) ? { turn: performance.now() - this.openedAt } : {}),
      footer: this.settings.footer,
      footerItems: this.settings["footer.items"],
      elapsedMs: this.elapsedMs,
      ...(this.palette === undefined ? {} : { palette: true }),
      ...(this.facts.report === undefined || !this.t.caps.clipboard ? {} : { copyPath: this.facts.report }),
      // The rows are the starters of the start screen: Enter fills the line instead of running.
      ...(this.first && this.field.text === "" && q === undefined && this.palette === undefined && this.place.closed !== true ? { starter: true } : {}),
    };
  }

  private draw(): void {
    if (this.closed || this.running !== undefined) return;
    const t = this.terminal();
    this.screen.draw(homeFrame(this.state(), t), t);
  }

  /** The light over the logo, and the border of the input frame that breathes while it has the focus. */
  private startMotion(): void {
    clearInterval(this.motionTimer);
    this.motionTimer = undefined;
    if (!this.t.moves || this.t.depth < 8) {
      this.light = undefined;
      this.breath = undefined;
      return;
    }
    const started = performance.now();
    this.motionTimer = setInterval(() => {
      if (this.closed || this.running !== undefined || this.question !== undefined) return;
      const now = performance.now();
      const share = (now - started) / LIGHT_MS;
      this.light = share < 1 ? share : undefined;
      this.breath = (Math.sin(((now - started) / BREATH_MS) * Math.PI * 2 - Math.PI / 2) + 1) / 2;
      this.draw();
    }, FRAME_MS);
  }

  /** Stops every animation and takes the moving colours off the frame. */
  private still(): void {
    clearInterval(this.motionTimer);
    this.motionTimer = undefined;
    this.light = undefined;
    this.breath = undefined;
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
    if (this.palette !== undefined) return undefined;
    const q = this.question;
    return q !== undefined && q.ask.other === undefined && this.field.text.startsWith("/") ? undefined : q;
  }

  private paletteOffer(): Offer {
    const p = this.palette!;
    const items: Item[] = filterPalette(this.field.text, p.items).map((row) => {
      const take: Take = row.take ?? { does: "fill", text: row.fill ?? "" };
      return {
        name: row.name,
        ...(row.help === undefined ? {} : { help: row.help }),
        ...(row.group === undefined ? {} : { group: row.group }),
        ...(row.hits === undefined ? {} : { hits: row.hits }),
        fills: row.fill ?? `/${row.name}`,
        take,
      };
    });
    return { items, ready: true };
  }

  private offer(): Offer {
    if (this.palette !== undefined) return this.paletteOffer();
    const q = this.asked();
    if (q === undefined && this.first && this.field.text === "") return starterOffer();
    return q === undefined ? offerOf(this.field.text, this.commands, this.facts) : answersOf(q.ask, this.field.text, this.facts, q.order);
  }

  /** The row with the pointer. */
  private row(offer: Offer): number | undefined {
    if (this.palette !== undefined) {
      if (offer.items.length === 0) return undefined;
      return Math.min(this.palette.chosen ?? 0, offer.items.length - 1);
    }
    const { row, closed, past } = this.place;
    if (offer.items.length === 0 || closed) return undefined;
    const at = row ?? (offer.ready && past === undefined ? 0 : undefined);
    return at === undefined ? undefined : Math.min(at, offer.items.length - 1);
  }

  private openPalette(): void {
    if (this.palette !== undefined) return;
    this.palette = { savedField: this.field, savedPlace: this.place, chosen: 0, items: paletteItems(this.commands) };
    this.field = fieldOf("");
    this.place = {};
    this.note = undefined;
    this.opened = true;
  }

  private closePalette(restore = true): void {
    const p = this.palette;
    if (p === undefined) return;
    this.palette = undefined;
    if (restore) {
      this.field = p.savedField;
      this.place = p.savedPlace;
    } else {
      this.field = fieldOf("");
      this.place = {};
    }
  }

  private paletteMove(by: number): void {
    const p = this.palette;
    if (p === undefined) return;
    const items = filterPalette(this.field.text, p.items);
    if (items.length === 0) return;
    const current = p.chosen ?? 0;
    p.chosen = Math.abs(by) === 1
      ? (current + by + items.length) % items.length
      : Math.max(0, Math.min(items.length - 1, current + by));
  }

  private paletteEnter(): void {
    const p = this.palette;
    if (p === undefined) return;
    const items = filterPalette(this.field.text, p.items);
    if (items.length === 0) {
      this.say("warn", "Nothing matches.");
      return;
    }
    const item = items[Math.min(p.chosen ?? 0, items.length - 1)]!;
    if (item.fill !== undefined) {
      this.question = undefined;
      this.closePalette(false);
      return this.fill(item.fill);
    }
    if (item.take !== undefined) {
      this.closePalette(false);
      return this.take({ name: item.name, fills: item.name, take: item.take });
    }
  }

  private copyReport(): void {
    const path = this.facts.report;
    if (path === undefined) return;
    const code = copyCode(this.t, path);
    if (code === "") return this.say("warn", "This terminal cannot copy to the clipboard.");
    this.put(code);
    this.say("dim", `Copied ${path}.`);
  }

  // --- keys -----------------------------------------------------------------

  private readonly data = (chunk: Buffer | string): void => {
    // The light over the logo stops at the first key; the frame border goes on breathing.
    this.light = undefined;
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
    if (key.ctrl && key.name === "c") {
      if (this.palette !== undefined) return this.closePalette();
      return this.interrupt();
    }
    clearTimeout(this.againTimer);
    this.againTimer = undefined;
    if (key.ctrl && key.name === "d" && this.field.text === "") return this.leave(0);
    if (key.ctrl && (key.name === "p" || key.name === "k")) return this.openPalette();
    if (this.palette !== undefined) return this.paletteKey(key);
    if (key.ctrl && key.name === "l") return this.wipe();
    if (key.ctrl && key.name === "g") return this.editLine();
    if (key.name === "enter") return this.enter();
    if (key.name === "escape") return this.back();
    if (key.name === "tab") return key.shift ? this.move(-1) : this.complete();
    if (key.name === "up") return this.move(-1);
    if (key.name === "down" || (key.ctrl && key.name === "n")) return this.move(1);
    if (key.name === "pageup" || key.name === "pagedown") return this.page(key.name === "pageup" ? -1 : 1);
    if (this.asked() === undefined && this.field.text === "" && key.name === "text" && key.text === "c" && this.facts.report !== undefined && this.t.caps.clipboard) {
      return this.copyReport();
    }
    const next = edit(this.field, key);
    if (next === undefined) return;
    if (next.text !== this.field.text) this.place = {};
    this.field = next;
  }

  private paletteKey(key: Key): void {
    if (key.name === "escape") return this.closePalette();
    if (key.name === "enter") return this.paletteEnter();
    if (key.name === "up") return this.paletteMove(-1);
    if (key.name === "down") return this.paletteMove(1);
    if (key.name === "pageup" || key.name === "pagedown") return this.paletteMove(key.name === "pageup" ? -Math.max(1, this.plan().list - 1) : Math.max(1, this.plan().list - 1));
    if (key.name === "tab") return this.paletteMove(key.shift ? -1 : 1);
    const next = edit(this.field, key);
    if (next === undefined) return;
    if (next.text !== this.field.text && this.palette !== undefined) this.palette.chosen = 0;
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
    if (row === undefined && offer.run !== undefined) return this.take(offer.run);
    const instead = offer.instead ?? offer.items[0]?.fills.trim();
    if (instead !== undefined) this.fill(instead);
    this.say("warn", this.asked() !== undefined ? "Esc shows the list again." : instead !== undefined ? (offer.empty ?? `Press Enter to run ${instead}.`) : "There is no command in this text.");
  }

  private take({ take }: Item): void {
    const asked = this.question;
    this.question = undefined;
    if (take.does === "fill") return this.fill(take.text);
    if (take.does === "own") return this.own(take.name, take.words);
    if (take.does === "words") return this.launch(take.words, lineOf(["rewa", ...take.words]));
    if (take.does === "command") return this.begin(take.command, take.words);
    const { command, words, ask, before } = asked!;
    if (!ask.confirm || take.value === "yes") return this.begin(command, answered(words, ask, take.value), [...before, words]);
    this.fill("");
    this.say("dim", "Nothing ran.");
  }

  private own(name: OwnName, words: readonly string[] = []): void {
    this.fill("");
    if (name === "exit") return this.leave(0);
    if (name === "clear") return this.wipe();
    const t = this.terminal();
    if (name === "help") return this.ownHelp(words, t);
    if (name === "config") return this.config(words, t);
    if (name === "theme") return this.theme(words, t);
    if (name === "version") return this.above(versionLines(this.o.version, t));
  }

  /** `/help <name>`: the flags of a command, or why there is no such command. */
  private ownHelp(words: readonly string[], t: Terminal): void {
    const [word] = words;
    if (word === undefined || word === "--help") return this.above(helpLines(this.commands, t));
    const lower = word.toLowerCase();
    if (lower === "help" || lower === "clear" || lower === "exit" || lower === "config" || lower === "theme" || lower === "version") {
      if (lower === "help") return this.above(helpLines(this.commands, t));
      if (lower === "config") return this.above(configHelpLines(t));
      if (lower === "theme") return this.above(themeLines(this.settings.theme, t));
      if (lower === "version") return this.above(versionLines(this.o.version, t));
      const text = lower === "clear" ? "Clears the screen. Ctrl+L does the same." : "Leaves REWA. Ctrl+D does the same.";
      return this.above(messageLines(text, "dim", t));
    }
    const command = this.commands.find((c) => c.name === lower);
    if (command !== undefined) return this.launch(argvOf(command, ["--help"]), `/${command.name} --help`);
    if ((CLI_NAMES as readonly string[]).includes(lower)) return this.launch([lower, "--help"], `rewa ${lower} --help`);
    const names = [...this.commands.map((c) => c.name), ...OWN.map((o) => o.name), ...CLI_NAMES];
    const near = closest(lower, names);
    const here = near !== undefined && (this.commands.some((c) => c.name === near) || OWN.some((o) => o.name === near));
    const said = near === undefined ? "Type /help to see the commands." : `Did you mean ${here ? `/${near}` : `rewa ${near}`}?`;
    this.above(messageLines(`There is no command "${clean(word)}". ${said}`, "warn", t));
  }

  /** `/config`: list, get, set, unset and path, on the same settings module as `rewa config`. */
  private config(words: readonly string[], t: Terminal): void {
    if (words.includes("--help")) return this.above(configHelpLines(t));
    const [sub = "list", ...rest] = words;
    if (sub === "list") {
      this.reload();
      return this.above(configLines(this.loaded, this.terminal()));
    }
    if (sub === "path") {
      const home = homeOf(this.o.env) ?? "";
      const lines = pathsOf(this.o.cwd, this.o.env).map(({ layer, file }) => `${layer.padEnd(8)} ${shortFolder(file, home)}`);
      return this.above(lines.flatMap((l) => messageLines(l, "dim", this.terminal())));
    }
    if (sub === "get") {
      const [key] = rest;
      if (key === undefined) return this.say("warn", "Use: /config get <key>");
      if (!isSettingKey(key)) return this.say("warn", unknownKey(key));
      this.reload();
      const e = this.loaded.entries[key];
      return this.above(messageLines(`${key} = ${shownValue(e.value)}  (${e.source})`, "dim", this.terminal()));
    }
    if (sub === "set" || sub === "unset") {
      const parsed = parseScope(rest);
      if (!parsed.ok) return this.say("warn", parsed.reason);
      if (sub === "set") {
        const [key, ...valueWords] = parsed.rest;
        if (key === undefined || valueWords.length === 0) return this.say("warn", "Use: /config set <key> <value> [--scope user|project|local]");
        if (!isSettingKey(key)) return this.say("warn", unknownKey(key));
        const checked = valueFromText(key, valueWords.join(" "));
        if (!checked.ok) return this.say("warn", checked.reason);
        const r = setSetting(key, checked.value, { scope: parsed.scope, cwd: this.o.cwd, env: this.o.env });
        if (!r.ok) return this.say("warn", r.reason);
        this.reload();
        return this.above(messageLines(`${r.key} = ${shownValue(r.value)}  (${r.scope})`, "good", this.terminal()));
      }
      const [key, ...extra] = parsed.rest;
      if (key === undefined || extra.length > 0) return this.say("warn", "Use: /config unset <key> [--scope user|project|local]");
      if (!isSettingKey(key)) return this.say("warn", unknownKey(key));
      const r = unsetSetting(key, { scope: parsed.scope, cwd: this.o.cwd, env: this.o.env });
      if (!r.ok) return this.say("warn", r.reason);
      this.reload();
      const text = r.changed ? `${r.key} unset  (${r.scope})` : `${r.key} is not set in ${r.scope} settings.`;
      return this.above(messageLines(text, r.changed ? "good" : "dim", this.terminal()));
    }
    return this.say("warn", `Unknown action "${clean(sub)}". Use /config, /config set <key> <value> or /config unset <key>.`);
  }

  /** `/theme`: list the themes, or set one in this project and redraw. */
  private theme(words: readonly string[], t: Terminal): void {
    const name = words.find((w) => !w.startsWith("-"));
    if (name === undefined) return this.above(themeLines(this.settings.theme, t));
    const checked = validateSetting("theme", name);
    if (!checked.ok) return this.say("warn", checked.reason);
    const r = setSetting("theme", checked.value, { scope: "project", cwd: this.o.cwd, env: this.o.env });
    if (!r.ok) return this.say("warn", r.reason);
    this.reload();
    this.above(messageLines(`theme = ${String(r.value)}  (project)`, "good", this.terminal()));
  }

  /** Ctrl+G: the editor of the settings edits the current line in a temporary file. */
  private editLine(): void {
    if (this.running !== undefined) return;
    const editor = this.settings.editor;
    if (editor === "") {
      this.say("warn", "No editor is set. Use: /config set editor <command>");
      return;
    }
    let dir: string;
    let file: string;
    try {
      dir = mkdtempSync(join(tmpdir(), "rewa-edit-"));
      file = join(dir, "line.txt");
      writeFileSync(file, this.field.text, "utf8");
    } catch (e) {
      this.say("warn", `The editor could not start: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    this.rest();
    this.lineMode();
    const line = `${editor} "${file.replaceAll('"', '\\"')}"`;
    let finished = false;
    const finish = (text: string | undefined, problem: string | undefined): void => {
      if (finished) return;
      finished = true;
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // A file that cannot be removed stays in the temp folder.
      }
      if (this.closed) return;
      this.regain();
      if (text !== undefined && problem === undefined) this.field = fieldOf(clean(text.trimEnd()));
      if (problem !== undefined) this.say("warn", clean(problem));
      // The editor had the terminal: draw the whole frame again instead of patching a row it changed.
      this.screen.leave([], this.terminal());
      this.draw();
    };
    const child = spawn(line, { stdio: "inherit", shell: true });
    child.once("error", (e) => finish(undefined, `The editor could not start: ${e.message}`));
    child.once("close", (code) => {
      let text: string | undefined;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        text = undefined;
      }
      finish(text, code === 0 ? undefined : `The editor ended with code ${code ?? "none"}.`);
    });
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
    this.still();
    const { signs, depth } = this.t;
    this.above([clip(`${paint("accent", signs.pointer, depth)} ${paint("bold", clean(lineOf(["rewa", ...argv])), depth)}`, this.terminal().columns - 1, signs.more)]);
    // The tab shows work without a share, and the window names the step.
    const step = clean(line).replace(/^\/+/, "").replace(/^rewa\s+/, "").trim() || argv.join(" ");
    const codes = titleCode(this.t, stepTitle(step)) + tabProgress(this.t, 3);
    if (codes !== "") {
      this.effectsOn = true;
      this.put(codes);
    }
    this.rest();
    const started = performance.now();
    void new Promise<number | Error>((end) => {
      const stop = new AbortController();
      this.running = { stop, presses: 0, end, argv: [...argv] };
      const start = async (): Promise<number> => {
        this.lineMode();
        return this.o.run([...argv], stop.signal);
      };
      setImmediate(() => void start().then(end, (e: unknown) => end(e instanceof Error ? e : new Error(String(e)))));
    }).then((result) => this.ended(result, performance.now() - started, { ...VERDICTS, ...ends }));
  }

  /** Takes the title and the tab progress away when a command ends, or on Ctrl+C. */
  private clearCommandEffects(): void {
    if (!this.effectsOn) return;
    this.effectsOn = false;
    const codes = tabProgress(this.t, 0) + titleCode(this.t, "rewa");
    if (codes !== "") this.put(codes);
  }

  private stopCommand(running: NonNullable<Home["running"]>): void {
    running.presses++;
    if (running.presses === 1) {
      this.clearCommandEffects();
      return running.stop.abort();
    }
    if (running.presses === 2) return this.put("\nThe command is still stopping. Ctrl+C once more leaves REWA.\n");
    this.close();
    this.host.exit(SIGNALS.SIGINT);
  }

  private ended(result: number | Error, ms: number, ends: Ends): void {
    const argv = this.running!.argv;
    const stopped = this.running!.presses > 0 || (typeof result === "number" && STOPPED.has(result));
    if (this.closed) return;
    this.clearCommandEffects();
    this.regain();
    this.running = undefined;
    this.elapsedMs = ms;
    this.startMotion();
    const [style, text]: readonly [Style, string] = verdictOf(result, stopped, ends);
    const { signs, depth } = this.t;
    const sign = style === "good" ? signs.good : style === "bad" ? signs.bad : signs.warn;
    const line = ms < 1_000 ? text : `${text}, ${duration(ms)}`;
    const columns = this.terminal().columns - 1;
    const shown = [clip(`${paint(style, sign, depth)} ${paint("dim", line, depth)}`, columns, signs.more)];
    // The answer of /doctor stays on the screen: which toolchains are ready and which are missing.
    if (!stopped && !(result instanceof Error) && argv[0] === "doctor") {
      const summary = this.toolchainLine();
      if (summary !== undefined) shown.push(clip(summary, columns, signs.more));
    }
    this.above(shown);
    this.look(true);
    this.draw();
  }

  /** `Ready: Go, Rust. Missing: Python.` from what is known about this computer. */
  private toolchainLine(): string | undefined {
    const { ready, known } = this.facts;
    if (ready === undefined || known === undefined) return undefined;
    const nameOf = (id: string): string => known.find((l) => l.id === id)?.name ?? id;
    const readyNames = ready.map(nameOf);
    const missing = known.filter((l) => !ready.includes(l.id)).map((l) => l.name);
    const { depth } = this.t;
    const parts: string[] = [];
    if (readyNames.length > 0) parts.push(`${paint("good", `${this.t.signs.good} Ready:`, depth)} ${readyNames.join(", ")}.`);
    if (missing.length > 0) parts.push(`${paint("warn", `${this.t.signs.warn} Missing:`, depth)} ${missing.join(", ")}.`);
    return parts.length === 0 ? "No toolchain is ready here. /doctor tells how to get one." : parts.join(" ");
  }
}
