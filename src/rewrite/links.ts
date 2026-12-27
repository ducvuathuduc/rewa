// Links between parts of a project that no import shows: a request to a route,
// a started program, a file that one part writes and another one reads, a C
// function, a table. A link is only named when it has a place on both sides. A
// wrong one costs a writer more than a missing one, so what is unclear is left out.

import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { parse as parseYaml } from "yaml";
import type { CommandContext } from "../toolkit-cli/command.js";
import { type Answer, command, count, few, paragraphs } from "./answer.js";
import { matcher, plainPath, routesIn } from "./routes.js";
import type { Project } from "./scan.js";
import { PATH, all, familyOf, withoutComments } from "./source-text.js";
import { type PlannedPackage, type Rewrite, readJson } from "./state.js";

export type LinkKind = "request" | "start" | "file" | "function" | "table" | "service";

export interface Link {
  kind: LinkKind;
  /** The place that needs something, and the place that gives it: a file, with the line where there is one. */
  from: string;
  to: string;
  /** What stands on both sides: `GET /quote`, `orders.jsonl`, `round_half`. */
  name: string;
}

/** What the finders read. */
interface Sources {
  /** The source files, and the scripts, job files and database files beside them. */
  code: ReadonlyMap<string, string>;
  scripts: ReadonlyMap<string, string>;
  /** Each kind of source text without its comments, at the same places. */
  plain: ReadonlyMap<string, string>;
  /** The part that a file belongs to: the folder of its module, or else its first folder. */
  areaOf: (path: string) => string;
  /** Files in which a program begins. */
  begins: ReadonlySet<string>;
}

/** Every link in the project, each one once. */
export function findLinks(project: Project): Link[] {
  const homes = new Map(project.files.map((f) => [f.path, f.home]));
  const begins = new Set(project.files.filter((f) => f.starts).map((f) => f.path));
  const code = project.texts ?? new Map<string, string>();
  const s: Sources = {
    code,
    scripts: project.scripts ?? new Map<string, string>(),
    plain: new Map([...code].map(([path, text]) => [path, ((family) => (family === undefined ? text : withoutComments(text, family)))(familyOf(path))])),
    areaOf: (path) => homes.get(path) ?? path.split("/")[0]!,
    begins,
  };
  const found = [...requests(s), ...starts(s), ...files(s), ...functions(s), ...tables(s), ...services(s)];
  return [...new Map(found.map((l) => [`${l.kind} ${l.from} ${l.to} ${l.name}`, l])).values()];
}

const place = (path: string, text: string, at: number): string => `${path}:${text.slice(0, at).split("\n").length}`;
const fileOf = (place: string): string => place.replace(/:\d+$/, "");
const same = (a: string, b: string): boolean => a.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase() === b.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
/** The code of the statement in front of a place. */
const before = (code: string, at: number): string => code.slice(Math.max(0, at - 160), at).split(/[;\n]/).at(-1)!;

// ---------------------------------------------------------------------------
// Requests

/** What sends a request, or makes the address of one. */
const CLIENT = /\b(?:fetch|axios|got|ky|superagent|needle|requests?|httpx|urlopen|session|https?|[\w$]*(?:[cC]lient|[aA]pi|H(?:ttp|TTP))|U(?:RI|RL|ri|rl)|uri|url|NewRequest(?:WithContext)?|HttpRequest\w*|HTTParty|Faraday|RestClient|file_get_contents|curl_init|reqwest|(?:get|post)For(?:Object|Entity)|exchange)\b/;
/** `http://pricing:5000/quote?sku=`, `${BASE}/quote`, `/quote`. */
const ADDRESS = /^(?:https?:\/\/([^/:?#]+)(?::[^/?#]*)?|(\$?\{[^}]*\}|#\{[^}]*\}|%[sv])?)(\/[^?#\s]*)(?:[?#].*)?$/s;
const HERE = /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal|\$?\{.*|%[sv])$/;

/** `STOCK_URL` and `stockClient` for the part `stock`. A name such as `api` could be any of them. */
const holdsAddress = (word: string, part: string): boolean => {
  const [w, p] = [word, part].map((x) => x.replace(/[^A-Za-z\d]/g, "").toLowerCase()) as [string, string];
  return p.length > 2 && !/^(?:api|app|web|www|core|src|lib|server|service|backend|main)$/.test(p) && w.startsWith(p) && /^(?:service|api)?(?:base)?(?:ur[li]|host|base|addr\w*|endpoint|client|origin|service|api)$/.test(w.slice(p.length));
};

function methodOf(front: string, behind: string): string | undefined {
  const named = /["'](GET|POST|PUT|PATCH|DELETE|HEAD)["']\s*,[^,]*$/.exec(front)?.[1] ?? /^[^;]{0,160}?\bmethod\s*[:=]\s*["'](\w+)["']/s.exec(behind)?.[1] ?? /[.:]\s*(get|post|put|patch|delete|head)\w*\s*(?:<[^>]*>)?\([^()]*$/i.exec(front)?.[1] ?? /\b(get|post)For/.exec(front)?.[1];
  return named?.toUpperCase() ?? (/\b(?:fetch|urlopen)\s*\([^()]*$/.test(front) ? "GET" : undefined);
}

function requests(s: Sources): Link[] {
  const areas = new Map<string, Map<string, string>>();
  for (const [path, text] of s.code) if (familyOf(path) !== undefined) areas.set(s.areaOf(path), (areas.get(s.areaOf(path)) ?? new Map()).set(path, text));
  // A route of placeholders only, such as `/:id`, fits everything.
  const routes = [...areas].flatMap(([area, own]) => routesIn(own).filter((r) => /[^/*]/.test(plainPath(r.path))).map((r) => ({ ...r, area, fits: matcher(r.path, r.loose === true) })));
  const declared = new Set(routes.map((r) => r.at));
  const out: Link[] = [];
  for (const [path, code] of s.plain) {
    if (familyOf(path) === undefined || routes.length === 0) continue;
    for (const m of all(code, new RegExp(PATH, "g"))) {
      const [, host, variable, rest] = ADDRESS.exec(m.groups!.path!) ?? [];
      if (rest === undefined || rest === "/") continue;
      const from = place(path, code, m.index);
      const front = before(code, m.index);
      if (declared.has(from) || (host === undefined && !CLIENT.test(front))) continue;
      const behind = code.slice(m.index + m[0].length);
      // What the program puts in when it runs may be anything: `x` stands for it.
      const asked = `${rest.replace(/\$?\{[^}]*\}|#\{[^}]*\}|%[a-z]/g, "x")}${rest.endsWith("/") && /^\s*[+.]/.test(behind) ? "x" : ""}`;
      const method = methodOf(front, behind);
      const hits = routes.filter((r) => r.area !== s.areaOf(path) && r.fits.test(asked) && (r.method === undefined || method === undefined || r.method === method));
      const known = host !== undefined && !HERE.test(host);
      // The name of the service stands in the address, or in the variable that holds it.
      const said = known ? host.split(".")[0]! : `${host ?? ""} ${variable ?? ""} ${front}`;
      const meant = hits.filter((r) => ((name) => (known ? same(name, said) : (said.match(/[\w$]+/g) ?? []).some((word) => holdsAddress(word, name))))(r.area.split("/").at(-1)!));
      const only = meant.length > 0 ? meant : known ? [] : hits;
      if (new Set(only.map((r) => r.area)).size !== 1) continue;
      const [route] = only.sort((a, b) => plainPath(a.path).split("*").length - plainPath(b.path).split("*").length);
      out.push({ kind: "request", from, to: route!.at, name: `${route!.method ?? method ?? "ANY"} ${route!.path}` });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Started programs

const STARTS = /\b(?:spawn|spawnSync|exec|execFile|execSync|execFileSync|fork|subprocess\.\w+|Popen|os\.system|system|popen|shell_exec|passthru|proc_open|ProcessBuilder|Process\.Start|exec\.Command(?:Context)?|Command::new)\b/;

/** A line of a script that runs the file it names. `cp job.py /tmp` runs none. */
const RUNS = /(?:^|\s)(?:python[\d.]*|node|deno|bun|tsx|ts-node|ruby|php|perl|java|dart|go\s+run|dotnet|Rscript|ba?sh|zsh|source|exec|nohup|call|start|pwsh|powershell|psql|mysql|mariadb|sqlite3|sqlplus|sqlcmd|cobcrun|CMD|ENTRYPOINT)\b|^\s*\.{1,2}[\\/]/;

function starts(s: Sources): Link[] {
  const out: Link[] = [];
  const known = (path: string): boolean => s.code.has(path) || s.scripts.has(path);
  /** The files of the project that this text names, seen from the folder of its file or from the project. */
  const named = (from: string, words: string): string[] => [
    ...(words.match(/[\w./\\-]+\.\w+/g) ?? []).map((w) => w.replaceAll("\\", "/")),
    ...all(words, /\s-m\s+([\w.]+)/g).map((m) => `${m[1]!.replaceAll(".", "/")}.py`),
  ].flatMap((w) => [posix.join(posix.dirname(from), w), posix.normalize(w)].find(known) ?? []).filter((f) => f !== from);
  for (const [path, text] of s.scripts) {
    if (/\.sql$/i.test(path) || COMPOSE.test(path)) continue;
    text.split("\n").forEach((line, i) => {
      if (/^\s*(?:#|::|rem\b|\/\/\*)/i.test(line)) return;
      for (const part of line.split(/&&|\|\||[;|]/)) if (RUNS.test(part)) for (const to of named(path, part)) out.push({ kind: "start", from: `${path}:${i + 1}`, to, name: to });
    });
  }
  for (const [path, code] of s.plain) for (const m of all(code, new RegExp(PATH, "g"))) {
    if (STARTS.test(before(code, m.index))) for (const to of named(path, m.groups!.path!)) if (s.areaOf(to) !== s.areaOf(path)) out.push({ kind: "start", from: place(path, code, m.index), to, name: to });
  }
  // Jobs of a mainframe name a COBOL program, not its file.
  const programs = new Map([...s.code].flatMap(([path, text]) => ((m) => (m === null ? [] : [[m[1]!.toUpperCase(), place(path, text, m.index + m[0].length)] as const]))(PROGRAM_ID.exec(text))));
  for (const [path, text] of s.scripts) for (const m of all(text, /^\/\/\S*[ \t]+EXEC[ \t]+PGM=([\w-]+)/gm)) if (programs.has(m[1]!)) out.push({ kind: "start", from: place(path, text, m.index), to: programs.get(m[1]!)!, name: m[1]! });
  return out;
}

export const PROGRAM_ID = /^.*\bPROGRAM-ID\.[ \t]+["']?([\w-]+)/im;

// ---------------------------------------------------------------------------
// Files that one part writes and another one reads

const DATA_FILE = /(?:^|[\\/])([\w-]+\.(?:jsonl?|ndjson|csv|tsv|txt|dat|db|sqlite3?|xml|ya?ml|log|parquet|queue))$/i;
/** Names that every program may give to a file of its own. */
const USUAL = /^(?:\w*config\w*|\w*settings\w*|package\w*|tsconfig\w*|data|index|output|out|input|in|results?|state|cache|log|app|errors?|debug|test\w*|te?mp|manifest|users?|db|database|secrets?|summary|prompts?|reports?|metadata|meta|schema|info|status|content|responses?|requests?|messages?|items?|list|text|file|source|target|backup|history|events?|stats|metrics|version|sample|example|template|readme|notes?)\.\w+$/i;
const WRITES = /\b(?:write|append|dump|save|to_csv|to_json|to_sql|Write|Append|Save|file_put|fput|WRITE)\w*/;
const READS = /\b(?:read|load|parse|open|Open|Read|Load|Parse|scan|File|fopen|file_get)\w*/;

function files(s: Sources): Link[] {
  const uses: { name: string; at: string; area: string; writes: boolean; reads: boolean }[] = [];
  for (const [path, code] of s.plain) for (const m of all(code, new RegExp(PATH, "g"))) {
    const name = DATA_FILE.exec(m.groups!.path!)?.[1];
    if (name === undefined || USUAL.test(name)) continue;
    const front = before(code, m.index);
    // `const FILE = "orders.jsonl"`: what happens to the file stands where the name is used.
    const constant = /([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?:?=[^=;]*$/.exec(front)?.[1];
    const places = [{ front, behind: code.slice(m.index + m[0].length).split("\n")[0]! }, ...(constant === undefined || READS.test(front) ? [] : all(code, new RegExp(`(?<![\\w.])${constant}\\b(?!\\s*:?=[^=])`, "g")).map((u) => ({ front: before(code, u.index), behind: code.slice(u.index + constant.length).split("\n")[0]! })))];
    const writes = places.some((p) => WRITES.test(p.front) || (/\bopen\w*\s*\([^()]*$/i.test(p.front) && /^\s*,\s*(?:["'](?:[wax]|r\+)|[^)]*O_(?:APPEND|WRONLY|RDWR|CREATE))/.test(p.behind)));
    uses.push({ name, at: place(path, code, m.index), area: s.areaOf(path), writes, reads: !writes && places.some((p) => READS.test(p.front)) });
  }
  return uses.filter((w) => w.writes).flatMap((w) => uses.filter((r) => r.reads && r.name === w.name && r.area !== w.area).map((r): Link => ({ kind: "file", from: w.at, to: r.at, name: w.name })));
}

// ---------------------------------------------------------------------------
// Functions of a library in another language

/** Functions that code in other languages can call, by the way each language offers them. */
const OFFERS_C: readonly [RegExp, RegExp][] = [
  [/\.(?:c|cc|cpp|cxx)$/i, /^[ \t]*(?!return\b|else\b|static\b)(?:extern\s+"C"\s+)?(?:\w+[ \t*]+)+(\w+)[ \t]*\([^;{}()]*\)\s*\{/gm],
  [/\.rs$/, /#\[(?:unsafe\()?no_mangle\)?\][^{}]{0,120}?\bfn\s+(\w+)/g],
  [/\.go$/, /^\/\/export[ \t]+(\w+)/gm],
];

/** The C functions that a file calls, each with its place. */
function callsC(path: string, code: string): { name: string; index: number }[] {
  const of = (re: RegExp): { name: string; index: number }[] => all(code, re).map((m) => ({ name: m[1]!, index: m.index }));
  if (/\.py$/.test(path)) return all(code, /\b(\w+)\s*=\s*(?:\w+\.)*(?:CDLL|WinDLL|PyDLL|LoadLibrary|dlopen)\s*\(/g).flatMap((m) => of(new RegExp(`(?<![\\w.])${m[1]}\\.(\\w+)\\s*\\(`, "g")));
  if (/\.go$/.test(path)) return /^\s*import\s+"C"/m.test(code) ? of(/\bC\.(\w+)\s*\(/g) : [];
  if (/\.cs$/.test(path)) return of(/\[(?:DllImport|LibraryImport)\b[^\]]*\][^;{}]*?\b(\w+)\s*\([^;{}]*\)\s*;/g);
  if (/\.rs$/.test(path)) return all(code, /\bextern\s+"C"\s*\{([^{}]*)\}/g).flatMap((m) => all(m[1]!, /\bfn\s+(\w+)/g).map((f) => ({ name: f[1]!, index: m.index + m[0].indexOf(m[1]!) + f.index })));
  if (/\.rb$/.test(path)) return of(/\battach_function\s+:(\w+)/g);
  if (/\.(?:java|kt)$/.test(path)) return ((owner) => all(code, /\b(?:native|external)\s+[\w<>[\] ]*?(\w+)\s*\(/g).map((m) => ({ name: `${owner}_${m[1]}`, index: m.index })))(/\b(?:class|object)\s+(\w+)/.exec(code)?.[1] ?? "");
  if (/\.[cm]?[jt]s$/.test(path)) return of(/\.func\(\s*["'`][^"'`(]*?\b(\w+)\s*\(/g);
  return [];
}

function functions(s: Sources): Link[] {
  const offered = new Map<string, { at: string; path: string }>();
  for (const [path, text] of s.code) for (const [file, re] of OFFERS_C) if (file.test(path)) for (const m of all(text, re)) offered.set(m[1]!, { at: place(path, text, m.index + m[0].search(/\S/)), path });
  if (offered.size === 0) return [];
  return [...s.plain].flatMap(([path, code]) => callsC(path, code).flatMap(({ name, index }): Link[] => {
    // Java looks for `Java_com_acme_Round_half`.
    const to = offered.get(name) ?? [...offered].find(([n]) => n.startsWith("Java_") && n.endsWith(`_${name}`))?.[1];
    return to === undefined || to.path === path ? [] : [{ kind: "function", from: place(path, code, index), to: to.at, name }];
  }));
}

// ---------------------------------------------------------------------------
// Tables

/** A statement in capital letters, or one that is a text of its own: in a comment, `update orders` is no statement. */
const STATEMENT = /\b(?:FROM|JOIN|INTO|UPDATE)\s+[`"[]?(?:\w+\.)?(\w+)/g;

function tables(s: Sources): Link[] {
  const everything = new Map([...s.scripts, ...s.plain]);
  const made = new Map<string, string>();
  for (const [path, text] of everything) for (const m of all(text, /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?(?:\w+[`"\]]?\.[`"[]?)?(\w+)/gi)) if (!made.has(m[1]!.toLowerCase())) made.set(m[1]!.toLowerCase(), place(path, text, m.index));
  if (made.size === 0) return [];
  const out: Link[] = [];
  for (const [path, text] of everything) {
    const add = (name: string, at: number): void => {
      const to = made.get(name.toLowerCase());
      // Within one part an import leads to the table. A database file is in no part.
      if (to !== undefined && s.code.has(path) && (s.areaOf(fileOf(to)) !== s.areaOf(path) || !s.code.has(fileOf(to)))) out.push({ kind: "table", from: place(path, text, at), to, name: name.toLowerCase() });
    };
    for (const m of all(text, STATEMENT)) add(m[1]!, m.index);
    for (const m of all(text, new RegExp(PATH, "g"))) if (/^\s*(?:select|insert|update|delete|merge|with)\s/.test(m.groups!.path!)) for (const x of all(m.groups!.path!, new RegExp(STATEMENT, "gi"))) add(x[1]!, m.index);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Services that a Compose file starts

export const COMPOSE = /(?:^|\/)(?:docker-)?compose[\w.-]*\.ya?ml$/i;
type Service = { build?: string | { context?: string }; environment?: Record<string, unknown> | string[] };

function services(s: Sources): Link[] {
  const out: Link[] = [];
  for (const [path, text] of s.scripts) {
    if (!COMPOSE.test(path)) continue;
    let listed: Record<string, Service>;
    try {
      listed = (parseYaml(text) as { services?: Record<string, Service> } | null)?.services ?? {};
    } catch {
      continue;
    }
    const folder = (name: string): string | undefined => ((build) => (build === undefined ? undefined : posix.join(posix.dirname(path), build)))(((b) => (typeof b === "string" ? b : b?.context))(listed[name]?.build));
    for (const [name, service] of Object.entries(listed)) {
      const own = folder(name);
      if (own === undefined) continue;
      const variables = Array.isArray(service?.environment) ? service.environment.map((e) => [String(e).split("=")[0]!, String(e).slice(String(e).indexOf("=") + 1)] as const) : Object.entries(service?.environment ?? {}).map(([k, v]) => [k, String(v)] as const);
      for (const [variable, value] of variables) {
        const other = Object.keys(listed).find((n) => n !== name && new RegExp(`(?:^|[/@])${n.replace(/[^\w-]/g, "\\$&")}(?=[:/]|$)`).test(value));
        const to = other === undefined ? undefined : folder(other);
        if (to === undefined) continue;
        const used = [...s.plain].filter(([f]) => f.startsWith(`${own}/`)).flatMap(([f, code]) => all(code, new RegExp(`\\b${variable}\\b`, "g")).slice(0, 1).map((m) => place(f, code, m.index)))[0];
        const start = [...s.begins].find((f) => f.startsWith(`${to}/`));
        if (used !== undefined && start !== undefined) out.push({ kind: "service", from: used, to: start, name: variable });
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// What is said about them

/** `map.json`: written by `start` with every link and the files that REWA cannot read as code. */
export interface LinkMap {
  schema: "rewa.rewrite-map/1";
  links: Link[];
  /** Files in a language that REWA does not know. */
  unknown: string[];
}
export const readMap = (r: Pick<Rewrite, "dir">): LinkMap => ((path) => (existsSync(path) ? readJson<LinkMap>(path) : { schema: "rewa.rewrite-map/1", links: [], unknown: [] }))(join(r.dir, "map.json"));

/** The links that begin or end in a file of the package, in the words of its writer. */
export function linksOf(links: readonly Link[], p: PlannedPackage): string[] {
  const own = new Set(p.files.map((f) => f.path));
  const [here, there] = [(l: Link) => own.has(fileOf(l.from)), (l: Link) => own.has(fileOf(l.to))];
  return links.filter((l) => here(l) !== there(l)).map((l) => `  ${here(l) ? l.from : l.to} ${here(l) ? NEEDS[l.kind](l.name) : GIVES[l.kind](l.name)} ${here(l) ? l.to : l.from}`);
}
const NEEDS: Record<LinkKind, (name: string) => string> = {
  request: (n) => `sends ${n} to`,
  start: () => "starts",
  file: (n) => `writes ${n}, read by`,
  function: (n) => `calls the function ${n} in`,
  table: (n) => `uses the table ${n} from`,
  service: (n) => `reaches, through the variable ${n},`,
};
const GIVES: Record<LinkKind, (name: string) => string> = {
  request: (n) => `answers ${n} from`,
  start: () => "is started by",
  file: (n) => `reads ${n}, written by`,
  function: (n) => `has the function ${n}, called by`,
  table: (n) => `makes the table ${n}, used by`,
  service: (n) => `is reached, through the variable ${n}, from`,
};

/** The paragraph of a brief about other parts of the project. */
export function linkLines(r: Rewrite, p: PlannedPackage): string[] {
  const lines = linksOf(readMap(r).links, p);
  if (lines.length === 0) return [];
  return ["Other parts of the project rely on this code, or it relies on them. Keep every path, name, type and file format that both sides know:", ...lines.slice(0, 12), ...(lines.length > 12 ? [`  and ${count(lines.length - 12, "more", "more")}`] : [])];
}

/** What `start` says about links, and about files that nobody will rewrite unless a person decides it. */
export function aboutMap(ctx: CommandContext, r: Rewrite, { links, unknown }: LinkMap): string[] {
  const [first] = [...links].sort((a, b) => Number(b.kind === "request") - Number(a.kind === "request"));
  return [
    ...(first === undefined ? [] : [`${count(links.length, "link")} between the parts that no import shows, such as ${first.from} -> ${first.to} (${first.name}). Each brief names those of its files. All of them: ${command(ctx, r.root, "map")}`]),
    ...(unknown.length === 0 ? [] : [`Not rewritten, because REWA does not know their language: ${few(unknown, 6)}. Decide what takes their place.`]),
  ];
}

/** `rewrite map`: every link by its kind. */
export function printMap(ctx: CommandContext, r: Rewrite): Answer {
  const map = readMap(r);
  const ids = new Map(r.plan.packages.flatMap((p) => p.files.map((f) => [f.path, p.id] as const)));
  const of = (place: string): string => ((id) => (id === undefined ? place : `${place} (${id})`))(ids.get(fileOf(place)));
  const text = paragraphs(
    map.links.length === 0 ? ["REWA found no link between the parts that an import does not show. It names only what it finds on both sides."] : [`${count(map.links.length, "link")} between the parts that no import shows:`],
    ...KINDS.map(([kind, title]) => ((all) => (all.length === 0 ? [] : [`${title}:`, ...all.map((l) => `  ${of(l.from)} -> ${of(l.to)}${l.to === l.name ? "" : `   ${l.name}`}`)]))(map.links.filter((l) => l.kind === kind))),
    map.unknown.length === 0 ? [] : [`Not rewritten, because REWA does not know their language: ${few(map.unknown, 30)}`],
    [`Next: ${command(ctx, r.root, "next")}`],
  );
  return { exitCode: 0, text, json: map };
}
const KINDS: readonly [LinkKind, string][] = [["request", "Requests"], ["service", "Addresses of services"], ["start", "Started programs"], ["file", "Files that one part writes and another one reads"], ["function", "C functions"], ["table", "Database tables"]];

/** The files that these packages use and that no folder of this rewrite has, with the command that adds them. */
export function notYet(ctx: CommandContext, r: Rewrite, packages: readonly PlannedPackage[]): string[] {
  const files = new Map(packages.flatMap((p) => (p.outside ?? []).map((o) => [o.path, o.folder] as const)));
  if (files.size === 0) return [];
  const folders = [...new Set(files.values())];
  return [
    `${packages.length === 1 ? "It uses" : "These packages use"} code that is not part of this rewrite yet: ${few([...files.keys()], 6)}`,
    `  Add ${folders.length === 1 ? "its folder" : "these folders"} first, so that the new code can call it: ${folders.slice(0, 3).map((f) => command(ctx, r.root, `start --to ${r.plan.to} --only ${/\s/.test(f) ? JSON.stringify(f) : f}`)).join(" and ")}`,
  ];
}
