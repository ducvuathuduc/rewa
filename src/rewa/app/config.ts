// `rewa.app/1`: the configuration of an app record/replay run.
//
// A file, not flags, because Windows PowerShell 5.1 drops embedded double
// quotes from native arguments. Every path in it is relative to the folder of
// the configuration file and must stay inside it. Fresh folders are copied
// into each case's sandbox, so they must hold only real folders and regular,
// unlinked files (the same rule as Repair Guard snapshots).

import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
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

export const EXAMPLE_CASE = '{"name":"help","args":["--help"],"stdin":""}';
export const EXAMPLE_CONFIG = `{"schema":"${APP_SCHEMA}","source":{"run":["node","cli.mjs"]},"candidate":{"run":["./port/cli"]},"fresh":[],"cases":"cases.jsonl"}, with one case per line in cases.jsonl: ${EXAMPLE_CASE}`;

const argv = z.array(z.string().min(1)).min(1).max(64);
const configShape = z
  .object({
    $schema: z.string().optional(),
    schema: z.literal(APP_SCHEMA),
    source: z.object({ run: argv, cwd: z.string().min(1).optional() }).strict(),
    candidate: z.object({ run: argv, build: argv.optional() }).strict(),
    fresh: z.array(z.string().min(1)).max(32),
    cases: z.string().min(1),
    normalize: z.array(z.enum(NORMALIZERS)).max(NORMALIZERS.length).optional(),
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
    stdin: z.string().max(1_048_576).optional(),
  })
  .strict();

export type AppCase = z.infer<typeof caseShape>;

export interface AppConfig {
  /** Absolute path of the configuration file. */
  file: string;
  /** Folder of the configuration file; every relative path resolves here. */
  dir: string;
  /** The configuration file's bytes, for digests. */
  bytes: Buffer;
  source: { run: string[]; cwd: string };
  candidate: { run: string[]; build?: string[] };
  /** Fresh folders as given, posix separators. */
  fresh: string[];
  /** Cases file, absolute. */
  casesFile: string;
  normalize: Normalizer[];
  limits: Limits;
}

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
    throw new AppUsageError(`${file} is not a ${APP_SCHEMA} configuration: ${issues}. A complete one: ${EXAMPLE_CONFIG}`);
  }
  const c = parsed.data;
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
    source: { run: c.source.run, cwd },
    candidate: { run: c.candidate.run, ...(c.candidate.build ? { build: c.candidate.build } : {}) },
    fresh,
    casesFile,
    normalize,
    limits: { ...DEFAULT_LIMITS, ...(c.limits ?? {}) },
  };
}

/** Reads the JSONL cases file: one `{name, args, stdin?}` object per non-blank line. */
export function loadCases(config: AppConfig): AppCase[] {
  const text = readFileSync(config.casesFile, "utf8");
  const out: AppCase[] = [];
  const names = new Set<string>();
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (line.trim() === "") continue;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      throw new AppUsageError(`cases line ${i + 1} is not JSON`);
    }
    const r = caseShape.safeParse(raw);
    if (!r.success) throw new AppUsageError(`cases line ${i + 1}: ${r.error.issues.map((x) => `/${x.path.join("/")}: ${x.message}`).join("; ")}. A complete line: ${EXAMPLE_CASE}`);
    const key = r.data.name.toLowerCase();
    if (names.has(key)) throw new AppUsageError(`cases line ${i + 1}: case name ${r.data.name} is used twice (names are compared without case)`);
    names.add(key);
    out.push(r.data);
    if (out.length > MAX_CASES) throw new AppUsageError(`the cases file holds more than ${MAX_CASES} cases`);
  }
  if (out.length === 0) throw new AppUsageError("the cases file holds no cases");
  return out;
}
