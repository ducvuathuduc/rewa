// Where the functions of the original are read and called. A project may hold
// several modules, each with a manifest in a folder of its own. A Go module, a
// crate and a Dart package are only found from there. Other languages are
// compiled or loaded as one program, and module by module when that fails.

import { readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { kitOf } from "../adapters/lang/kits.js";
import type { SourceAdapter } from "../adapters/types.js";
import type { UnitRef } from "../engine/types.js";
import type { PlannedPackage } from "./state.js";

/** The tools of these languages find a module from the folder of its manifest and from nowhere above it. */
const APART = new Set(["go", "rust", "dart"]);

const inFolder = (dir: string, path: string): boolean => dir === "" || path.startsWith(`${dir}/`);

/** The folders from the one of `file` up to the project, "", that have a manifest of this language. */
function manifestFolders(root: string, language: string, file: string): string[] {
  // Maven and Gradle build Kotlin too.
  const manifest = kitOf(language === "kotlin" ? "java" : language)?.manifest;
  const out: string[] = [];
  for (let dir = posix.dirname(file); manifest !== undefined; dir = posix.dirname(dir)) {
    const at = dir === "." ? "" : dir;
    if (readdirSync(join(root, at)).some((f) => manifest.test(f))) out.push(at);
    if (at === "") break;
  }
  return out;
}

export interface Module {
  /** The folders to read it from, the best one first. */
  dirs: string[];
  packages: PlannedPackage[];
}

/**
 * The packages of one language by the module they belong to. `among`: every package of the plan. `whole`: first try all of
 * them as one program, in a language where that is possible.
 */
export function modulesOf(root: string, language: string, packages: readonly PlannedPackage[], among: readonly PlannedPackage[], whole: boolean): Module[] {
  const byId = new Map(among.map((p) => [p.id, p]));
  const known = new Map<string, string[]>();
  const above = (file: string): string[] => {
    const dir = posix.dirname(file);
    if (!known.has(dir)) known.set(dir, manifestFolders(root, language, file));
    return known.get(dir)!;
  };
  /** The files of a package and of everything it uses. */
  const needs = (p: PlannedPackage): string[] => {
    const all = new Set([p]);
    for (const q of all) for (const id of q.uses) if (byId.has(id)) all.add(byId.get(id)!);
    return [...all].flatMap((q) => q.files.map((f) => f.path));
  };
  const out = new Map<string, Module>();
  for (const p of packages) {
    const folders = above(p.files[0]!.path);
    let dirs: string[];
    if (APART.has(language)) dirs = [folders[0] ?? ""];
    else {
      // Without something that it uses, a module does not compile, or it fails when it is called.
      const files = needs(p);
      const alone = folders.filter((d) => d !== "" && files.every((f) => inFolder(d, f)));
      dirs = whole ? ["", ...alone] : [...alone, ""];
    }
    const module = out.get(dirs.join("|")) ?? { dirs, packages: [] };
    module.packages.push(p);
    out.set(dirs.join("|"), module);
  }
  return [...out.values()];
}

/**
 * Runs `read` on every module from its first folder, and from the next one when that fails. What fails from all of its
 * folders comes back with the problem in the smallest one, which says most about its own files.
 */
export async function eachModule(modules: readonly Module[], read: (dir: string, packages: PlannedPackage[]) => Promise<void>): Promise<{ dir: string; packages: PlannedPackage[]; error: Error }[]> {
  type Open = Module & { problem?: { dir: string; error: Error } };
  const failed: { dir: string; packages: PlannedPackage[]; error: Error }[] = [];
  for (let open: Open[] = [...modules]; open.length > 0; ) {
    const next: Open[] = [];
    for (const dir of new Set(open.map((m) => m.dirs[0]!))) {
      const here = open.filter((m) => m.dirs[0] === dir);
      try {
        await read(dir, here.flatMap((m) => m.packages));
      } catch (error) {
        for (const { dirs, packages, problem: old } of here) {
          const problem = old !== undefined && old.dir.length > dir.length ? old : { dir, error: error as Error };
          if (dirs.length > 1) next.push({ dirs: dirs.slice(1), packages, problem });
          else failed.push({ packages, ...problem });
        }
      }
    }
    open = next;
  }
  return failed;
}

/** The reader of a language that reads and calls every function in the module its package was found in. */
export function inModules(source: SourceAdapter, plan: { packages: readonly PlannedPackage[] }, language: string): SourceAdapter {
  const dirs = new Map(plan.packages.flatMap((p) => (p.module === undefined || p.language !== language ? [] : p.files.map((f) => [f.path, p.module!] as const))));
  if (dirs.size === 0) return source;
  const at = <S extends { unit: UnitRef }>(root: string, s: S): [string, S] => {
    const dir = dirs.get(s.unit.file);
    return dir === undefined ? [root, s] : [join(root, dir), { ...s, unit: { ...s.unit, file: posix.relative(dir, s.unit.file) } }];
  };
  // The tests of a Go module, a crate and a Dart package are inside it. Those of other languages may be anywhere in the project.
  const tests = APART.has(language) ? at : <S>(root: string, s: S): [string, S] => [root, s];
  const { harvestDictionary, runCases } = source;
  return {
    ...source,
    async readSignature(root, unit, evidence, run) {
      const [dir, own] = at(root, { unit });
      const signature = await source.readSignature(dir, own.unit, evidence, run);
      return { ...signature, unit: { ...signature.unit, file: unit.file } };
    },
    harvestRealInputs: (root, signature) => source.harvestRealInputs(...tests(root, signature)),
    ...(harvestDictionary === undefined ? {} : { harvestDictionary: (root, signature) => harvestDictionary(...tests(root, signature)) }),
    runCase: (root, signature, cs, env) => source.runCase(...at(root, signature), cs, env),
    ...(runCases === undefined ? {} : { runCases: (root, signature, cases, env) => runCases(...at(root, signature), cases, env) }),
  };
}
