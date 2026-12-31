// The order in which a project is rewritten. Files that use each other form one
// package of work; a package comes after everything it uses, so its helpers are
// written and checked before it. Packages of one wave do not use each other:
// several people or agents can write them at the same time.

import { posix } from "node:path";
import { inCase, notWord } from "../adapters/lang/kit.js";
import type { Part, Project, SourceFile } from "./scan.js";

export interface WorkPackage {
  id: string;
  /** Position in the order of work, from 1. */
  order: number;
  wave: number;
  /**
   * "outline": only the declarations of these files, with empty bodies, because they all use each
   * other and are too much for one agent. The packages after it fill the bodies in.
   */
  part: "code" | "outline";
  language: string;
  files: { path: string; lines: number; to: string }[];
  lines: number;
  /** Ids of the packages this one uses, and of the ones that use it. */
  uses: string[];
  usedBy: string[];
  /** Packages from outside the project. */
  packages: string[];
  /** The ones among them that every file goes on without. */
  optional?: string[];
  /** Tests of the original that load a file of this package. */
  tests: string[];
  /** Folder of the original in which its functions are read and called, when that is not the project itself. */
  module?: string;
  /** Files it uses that are to be rewritten too and are outside the folders of this plan, each with the folder to add. */
  outside?: { path: string; folder: string }[];
  /** Commands that call a function of one of its files: each one begins in a small file of its own. */
  starts?: { name: string; from: string; calls: string; to: string }[];
}

export interface RewritePlan {
  schema: "rewa.rewrite/1";
  /** Language of the rewrite. */
  to: string;
  /** Folder of the rewrite, relative to the project. */
  out: string;
  /** The folders that are rewritten so far, when it is not the whole project. */
  folders?: string[];
  /** The programs of a system with several, in the order in which their packages come. */
  services?: { name: string; dir: string; language: string; packages: string[] }[];
  languages: { id: string; files: number; lines: number }[];
  parts: Part[];
  packages: WorkPackage[];
  waves: number;
  /** Folders that go into the rewrite unchanged: pages, pictures, styles, data. */
  assets: { dir: string; files: number }[];
  /** Source files that stay as they are, with the reason. */
  stays: { path: string; files: number; why: string }[];
  leftOut: { path: string; files: number; why: string }[];
}

/** A package gets small neighbours up to this size; a single file may be longer. */
const FULL = 500;
/** A package below this size is not worth an agent of its own; one below TINY joins even a full one. */
const SMALL = 150;
const TINY = 40;
/** Files that use each other stay one package up to this size. Above it they get an outline first. */
const RING = 1500;
/** Declarations of this many lines of code are one agent's work. */
const OUTLINE = 8000;

/** Languages that draw pages in a browser or an app; a rewrite of the server keeps them. */
const PAGES = new Set(["typescript", "javascript", "dart"]);

export interface PlanOptions {
  to: string;
  out: string;
  /** What the project is called; its Python package gets this name. */
  name?: string;
  /** Also rewrite the web app when the new language cannot run in a browser. */
  pages?: boolean;
  /** Only these folders of the project. */
  only?: readonly string[];
  /** Packages of an earlier plan. They keep their files, their names and their places. */
  keep?: readonly WorkPackage[];
  /** Links that no import shows, each from the place that needs something to the one that gives it. */
  links?: readonly { from: string; to: string }[];
}

/**
 * Plans the whole project, also when only some folders are rewritten now. So a file has the same name and place whichever
 * folder comes first, and a folder that is added later finds the finished ones.
 */
export function planRewrite(project: Project, o: PlanOptions): RewritePlan {
  const { keep = [] } = o;
  const stays: RewritePlan["stays"] = [];
  const windows = project.parts.filter((p) => p.kind === "web" || p.kind === "desktop" || p.kind === "mobile");
  const apps = windows.filter((p) => !project.parts.some((q) => q !== p && q.dir === p.dir && q.kind === "service"));
  const keepsPages = o.pages !== true && !PAGES.has(o.to);
  const draws = (f: SourceFile): boolean => /\.(?:tsx|jsx|vue|svelte|astro)$/.test(f.path);
  const scripts = scriptsOfPages(project.files, project.files.filter((f) => (draws(f) || f.page === true) && windows.some((a) => a.dir === "" || within(a.dir, f.path))));
  /** Folders with nothing but pages and their scripts: whoever names one means the scripts. */
  const asked = (o.only ?? []).filter((dir) => project.files.every((f) => !within(dir, f.path) || draws(f) || scripts.has(f.path)));
  const kept = (f: SourceFile): string | undefined => {
    if (f.language === o.to) return `already ${o.to}`;
    if (!keepsPages) return undefined;
    if (draws(f)) return "draws pages in the browser";
    if (scripts.has(f.path) && !asked.some((dir) => within(dir, f.path))) return "only the pages load these scripts";
    const app = apps.find((a) => a.dir === "" || f.path.startsWith(`${a.dir}/`));
    // A project folder of its own holds the pages; one below another server project may not.
    return app !== undefined && app.dir !== "" ? `part of the ${app.kind} app ${app.name}` : undefined;
  };
  const reasons = new Map<string, string[]>();
  const all = mainLast(project.files.filter((f) => {
    // An empty `__init__.py` has nothing that another language would need.
    if (f.lines === 0) return false;
    const why = kept(f);
    if (why !== undefined) push(reasons, why, f.path);
    return why === undefined;
  }));
  const whole = grouped(all, keep);
  const { layout, startOf } = createLayout(o, all, project.parts, keep);
  const ids = named(whole);
  const { groups, services } = serviceByService(o.only === undefined ? whole : chosen(whole, o.only), project.parts, o.links ?? []);
  const files = groups.filter((g) => !g.outline).flatMap((g) => g.files);
  const inPlan = new Set(files.map((f) => f.path));
  const outside = new Map(all.filter((f) => !inPlan.has(f.path)).map((f) => [f.path, { path: f.path, folder: f.home ?? f.path.split("/")[0]! }]));
  if (outside.size > 0) reasons.set("outside the folder you chose", [...outside.keys()]);
  for (const [why, paths] of reasons) stays.push({ path: commonDir(paths), files: paths.length, why });
  const order = new Map(groups.map((g, i) => [g, i]));
  const usedBy = new Map<Group, string[]>(groups.map((g) => [g, []]));
  for (const g of groups) for (const u of g.uses) usedBy.get(u)!.push(ids.get(g)!);
  // The test that loads the least says the most about a file.
  const testsOf = new Map<string, string[]>();
  for (const t of [...project.tests].sort((a, b) => a.uses.length - b.uses.length)) for (const u of t.uses) push(testsOf, u, t.path);
  const packages = groups.map((g, i): WorkPackage => {
    const needs = [...new Set(g.files.flatMap((f) => f.uses.flatMap((u) => outside.get(u) ?? [])))];
    const starts = g.outline ? [] : g.files.flatMap((f) => startOf(f.path));
    const optional = [...new Set(g.files.flatMap((f) => f.optional ?? []))].filter((n) => g.files.every((f) => !f.packages.includes(n) || f.optional?.includes(n) === true)).sort();
    return {
      id: ids.get(g)!,
      order: i + 1,
      wave: g.wave,
      part: g.outline ? "outline" : "code",
      language: mostly(g.files),
      files: g.files.map((f) => ({ path: f.path, lines: f.lines, to: layout(f) })),
      lines: g.files.reduce((n, f) => n + f.lines, 0),
      uses: [...g.uses].sort((a, b) => order.get(a)! - order.get(b)!).map((x) => ids.get(x)!),
      usedBy: usedBy.get(g)!,
      packages: [...new Set(g.files.flatMap((f) => f.packages))].sort(),
      tests: [...new Set(g.files.flatMap((f) => testsOf.get(f.path) ?? []))],
      ...(needs.length === 0 ? {} : { outside: needs }),
      ...(starts.length === 0 ? {} : { starts }),
      ...(optional.length === 0 ? {} : { optional }),
    };
  });
  const languages = new Map<string, { files: number; lines: number }>();
  for (const f of files) {
    const l = languages.get(f.language) ?? { files: 0, lines: 0 };
    languages.set(f.language, { files: l.files + 1, lines: l.lines + f.lines });
  }
  return {
    schema: "rewa.rewrite/1",
    to: o.to,
    out: o.out,
    ...(o.only === undefined ? {} : { folders: [...o.only] }),
    ...(services.length < 2 ? {} : { services: services.map((s) => ({ name: s.part.name, dir: s.part.dir, language: mostly(s.groups.flatMap((g) => g.files)), packages: s.groups.map((g) => ids.get(g)!) })) }),
    languages: [...languages].map(([id, l]) => ({ id, ...l })).sort((a, b) => b.lines - a.lines),
    parts: o.only === undefined ? project.parts : project.parts.filter((p) => o.only!.some((dir) => partsOf(dir, project.parts, files.filter((f) => within(dir, f.path))).includes(p))),
    packages,
    waves: Math.max(0, ...groups.map((g) => g.wave)),
    assets: project.assets,
    stays,
    leftOut: project.leftOut,
  };
}

/** What the folder that is rewritten ships. A program that begins in it may be declared above it, such as in the package.json beside `src`. */
function partsOf(only: string, parts: readonly Part[], files: readonly SourceFile[]): Part[] {
  const own = parts.filter((p) => p.dir === only || p.dir.startsWith(`${only}/`) || (p.file !== undefined && within(only, p.file)));
  if (own.length > 0 || !files.some((f) => f.starts)) return own;
  const above = parts.filter((p) => (p.kind === "command" || p.kind === "service") && (p.dir === "" || only.startsWith(`${p.dir}/`)));
  return above.filter((p) => !above.some((q) => q.dir.length > p.dir.length));
}

/** The scripts that pages load and nothing else in the project does: without the pages nobody needs them. */
function scriptsOfPages(files: readonly SourceFile[], pages: readonly SourceFile[]): Set<string> {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const loadedBy = (begins: readonly SourceFile[]): Set<string> => {
    const seen = new Set(begins.map((f) => f.path));
    for (const path of seen) for (const u of byPath.get(path)!.uses) if (byPath.has(u)) seen.add(u);
    return seen;
  };
  const byPages = loadedBy(pages);
  const byOthers = loadedBy(files.filter((f) => !byPages.has(f.path)));
  return new Set([...byPages].filter((p) => !byOthers.has(p)));
}

/** Programs in these languages find their parts by annotations: the file they begin in comes after the ones below it that no code names. */
function mainLast(files: SourceFile[]): SourceFile[] {
  const used = new Set(files.flatMap((f) => f.uses));
  const alone = files.filter((f) => !f.starts && !used.has(f.path));
  return files.map((f) => {
    if (!f.starts || !/^(?:java|kotlin|scala|csharp)$/.test(f.language)) return f;
    const dir = posix.dirname(f.path);
    const found = alone.filter((x) => dir === "." || x.path.startsWith(`${dir}/`)).map((x) => x.path);
    return { ...f, uses: [...new Set([...f.uses, ...found])] };
  });
}

const within = (dir: string, path: string): boolean => path === dir || path.startsWith(`${dir}/`);

/** The groups with a file in one of these folders and those of an earlier plan, in their order without the others. */
function chosen(groups: readonly Group[], folders: readonly string[]): Group[] {
  const out = new Set(groups.filter((g) => g.kept !== undefined || g.files.some((f) => folders.some((d) => within(d, f.path)))));
  // The declarations of a circle are of no use without all of its bodies.
  for (const g of out) for (const x of groups) if ((g.outline && x.uses.includes(g) && x.files.some((f) => g.files.includes(f))) || (x.outline && g.uses.includes(x))) out.add(x);
  for (const g of out) g.uses = g.uses.filter((u) => out.has(u));
  return ordered([...out]);
}

/**
 * The groups of a system with several programs, one program after the other: so each one is complete early and can take
 * the place of the old one. What another one calls comes first, and what several share comes before them.
 */
function serviceByService(groups: Group[], parts: readonly Part[], links: readonly { from: string; to: string }[]): { groups: Group[]; services: { part: Part; groups: Group[] }[] } {
  const begins = groups.flatMap((g) => g.files.filter((f) => f.starts));
  const owners = parts.filter((p) => (p.kind === "service" || p.kind === "command") && p.dir !== "").sort((a, b) => b.dir.length - a.dir.length);
  const ownerOf = (path: string): Part | undefined => owners.find((p) => within(p.dir, path));
  const dirs = new Set(begins.flatMap((f) => ownerOf(f.path)?.dir ?? []));
  if (dirs.size < 2) return { groups, services: [] };
  /** What belongs to no service, under a name that no folder has. */
  const SHARED = ".";
  const dirOf = (path: string): string => ((p) => (p !== undefined && dirs.has(p.dir) ? p.dir : SHARED))(ownerOf(path));
  const at = new Map(groups.map((g) => [g, dirOf(g.files[0]!.path)]));
  const needs = new Map<string, Set<string>>();
  for (const g of groups) for (const u of g.uses) needs.set(at.get(g)!, (needs.get(at.get(g)!) ?? new Set()).add(at.get(u)!));
  for (const l of links) if (dirOf(l.from) !== SHARED) needs.set(dirOf(l.from), (needs.get(dirOf(l.from)) ?? new Set()).add(dirOf(l.to)));
  const lines = (dir: string): number => groups.filter((g) => at.get(g) === dir).reduce((n, g) => n + g.files.reduce((m, f) => m + f.lines, 0), 0);
  const rings = circles([...new Set(at.values())].sort((a, b) => lines(a) - lines(b)), (d) => [...(needs.get(d) ?? [])].filter((x) => x !== d && [...at.values()].includes(x)));
  const rank = new Map(rings.flatMap((r, i) => r.map((d) => [d, i] as const)));
  const sorted = [...groups].sort((a, b) => rank.get(at.get(a)!)! - rank.get(at.get(b)!)! || a.wave - b.wave || (a.files[0]!.path < b.files[0]!.path ? -1 : 1));
  const order = [...new Set(sorted.map((g) => at.get(g)!))].filter((d) => d !== SHARED);
  return { groups: sorted, services: order.map((dir) => ({ part: owners.find((p) => p.dir === dir)!, groups: sorted.filter((g) => at.get(g) === dir) })) };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

interface Group {
  files: SourceFile[];
  wave: number;
  uses: Group[];
  outline: boolean;
  /** The packages of an earlier plan that it is made of: they stay as they are. */
  kept?: readonly WorkPackage[];
}

/** Packages of an earlier plan that are one group: each alone, or the declarations of a circle with its bodies. */
function families(keep: readonly WorkPackage[]): WorkPackage[][] {
  const outlines = keep.filter((p) => p.part === "outline");
  const out: WorkPackage[][] = [];
  const seen = new Set<WorkPackage>();
  for (const p of [...outlines, ...keep]) {
    if (seen.has(p)) continue;
    const bodies = p.part === "outline" ? keep.filter((q) => q.uses.includes(p.id)) : [];
    const family = p.part === "outline" ? [...outlines.filter((o) => bodies.some((b) => b.uses.includes(o.id))), ...bodies] : [p];
    for (const q of family) seen.add(q);
    out.push(family);
  }
  return out;
}

/** Files that use each other together, small neighbours of one wave together, everything after what it uses. */
function grouped(files: readonly SourceFile[], keep: readonly WorkPackage[]): Group[] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  let kept = families(keep).map((packages) => ({ packages, paths: [...new Set(packages.flatMap((p) => p.files.map((f) => f.path)))].filter((p) => byPath.has(p)) })).filter((k) => k.paths.length > 0);
  let rings: string[][];
  for (;;) {
    // The files of a kept group stand for one, under the name of the first.
    const first = new Map(kept.flatMap((k) => k.paths.map((p) => [p, k.paths[0]!] as const)));
    const members = new Map<string, string[]>();
    for (const f of files) push(members, first.get(f.path) ?? f.path, f.path);
    const found = circles([...members.keys()], (n) => [...new Set(members.get(n)!.flatMap((p) => byPath.get(p)!.uses.filter((u) => byPath.has(u)).map((u) => first.get(u) ?? u)))].filter((u) => u !== n));
    // When the original has changed, a kept group may have to wait for itself. Its files are planned anew then.
    const broken = new Set(found.filter((r) => r.length > 1).flat());
    rings = found.map((r) => r.flatMap((n) => members.get(n)!));
    if (!kept.some((k) => broken.has(k.paths[0]!))) break;
    kept = kept.filter((k) => !broken.has(k.paths[0]!));
  }
  const keptBy = new Map(kept.map((k) => [k.paths[0]!, k.packages]));
  const ringOf = new Map(rings.flatMap((r, i) => r.map((p) => [p, i] as const)));
  const waves: number[] = [];
  // `circles` lists a ring after all rings it uses.
  rings.forEach((ring, i) => {
    const below = ring.flatMap((p) => byPath.get(p)!.uses.filter((u) => byPath.has(u)).map((u) => ringOf.get(u)!)).filter((r) => r !== i);
    waves[i] = 1 + Math.max(0, ...below.map((r) => waves[r]!));
  });
  const size = (paths: readonly string[]): number => paths.reduce((n, p) => n + byPath.get(p)!.lines, 0);
  const open = new Map<string, string[][]>();
  const out: { paths: string[]; wave: number }[] = [];
  const order = rings.map((ring, i) => ({ ring: [...ring].sort(), wave: waves[i]! })).sort((a, b) => a.wave - b.wave || (a.ring[0]! < b.ring[0]! ? -1 : 1));
  for (const { ring, wave } of order) {
    if (ring.some((p) => keptBy.has(p))) {
      out.push({ paths: ring, wave });
      continue;
    }
    // Only files of one folder and one language: they are read and written together anyway.
    const key = `${wave}|${posix.dirname(ring[0]!)}|${byPath.get(ring[0]!)!.language}`;
    const near = open.get(key)?.find((paths) => size(paths) + size(ring) <= FULL);
    if (near !== undefined) {
      near.push(...ring);
      continue;
    }
    open.set(key, [...(open.get(key) ?? []), ring]);
    out.push({ paths: ring, wave });
  }
  return joined(out.map(({ paths }) => paths), byPath, keptBy);
}

/**
 * Small packages joined with one they use or that uses them, then all of them in order. Two packages
 * may be joined when no third one lies between them: the order stays free of circles.
 */
function joined(sets: string[][], byPath: ReadonlyMap<string, SourceFile>, keptBy: ReadonlyMap<string, readonly WorkPackage[]>): Group[] {
  const keptAt = new Map(sets.flatMap((s, i) => s.flatMap((p) => (keptBy.has(p) ? [[i, keptBy.get(p)!] as const] : []))));
  const size = new Map(sets.map((s, i) => [i, s.reduce((n, p) => n + byPath.get(p)!.lines, 0)]));
  const lines = (i: number): number => size.get(i)!;
  const dirs = sets.map((s) => posix.dirname(s[0]!).split("/"));
  const near = (a: number, b: number): number => {
    const [x, y] = [dirs[a]!, dirs[b]!];
    let n = 0;
    while (n < x.length && n < y.length && x[n] === y[n]) n++;
    return n / Math.max(x.length, y.length);
  };
  /** Packages by each folder they are in. */
  const inside = new Map<string, number[]>();
  dirs.forEach((d, i) => d.forEach((_, n) => push(inside, d.slice(0, n + 1).join("/"), i)));
  const parts = new Map<number, string[]>(sets.map((s, i) => [i, s]));
  const at = new Map(sets.flatMap((s, i) => s.map((p) => [p, i] as const)));
  const uses = new Map<number, Set<number>>();
  const usedBy = new Map<number, Set<number>>(sets.map((_, i) => [i, new Set<number>()]));
  for (const [i, s] of parts) {
    const to = new Set(s.flatMap((p) => byPath.get(p)!.uses.map((u) => at.get(u))).filter((x): x is number => x !== undefined && x !== i));
    uses.set(i, to);
    for (const t of to) usedBy.get(t)!.add(i);
  }
  /** Whether `to` can be reached from `from` over another package. */
  const around = (from: number, to: number): boolean => {
    const seen = new Set<number>();
    const walk = [...uses.get(from)!].filter((x) => x !== to);
    while (walk.length > 0) {
      const n = walk.pop()!;
      if (n === to) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      walk.push(...uses.get(n)!);
    }
    return false;
  };
  const merge = (keep: number, gone: number): void => {
    parts.get(keep)!.push(...parts.get(gone)!);
    parts.delete(gone);
    size.set(keep, lines(keep) + lines(gone));
    for (const [mine, theirs] of [[uses, usedBy], [usedBy, uses]] as const) {
      for (const x of mine.get(gone)!) {
        theirs.get(x)!.delete(gone);
        if (x !== keep) (mine.get(keep)!.add(x), theirs.get(x)!.add(keep));
      }
      mine.get(keep)!.delete(gone);
      mine.delete(gone);
    }
  };
  const CLOSE = 0.6;
  const small = [...parts.keys()].filter((i) => lines(i) < SMALL && !keptAt.has(i)).sort((a, b) => lines(a) - lines(b));
  for (const i of small) {
    const mine = parts.get(i);
    if (mine === undefined || lines(i) >= SMALL) continue;
    const linked = new Set([...uses.get(i)!, ...usedBy.get(i)!]);
    const around60 = inside.get(dirs[i]!.slice(0, Math.max(1, Math.ceil(dirs[i]!.length * CLOSE))).join("/")) ?? [];
    const best = [...new Set([...linked, ...around60])]
      .filter((j) => j !== i && parts.has(j) && !keptAt.has(j) && alike(byPath.get(parts.get(j)![0]!)!, byPath.get(mine[0]!)!) && (lines(j) + lines(i) <= FULL || lines(i) < TINY))
      .map((j) => ({ j, score: near(i, j) + (linked.has(j) ? 0.25 : 0) }))
      .filter((o) => o.score >= CLOSE)
      .sort((a, b) => b.score - a.score || lines(a.j) - lines(b.j))
      .find(({ j }) => !around(i, j) && !around(j, i));
    if (best !== undefined) merge(best.j, i);
  }
  const groups = new Map([...parts].map(([i, paths]) => [i, { files: [...paths].sort().map((p) => byPath.get(p)!), wave: 0, uses: [], outline: false, ...(keptAt.has(i) ? { kept: keptAt.get(i)! } : {}) } as Group]));
  for (const [i, g] of groups) g.uses = [...uses.get(i)!].map((u) => groups.get(u)!);
  const split = new Map([...groups.values()].map((g) => [g, outlined(g)]));
  const out = [...split.values()].flat();
  // Whoever uses files with an outline waits for their bodies.
  for (const g of out) g.uses = g.uses.flatMap((u) => ((parts) => (parts === undefined ? [u] : parts.filter((p) => !p.outline)))(split.get(u)));
  return ordered(out);
}

/** One agent can write both, and one run can compare them: they have the same language and the same module. */
const alike = (a: SourceFile, b: SourceFile): boolean => a.language === b.language && a.home === b.home;

/** Files of a circle that is too large for one agent: their declarations first, then the bodies side by side. */
function outlined(g: Group): Group[] {
  const lines = g.files.reduce((n, f) => n + f.lines, 0);
  if (g.kept !== undefined) {
    if (g.kept.length === 1) return [g];
    const part = (p: WorkPackage, uses: Group[]): Group => ({ files: g.files.filter((f) => p.files.some((x) => x.path === f.path)), wave: 0, uses, outline: p.part === "outline", kept: [p] });
    const outlines = g.kept.filter((p) => p.part === "outline").map((p) => part(p, g.uses));
    return [...outlines, ...g.kept.filter((p) => p.part === "code").map((p) => part(p, outlines))].filter((x) => x.files.length > 0);
  }
  if (g.files.length === 1 || lines <= RING) return [g];
  /** The files in their order, cut where the next one would be too much. */
  const cut = (most: number, fits: (a: SourceFile, b: SourceFile) => boolean): SourceFile[][] => {
    const out: SourceFile[][] = [];
    for (const f of g.files) {
      const last = out.at(-1);
      if (last !== undefined && fits(last[0]!, f) && last.reduce((n, x) => n + x.lines, f.lines) <= most) last.push(f);
      else out.push([f]);
    }
    return out;
  };
  const outlines = cut(OUTLINE, () => true).map((files): Group => ({ files, wave: 0, uses: g.uses, outline: true }));
  const bodies = cut(FULL, (a, b) => posix.dirname(a.path) === posix.dirname(b.path)).map((files): Group => ({ files, wave: 0, uses: outlines, outline: false }));
  return [...outlines, ...bodies];
}

/** Groups with the number of their wave, each after everything it uses. */
function ordered(groups: readonly Group[]): Group[] {
  const waves = new Map<Group, number>();
  const wave = (g: Group): number => {
    const known = waves.get(g);
    if (known !== undefined) return known;
    const n = 1 + Math.max(0, ...g.uses.map(wave));
    waves.set(g, n);
    return n;
  };
  for (const g of groups) g.wave = wave(g);
  return [...groups].sort((a, b) => a.wave - b.wave || (a.files[0]!.path < b.files[0]!.path ? -1 : 1));
}

/** Strongly connected parts of a graph, each after the ones it points to (Tarjan, without recursion). */
export function circles(nodes: readonly string[], next: (node: string) => readonly string[]): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[][] = [];
  for (const start of nodes) {
    if (index.has(start)) continue;
    const work: { node: string; edges: readonly string[]; at: number }[] = [];
    const enter = (node: string): void => {
      index.set(node, index.size);
      low.set(node, index.get(node)!);
      stack.push(node);
      on.add(node);
      work.push({ node, edges: next(node), at: 0 });
    };
    enter(start);
    while (work.length > 0) {
      const top = work.at(-1)!;
      if (top.at < top.edges.length) {
        const to = top.edges[top.at++]!;
        if (!index.has(to)) enter(to);
        else if (on.has(to)) low.set(top.node, Math.min(low.get(top.node)!, index.get(to)!));
        continue;
      }
      work.pop();
      const up = work.at(-1);
      if (up !== undefined) low.set(up.node, Math.min(low.get(up.node)!, low.get(top.node)!));
      if (low.get(top.node) !== index.get(top.node)) continue;
      const ring: string[] = [];
      for (let n = ""; n !== top.node; ) {
        n = stack.pop()!;
        on.delete(n);
        ring.push(n);
      }
      out.push(ring);
    }
  }
  return out;
}

function mostly(files: readonly SourceFile[]): string {
  const lines = new Map<string, number>();
  for (const f of files) lines.set(f.language, (lines.get(f.language) ?? 0) + f.lines);
  return [...lines].sort((a, b) => b[1] - a[1])[0]![0];
}

function commonDir(paths: readonly string[]): string {
  let dir = posix.dirname(paths[0]!);
  while (dir !== "." && !paths.every((p) => p.startsWith(`${dir}/`))) dir = posix.dirname(dir);
  return paths.length === 1 ? paths[0]! : dir;
}

const ENTRY = /^(?:index|mod|lib|main|__init__|__main__|program|app)$/i;
export const slug = (s: string): string => s.replace(/([a-z\d])([A-Z])/g, "$1-$2").replace(/[^A-Za-z\d]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "code";
const stem = (path: string): string => posix.basename(path).replace(/\.\w+$/, "");
/** Folders that only say where code is. */
const PLAIN = /^(?:src|lib|app|main|java|kotlin|scala|python|packages|pkg|internal|source|sources|com|org|net|io)$/i;

/** Short names: the file for one file, the folder for several, with more folders in front where two are the same. */
function named(groups: readonly Group[]): Map<Group, string> {
  // Folders that all files are in tell nothing apart, except the last one: it names the files directly in it.
  const shared = commonPackage(groups.flatMap((g) => g.files.map((f) => posix.dirname(f.path).split("/")))).slice(0, -1).join("/");
  const folders = (path: string): string[] =>
    posix.dirname(shared !== "" && path.startsWith(`${shared}/`) ? path.slice(shared.length + 1) : path).split("/").filter((d) => d !== "." && !PLAIN.test(d)).map((d) => (/^[A-Z]\w*(?:\.[A-Z]\w*)+$/.test(d) ? d.split(".").at(-1)! : d));
  const largest = (g: Group): string => stem([...g.files].sort((a, b) => b.lines - a.lines)[0]!.path);
  // From the last part of a name to the first: file, folder, folder above.
  const parts = groups.map((g): string[] => {
    if (g.outline) return ["outline", ...folders(`${commonDir(g.files.map((f) => f.path))}/x`).reverse()];
    if (g.files.length === 1) return [stem(g.files[0]!.path), ...folders(g.files[0]!.path).reverse()];
    const above = folders(`${commonDir(g.files.map((f) => f.path))}/x`).reverse();
    return above.length === 0 ? [largest(g)] : above;
  });
  const out = new Map<Group, string>();
  const name = (i: number, n: number): string => slug(parts[i]!.slice(0, n).reverse().join("-"));
  /** How many groups have a name when each takes `n` parts. */
  const counts = Array.from({ length: Math.max(2, ...parts.map((p) => p.length)) + 1 }, (_, n) => {
    const count = new Map<string, number>();
    parts.forEach((_, i) => count.set(name(i, n), (count.get(name(i, n)) ?? 0) + 1));
    return count;
  });
  const taken = new Set<string>(groups.flatMap((g) => g.kept?.map((p) => p.id) ?? []));
  groups.forEach((g, i) => {
    if (g.kept !== undefined) return void out.set(g, g.kept[0]!.id);
    let n = g.outline || (g.files.length === 1 && ENTRY.test(parts[i]![0]!)) ? 2 : 1;
    while (n < parts[i]!.length && counts[n]!.get(name(i, n))! > 1) n++;
    let id = name(i, n);
    if (taken.has(id) && g.files.length > 1) id = slug(`${id}-${largest(g)}`);
    const base = id;
    for (let k = 2; taken.has(id); k++) id = `${base}-${k}`;
    taken.add(id);
    out.set(g, id);
  });
  return out;
}

// ---------------------------------------------------------------------------
// Where the new files go

type Layout = (f: SourceFile) => string;

/** The usual place of a file in a project of the new language, under the same names, and of the commands that call a function of a file. */
function createLayout(o: PlanOptions, files: readonly SourceFile[], parts: readonly Part[], keep: readonly WorkPackage[]): { layout: Layout; startOf: (path: string) => NonNullable<WorkPackage["starts"]> } {
  const { to } = o;
  const tops = [...new Set(parts.map((p) => p.dir))].sort((a, b) => b.length - a.length);
  const several = tops.filter((r) => r !== "").length > 1;
  const { starts, commands, main } = programs(files, parts, o.name);
  /** Folder names below the source folder, then the name of the file. */
  const place = (f: SourceFile): { dirs: string[]; name: string; root: string } => {
    const root = tops.find((r) => r !== "" && f.path.startsWith(`${r}/`)) ?? "";
    let parts = (root === "" ? f.path : f.path.slice(root.length + 1)).replace(/(\.\w+)+$/, (end) => (/^\.\w+$/.test(end) ? "" : end.replace(/\.\w+$/, "").replaceAll(".", "-"))).split("/");
    parts = parts.join("/").replace(/^(?:src\/main\/(?:java|kotlin|scala)|src|lib|app|source|sources)\/(?=.)/i, "").split("/");
    // REWA and most tools leave out what lies in a folder of these names.
    const dirs = [...(several && root !== "" ? [root.split("/").at(-1)!] : []), ...parts.slice(0, -1)].map((d) => (!FILLED.test(d) ? d : /^bin$/i.test(d) ? "commands" : `${d}code`));
    return { dirs, name: parts.at(-1)!, root };
  };
  const pack = commonPackage(files.map((f) => place(f).dirs));
  /** Folders every file is in say nothing in the new project; Java and Kotlin name their package after them. */
  const inner = (f: SourceFile): { dirs: string[]; name: string } => {
    const { dirs, name } = place(f);
    return { dirs: to === "java" || to === "kotlin" ? dirs : dirs.slice(pack.length), name };
  };
  // Go has no packages that import each other: folders that do become one package.
  const together = to === "go" ? foldersTogether(files.filter((f) => !starts.has(f.path)), (f) => inner(f).dirs.join("/")) : new Map<string, string>();
  /** A header of a C file with the same name: both become one file. */
  const code = new Map(files.filter((f) => /\.(?:c|cc|cpp|cxx|mm?)$/i.test(f.path)).map((f) => [f.path.replace(/\.\w+$/, ""), f]));
  const twin = (f: SourceFile): SourceFile | undefined => (to === "c" || to === "cpp" || !/\.h\w*$/i.test(f.path) ? undefined : code.get(f.path.replace(/\.\w+$/, "")));
  const seen = new Map<string, string>();
  const key = (p: string): string => (to === "rust" ? p.replace(/\/mod\.rs$/, ".rs") : p).toLowerCase();
  const made = new Map<string, string>();
  for (const f of keep.flatMap((p) => p.files)) {
    made.set(f.path, f.to);
    seen.set(key(posix.relative(o.out, f.to)), f.path);
  }
  /** The first of these paths that no other file has. Rust takes `router.rs` and `router/mod.rs` for the same module. */
  const once = (f: SourceFile, ...paths: string[]): string => {
    const [path = ""] = paths;
    const end = posix.extname(f.path).slice(1) || "2";
    const free = [...paths, path.replace(/(\.\w+)$/, `_${end}$1`), ...Array.from({ length: 50 }, (_, i) => path.replace(/(\.\w+)$/, `_${i + 2}$1`))].find((p) => (seen.get(key(p)) ?? f.path) === f.path) ?? path;
    seen.set(key(free), f.path);
    return free;
  };
  const snake = (s: string): string => notWord(inCase(slug(s), "snake"), WORDS[to] ?? "");
  const pascal = (s: string): string => inCase(slug(s), "pascal");
  const layout: Layout = (f) => {
    const known = made.get(f.path);
    if (known !== undefined) return known;
    const other = twin(f);
    if (other !== undefined) return layout(other);
    const { dirs, name } = inner(f);
    const entry = ROOT_FILE.test(name);
    /** The program that begins in this file: it gets the place where the tools of the new language look for one. */
    const begins = starts.get(f.path);
    const only = begins !== undefined && begins === main;
    const below = (case_: (s: string) => string, end: string, ...top: string[]): string => posix.join(...top, ...dirs.map(case_), `${case_(name)}${end}`);
    let path: string;
    switch (to) {
      case "rust":
        if (begins !== undefined) path = only ? "src/main.rs" : posix.join("src/bin", `${snake(begins)}.rs`);
        else path = !entry ? below(snake, ".rs", "src") : dirs.length === 0 ? "src/lib.rs" : posix.join("src", ...dirs.map(snake), "mod.rs");
        break;
      case "go": {
        if (begins !== undefined) {
          path = posix.join("cmd", slug(begins), "main.go");
          break;
        }
        const file = entry && dirs.length > 0 ? dirs.at(-1)! : name;
        const home = together.get(dirs.join("/"));
        const below = home === undefined || home === dirs.join("/") ? [] : dirs.slice(home === "" ? 0 : home.split("/").length);
        const folder = home === undefined ? dirs : home === "" ? [] : home.split("/");
        path = posix.join(...folder.map((d) => goPackage(inCase(slug(d), "snake").replaceAll("_", ""))), `${[...below, ...(entry && below.length > 0 ? [] : [file])].map(snake).join("_")}.go`);
        // The Go tool reads these endings: tests, and code for one system only.
        path = path.replace(/_(test|windows|linux|darwin|amd64|arm64|js|wasm|unix)\.go$/, "_$1_code.go");
        break;
      }
      case "typescript":
        path = posix.join("src", ...dirs, `${name.replace(/^__init__$/, "index").replace(/^__main__$/, "main")}.ts${f.path.endsWith("x") ? "x" : ""}`);
        break;
      case "python":
        // One package around all files: they import each other as `from .other import name`.
        path = below(snake, ".py", snake(o.name ?? "app"));
        if (begins === undefined) path = path.replace(/\/index\.py$/, "/__init__.py");
        else if (only) path = posix.join(snake(o.name ?? "app"), "__main__.py");
        break;
      case "java":
      case "kotlin": {
        const own = dirs.slice(pack.length).map((d) => notWord(inCase(slug(d), "snake").replaceAll("_", ""), WORDS[to]!));
        path = posix.join("src/main", to, ...pack, ...own, `${pascal(entry && dirs.length > 0 ? dirs.at(-1)! : name)}.${to === "java" ? "java" : "kt"}`);
        break;
      }
      case "csharp":
        path = begins !== undefined && only ? "src/Program.cs" : below(pascal, ".cs", "src");
        break;
      case "php":
        path = begins === undefined ? below(pascal, ".php", "src") : posix.join("bin", `${slug(begins)}.php`);
        break;
      case "ruby":
        path = begins === undefined ? below(snake, ".rb", "lib") : posix.join("bin", `${snake(begins)}.rb`);
        break;
      case "dart":
        path = begins === undefined ? below(snake, ".dart", "lib", "src") : posix.join("bin", `${snake(begins)}.dart`);
        break;
      case "cpp":
        path = below(snake, /\.h\w*$/.test(f.path) ? ".hpp" : ".cpp", "src");
        break;
      case "c":
        path = below(snake, /\.h\w*$/.test(f.path) ? ".h" : ".c", "src");
        break;
      default:
        path = posix.join("src", ...dirs, name);
    }
    const plain = entry ? path.replace(/[^/]+(\.\w+)$/, `${snake(name)}$1`) : path;
    const result = posix.join(o.out, once(f, path, plain));
    made.set(f.path, result);
    return result;
  };
  /** Where a command begins that only calls a function of another file. */
  const place_ = (name: string): string => {
    const only = name === main;
    switch (to) {
      case "rust":
        return only ? "src/main.rs" : `src/bin/${snake(name)}.rs`;
      case "go":
        return `cmd/${slug(name)}/main.go`;
      case "python":
        return posix.join(snake(o.name ?? "app"), only ? "__main__.py" : `${snake(name)}_main.py`);
      case "java":
      case "kotlin":
        return posix.join("src/main", to, ...pack, `${pascal(name)}Main.${to === "java" ? "java" : "kt"}`);
      case "csharp":
        return only ? "src/Program.cs" : `src/${pascal(name)}Program.cs`;
      case "php":
        return `bin/${slug(name)}.php`;
      case "ruby":
      case "dart":
        return `bin/${snake(name)}.${to === "ruby" ? "rb" : "dart"}`;
      default:
        return `src/${only ? "main" : `${snake(name)}_main`}.${{ typescript: "ts", cpp: "cpp", c: "c" }[to] ?? to}`;
    }
  };
  const kept = keep.flatMap((p) => p.starts ?? []);
  const startOf = (path: string): NonNullable<WorkPackage["starts"]> =>
    commands.filter((c) => c.file === path).map((c) => kept.find((k) => k.name === c.name && k.from === path) ?? { name: c.name, from: path, calls: c.calls, to: posix.join(o.out, once({ path: `${path}#${c.name}` } as SourceFile, place_(c.name))) });
  return { layout, startOf };
}

/** Words that cannot name a module or a package of the language. */
const WORDS: Partial<Record<string, string>> = {
  // `lib` and `main` are the two roots of a package, `bin` is the folder of its programs.
  rust: "as async await bin box break const continue crate do dyn else enum extern false final fn for gen if impl in let lib loop macro main match mod move mut priv pub ref return self static struct super trait true try type typeof unsafe unsized use virtual where while yield",
  python: "and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try type while with yield",
  java: "abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null",
  kotlin: "as break class continue do else false for fun if in interface is null object package return super this throw true try typealias typeof val var when while",
};

/** A name Go takes for a package: keywords get an `s`, a folder called `test` would hide its files. */
const goPackage = (name: string): string =>
  /^(?:break|case|chan|const|continue|default|defer|else|fallthrough|for|func|go|goto|if|import|interface|map|package|range|return|select|struct|switch|type|var|main|test)$/.test(name) ? `${name}s` : name;

/** Folders that tools fill. */
const FILLED = /^(?:node_modules|dist|build|out|target|vendor|coverage|bin|obj|venv)$/i;

/** Files that stand for their folder. */
const ROOT_FILE = /^(?:index|mod|lib|main|__init__|__main__)$/i;

interface Programs {
  /** The files in which a program begins, each with a name for it: the one the project lists, else the one of the file. */
  starts: Map<string, string>;
  /** Commands that are a function of a file. */
  commands: { name: string; file: string; calls: string }[];
  /** The one that users get under the name of the project: the only one, the only one it lists, or the one that is called like it. */
  main?: string;
}

function programs(files: readonly SourceFile[], parts: readonly Part[], project = ""): Programs {
  const commands = parts.flatMap(({ name, file, calls }) => (calls === undefined || !files.some((f) => f.path === file) ? [] : [{ name, file: file!, calls }]));
  const named = parts.filter((p) => p.kind === "command" && p.file !== undefined && /lists it/.test(p.why));
  const starts = files.filter((f) => f.starts);
  const listedMain = named.length === 1 ? named[0] : (named.find((p) => slug(p.name) === slug(project)) ?? undefined);
  const own = starts.filter((f) => /^(?:src\/)?main\.(?:rs|go)$/.test(f.path) || (/(?:^|\/)__main__\.py$/.test(f.path) && /^(?:src\/)?([^/]+)\/__main__\.py$/.exec(f.path)?.[1] === inCase(slug(project), "snake")));
  const mainFile = listedMain !== undefined ? (listedMain.calls === undefined ? listedMain.file : undefined) : starts.length + commands.length === 1 ? starts[0]?.path : own.length === 1 ? own[0]!.path : undefined;
  const mainCommand = listedMain?.calls === undefined ? (listedMain === undefined && starts.length === 0 && commands.length === 1 ? commands[0]!.name : undefined) : listedMain.name;
  const out = new Map<string, string>();
  // The program under the name of the project keeps it for itself.
  const taken = new Set([...commands.map((c) => slug(c.name)), ...(mainFile === undefined && mainCommand === undefined ? [] : [slug(project)])]);
  for (const f of starts) {
    const inside = (dir: string): boolean => dir === "" || f.path.startsWith(`${dir}/`);
    const listed = parts.filter((p) => p.kind === "command" && inside(p.dir));
    const own = stem(f.path);
    const folder = posix.basename(posix.dirname(f.path));
    // The one program of a service is called like the service.
    const [near] = parts.filter((p) => (p.kind === "service" || p.kind === "command") && p.dir !== "" && inside(p.dir)).sort((a, b) => b.dir.length - a.dir.length);
    const alone = near !== undefined && starts.filter((x) => within(near.dir, x.path)).length === 1 && parts.filter((p) => p.dir === near.dir && (p.kind === "service" || p.kind === "command")).length === 1;
    const base = alone && starts.length > 1 ? near.name : listed.length === 1 && starts.filter((x) => listed[0]!.dir === "" || x.path.startsWith(`${listed[0]!.dir}/`)).length === 1 ? listed[0]!.name : !ENTRY.test(own) ? own : folder !== "." && !PLAIN.test(folder) ? folder : "app";
    const said = named.find((p) => p.file === f.path)?.name ?? base;
    let name = said;
    for (let n = 2; [...out.values()].includes(name) || (f.path !== mainFile && taken.has(slug(name))); n++) name = `${said}-${n}`;
    out.set(f.path, name);
  }
  const main = mainCommand ?? (mainFile === undefined ? undefined : out.get(mainFile));
  return { starts: out, commands, ...(main === undefined ? {} : { main }) };
}

/** `com/acme/app`, when every file is below it. */
function commonPackage(dirs: readonly string[][]): string[] {
  const [first = []] = dirs;
  let n = 0;
  while (n < first.length && dirs.every((d) => d[n] === first[n])) n++;
  return first.slice(0, n);
}

/** Folders that use each other, with the one that takes the files of all of them. */
function foldersTogether(files: readonly SourceFile[], dir: (f: SourceFile) => string): Map<string, string> {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const own = new Map(files.map((f) => [f, dir(f)]));
  const out = new Map<string, string>();
  const home = (f: SourceFile): string => out.get(own.get(f)!) ?? own.get(f)!;
  // Files that move into another folder can close a circle there, so look again until none is left.
  for (;;) {
    const uses = new Map<string, Set<string>>(files.map((f) => [home(f), new Set<string>()]));
    for (const f of files) for (const u of f.uses) if (byPath.has(u)) uses.get(home(f))!.add(home(byPath.get(u)!));
    const rings = circles([...uses.keys()], (d) => [...uses.get(d)!].filter((x) => x !== d)).filter((ring) => ring.length > 1);
    if (rings.length === 0) return out;
    const tops = new Map<string, string>();
    for (const ring of rings) {
      const first = [...ring].sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0]!;
      const top = ring.every((d) => d === first || first === "" || d.startsWith(`${first}/`)) ? first : commonPackage(ring.map((d) => d.split("/"))).join("/");
      for (const d of ring) tops.set(d, top);
    }
    for (const f of files) if (tops.has(home(f))) out.set(own.get(f)!, tops.get(home(f))!);
  }
}
