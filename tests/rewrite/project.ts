import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Writes files into `root`, or into a new temporary folder. */
export function project(files: Record<string, string>, root = mkdtempSync(join(tmpdir(), "rewa-rewrite-"))): string {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** `n` lines of code. */
export const lines = (n: number, first = ""): string => `${first}\n${Array.from({ length: n - (first === "" ? 0 : first.split("\n").length) }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`;
