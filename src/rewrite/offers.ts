// What the programs of the original offer to their users: routes, commands and
// options. A check of the finished program compares only what somebody
// recorded, so everything that no request and no case reaches is named. A
// person can take one out with a reason, and the report keeps that reason.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { loadAppConfig, loadCases } from "../rewa/app/config.js";
import { defaultRecordDir } from "../rewa/app/record.js";
import { allStarts, loadHttpConfig, loadRequests } from "../rewa/http/config.js";
import { defaultHttpRecordDir } from "../rewa/http/record.js";
import { CliStop } from "../toolkit-cli/shared.js";
import { closest } from "../toolkit-cli/suggest.js";
import { count, few } from "./answer.js";
import { type Choice, choicesIn, choicesOfHelp, isHelp } from "./options.js";
import { type CheckKind, type PartCheck, checkFiles, partChecks } from "./parts.js";
import { type Route, matcher, plainPath, routesIn, routesOfOpenApi } from "./routes.js";
import { type Rewrite, SKIPPED, TAKEN, locked, meansUnit, readJson, readSkipped, steady, writeJson } from "./state.js";

export interface Offer {
  kind: "route" | "command" | "option" | "library" | "function";
  /** `GET /posts/:id`, `add`, `--force, -f`. */
  name: string;
  /** Where the original says so. */
  at: string;
  /** Whether a recorded request or case uses it. */
  reached: boolean;
  /** Why a person took it out. */
  skipped?: string;
}

/** The offers of the programs in one folder that one kind of check compares. */
export interface Offered {
  check: CheckKind;
  /** The parts of the project they belong to, as a report names them. */
  parts: string[];
  /** The files with the requests or the cases, relative to the project. */
  inputs: string[];
  offers: Offer[];
}

/** A large file is data, or made by a tool. */
const LARGEST = 2 ** 20;
const read = (path: string): string => steady(() => readFileSync(path, "utf8"));

/** Everything the original offers, with what the requests and cases of today reach. */
export function offersOf(r: Rewrite): Offered[] {
  const checks = partChecks(r).filter((c) => c.kind === "http" || c.kind === "app");
  if (checks.length === 0) return [];
  const taken = readSkipped(r);
  const files = checkFiles(r);
  const free = files.filter((f) => !checks.some((c) => c.exists && c.file === f.file));
  const sources = new Map<string, string>();
  for (const p of r.plan.packages) for (const f of p.files) if (!sources.has(f.path) && existsSync(join(r.root, f.path))) sources.set(f.path, read(join(r.root, f.path)));
  for (const [f, body] of sources) if (body.length > LARGEST) sources.delete(f);
  const groups = new Map<string, typeof checks>();
  for (const c of checks) groups.set(`${c.kind} ${c.part.dir}`, [...(groups.get(`${c.kind} ${c.part.dir}`) ?? []), c]);
  const dirs = (kind: CheckKind): string[] => [...new Set(checks.filter((c) => c.kind === kind).map((c) => c.part.dir))].sort((a, b) => b.length - a.length);
  return [...groups.values()].map((group): Offered => {
    const [{ kind, part }] = group as [(typeof checks)[number]];
    const check = kind!;
    // A folder of its own inside another one has its own program.
    const mine = (path: string): boolean => (dirs(check).find((d) => d === "" || path.startsWith(`${d}/`)) ?? part.dir) === part.dir;
    const others = check === "app" ? ofOtherPrograms(r, group) : new Set<string>();
    const own = new Map([...sources].filter(([f]) => mine(f) && !others.has(f)));
    const configs = [...group.filter((c) => c.exists).map((c) => c.file!), ...free.filter((f) => f.kind === check).map((f) => f.file)].map((f) => join(r.root, f));
    const servers = files.filter((f) => f.kind === "http").map((f) => join(r.root, f.file));
    const found = check === "http" ? routes(r, own, part.dir, configs) : choices(r, own, group.map((c) => c.part.name), configs, servers);
    const offers = found.offers.map((o) => ((why) => (why === undefined ? o : { ...o, skipped: why }))(taken.find((s) => names(o, s.name))?.why));
    return { check, parts: group.map((c) => `${c.part.name} (${c.part.kind})`), inputs: found.inputs, offers };
  });
}

/** The file in which the program of a part begins. An older plan names it in its reason only. */
const beginOf = ({ part }: PartCheck): string | undefined => part.file ?? /^(\S+) has a main function$/.exec(part.why)?.[1];

/** The files that only programs without a file for their check use: no case of another program can reach an option there. */
function ofOtherPrograms(r: Rewrite, group: readonly PartCheck[]): Set<string> {
  const byId = new Map(r.plan.packages.map((p) => [p.id, p]));
  const filesOf = (checks: readonly PartCheck[]): Set<string> => {
    const begins = new Set(checks.map(beginOf));
    const seen = new Set(r.plan.packages.filter((p) => p.files.some((f) => begins.has(f.path))));
    for (const p of seen) for (const u of p.uses) seen.add(byId.get(u)!);
    return new Set([...seen].flatMap((p) => p.files.map((f) => f.path)));
  };
  const [there, missing] = [group.filter((c) => c.exists), group.filter((c) => !c.exists)];
  if (there.length === 0 || missing.length === 0) return new Set();
  const [used, begins] = [filesOf(there), new Set(there.map(beginOf))];
  // Where the other programs begin is not known in every plan. Then only the first file of each missing one is left out for sure.
  const only = begins.has(undefined) ? [] : [...filesOf(missing)].filter((f) => !used.has(f));
  return new Set([...only, ...missing.flatMap((c) => beginOf(c) ?? [])].filter((f) => !begins.has(f)));
}

const below = (r: Rewrite, path: string): string => relative(r.root, path).replaceAll("\\", "/");

// ---------------------------------------------------------------------------
// Routes

const OPEN_API = /^(?:open-?api|swagger)(?:[.-][\w.-]+)?\.(?:json|ya?ml)$/i;
/** Descriptions of the API, in the folder of the service or one below it that holds documents. */
const descriptions = (r: Rewrite, dir: string): string[] => ["", "docs", "doc", "api", "openapi", "spec", "public", "static", "src/main/resources", "src/main/resources/static"].map((d) => posix.join(dir, d)).filter((d) => existsSync(join(r.root, d))).flatMap((d) => readdirSync(join(r.root, d)).filter((f) => OPEN_API.test(f)).map((f) => posix.join(d, f)));

function routes(r: Rewrite, sources: ReadonlyMap<string, string>, dir: string, configs: readonly string[]): { offers: Offer[]; inputs: string[] } {
  const found = routesIn(sources);
  const key = (x: Route): string => `${x.method ?? ""} ${plainPath(x.path)}`;
  for (const file of descriptions(r, dir)) for (const x of routesOfOpenApi(file, read(join(r.root, file)))) if (!found.some((y) => (y.method === undefined || y.method === x.method) && (key(y) === key(x) || matcher(y.path, true).test(plainPath(x.path)) && plainPath(x.path).endsWith(plainPath(y.path))))) found.push(x);
  const asked: Asked[] = [];
  const inputs: string[] = [];
  for (const file of configs) {
    try {
      const config = loadHttpConfig(file);
      const statuses = answers(join(defaultHttpRecordDir(config), "record.json"));
      const requests = loadRequests(config);
      inputs.push(below(r, config.requestsFile));
      for (const [i, q] of requests.entries()) asked.push({ method: q.method, path: q.path.split("?")[0]!, ...(statuses.length === requests.length && statuses[i] !== undefined ? { status: statuses[i] } : {}) });
    } catch {
      // The check of this file says what is wrong with it.
    }
  }
  const reached = reachedBy(asked, found);
  // The check itself asks for paths that nobody has.
  const real = found.filter((x) => plainPath(x.path) !== "/**");
  return { inputs, offers: real.map((x) => ({ kind: "route", name: `${x.method ?? "ANY"} ${x.path}`, at: x.at, reached: reached.has(x) })) };
}

/** The status of each recorded answer; none when there is no record that can be read. */
function answers(record: string): (number | undefined)[] {
  try {
    return (readJson<{ runs: { answers: ({ status?: number } | null)[] }[] }>(record).runs[0]?.answers ?? []).map((a) => a?.status);
  } catch {
    return [];
  }
}

interface Asked { method: string; path: string; status?: number }

/** Names of files that say nothing about the address of their routes. */
const PLAIN_NAME = /^(?:index|main|app|server|routes?|routers?|handlers?|controllers?|api|views|urls|src|lib|web|v\d+)$/i;

/** The routes that these requests reach. Each request belongs to the one that fits best. */
export function reachedBy(asked: readonly Asked[], found: readonly Route[]): Set<Route> {
  const rows = found.map((route) => {
    const words = plainPath(route.path).split("/").filter((s) => s !== "" && !s.includes("*"));
    const near = route.at.replace(/:\d+$/, "").replace(/\.\w+$/, "").split("/").reverse().find((n) => !PLAIN_NAME.test(n));
    // Without a word of its own such a route is known by the name of its file: `GET /` in routes/users.js.
    const place = route.loose === true && words.length === 0 && near !== undefined ? new RegExp(`/${near.replace(/[^\w-]/g, ".").replace(/[._-]?(?:routes?|router|controller|handler)$/i, "")}s?(?:/|$)`, "i") : undefined;
    return { route, place, exact: matcher(route.path, false), loose: matcher(route.path, true), weight: words.join("").length + (route.method === undefined ? 0 : 0.5) };
  });
  // When no request fits as it is, the whole server lies below an address that the source does not show.
  const shifted = !asked.some((q) => rows.some((x) => x.exact.test(q.path)));
  const out = new Set<Route>();
  for (const q of asked) {
    // The original has nothing there, so the request shows nothing of the route.
    if (q.status === 404 || q.status === 405 || q.status === 501) continue;
    const mine = rows.filter((x) => x.route.method === undefined || x.route.method === q.method);
    const exact = mine.filter((x) => x.place === undefined && x.exact.test(q.path));
    const loose = exact.length > 0 ? exact : mine.filter((x) => (x.route.loose === true || shifted) && x.loose.test(q.path) && x.place?.test(q.path) !== false);
    // Some route answered it. When none is known by its address, it is one whose address the program puts together, such as `/${key}` in plural.js, or `/:resource/:id`.
    const unnamed = loose.length > 0 ? [] : mine.filter((x) => x.exact.test(q.path) && (x.route.path.includes("${") || /^\/[^/]+\/[^/]/.test(x.route.path)));
    const computed = unnamed.filter((x) => x.route.path.includes("${"));
    const fits = loose.length > 0 ? loose : computed.length > 0 ? computed : unnamed;
    const best = Math.max(...fits.map((x) => x.weight));
    for (const x of fits) if (x.weight === best) out.add(x.route);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Commands and options

function choices(r: Rewrite, sources: ReadonlyMap<string, string>, programs: readonly string[], configs: readonly string[], servers: readonly string[]): { offers: Offer[]; inputs: string[] } {
  const own = new Set([...programs, r.plan.name, posix.basename(r.root.replaceAll("\\", "/"))]);
  const found = choicesIn(sources, own);
  const words: string[][] = [];
  const inputs: string[] = [];
  for (const file of configs) {
    try {
      const config = loadAppConfig(file);
      const cases = loadCases(config);
      inputs.push(below(r, config.casesFile));
      words.push(...cases.map((c) => c.args));
      for (const c of cases) for (const end of ["stdout", "stderr"]) {
        const path = join(defaultRecordDir(config), "cases", `${c.name}.${end}`);
        const said = existsSync(path) ? read(path) : "";
        if (isHelp(c.args, said)) found.push(...choicesOfHelp(said, `the output of the case ${c.name}`));
      }
    } catch {
      // The check of this file says what is wrong with it.
    }
  }
  // A server gets its options when the comparison of its requests starts it.
  for (const file of servers) {
    try {
      words.push(...allStarts(loadHttpConfig(file), "source").map((s) => s.run));
    } catch {
      // As above.
    }
  }
  return { inputs, offers: joined(found).map((c) => ({ kind: c.kind, name: c.names.join(", "), at: c.at, reached: c.names.some((n) => words.some((args) => uses(args, n))) })) };
}

const isLong = (name: string): boolean => name.startsWith("--");
/** Help and source name the same choice; -v of two commands may be two choices. */
function joined(found: readonly Choice[]): Choice[] {
  const out: Choice[] = [];
  for (const c of found) {
    const same = out.find((x) => x.kind === c.kind && x.names.some((n) => c.names.includes(n)) && (!x.names.some(isLong) || !c.names.some(isLong) || x.names.some((n) => isLong(n) && c.names.includes(n))));
    if (same === undefined) out.push({ ...c });
    else same.names = [...new Set([...same.names, ...c.names])].sort((a, b) => Number(isLong(b)) - Number(isLong(a)));
  }
  return out;
}

/** Whether a command line has this command or option in one of the forms that programs accept. */
function uses(args: readonly string[], name: string): boolean {
  if (!name.startsWith("-")) return args.includes(name);
  const word = name.replace(/^-+/, "");
  // `--proxy-options.secure false` sets one part of `--proxy-options`.
  return args.some((a) => (word.length === 1 ? new RegExp(`^-[A-Za-z]*${word.replace("?", "\\?")}`).test(a) : a.startsWith("-") && ((given) => given === word || given.startsWith(`${word}.`))(a.replace(/^-+/, "").split(/[=:]/)[0]!)));
}

// ---------------------------------------------------------------------------
// What a person took out

const skippedFile = (r: Rewrite): string => join(r.dir, SKIPPED);

/** Whether somebody means this offer: by its name, by one of its names, or by the file that declares it. */
function names(o: Offer, said: string): boolean {
  if (said === o.name || said === o.at.replace(/:\d+$/, "")) return true;
  if (o.kind !== "route") return o.name.split(", ").includes(said);
  const [method = "", path = ""] = said.trim().split(/\s+/);
  return `${method.toUpperCase()} ${plainPath(path)}` === `${o.name.split(" ")[0]} ${plainPath(o.name.split(" ")[1]!)}`;
}

/** The functions that other programs call, when a person takes them out together. */
export const LIBRARY = "the library";
/** The library that the original is, with the reason when somebody took it out. */
export function libraryOf(r: Rewrite): { why: string; skipped?: string } | undefined {
  const part = r.plan.parts.find((p) => p.kind === "library");
  const skipped = readSkipped(r).find((s) => s.name === LIBRARY)?.why;
  return part === undefined ? undefined : { why: part.why, ...(skipped === undefined ? {} : { skipped }) };
}

/** Takes an offer out of the comparison and keeps the reason. `said`: its name, or the file that declares it. */
export async function skipOffer(r: Rewrite, said: string, why: string): Promise<Offer[]> {
  const path = said.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  const name = r.plan.packages.some((p) => p.files.some((f) => f.path === path)) ? path : said;
  const library = /^(?:the )?library$/i.test(name.trim()) ? libraryOf(r) : undefined;
  if (library !== undefined) {
    await locked(r.dir, () => writeJson(skippedFile(r), [...readSkipped(r).filter((s) => s.name !== LIBRARY), { name: LIBRARY, why }]));
    return [{ kind: "library", name: LIBRARY, at: library.why, reached: false, skipped: why }];
  }
  // A function that the new program does not need, because a library of the new language does its work.
  const units = r.plan.packages.flatMap((p) => p.units ?? []).filter((u) => meansUnit(u, name));
  const earlier = readSkipped(r).find((s) => s.name === name);
  const before = r.plan.packages.flatMap((p) => p.uncalled ?? []).filter((u) => u.reason.startsWith(TAKEN) && (u.name === name || u.reason === `${TAKEN}${earlier?.why}`));
  const functions = [...units.map((u): Offer => ({ kind: "function", name: u.name ?? u.symbol, at: u.file, reached: false, skipped: why })), ...before.map((u): Offer => ({ kind: "function", name: u.name, at: "", reached: false, skipped: why }))];
  const known = offersOf(r).flatMap((o) => o.offers);
  // A file may declare functions and options, and a command may have the name of its function.
  const meant = [...functions, ...known.filter((o) => names(o, name))];
  if (meant.length === 0) {
    const near = closest(name, known.flatMap((o) => (o.kind === "route" ? [o.name] : o.name.split(", "))));
    throw new CliStop(2, `the original has no route, command, option or compared function ${JSON.stringify(name)}.${near === undefined ? known.length === 0 ? "" : ` REWA knows ${few(known.map((o) => o.name), 12)}.` : ` Did you mean ${near}?`}`);
  }
  await locked(r.dir, () => writeJson(skippedFile(r), [...readSkipped(r).filter((s) => s.name !== name), { name, why }]));
  return meant;
}

// ---------------------------------------------------------------------------
// What is said about them

export const isOpen = (o: Offer): boolean => !o.reached && o.skipped === undefined;
const KINDS = ["route", "command", "option"] as const;

/** "2 of 3 routes, 1 of 4 options": how many of each kind `counts`. */
export const share = (offers: readonly Offer[], counts: (o: Offer) => boolean): string[] => KINDS.flatMap((kind) => ((all) => (all.length === 0 ? [] : [`${all.filter(counts).length} of ${count(all.length, kind)}`]))(offers.filter((o) => o.kind === kind)));
/** The same for the kinds in which something is open. */
export const openShare = (offers: readonly Offer[]): string => KINDS.flatMap((kind) => ((all) => (all.some(isOpen) ? share(all, isOpen) : []))(offers.filter((o) => o.kind === kind))).join(" and ");
