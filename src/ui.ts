// Terminal styling for the CLI: colour on a terminal, plain text in a pipe,
// with NO_COLOR or on a dumb terminal.

import { styleText } from "node:util";

const STYLES = { good: "green", bad: "red", warn: "yellow", dim: "dim", bold: "bold", brand: "cyan" } as const;
export type Style = keyof typeof STYLES;

export function colourOn(env: NodeJS.ProcessEnv = process.env, stream: { isTTY?: boolean } = process.stdout): boolean {
  if (env.NO_COLOR) return false;
  if (env.FORCE_COLOR !== undefined) return env.FORCE_COLOR !== "0";
  return stream.isTTY === true && env.TERM !== "dumb";
}

export function paint(style: Style, text: string, on: boolean = colourOn()): string {
  return on ? styleText(STYLES[style], text, { validateStream: false }) : text;
}
