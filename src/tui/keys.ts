// Turns what a terminal sends into keys. A chunk may hold many keys, half a key
// or pasted text; a letter may arrive in two parts. Codes that REWA does not
// use are dropped, so they never end up in the text.

import { StringDecoder } from "node:string_decoder";
import { clean } from "./text.js";

export interface Key {
  /** "text", "paste", "enter", "tab", "escape", "up", "home" ..., or the letter that was pressed with Ctrl or Alt. */
  name: string;
  /** What was typed or pasted: one line without codes. */
  text?: string;
  /** Lines of a paste, before its line ends became spaces. */
  lines?: number;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
}

/** A key and what it does on the home screen. */
export interface KeyBinding {
  /** The keys, as people write them: "Ctrl+P, Ctrl+K". */
  keys: string;
  /** What the key does, in one line. */
  action: string;
}

/** Every key that the home screen reads, for `rewa keys` and `/help`. */
export const KEY_BINDINGS: readonly KeyBinding[] = [
  { keys: "Tab", action: "complete the command" },
  { keys: "Shift+Tab", action: "choose the row before" },
  { keys: "Up, Down", action: "choose in the list, or go back to an earlier command" },
  { keys: "PageUp, PageDown", action: "move one page in the list" },
  { keys: "Enter", action: "run the command, or take the chosen row" },
  { keys: "Esc", action: "close the list, or go back one question" },
  { keys: "Ctrl+P, Ctrl+K", action: "open the command palette" },
  { keys: "Ctrl+C", action: "clear the line; while a command runs: stop it; twice at an empty line: leave" },
  { keys: "Ctrl+L", action: "clean the screen" },
  { keys: "Ctrl+D", action: "leave on an empty line" },
  { keys: "Ctrl+G", action: "edit the current line in $VISUAL or $EDITOR" },
];

const PASTE_START = "\u001b[200~";
const PASTE_END = "\u001b[201~";
/** How many lines a pasted text has: a text without a line end has one line. */
const linesOf = (text: string): number => text.split(/\r\n|\r|\n/).length;
/** Pasted text that is kept; the field takes less. */
const PASTE_MAX = 100_000;
/** How long the rest of a key may take on a slow line, and the rest of a paste. */
const KEY_MS = 50;
const PASTE_MS = 1_000;

const LETTERS: Readonly<Record<string, string>> = { A: "up", B: "down", C: "right", D: "left", H: "home", F: "end", Z: "tab" };
const NUMBERS: Readonly<Record<string, string>> = { 1: "home", 3: "delete", 4: "end", 5: "pageup", 6: "pagedown", 7: "home", 8: "end" };
const CONTROL: Readonly<Record<string, string>> = { "\r": "enter", "\n": "enter", "\t": "tab", "\u007f": "backspace", "\b": "backspace" };
/** Text with a line end inside and no other control sign than tabs. */
const LINES = /^(?=[^]*[^\s][\t ]*[\r\n]\s*[^\s])[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/;

type Held = Pick<Key, "ctrl" | "alt" | "shift">;

/** `ESC [ 1 ; 5 C`: the last number tells the keys that were held. */
function held(keys: string | undefined): Held {
  const bits = Number.parseInt(keys || "1", 10) - 1;
  return { ...(bits & 1 ? { shift: true } : {}), ...(bits & 2 ? { alt: true } : {}), ...(bits & 4 ? { ctrl: true } : {}) };
}

/** `ESC [ 99 ; 5 u` is Ctrl+C where a terminal spells each key with the number of its sign. REWA does not ask for it, but a setting or the program before may. */
function spelled(number: string | undefined, keys: Held): Key {
  const code = Number.parseInt(number ?? "", 10);
  // Numbers from 0xe000 on are keys without a sign.
  if (!(code > 0 && code < 0xd800)) return { name: "" };
  const sign = String.fromCharCode(code);
  if (sign === "\u001b") return { name: "escape" };
  if (CONTROL[sign] !== undefined) return { name: CONTROL[sign], ...keys };
  return keys.ctrl || keys.alt ? { name: sign.toLowerCase(), ...keys } : { name: "text", text: clean(keys.shift ? sign.toUpperCase() : sign) };
}

export class Keys {
  private readonly decoder = new StringDecoder("utf8");
  private rest = "";
  private pasting = false;

  /** Milliseconds after which `flush` ends the half key or paste that waits for its rest; 0 when nothing waits. */
  get wait(): number {
    return this.pasting ? PASTE_MS : this.rest !== "" ? KEY_MS : 0;
  }

  push(chunk: Buffer | string): Key[] {
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    // An old console pastes without markers. A line end with text behind it was not typed.
    if (this.wait === 0 && LINES.test(text)) return [{ name: "paste", text: clean(text.trimEnd()), lines: linesOf(text.trimEnd()) }];
    // Ctrl+C works also when the end of a paste never comes.
    if (this.pasting && text === "\u0003") [this.pasting, this.rest] = [false, ""];
    this.rest += text;
    // The end of a paste that stood still for too long: its last part was not typed either.
    const end = this.rest.indexOf(PASTE_END);
    if (end >= 0 && this.rest.lastIndexOf(PASTE_START, end) < 0) this.pasting = true;
    const keys: Key[] = [];
    while (this.rest !== "") {
      const key = this.pasting ? this.pasted(false) : this.next();
      if (key === undefined) break;
      if (key.name !== "") keys.push(key);
    }
    return keys;
  }

  /** Nothing followed: a lone ESC was the Esc key, any other half of a code is dropped. */
  flush(): Key[] {
    if (this.pasting) {
      const key = this.pasted(true);
      return key === undefined ? [] : [key];
    }
    const lone = /^\u001b+$/.test(this.rest);
    this.rest = "";
    return lone ? [{ name: "escape" }] : [];
  }

  private take(length: number): void {
    this.rest = this.rest.slice(length);
  }

  /** The pasted text once its end is there, or what came so far when `now`. */
  private pasted(now: boolean): Key | undefined {
    const end = this.rest.indexOf(PASTE_END);
    if (end < 0 && !now) {
      // The end of a huge paste is dropped, but never taken for typed keys: its line ends would run it.
      if (this.rest.length > PASTE_MAX) this.rest = this.rest.slice(0, PASTE_MAX - PASTE_END.length) + this.rest.slice(-PASTE_END.length);
      return undefined;
    }
    const text = this.rest.slice(0, end < 0 ? undefined : end);
    this.take(end < 0 ? this.rest.length : end + PASTE_END.length);
    this.pasting = false;
    return { name: "paste", text: clean(text.trimEnd()), lines: linesOf(text.trimEnd()) };
  }

  /** The first key of `rest`, with an empty name for a code that is not used; undefined when it is incomplete. */
  private next(): Key | undefined {
    const s = this.rest;
    const typed = /^[^\u0000-\u001f\u007f-\u009f]+/.exec(s)?.[0];
    if (typed !== undefined) {
      this.take(typed.length);
      return { name: "text", text: clean(typed) };
    }
    if (s.startsWith("\u001b")) return this.escaped(s);
    this.take(1);
    const code = s.charCodeAt(0);
    if (CONTROL[s[0]!] !== undefined) return { name: CONTROL[s[0]!]! };
    return code >= 1 && code <= 26 ? { name: String.fromCharCode(code + 96), ctrl: true } : { name: "" };
  }

  private escaped(s: string): Key | undefined {
    // F1 to F5 on a Linux console have a letter more than other codes.
    if (/^\u001b\[\[[A-E]/.test(s)) {
      this.take(4);
      return { name: "" };
    }
    // Alt with an arrow is a second ESC before the code in some terminals.
    const code = /^(\u001b?)\u001b(?:\[([0-?]*)[ -/]*([@-Z\\-~])|O(\d*)([A-Za-z]))/.exec(s);
    if (code !== null) {
      this.take(code[0].length);
      const [, second, numbers = "", letter, keys, short] = code;
      if (letter === "~" && numbers === "200") {
        this.pasting = true;
        return { name: "" };
      }
      const [number, more, last] = numbers.split(";");
      // The key was let go.
      if (more?.endsWith(":3")) return { name: "" };
      if (letter === "u" || (letter === "~" && number === "27")) return spelled(letter === "u" ? number : last, held(more));
      const name = letter === "~" ? NUMBERS[number!] : LETTERS[(letter ?? short!).toUpperCase()];
      if (name === undefined || (letter !== undefined && letter !== "~" && letter !== letter.toUpperCase())) return { name: "" };
      const alt = second !== "" ? { alt: true } : {};
      // `ESC O c` is Ctrl with an arrow in rxvt, `ESC [ Z` is Shift with Tab.
      const own = short !== undefined && short !== short.toUpperCase() ? { ctrl: true } : letter === "Z" ? { shift: true } : {};
      return { name, ...held(more ?? keys), ...alt, ...own };
    }
    // An answer of the terminal to somebody's question: no key.
    const answer = /^\u001b[\]PX^_][^\u0007\u001b]*(\u0007|\u001b\\)/.exec(s);
    if (answer !== null) {
      this.take(answer[0].length);
      return { name: "" };
    }
    if (/^\u001b?\u001b(?:\[\[?[0-?]*[ -/]*|O\d*)?$/.test(s) || /^\u001b[\]PX^_][^\u0007\u001b]*\u001b?$/.test(s)) return undefined;
    // Alt sends ESC before its key. A control sign behind it was pressed on its own, right after Esc.
    const sign = String.fromCodePoint(s.codePointAt(1)!);
    const name = CONTROL[sign] === "backspace" ? "backspace" : sign.toLowerCase();
    this.take(name < " " ? 1 : 1 + sign.length);
    return name < " " ? { name: "escape" } : { name, alt: true };
  }
}
