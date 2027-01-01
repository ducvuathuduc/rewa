// Codes that go beyond text and colour: synchronized output, the window title,
// progress in the tab, clickable paths and the clipboard. Each one is written
// only when the terminal says it can show it, so a pipe, a file, CI or an old
// terminal never receives it.

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Terminal } from "./terminal.js";
import { clean } from "./text.js";

export const SYNC_ON = "\u001b[?2026h";
export const SYNC_OFF = "\u001b[?2026l";

/** Wraps one whole frame so that it arrives at once. Empty when the terminal cannot do it. */
export const synced = (t: Pick<Terminal, "caps">, text: string): string => (t.caps.sync && text !== "" ? `${SYNC_ON}${text}${SYNC_OFF}` : text);

/** Sets the window title. `rewa` when empty. */
export function titleCode(t: Pick<Terminal, "caps">, title: string): string {
  if (!t.caps.title) return "";
  const text = clean(title).trim();
  return `\u001b]0;${text === "" ? "rewa" : text}\u0007`;
}

/** The title of a running command: `rewa - <step>`. */
export const stepTitle = (step: string): string => `rewa - ${clean(step)}`;

/** Progress in the tab or taskbar: 0 clears it, 1 shows a share, 3 shows work without a share. */
export function tabProgress(t: Pick<Terminal, "caps">, state: 0 | 1 | 3, percent?: number): string {
  if (!t.caps.tabProgress) return "";
  if (state === 0) return "\u001b]9;4;0;\u0007";
  if (state === 3) return "\u001b]9;4;3;\u0007";
  const share = Math.max(0, Math.min(100, Math.round(percent ?? 0)));
  return `\u001b]9;4;1;${share}\u0007`;
}

/** A target as a URI that a terminal opens. */
export function linkTarget(path: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return path;
  return pathToFileURL(resolve(path)).href;
}

/** Clickable text for a path. Plain text when the terminal has no links. */
export function link(t: Pick<Terminal, "caps">, text: string, target: string): string {
  if (!t.caps.links || target === "") return text;
  return `\u001b]8;;${linkTarget(target)}\u001b\\${text}\u001b]8;;\u001b\\`;
}

/** Puts text on the clipboard. Empty when the terminal cannot do it. */
export function copyCode(t: Pick<Terminal, "caps">, text: string): string {
  if (!t.caps.clipboard || text === "") return "";
  return `\u001b]52;c;${Buffer.from(text, "utf8").toString("base64")}\u0007`;
}
