// What a check of the whole port takes over from the one before. A result
// holds as long as everything it came from is the same: the original, the
// files of the package and all that they use, the choice of calls, and the
// tools. Together they give one key. In doubt the key is another one, and the
// package is compared again.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import type { DefaultRegistry } from "../adapters/index.js";
import type { AuditLog } from "../audit.js";
import { currentKeyValues } from "../config.js";
import { rewaVersion } from "../rewa/app/record.js";
import { loadRunConfigFile } from "../toolkit-cli/shared.js";
import { checkFiles } from "./parts.js";
import { type Stage, digest, ownership } from "./port.js";
import { scanProject } from "./scan.js";
import { type PlannedPackage, type Rewrite, type Uncalled, readJson, writeJson } from "./state.js";

/** A package that matched the original in every call. */
export interface Result {
  key: string;
  /** When it was compared. */
  at: string;
  units: { api: string; cases: number }[];
  unchecked: Uncalled[];
}

const file = (r: Rewrite): string => join(r.dir, "results.json");
export const readResults = (r: Rewrite): Record<string, Result> => (existsSync(file(r)) ? readJson<Record<string, Result>>(file(r)) : {});
/** Call it under the lock. */
export const writeResults = (r: Rewrite, results: Record<string, Result>): void => writeJson(file(r), results);

/** Written by tools and by the programs themselves, so it says nothing about the original. */
const MADE = /^(?:\..*|node_modules|__pycache__|target|obj|coverage)$|\.(?:log|pyc|tmp)$/;

/** Changes with any file of the original. The files with cases and requests are only read by the checks of the finished program. */
function originalKey(r: Rewrite): string {
  const inputs = new Set(checkFiles(r).flatMap(({ file }) => {
    try {
      const { cases, requests, flows } = JSON.parse(readFileSync(join(r.root, file), "utf8")) as Record<string, unknown>;
      return [file, ...[cases, requests, flows].filter((f) => typeof f === "string").map((f) => posix.join(posix.dirname(file), f))];
    } catch {
      return [file];
    }
  }));
  const hash = createHash("sha256");
  const visit = (dir: string): void => {
    for (const e of readdirSync(join(r.root, dir), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = posix.join(dir, e.name);
      if (MADE.test(e.name) || path === r.plan.out || inputs.has(path)) continue;
      if (e.isDirectory()) visit(path);
      else if (e.isFile()) hash.update(((s) => `${path}\0${s.size}:${s.mtimeMs}\0`)(statSync(join(r.root, path))));
    }
  };
  visit("");
  return hash.digest("hex");
}

/** Languages in which REWA sees which file uses which. */
const LINKED = /^(?:typescript|javascript|python|rust|go|java|kotlin|csharp|php|ruby|dart|cpp|c)$/;

/** The source files of a copy, each with the ones it uses. */
const linksIn = async (r: Rewrite, stage: Stage): Promise<Map<string, readonly string[]>> => new Map(LINKED.test(r.plan.to) ? (await scanProject(stage.port)).files.map((f) => [f.path, f.uses] as const) : []);

/** These files of a copy and all that they use, directly or over others. */
export async function withUsed(r: Rewrite, stage: Stage, files: readonly string[]): Promise<Set<string>> {
  const links = await linksIn(r, stage);
  const out = new Set(files);
  for (const f of out) for (const u of links.get(f) ?? []) out.add(u);
  return out;
}

/** For each package the files of the port that its answers can depend on: its own, those of every package they use, and what belongs to nobody. */
async function dependsOn(r: Rewrite, stage: Stage, packages: readonly PlannedPackage[]): Promise<Map<PlannedPackage, string[]>> {
  const files = Object.keys(readJson<Record<string, string>>(join(stage.dir, "files.json")));
  const owner = ownership(r);
  const links = await linksIn(r, stage);
  const byId = new Map(r.plan.packages.map((p) => [p.id, p]));
  const own = new Map<PlannedPackage | undefined, string[]>();
  for (const f of files) own.set(owner(f), [...(own.get(owner(f)) ?? []), f]);
  // A port may use another package than the original does, so its own files say it, not only the plan.
  const uses = (p: PlannedPackage): (PlannedPackage | undefined)[] => [...p.uses.map((u) => byId.get(u)), ...(own.get(p) ?? []).flatMap((f) => links.get(f) ?? []).map(owner)];
  return new Map(packages.map((p) => {
    // A file whose links nobody knows may use everything.
    if ((own.get(p) ?? []).some((f) => !links.has(f))) return [p, files];
    const all = new Set<PlannedPackage>([p]);
    // Files of nobody count for all, and so does what they use.
    for (const f of own.get(undefined) ?? []) for (const u of links.get(f) ?? []) if (owner(u) !== undefined) all.add(owner(u)!);
    for (const q of all) for (const u of uses(q)) if (u !== undefined) all.add(u);
    return [p, [...(own.get(undefined) ?? []), ...[...all].flatMap((q) => own.get(q) ?? [])]];
  }));
}

/** The key of every package, for a stage that is built. Empty when a tool is missing: the comparison itself says so. */
export async function resultKeys(registry: DefaultRegistry, r: Rewrite, stage: Stage, packages: readonly PlannedPackage[]): Promise<Map<PlannedPackage, string>> {
  const out = new Map<PlannedPackage, string>();
  if (packages.length === 0) return out;
  const audit = { append: () => undefined } as unknown as AuditLog;
  const tools = new Map<string, string>();
  try {
    for (const language of new Set(packages.map((p) => p.language))) if (registry.has(`${language}->${r.plan.to}`)) tools.set(language, (await registry.checkToolchains(`${language}->${r.plan.to}`, { audit })).map((t) => `${t.toolchain} ${t.version}`).join());
  } catch {
    return out;
  }
  // The number of calls and the seed that chooses them.
  const calls = loadRunConfigFile(undefined, { file: "", symbol: "" }, currentKeyValues(), {});
  const same = [rewaVersion(), process.version, process.platform, r.plan.to, calls, originalKey(r)];
  for (const [p, files] of await dependsOn(r, stage, packages)) out.set(p, createHash("sha256").update(JSON.stringify([...same, tools.get(p.language), p.files, p.units, p.uncalled, digest(stage.port, files)])).digest("hex"));
  return out;
}
