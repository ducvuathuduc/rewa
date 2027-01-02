// `rewrite start`: reads the project once, plans its packages, finds the
// functions REWA can call and creates the empty project of the new language.

import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import type { DefaultRegistry } from "../adapters/index.js";
import { filesUnder } from "../adapters/lang/kit.js";
import { ToolchainMissingError, type ToolchainResult, pairName } from "../adapters/registry.js";
import type { AuditLog } from "../audit.js";
import { rewaVersion } from "../rewa/app/record.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import type { ProgressLine } from "../toolkit-cli/gate-progress.js";
import { languageName } from "../toolkit-cli/languages.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { closest } from "../toolkit-cli/suggest.js";
import { type Answer, checkCommand, command, count, few, here, paragraphs } from "./answer.js";
import { howToInstall, notInstalled } from "./libraries.js";
import { filesOfRewa, howToWrite, partChecks, startOf } from "./parts.js";
import { planRewrite } from "./plan.js";
import { type LinkMap, aboutMap, findLinks, notYet } from "./links.js";
import { ownership } from "./port.js";
import { MAX_FILES, type Project, UNSHIPPED, scanProject } from "./scan.js";
import { HOME, MAX_ORIGINAL_BYTES, MAX_ORIGINAL_FILES, type OriginalRecord, type Plan, type PlannedPackage, type Rewrite, changeState, newState, openRewrite, readState, recordOriginal, writeJson } from "./state.js";
import { TARGETS, projectName } from "./targets.js";
import { type Declared, type Found, type Unread, addLacking, assignUnits, declarations, findLacking, findUnits, howMany, namesOf, readable } from "./units.js";

export interface StartArgs {
  to: string;
  repo?: string;
  out?: string;
  /** One folder of the project. In an open rewrite of some folders it is added to them. */
  only?: string;
  pages?: boolean;
  /** Accepts files in the output folder that are not part of the plan. */
  continue?: boolean;
  /** Starts over; what was written stays. */
  again?: boolean;
  approve?: boolean;
}

/** Above this size one part comes first: it shows what the others will need. */
const LARGE = 60_000;
/** Time `start` gives to the declarations; the ones that are left are read for the first brief of their package. */
const DECLARE_MS = 20_000;

export async function start(ctx: CommandContext, args: StartArgs, line: ProgressLine): Promise<Answer> {
  const registry = ctx.registry();
  const root = resolve(ctx.cwd, args.repo ?? ".");
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new CliStop(2, `there is no folder ${root}`);
  const to = languageOf(registry, args.to);
  const dir = join(root, HOME);
  const old = existsSync(join(dir, "plan.json")) ? openRewrite(root, root, ctx.product.cliName) : undefined;
  const only = args.only === undefined ? undefined : fromRoot(root, args.only);
  if (only !== undefined && (only.startsWith("..") || isAbsolute(only) || !existsSync(join(root, only)))) throw new CliStop(2, `--only has to be a folder of the project: ${args.only}`);
  // A plan for the whole project that nobody has begun with gives way to one for a folder.
  const unused = old !== undefined && only !== undefined && old.plan.to === to && old.plan.folders === undefined && Object.values(readState(old)).every((s) => s.status === "open");
  const open = args.again === true || unused ? undefined : old;
  const out = args.out === undefined && old?.plan.to === to ? old.plan.out : fromRoot(root, args.out ?? to);
  if (out === "" || isAbsolute(out)) throw new CliStop(2, "the rewrite needs a folder of its own beside or below the original: choose another --out");
  if (open !== undefined && only === undefined && open.plan.to === to && open.plan.out === out) return addFunctions(ctx, open, args.approve === true, line);
  // Another folder joins the open rewrite. Anything else would be a second one.
  if (open !== undefined && (only === undefined || open.plan.folders === undefined || open.plan.to !== to || open.plan.out !== out)) throw openAlready(ctx, open);
  // `--only .` is everything.
  const folders = only === undefined || only === "" ? undefined : [...new Set([...(open?.plan.folders ?? []), only])];

  line.say("Reading the project ...");
  // The folder of a rewrite that was open before holds no original either.
  const wanted = [...(only === undefined ? [] : [only]), ...(folders ?? []), ...(open?.plan.packages.flatMap((p) => p.files.map((f) => f.path)) ?? [])];
  const project = await scanProject(root, [out, ...(old === undefined ? [] : [old.plan.out]), ...filesOfRewa(root, old?.plan)], folders === undefined ? MAX_FILES : Infinity, wanted);
  const called = project.name ?? basename(root);
  const name = open?.plan.name ?? projectName(to, called);
  const map: LinkMap = { schema: "rewa.rewrite-map/1", links: findLinks(project), unknown: project.unknown ?? [] };
  const made = planRewrite(project, { to, out, name, links: map.links, ...(args.pages === true ? { pages: true } : {}), ...(folders === undefined ? {} : { only: folders }), ...(open === undefined ? {} : { keep: open.plan.packages }) });
  const begins = new Set(project.files.filter((f) => f.starts).map((f) => f.path));
  const programs = made.packages.flatMap((p) => [...p.files.filter((f) => begins.has(f.path)), ...(p.starts ?? [])]).map((f) => posix.relative(out, f.to));
  const plan: Plan = { ...made, name, rewa: rewaVersion(), programs, parts: made.parts.map((p) => (p.name === "the project" ? { ...p, name: called } : p)), unread: [] };
  const before = new Map(open?.plan.packages.map((p) => [p.id, p]));
  for (const p of plan.packages) keepFunctions(p, before.get(p.id));
  const added = plan.packages.filter((p) => !before.has(p.id));
  if (added.length === 0) throw new CliStop(2, open === undefined ? nothingToDo(plan, only ?? root, to) : `${only === "" ? "everything" : only} is part of this rewrite already, or there is nothing to rewrite in it. Go on with it: ${command(ctx, root, "status")}`);
  const port = join(root, out);
  const r: Rewrite = { root, dir, port, plan };
  const skeleton = Object.keys(TARGETS[to]!.files?.({ name, root, version: "", program: false, programs, service: false }) ?? {});
  const foreign = args.continue === true || old !== undefined ? [] : foreignFiles(r, skeleton);
  if (foreign.length > 0) throw new CliStop(2, `${here(ctx, r, out)} holds files that are not part of this rewrite: ${few(foreign)}. Choose another folder with --out, or keep them there with --continue.`);

  const lines = plan.languages.reduce((n, l) => n + l.lines, 0);
  const large = lines > LARGE && folders === undefined;
  // One part of a large project comes first, so its functions are read then, and those of the others never.
  if (!large) line.say(`Finding the functions of ${count(added.length, "package")} ...`);
  const found: Found = large ? { units: [], uncalled: [], unread: [], modules: new Map() } : await findUnits(registry, root, to, added, { approved: args.approve === true, from: sharedFolder(added), whole: folders === undefined, among: plan.packages });
  plan.unread = [...(open?.plan.unread ?? []), ...found.unread.map(({ packages: _, ...u }) => u)];
  if (!large) assignUnits(plan, root, found, added.filter((p) => !found.unread.some((u) => u.packages.includes(p.id))));
  const [tools, libraries, tried] = await Promise.all([toolchains(registry, plan), notInstalled(root, added), notInstalled(root, added, true)]);

  // From here on something is written. The plan comes last: until it is there, no rewrite is open.
  mkdirSync(dir, { recursive: true });
  if (!existsSync(join(root, ".rewa", ".gitignore"))) writeFileSync(join(root, ".rewa", ".gitignore"), "*\n");
  if (open === undefined) for (const old of ["plan.json", "state.json", "units.json", "briefs", "good", "checks"]) rmSync(join(dir, old), { recursive: true, force: true, maxRetries: 10 });
  const created = createProject(r, tools.version);
  const fresh = Object.fromEntries(added.map((p) => [p.id, newState()]));
  // Others may be at work in the folders that are open: what they store meanwhile stays.
  if (open !== undefined) await changeState(r, (state) => void Object.assign(state, fresh));
  else writeJson(join(dir, "state.json"), fresh);
  const declared = large ? [] : await declareAll(registry, r, line, args.approve === true, added);
  writeJson(join(dir, "map.json"), map);
  writeJson(join(dir, "plan.json"), plan);
  // The original as it is now is the baseline every check compares with.
  const original = open === undefined ? recordOriginal(r) : undefined;
  line.end();
  return summary(ctx, r, project, { created, missing: tools.missing, libraries, optional: tried.filter((n) => !libraries.includes(n)), declared, large, lines, added, map, ...(original === undefined ? {} : { original }), ...(open === undefined || only === undefined ? {} : { joined: only === "" ? "the rest of the project" : only }) });
}

/** Adds what this version of REWA finds and an older one did not. Everything that is written, checked and noted stays. */
async function addFunctions(ctx: CommandContext, r: Rewrite, approved: boolean, line: ProgressLine): Promise<Answer> {
  line.say("Looking for functions that the plan lacks ...");
  const lacking = await findLacking(ctx.registry(), r, r.plan.packages, approved);
  await addLacking(r, lacking);
  line.end();
  const names = namesOf(lacking);
  const packages = [...lacking.of.keys()];
  const about = { schema: "rewa.rewrite-start/1", name: r.plan.name, to: r.plan.to, out: r.plan.out, addedFunctions: names, packages: packages.map((p) => p.id) };
  if (names.length === 0) {
    const next = command(ctx, r.root, "status");
    const looked = lacking.all ? "The plan lacks no function that REWA finds now." : `REWA added no function, and could not look at all of the original${approved ? "" : ". Add --approve to let it load the files"}.`;
    return { exitCode: 0, text: paragraphs([`${looked} The rewrite in ${languageName(r.plan.to)} is open, ${doneIn(r)} of ${count(r.plan.packages.length, "package")} done.${howToAdd(ctx, r)} To plan it anew, add --again: the files written so far stay.`], [`Next: ${next}`]), json: { ...about, next } };
  }
  const state = readState(r);
  const written = packages.find((p) => state[p.id]!.status !== "open");
  const next = written === undefined ? command(ctx, r.root, "next") : checkCommand(ctx, r, written);
  return {
    exitCode: 0,
    text: paragraphs([`Added ${count(names.length, "function")} that the plan lacked: ${few(names, 12)}. ${packages.length === 1 ? "It belongs" : "They belong"} to ${few(packages.map((p) => p.id), 8)}.`, "What is written, checked and noted stays. The next check of these packages compares the new functions too."], [`Next: ${next}`]),
    json: { ...about, next },
  };
}

/** A package of the open plan keeps the functions that were found in it. */
function keepFunctions(p: PlannedPackage, before: PlannedPackage | undefined): void {
  if (before?.units !== undefined) p.units = before.units;
  if (before?.uncalled !== undefined) p.uncalled = before.uncalled;
  if (before?.module !== undefined) p.module = before.module;
}

/** The folder that holds every file of these packages, "" for the project. */
function sharedFolder(packages: readonly PlannedPackage[]): string {
  const [first = [], ...rest] = packages.flatMap((p) => p.files.map((f) => f.path.split("/").slice(0, -1)));
  let n = 0;
  while (n < first.length && rest.every((d) => d[n] === first[n])) n++;
  return first.slice(0, n).join("/");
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

const doneIn = (r: Rewrite): number => ((state) => r.plan.packages.filter((p) => /^(?:passed|built)$/.test(state[p.id]?.status ?? "")).length)(readState(r));

/** How an open rewrite of some folders gets another one. */
const howToAdd = (ctx: CommandContext, r: Rewrite): string => (({ to, folders }) => (folders === undefined ? "" : ` It has ${folders.length === 1 ? "one folder" : "these folders"} so far: ${few(folders)}. To add another one: ${command(ctx, r.root, `start --to ${to} --only <folder>`)}.`))(r.plan);

function openAlready(ctx: CommandContext, r: Rewrite): CliStop {
  const { to, packages } = r.plan;
  return new CliStop(2, `a rewrite in ${languageName(to)} is open here already, ${doneIn(r)} of ${count(packages.length, "package")} done. Go on with it: ${command(ctx, r.root, "status")}.${howToAdd(ctx, r)} To plan it anew, add --again: the files written so far stay.`);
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
  /** The same for what it goes on without. */
  optional: readonly string[];
  declared: readonly Declared[];
  large: boolean;
  lines: number;
  /** The packages that this command planned. */
  added: readonly PlannedPackage[];
  /** What it added to an open rewrite. */
  joined?: string;
  map: LinkMap;
  /** The digest of the original that a fresh start recorded. */
  original?: OriginalRecord;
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
  const units = f.added.reduce((n, p) => n + (p.units?.length ?? 0), 0);
  const compared = f.declared.filter((d) => d.error === undefined).length;
  const compiled = compared === 0 ? 0 : f.added.filter((p) => p.units?.length === 0 && p.part === "code").length;
  const checks = partChecks(r);
  const missing = checks.filter((c) => c.kind !== undefined && !c.exists);
  const stays = plan.stays.filter((s) => s.why !== "outside the folder you chose");
  const copied = [...plan.assets.map((a) => `  ${a.dir === "." ? "the main folder" : `${a.dir}/`}   ${count(a.files, "file")}`), ...stays.map((s) => `  ${s.path}   ${count(s.files, "file")}, ${s.why}`)];
  const first = TARGETS[plan.to]!.first?.replaceAll("OUT", out);
  const next = f.large ? largeProject(ctx, r, project) : [`Next: ${command(ctx, r.root, "next")}`];
  const text = paragraphs(
    [
      ...(f.joined === undefined ? [] : [`Added ${f.joined}: ${count(f.added.length, "package")}. What was written and checked before stays, ${doneIn(r)} of ${count(plan.packages.length, "package")} done.`]),
      `${plan.name} in ${title}${plan.folders === undefined ? "" : `, only ${few(plan.folders)}`}: ${count(plan.packages.length, "package")}${plan.packages.length === 1 ? "." : ` in ${count(plan.waves, "wave")}. The packages of one wave can be written at the same time.`}`,
      `  ${plan.languages.map((l) => `${languageName(l.id)} ${count(l.files, "file")}, ${count(l.lines, "line")}`).join("; ")}`,
      ...(f.large ? [] : [
        ...(units === 0 ? [] : [`  REWA found ${howMany(f.added)} and ${whichCompared(units, f.declared.length, compared)}.`]),
        ...(compiled === 0 ? [] : [`  ${count(compiled, "package has", "packages have")} no function to call: REWA compiles ${compiled === 1 ? "it" : "them"}, and the check of the finished program covers ${compiled === 1 ? "it" : "them"}.`]),
      ]),
    ],
    (plan.unread as Unread[]).flatMap((u) => [`REWA cannot read the ${languageName(u.language)} functions${u.dir === undefined ? "" : ` in ${u.dir}`} now: ${u.why}`, `  ${readable(u.language, u.why, u.dir)}The next brief or check looks again. Until then REWA only compiles these packages.`]),
    [
      ...f.missing.map((m) => `Missing on this computer: ${m.toolchain}. ${m.installHint}`),
      ...(f.libraries.length === 0 ? [] : [`Not installed: ${few(f.libraries, 8)}. REWA runs the original to compare it, so install its libraries before the first brief: ${howToInstall(r.root, plan.packages)}`]),
      ...(f.optional.length === 0 ? [] : [`Optional and not installed: ${few(f.optional, 8)}. The original behaves differently with ${f.optional.length === 1 ? "it" : "them"}. Install ${f.optional.length === 1 ? "it" : "them"} only when the port has to do the same as with ${f.optional.length === 1 ? "it" : "them"}.`]),
    ],
    copied.length === 0 ? [] : [`These stay as they are. Copy what the new program needs into ${out}/, unchanged:`, ...copied.slice(0, 8), ...(copied.length > 8 ? [`  and ${count(copied.length - 8, "more place")}: "leftOut", "stays" and "assets" in ${HOME}/plan.json`] : [])],
    [
      ...[...new Set(plan.leftOut.map((l) => l.why))].map((why) => `Not rewritten: ${few(plan.leftOut.filter((l) => l.why === why).map((l) => l.path), 4)}. ${why[0]!.toUpperCase()}${why.slice(1)}.`),
      ...(plan.leftOut.some((l) => l.why.startsWith(UNSHIPPED)) ? [`  To rewrite the code that users do not get too: ${command(ctx, r.root, `start --to ${plan.to} --only .`)}`] : []),
    ],
    checks.length === 0 ? [] : [
      `At the end REWA compares the finished program with the original.${missing.length === 0 ? "" : " Write the missing files and record the original now, before anybody changes it:"}`,
      ...checks.map(({ part, kind, file, exists }) => `  ${part.name} (${part.kind}): ${kind === undefined ? "REWA has no check for it, so try it by hand" : `${file} is ${exists ? "there" : "missing"}`}`),
      ...missing.filter((c, i) => missing.findIndex((x) => x.kind === c.kind) === i).flatMap((c) => howToWrite(ctx, r, c.kind!, c.file!).map((l) => `  ${l}`)),
      ...((plan.services ?? []).length < 2 ? [] : ["  Each file starts the port of its own program:", ...missing.flatMap((c) => ((port) => (port === undefined ? [] : [`    ${c.part.name}: ${port}`]))(startOf(r, c)))]),
    ],
    servicesOf(r),
    aboutMap(ctx, r, f.map),
    notYet(ctx, r, f.added),
    f.original === undefined || (!f.original.capped && f.original.skippedLarge === 0) ? [] : [
      ...(f.original.capped ? [`The original has more files than the digest covers: only the first ${MAX_ORIGINAL_FILES.toLocaleString("en-US")} were hashed.`] : []),
      ...(f.original.skippedLarge === 0 ? [] : [`${count(f.original.skippedLarge, "file")} larger than ${MAX_ORIGINAL_BYTES / 2 ** 20} MB ${f.original.skippedLarge === 1 ? "is" : "are"} not in the digest of the original.`]),
    ],
    [...(f.created.length === 0 ? [] : [`Created: ${f.created.map((c) => here(ctx, r, c)).join(", ")}`]), ...(first === undefined ? [] : [first])],
    next,
  );
  const json = {
    schema: "rewa.rewrite-start/1", name: plan.name, to: plan.to, out: plan.out, packages: plan.packages.length, waves: plan.waves, ...(plan.folders === undefined ? {} : { folders: plan.folders }), added: f.added.length, languages: plan.languages, functions: units,
    unread: plan.unread, missing: f.missing.map((m) => ({ toolchain: m.toolchain, hint: m.installHint })), notInstalled: f.libraries, optional: f.optional, stays, assets: plan.assets, links: f.map.links.length, unknown: f.map.unknown,
    parts: checks.map(({ part, kind, file, exists }) => ({ name: part.name, kind: part.kind, check: kind ?? null, file: file ?? null, exists })), created: f.created,
    ...(f.original === undefined ? {} : { original: { files: Object.keys(f.original.files).length, capped: f.original.capped, skippedLarge: f.original.skippedLarge } }),
    next: next.at(-1)!.replace(/^Next: /, ""),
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

/** How a system of several programs is replaced: one after the other. */
function servicesOf(r: Rewrite): string[] {
  const { services = [] } = r.plan;
  if (services.length === 0) return [];
  return [
    `${services.length} programs, one after the other: ${few(services.map((s) => `${s.name} (${languageName(s.language)}, ${count(s.packages.length, "package")})`), 12)}.`,
    "  When the packages of one are done, start its new program in place of the old one. The others stay as they are.",
  ];
}

interface Region {
  dir: string;
  lines: number;
  tests: number;
  /** Other parts whose code it uses. */
  uses: number;
}

/** The parts of a large project, the largest first. */
function regions(project: Project, to: string): Region[] {
  const partOf = folderOf(project);
  const lines = new Map<string, number>();
  const used = new Map<string, Set<string>>();
  for (const f of project.files) {
    const own = partOf(f.path);
    if (own === undefined || f.language === to) continue;
    lines.set(own, (lines.get(own) ?? 0) + f.lines);
    const others = used.get(own) ?? new Set();
    for (const u of f.uses) if (partOf(u) !== own) others.add(partOf(u) ?? "the rest");
    used.set(own, others);
  }
  const tests = new Map<string, number>();
  for (const t of project.tests) {
    const of = t.uses.map(partOf).find((p) => p !== undefined) ?? partOf(t.path);
    if (of !== undefined) tests.set(of, (tests.get(of) ?? 0) + 1);
  }
  return [...lines].map(([dir, n]) => ({ dir, lines: n, tests: tests.get(dir) ?? 0, uses: used.get(dir)!.size })).sort((a, b) => b.lines - a.lines);
}

/** Lines of a first part: enough to learn from, and done soon. */
const PILOT = { least: 500, most: 5_000 };

/** The part to begin with: it waits for no other one, is small and has many tests. */
function firstRegion(all: readonly Region[]): Region | undefined {
  const fits = all.filter((p) => p.lines >= PILOT.least && p.lines <= LARGE);
  const small = fits.filter((p) => p.uses === 0 && p.lines <= PILOT.most);
  if (small.length > 0) return small.sort((a, b) => b.tests / b.lines - a.tests / a.lines || a.lines - b.lines)[0];
  return fits.sort((a, b) => a.uses - b.uses || a.lines - b.lines)[0];
}

/** What a large project gets instead of a list of packages: its parts, and the one to begin with. */
function largeProject(ctx: CommandContext, r: Rewrite, project: Project): string[] {
  const all = regions(project, r.plan.to);
  const best = firstRegion(all);
  const begin = (folder: string): string => command(ctx, r.root, `start --to ${r.plan.to} --only ${folder}`);
  const intro = "This is a large project. Begin with one small part: it shows how long the work takes and which rules the others need.";
  if (best === undefined) return [intro, `Next: ${begin("<folder>")}`];
  const tests = (p: Region): string => (p.tests === 0 ? "no tests" : count(p.tests, "test file"));
  const uses = (p: Region): string => `uses ${p.uses === 0 ? "no other part" : count(p.uses, "other part")}`;
  return [
    intro,
    ...all.slice(0, 12).map((p) => `  ${p.dir}   ${count(p.lines, "line")}, ${tests(p)}, ${uses(p)}`),
    ...(all.length > 12 ? [`  and ${count(all.length - 12, "smaller part")}`] : []),
    `${best.dir} is a good first one: it ${uses(best)}, has ${count(best.lines, "line")} and ${tests(best)}. To rewrite everything at once nevertheless: ${command(ctx, r.root, "next")}`,
    `Next: ${begin(best.dir)}`,
  ];
}
