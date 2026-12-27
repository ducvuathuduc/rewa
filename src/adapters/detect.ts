// The Language_Pair of a source checkout and a port directory, read from their
// manifests and file names, so a caller does not have to name it.

import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { KITS } from "./lang/kits.js";

/** A package.json stands for JavaScript and for TypeScript, unless a tsconfig.json says which. */
export const NODE = "package.json";
/** Of the languages with a manifest at the root, or of all when none has one, the one with the most files is the language of a folder. */
export const LANGUAGES: readonly { id: string; manifest?: RegExp; file: RegExp }[] = [
  { id: "typescript", manifest: /^tsconfig(\..+)?\.json$/, file: /(?<!\.d)\.[mc]?tsx?$/ },
  { id: "javascript", file: /(?<!\.config)\.[mc]?jsx?$/ },
  ...KITS.map(({ id, manifest, file }) => ({ id, manifest, file })),
];
/** Folders of tools: no source of the project is in them. */
export const SKIP: ReadonlySet<string> = new Set(["node_modules", "dist", "build", "out", "target", "vendor", "coverage", "bin", "obj", "__pycache__", "venv"]);
const MAX_DEPTH = 6;
const MAX_ENTRIES = 20_000;

/** Languages found in `dir`, most likely first. Dot folders, build output and `except` are not read. */
export function languagesIn(dir: string, except?: string): string[] {
  const files = new Map<string, number>();
  const manifests = new Set<string>();
  let left = MAX_ENTRIES;
  const walk = (d: string, depth: number): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (left-- <= 0) return;
      const path = join(d, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !e.name.startsWith(".") && !SKIP.has(e.name) && path !== except) walk(path, depth + 1);
        continue;
      }
      if (depth === 0 && e.name === NODE) manifests.add(NODE);
      for (const l of LANGUAGES) {
        if (depth === 0 && l.manifest?.test(e.name)) manifests.add(l.id);
        if (l.file.test(e.name)) files.set(l.id, (files.get(l.id) ?? 0) + 1);
      }
    }
  };
  walk(resolve(dir), 0);
  const named = (id: string): boolean => manifests.has(id) || (manifests.has(NODE) && !manifests.has("typescript") && /^(?:java|type)script$/.test(id));
  return [...files].sort(([a, x], [b, y]) => Number(named(b)) - Number(named(a)) || y - x).map(([id]) => id);
}

/** The first registered pair for the languages of the two directories; throws with what was found when there is none. */
export function detectPair(registered: readonly string[], repoRoot: string, portDir: string): string {
  const sources = languagesIn(repoRoot, resolve(portDir));
  const targets = languagesIn(portDir);
  for (const s of sources) {
    for (const t of targets) if (registered.includes(`${s}->${t}`)) return `${s}->${t}`;
  }
  // Mostly the wrong folder, or a port that is not written yet.
  if (sources.length === 0 || targets.length === 0) throw new Error(`there is no source file in ${resolve(sources.length === 0 ? repoRoot : portDir)}`);
  const from = registered.filter((p) => sources.includes(p.split("->")[0]));
  throw new Error(`no registered pair for the source (${sources.join(", ")}) and the port (${targets.join(", ")}). Name one of these with --pair: ${from.join(", ")}`);
}
