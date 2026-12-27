// `rewrite start`: reads the project once, plans its packages, finds the
// functions REWA can call and creates the empty project of the new language.

import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import type { DefaultRegistry } from "../adapters/index.js";
import { filesUnder } from "../adapters/lang/kit.js";
import { ToolchainMissingError, type ToolchainResult, pairName } from "../adapters/registry.js";
import type { AuditLog } from "../audit.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import type { ProgressLine } from "../toolkit-cli/gate-progress.js";
import { languageName } from "../toolkit-cli/languages.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { closest } from "../toolkit-cli/suggest.js";
import { type Answer, command, count, few, here, paragraphs } from "./answer.js";
import { howToInstall, notInstalled } from "./libraries.js";
import { howToWrite, partChecks } from "./parts.js";
import { planRewrite } from "./plan.js";
import { ownership } from "./port.js";
import { type Project, scanProject } from "./scan.js";
import { HOME, type Plan, type Rewrite, newState, openRewrite, readJson, readState, writeJson } from "./state.js";
import { TARGETS, projectName } from "./targets.js";
import { type Declared, type Found, assignUnits, declarations, findUnits, readable } from "./units.js";

export interface StartArgs {
  to: string;
  repo?: string;
  out?: string;
  only?: string;
  pages?: boolean;
  /** Accepts files in the output folder that are not part of the plan. */
  continue?: boolean;
  /** Starts over; what was written stays. */
  again?: boolean;
  approve?: boolean;
}

/** Above this size a rewrite takes agents many days, so one part comes first. */
const LARGE = 60_000;
/** Time `start` gives to the declarations; the ones that are left are read for the first brief of their package. */
const DECLARE_MS = 20_000;

export async function start(ctx: CommandContext, args: StartArgs, line: ProgressLine): Promise<Answer> {
  const registry = ctx.registry();
  const root = resolve(ctx.cwd, args.repo ?? ".");
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new CliStop(2, `there is no folder ${root}`);
  const to = languageOf(registry, args.to);
  const dir = join(root, HOME);
  if (existsSync(join(dir, "plan.json")) && args.again !== true) throw openAlready(ctx, root);
  const out = fromRoot(root, args.out ?? to);
  if (out === "" || isAbsolute(out)) throw new CliStop(2, "the rewrite needs a folder of its own beside or below the original: choose another --out");
  const only = args.only === undefined ? undefined : fromRoot(root, args.only);
  if (only !== undefined && (only === "" || only.startsWith("..") || !existsSync(join(root, only)))) throw new CliStop(2, `--only has to be a folder of the project: ${args.only}`);

  line.say("Reading the project ...");
  // The folder of a rewrite that was open before holds no original either.
  const project = scanProject(root, [out, ...(existsSync(join(dir, "plan.json")) ? [readJson<Plan>(join(dir, "plan.json")).out] : [])]);
  const called = project.parts.find((p) => p.dir === (only ?? "") && p.name !== "the project")?.name ?? basename(only ?? root);
  const name = projectName(to, called);
  const made = planRewrite(project, { to, out, name, ...(args.pages === true ? { pages: true } : {}), ...(only === undefined ? {} : { only }) });
  const begins = new Set(project.files.filter((f) => f.starts).map((f) => f.path));
  const programs = made.packages.flatMap((p) => p.files).filter((f) => begins.has(f.path)).map((f) => posix.relative(out, f.to));
  const plan: Plan = { ...made, name, programs, parts: made.parts.map((p) => (p.name === "the project" ? { ...p, name: called } : p)), unread: [], ...(only === undefined ? {} : { only }) };
  if (plan.packages.length === 0) throw new CliStop(2, nothingToDo(plan, only ?? root, to));
  const port = join(root, out);
  const r: Rewrite = { root, dir, port, plan };
  const skeleton = Object.keys(TARGETS[to]!.files?.({ name, root, version: "", program: false, programs, service: false }) ?? {});
  const foreign = args.continue === true || args.again === true ? [] : foreignFiles(r, skeleton);
  if (foreign.length > 0) throw new CliStop(2, `${here(ctx, r, out)} holds files that are not part of this rewrite: ${few(foreign)}. Choose another folder with --out, or keep them there with --continue.`);

  const lines = plan.languages.reduce((n, l) => n + l.lines, 0);
  const large = lines > LARGE && only === undefined;
  // One part of a large project comes first, so its functions are read then, and those of the others never.
  if (!large) line.say(`Finding the functions of ${count(plan.packages.length, "package")} ...`);
  const found: Found = large ? { units: [], uncalled: [], unread: [] } : await findUnits(registry, root, to, plan.packages, { approved: args.approve === true, ...(only === undefined ? {} : { from: only }) });
  plan.unread = found.unread;
  if (!large) assignUnits(plan, root, found, plan.packages.filter((p) => !found.unread.some((u) => u.language === p.language)));
  const [tools, libraries] = await Promise.all([toolchains(registry, plan), notInstalled(root, plan.packages)]);

  // From here on something is written. The plan comes last: until it is there, no rewrite is open.
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(root, ".rewa", ".gitignore"))) writeFileSync(join(root, ".rewa", ".gitignore"), "*\n");
  for (const old of ["plan.json", "state.json", "units.json", "briefs", "good", "checks"]) rmSync(join(dir, old), { recursive: true, force: true, maxRetries: 10 });
  const created = createProject(r, tools.version);
  writeJson(join(dir, "state.json"), Object.fromEntries(plan.packages.map((p) => [p.id, newState()])));
  const declared = large ? [] : await declareAll(registry, r, line, args.approve === true);
  writeJson(join(dir, "plan.json"), plan);
  line.end();
  return summary(ctx, r, project, { created, missing: tools.missing, libraries, declared, large, lines });
}

/** The id of a language that REWA can write a whole project in, from any way to name it. */
function languageOf(registry: DefaultRegistry, text: string): string {
  const known = Object.keys(TARGETS).filter((t) => registry.names().some((n) => n.endsWith(`->${t}`)));
  const id = pairName(`x->${text}`).slice(3);
  const found = known.find((t) => t === id || languageName(t).toLowerCase() === id);
  if (found !== undefined) return found;
  const near = closest(id, known);
  throw new CliStop(2, `REWA cannot write a project in ${JSON.stringify(text)}.${near === undefined ? "" : ` Did you mean ${near}?`} It can write: ${known.sort().join(", ")}.`);
}

const fromRoot = (root: string, path: string): string => relative(root, resolve(root, path)).replaceAll("\\", "/");

function openAlready(ctx: CommandContext, root: string): CliStop {
  const r = openRewrite(root, root);
  const done = Object.values(readState(r)).filter((s) => s.status === "passed" || s.status === "built").length;
  return new CliStop(2, `a rewrite in ${languageName(r.plan.to)} is open here already, ${done} of ${count(r.plan.packages.length, "package")} done. Go on with it: ${command(ctx, root, "status")}. To plan it anew, add --again: the files written so far stay.`);
}

function nothingToDo(plan: Plan, where: string, to: string): string {
  const stays = plan.stays.filter((s) => s.why !== "outside the folder you chose");
  if (stays.length === 0) return `there is no source file to rewrite in ${where}`;
  const pages = stays.some((s) => /pages|web app|desktop|mobile/.test(s.why));
  return `there is nothing to rewrite in ${languageName(to)}: ${stays.map((s) => `${s.path} (${count(s.files, "file")}) ${s.why}`).join("; ")}.${pages ? " --pages rewrites pages too." : ""}`;
}

/** Files in the output folder that neither a writer nor REWA would put there. */
function foreignFiles(r: Rewrite, skeleton: readonly string[]): string[] {
  if (!existsSync(r.port)) return [];
  const owner = ownership(r);
  return filesUnder(r.port, /./).filter((f) => owner(f) === undefined && !skeleton.includes(f) && !/(?:^|\/)(?:\.|(?:mod|lib)\.rs$|__init__\.py$)/.test(f));
}

/** Versions of the compiler of the new language, and what is missing for it and for the original. */
async function toolchains(registry: DefaultRegistry, plan: Plan): Promise<{ version: string; missing: ToolchainResult[] }> {
  const missing = new Map<string, ToolchainResult>();
  let version = "";
  // Nothing is compared here, so there is no run that would keep a record.
  const audit = { append: () => undefined } as unknown as AuditLog;
  await Promise.all(plan.languages.map(({ id }) => `${id}->${plan.to}`).filter((pair) => registry.has(pair)).map(async (pair) => {
    try {
      version ||= (await registry.checkToolchains(pair, { audit })).find((t) => t.adapter === "target")?.version ?? "";
    } catch (error) {
      if (!(error instanceof ToolchainMissingError)) throw error;
      for (const f of error.failures) missing.set(f.toolchain, f);
    }
  }));
  return { version, missing: [...missing.values()] };
}

/** Writes what a build needs and is not there yet. */
function createProject(r: Rewrite, version: string): string[] {
  const { name, programs } = r.plan;
  const kinds = new Set(r.plan.parts.map((p) => p.kind));
  const files = TARGETS[r.plan.to]!.files?.({ name, root: r.root, version, program: kinds.has("command") || programs.length > 0, programs, service: kinds.has("service") }) ?? {};
  mkdirSync(r.port, { recursive: true });
  return Object.entries(files).flatMap(([file, text]) => {
    const path = join(r.port, file);
    // Another project file with this ending does the same.
    if (existsSync(path) || (file.endsWith(".csproj") && filesUnder(r.port, /\.csproj$/).length > 0)) return [];
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
    return [posix.join(r.plan.out, file)];
  });
}

/** The declarations of as many packages as fit into the time, in the order they are written. */
export async function declareAll(registry: DefaultRegistry, r: Rewrite, line: ProgressLine, run: boolean, packages = r.plan.packages, most = DECLARE_MS): Promise<Declared[]> {
  const end = Date.now() + most;
  const out: Declared[] = [];
  const unread = packages.filter((p) => p.units !== undefined && p.units.length > 0 && !existsSync(join(r.dir, "briefs", `${p.id}.json`)));
  if (unread.length > 0) line.say(`Reading the declarations of ${count(unread.length, "package")} ...`);
  for (const p of unread) {
    if (Date.now() > end) break;
    try {
      out.push(...(await declarations(registry.get(`${p.language}->${r.plan.to}`), r, p, run, end)));
    } catch {
      // The brief of this package tries again and says why.
    }
  }
  return out;
}

interface Facts {
  created: readonly string[];
  missing: readonly ToolchainResult[];
  /** What the original loads and nobody has installed. */
  libraries: readonly string[];
  declared: readonly Declared[];
  large: boolean;
  lines: number;
}

/** What REWA does with the functions it found. It has not read the declarations of all of them when there are many. */
function whichCompared(units: number, read: number, compared: number): string {
  if (read < units) return "compares every one it can call with the port";
  if (compared === units) return `compares ${units === 1 ? "it" : "each of them"} with the port`;
  if (compared === 0) return `cannot call ${units === 1 ? "it" : "any of them"}, so it compiles the packages and the finished program is compared. Each brief says why`;
  return `compares the ${compared} it can call with the port. The briefs say why it cannot call the others`;
}

function summary(ctx: CommandContext, r: Rewrite, project: Project, f: Facts): Answer {
  const { plan } = r;
  const out = here(ctx, r, plan.out);
  const title = languageName(plan.to);
  const units = plan.packages.reduce((n, p) => n + (p.units?.length ?? 0), 0);
  const compared = f.declared.filter((d) => d.error === undefined).length;
  const compiled = compared === 0 ? 0 : plan.packages.filter((p) => p.units?.length === 0 && p.part === "code").length;
  const checks = partChecks(r);
  const missing = checks.filter((c) => c.kind !== undefined && !c.exists);
  const stays = plan.stays.filter((s) => s.why !== "outside the folder you chose");
  const copied = [...plan.assets.map((a) => `  ${a.dir === "." ? "the main folder" : `${a.dir}/`}   ${count(a.files, "file")}`), ...stays.map((s) => `  ${s.path}   ${count(s.files, "file")}, ${s.why}`)];
  const first = TARGETS[plan.to]!.first?.replaceAll("OUT", out);
  const next = f.large ? largeProject(ctx, r, project) : [`Next: ${command(ctx, r.root, "next")}`];
  const text = paragraphs(
    [
      `${plan.name} in ${title}: ${count(plan.packages.length, "package")}${plan.packages.length === 1 ? "." : ` in ${count(plan.waves, "wave")}. The packages of one wave can be written at the same time.`}`,
      `  ${plan.languages.map((l) => `${languageName(l.id)} ${count(l.files, "file")}, ${count(l.lines, "line")}`).join("; ")}`,
      ...(f.large ? [] : [
        ...(units === 0 ? [] : [`  REWA found ${count(units, "function")} and ${whichCompared(units, f.declared.length, compared)}.`]),
        ...(compiled === 0 ? [] : [`  ${count(compiled, "package has", "packages have")} no function to call: REWA compiles ${compiled === 1 ? "it" : "them"}, and the check of the finished program covers ${compiled === 1 ? "it" : "them"}.`]),
      ]),
    ],
    plan.unread.flatMap((u) => [`REWA cannot read the ${languageName(u.language)} functions now: ${u.why}`, `  ${readable(u.language)}The next brief or check looks again. Until then REWA only compiles these packages.`]),
    [
      ...f.missing.map((m) => `Missing on this computer: ${m.toolchain}. ${m.installHint}`),
      ...(f.libraries.length === 0 ? [] : [`Not installed: ${few(f.libraries, 8)}. REWA runs the original to compare it, so install its libraries before the first brief: ${howToInstall(r.root, plan.packages)}`]),
    ],
    copied.length === 0 ? [] : [`These stay as they are. Copy what the new program needs into ${out}/, unchanged:`, ...copied.slice(0, 8), ...(copied.length > 8 ? [`  and ${count(copied.length - 8, "more place")}: "leftOut", "stays" and "assets" in ${HOME}/plan.json`] : [])],
    [...new Set(plan.leftOut.map((l) => l.why))].map((why) => `Not rewritten: ${few(plan.leftOut.filter((l) => l.why === why).map((l) => l.path), 4)}. ${why[0]!.toUpperCase()}${why.slice(1)}.`),
    checks.length === 0 ? [] : [
      `At the end REWA compares the finished program with the original.${missing.length === 0 ? "" : " Write the missing files and record the original now, before anybody changes it:"}`,
      ...checks.map(({ part, kind, file, exists }) => `  ${part.name} (${part.kind}): ${kind === undefined ? "REWA has no check for it, so try it by hand" : `${file} is ${exists ? "there" : "missing"}`}`),
      ...missing.filter((c, i) => missing.findIndex((x) => x.kind === c.kind) === i).flatMap((c) => howToWrite(ctx, r, c.kind!, c.file!).map((l) => `  ${l}`)),
    ],
    [...(f.created.length === 0 ? [] : [`Created: ${f.created.map((c) => here(ctx, r, c)).join(", ")}`]), ...(first === undefined ? [] : [first])],
    next,
  );
  const json = {
    schema: "rewa.rewrite-start/1", name: plan.name, to: plan.to, out: plan.out, packages: plan.packages.length, waves: plan.waves, languages: plan.languages, functions: units,
    unread: plan.unread, missing: f.missing.map((m) => ({ toolchain: m.toolchain, hint: m.installHint })), notInstalled: f.libraries, stays, assets: plan.assets,
    parts: checks.map(({ part, kind, file, exists }) => ({ name: part.name, kind: part.kind, check: kind ?? null, file: file ?? null, exists })), created: f.created, next: next.at(-1)!.replace(/^Next: /, ""),
  };
  return { exitCode: 0, text, json };
}

/** The folder that each file is a part of: the one with a manifest of its own, or the first in which the paths of the others differ. */
function folderOf(project: Project): (path: string) => string | undefined {
  const dirs = project.parts.map((p) => p.dir).filter((d) => d !== "").sort((a, b) => b.length - a.length);
  const own = (path: string): string | undefined => dirs.find((d) => path.startsWith(`${d}/`));
  const rest = project.files.filter((f) => own(f.path) === undefined).map((f) => f.path.split("/").slice(0, -1));
  let same = 0;
  while (rest.length > 0 && rest.every((d) => d.length > same && d[same] === rest[0]![same])) same++;
  return (path) => own(path) ?? ((d) => (d.length > same + 1 ? d.slice(0, same + 1).join("/") : undefined))(path.split("/"));
}

/** What a project of many days gets instead of a list of packages: its parts, and the one to begin with. */
function largeProject(ctx: CommandContext, r: Rewrite, project: Project): string[] {
  const { plan } = r;
  const partOf = folderOf(project);
  const lines = new Map<string, number>();
  const used = new Map<string, Set<string>>();
  for (const f of project.files) {
    const own = partOf(f.path);
    if (own === undefined || f.language === plan.to) continue;
    lines.set(own, (lines.get(own) ?? 0) + f.lines);
    const others = used.get(own) ?? new Set();
    for (const u of f.uses) if (partOf(u) !== own) others.add(partOf(u) ?? "the rest");
    used.set(own, others);
  }
  const parts = [...lines].map(([part, n]) => ({ part, lines: n, uses: used.get(part)!.size })).sort((a, b) => b.lines - a.lines);
  // The first part should not wait for another one, and should be worth the work.
  const fits = parts.filter((p) => p.lines <= LARGE);
  const best = fits.find((p) => p.uses === 0) ?? fits[0];
  const again = (folder: string): string => command(ctx, r.root, `start --to ${plan.to} --only ${folder} --again`);
  if (best === undefined) return ["This is a large project: a rewrite of all of it is many days of work for coding agents, also for several at once. Begin with one folder of it.", `Next: ${again("<folder>")}`];
  return [
    "This is a large project: a rewrite of all of it is many days of work for coding agents, also for several at once. Begin with one part:",
    ...parts.slice(0, 12).map((p) => `  ${p.part}   ${count(p.lines, "line")}, uses ${p.uses === 0 ? "no other part" : count(p.uses, "other part")}`),
    ...(parts.length > 12 ? [`  and ${count(parts.length - 12, "smaller part")}`] : []),
    `${best.part} is a good first one: ${best.uses === 0 ? "it needs no other part" : "it is small enough"}. To rewrite everything nevertheless: ${command(ctx, r.root, "next")}`,
    `Next: ${again(best.part)}`,
  ];
}
