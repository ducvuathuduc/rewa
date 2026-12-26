// The Language_Pair of a source checkout and a port directory, read from their
// manifests and file names, so a caller does not have to name it.

import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { KITS } from "./lang/kits.js";

/** Manifests at the root settle a language; without one the most files do. */
const LANGUAGES: readonly { id: string; manifest?: RegExp; file: RegExp }[] = [
  { id: "typescript", manifest: /^tsconfig(\..+)?\.json$/, file: /(?<!\.d)\.[mc]?tsx?$/ },
  { id: "javascript", file: /(?<!\.config)\.[mc]?jsx?$/ },
  ...KITS.map(({ id, manifest, file }) => ({ id, manifest, file })),
];
const SKIP = new Set(["node_modules", "dist", "build", "out", "target", "vendor", "coverage", "bin", "obj", "__pycache__", "venv"]);
const MAX_DEPTH = 6;
const MAX_ENTRIES = 20_000;

/** Languages found in `dir`, most likely first. Dot folders, build output and `except` are not read. */
export function languagesIn(dir: string, except?: string): string[] {
  const score = new Map<string, number>();
  const add = (id: string, n: number): void => void score.set(id, (score.get(id) ?? 0) + n);
  let left = MAX_ENTRIES;
  const walk = (d: string, depth: number): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (left-- <= 0) return;
      const path = join(d, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !e.name.startsWith(".") && !SKIP.has(e.name) && path !== except) walk(path, depth + 1);
        continue;
      }
      for (const l of LANGUAGES) {
        if (depth === 0 && l.manifest?.test(e.name)) add(l.id, MAX_ENTRIES);
        if (l.file.test(e.name)) add(l.id, 1);
      }
    }
  };
  walk(resolve(dir), 0);
  return [...score].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/** The first registered pair for the languages of the two directories; throws with what was found when there is none. */
export function detectPair(registered: readonly string[], repoRoot: string, portDir: string): string {
  const sources = languagesIn(repoRoot, resolve(portDir));
  const targets = languagesIn(portDir);
  for (const s of sources) {
    for (const t of targets) if (registered.includes(`${s}->${t}`)) return `${s}->${t}`;
  }
  const list = (xs: string[]): string => (xs.length === 0 ? "no known language" : xs.join(", "));
  throw new Error(`no registered pair for the source (${list(sources)}) and the port (${list(targets)}). Name one of: ${registered.join(", ")}`);
}
