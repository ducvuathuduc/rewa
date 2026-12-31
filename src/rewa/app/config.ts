// `rewa.app/1`: the configuration of an app record/replay run.
//
// A file, not flags, because Windows PowerShell 5.1 drops embedded double
// quotes from native arguments. Every path in it is relative to the folder of
// the configuration file and must stay inside it. Fresh folders are copied
// into each case's sandbox, so they must hold only real folders and regular,
// unlinked files (the same rule as Repair Guard snapshots).

import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";

export const APP_SCHEMA = "rewa.app/1";
export const NORMALIZERS = ["timestamps", "uuids", "crlf"] as const;
export type Normalizer = (typeof NORMALIZERS)[number];

export const DEFAULT_LIMITS = { files: 200, fileBytes: 1_048_576, timeoutMs: 20_000 } as const;
export interface Limits {
  files: number;
  fileBytes: number;
  timeoutMs: number;
}

/** Most cases one cases file may hold. */
export const MAX_CASES = 1000;
const CASES_FILE_MAX = 1_048_576;
const CASE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** A usage error in the configuration or its cases: exit 2. */
export class AppUsageError extends Error {
  readonly exitCode = 2;
  constructor(message: string) {
    super(message);
    this.name = "AppUsageError";
  }
}

/** Half of a surrogate pair on its own: UTF-8 text has no place for it, and Node writes U+FFFD instead. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
export const hasLoneSurrogate = (text: string): boolean => LONE_SURROGATE.test(text);

/** The fields of a case that hold half of a surrogate pair. */
export function loneFields(c: AppCase & { files?: Record<string, unknown> }): string[] {
  const out: string[] = [];
  c.args.forEach((a, i) => {
    if (hasLoneSurrogate(a)) out.push(`args[${i}]`);
  });
  if (c.stdin !== undefined && hasLoneSurrogate(c.stdin)) out.push("stdin");
  for (const [k, v] of Object.entries(c.env ?? {})) if (hasLoneSurrogate(v)) out.push(`env.${k}`);
  for (const [k, v] of Object.entries(c.files ?? {})) {
    if (hasLoneSurrogate(k) || (typeof v === "string" && v !== "folder" && hasLoneSurrogate(v))) out.push(`files[${JSON.stringify(k)}]`);
  }
  return out;
}

export const EXAMPLE_CASE = '{"name":"help","args":["--help"],"stdin":""}';
export const EXAMPLE_CONFIG = `{"schema":"${APP_SCHEMA}","source":{"run":["node","cli.mjs"]},"candidate":{"run":["./port/cli"]},"fresh":[],"cases":"cases.jsonl"}, with one case per line in cases.jsonl: ${EXAMPLE_CASE}`;

/** What stands in the folder of a project -> the words that start a program of it; `#` is the name of the program. The first one that fits counts. */
const STARTS: readonly (readonly [RegExp, readonly string[]])[] = [
  [/^package\.json$/, ["node", "#.js"]],
  [/^(?:pyproject\.toml|setup\.(?:py|cfg)|requirements\.txt)$/, ["python", "#.py"]],
  [/^composer\.json$/, ["php", "#.php"]],
  [/^(?:Gemfile|.*\.gemspec)$/, ["ruby", "#.rb"]],
  [/^(?:pom\.xml|build\.gradle(?:\.kts)?)$/, ["java", "-jar", "#.jar"]],
  [/\.(?:csproj|fsproj|sln)$/, ["dotnet", "#.dll"]],
  [/^pubspec\.yaml$/, ["dart", "#.dart"]],
  [/^(?:go\.mod|Cargo\.toml|CMakeLists\.txt|build\.zig)$/, ["./#"]],
  [/\.py$/, ["python", "#.py"]],
  [/\.php$/, ["php", "#.php"]],
  [/\.rb$/, ["ruby", "#.rb"]],
];

/** How a program of the project in `dir` starts, for an example; undefined when nothing there tells its language. */
export function startOf(dir: string, program: "cli" | "server"): string[] | undefined {
  const files = existsSync(dir) ? readdirSync(dir) : [];
  const run = STARTS.find(([marker]) => files.some((f) => marker.test(f)))?.[1];
  if (run === undefined) return undefined;
  if (program === "cli" && run[0] === "node") {
    try {
      const { bin } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { bin?: unknown };
      const [first] = typeof bin === "object" && bin !== null ? (Object.values(bin) as unknown[]) : [bin];
      if (typeof first === "string") return ["node", first.replace(/^\.\//, "")];
    } catch {
      // The usual name will do.
    }
  }
  return run.map((w) => w.replace("#", program));
}

/** The example with a start command that fits the project in `dir`. */
export const exampleConfig = (dir: string): string => EXAMPLE_CONFIG.replace('["node","cli.mjs"]', () => JSON.stringify(startOf(dir, "cli") ?? ["node", "cli.mjs"]));

const argv = z.array(z.string().min(1)).min(1).max(64);
const env = z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_.]*$/, "letters, digits and '_'"), z.string().max(32_768));
const configShape = z
  .object({
    $schema: z.string().optional(),
    schema: z.literal(APP_SCHEMA),
    source: z.object({ run: argv, cwd: z.string().min(1).optional(), env: env.optional() }).strict(),
    candidate: z.object({ run: argv, build: argv.optional(), env: env.optional() }).strict(),
    env: env.optional(),
    fresh: z.array(z.string().min(1)).max(32),
    cases: z.string().min(1),
    normalize: z.array(z.enum(NORMALIZERS)).max(NORMALIZERS.length).optional(),
    ignore: z.object({ extra: z.array(z.string()).max(100).optional() }).strict().optional(),
    limits: z
      .object({
        files: z.number().int().min(1).max(10_000).optional(),
        fileBytes: z.number().int().min(1).max(16 * 1_048_576).optional(),
        timeoutMs: z.number().int().min(100).max(600_000).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const caseShape = z
  .object({
    name: z.string().regex(CASE_NAME, "letters, digits, '.', '_' or '-', at most 64, starting with a letter or digit"),
    args: z.array(z.string()).max(256),
    env: env.optional(),
    stdin: z.string().max(1_048_576).optional(),
    stdinBase64: z.string().max(1_398_104).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/, "has to be base64").optional(),
  })
  .strict()
  .refine((c) => c.stdin === undefined || c.stdinBase64 === undefined, { path: ["stdinBase64"], message: "give stdin or stdinBase64, not both" });

export type AppCase = z.infer<typeof caseShape>;

/** What a program gets on standard input in this case. */
export const inputOf = (c: Pick<AppCase, "stdin" | "stdinBase64">): Buffer => (c.stdinBase64 === undefined ? Buffer.from(c.stdin ?? "", "utf8") : Buffer.from(c.stdinBase64, "base64"));

export interface AppConfig {
  /** Absolute path of the configuration file. */
  file: string;
  /** Folder of the configuration file; every relative path resolves here. */
  dir: string;
  /** The configuration file's bytes, for digests. */
  bytes: Buffer;
  source: { run: string[]; cwd: string; env: Record<string, string> };
  candidate: { run: string[]; build?: string[]; env: Record<string, string> };
  /** Variables of both programs. */
  env: Record<string, string>;
  /** Fresh folders as given, posix separators. */
  fresh: string[];
  /** Cases file, absolute. */
  casesFile: string;
  normalize: Normalizer[];
  /** What a person leaves out: kinds of extra cases. */
  ignore: { extra: string[] };
  limits: Limits;
}

/** The configuration for the runs of one side: its own variables win over those of both. */
export const forSide = (config: AppConfig, side: "source" | "candidate"): AppConfig => ({ ...config, env: { ...config.env, ...config[side].env } });

/** Posix form of a relative path that stays inside its base, or undefined. */
export function insideRel(base: string, path: string): string | undefined {
  const rel = relative(base, resolve(base, path));
  if (rel === "") return "";
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) return undefined;
  return rel.split(sep).join("/");
}

function insidePath(dir: string, given: string, field: string): string {
  if (isAbsolute(given)) throw new AppUsageError(`${field}: use a path relative to the configuration folder, not ${given}`);
  const rel = insideRel(dir, given);
  if (rel === undefined) throw new AppUsageError(`${field}: ${given} is outside the configuration folder`);
  return rel;
}

/** Throws unless every part of `rel` below `dir` is a real folder (no link on the way). */
function realFolders(dir: string, rel: string, field: string): void {
  let at = dir;
  for (const part of rel.split("/").filter((p) => p !== "")) {
    at = resolve(at, part);
    let st;
    try {
      st = lstatSync(at);
    } catch {
      throw new AppUsageError(`${field}: ${rel} does not exist`);
    }
    if (st.isSymbolicLink() || !st.isDirectory()) throw new AppUsageError(`${field}: ${rel} must be a real folder, not a link or a file`);
  }
}

/** Reads and checks a `rewa.app/1` file. Throws AppUsageError (exit 2). */
export function loadAppConfig(path: string): AppConfig {
  const file = resolve(path);
  const dir = dirname(file);
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    throw new AppUsageError(`cannot read the configuration ${file}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new AppUsageError(`${file} is not JSON`);
  }
  const parsed = configShape.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `/${i.path.join("/")}: ${i.message}`).join("; ");
    throw new AppUsageError(`${file} is not a ${APP_SCHEMA} configuration: ${issues}. A complete one: ${exampleConfig(dir)}`);
  }
  const c = parsed.data;
  const lone: string[] = [];
  for (const [i, w] of c.source.run.entries()) if (hasLoneSurrogate(w)) lone.push(`/source/run/${i}`);
  for (const [i, w] of c.candidate.run.entries()) if (hasLoneSurrogate(w)) lone.push(`/candidate/run/${i}`);
  for (const [field, vars] of [["/env", c.env], ["/source/env", c.source.env], ["/candidate/env", c.candidate.env]] as const)
    for (const [k, v] of Object.entries(vars ?? {})) if (hasLoneSurrogate(v)) lone.push(`${field}/${k}`);
  if (lone.length > 0) {
    throw new AppUsageError(`${file} is not a ${APP_SCHEMA} configuration: ${lone.map((f) => `${f}: half of a surrogate pair (a lone surrogate) cannot be passed as UTF-8 text`).join("; ")}. A complete one: ${exampleConfig(dir)}`);
  }
  const fresh: string[] = [];
  for (const [i, f] of c.fresh.entries()) {
    const rel = insidePath(dir, f, `fresh[${i}]`);
    if (rel === "") throw new AppUsageError(`fresh[${i}]: name a folder below the configuration folder, not the folder itself`);
    realFolders(dir, rel, `fresh[${i}]`);
    if (fresh.some((x) => x === rel || x.startsWith(rel + "/") || rel.startsWith(x + "/")))
      throw new AppUsageError(`fresh[${i}]: ${rel} overlaps another fresh folder`);
    fresh.push(rel);
  }
  const casesRel = insidePath(dir, c.cases, "cases");
  const casesFile = resolve(dir, casesRel);
  const st = (() => {
    try {
      return lstatSync(casesFile);
    } catch {
      throw new AppUsageError(`cases: ${c.cases} does not exist`);
    }
  })();
  if (!st.isFile() || st.nlink !== 1) throw new AppUsageError(`cases: ${c.cases} must be a regular, unlinked file`);
  if (st.size > CASES_FILE_MAX) throw new AppUsageError(`cases: ${c.cases} is larger than 1 MiB`);
  const cwd = c.source.cwd === undefined ? "" : insidePath(dir, c.source.cwd, "source.cwd");
  if (cwd !== "" && !fresh.some((f) => cwd === f || cwd.startsWith(f + "/")))
    throw new AppUsageError("source.cwd: name a folder inside one of the fresh folders, so it exists in every sandbox");
  const normalize = [...new Set(c.normalize ?? [])].sort();
  return {
    file,
    dir,
    bytes,
    source: { run: c.source.run, cwd, env: c.source.env ?? {} },
    candidate: { run: c.candidate.run, ...(c.candidate.build ? { build: c.candidate.build } : {}), env: c.candidate.env ?? {} },
    env: c.env ?? {},
    fresh,
    casesFile,
    normalize,
    ignore: { extra: c.ignore?.extra ?? [] },
    limits: { ...DEFAULT_LIMITS, ...(c.limits ?? {}) },
  };
}

/** Wrong lines that are named in one message. */
const MOST_WRONG = 20;

/** Reads the JSONL cases file: one `{name, args, stdin?}` object per non-blank line. All wrong lines are named at once. */
export function loadCases(config: AppConfig): AppCase[] {
  const text = readFileSync(config.casesFile, "utf8");
  const out: AppCase[] = [];
  const names = new Set<string>();
  const wrong: string[] = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === "") continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      wrong.push(`cases line ${i + 1} is not JSON`);
      continue;
    }
    const r = caseShape.safeParse(raw);
    if (!r.success) {
      const given = (raw as { name?: unknown } | null)?.name;
      wrong.push(`cases line ${i + 1}: ${r.error.issues.map((x) => `/${x.path.join("/")}${x.path[0] === "name" && typeof given === "string" ? ` ${JSON.stringify(given.slice(0, 80))}` : ""}: ${x.message}`).join("; ")}`);
      continue;
    }
    const lone = loneFields(r.data);
    if (lone.length > 0) {
      wrong.push(`cases line ${i + 1}: case ${r.data.name}: ${lone.join(", ")} ${lone.length === 1 ? "holds" : "hold"} half of a surrogate pair (a lone surrogate), which UTF-8 text has no place for; write raw bytes as stdinBase64`);
      continue;
    }
    const key = r.data.name.toLowerCase();
    if (names.has(key)) wrong.push(`cases line ${i + 1}: case name ${r.data.name} is used twice (names are compared without case)`);
    names.add(key);
    out.push(r.data);
    if (out.length > MAX_CASES) throw new AppUsageError(`the cases file holds more than ${MAX_CASES} cases`);
  }
  if (wrong.length > 0) throw new AppUsageError(`${wrong.slice(0, MOST_WRONG).join("\n")}${wrong.length > MOST_WRONG ? `\nand ${wrong.length - MOST_WRONG} more lines` : ""}\nA complete line: ${EXAMPLE_CASE}`);
  if (out.length === 0) throw new AppUsageError("the cases file holds no cases");
  return out;
}
