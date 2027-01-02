// `rewrite guard --hook`: a PreToolUse hook that says whether an agent's file
// tool may write a path while a rewrite is open. It is advice, not a security
// boundary: it runs with the user's rights and sees only the file tools, not
// what a shell command writes.

import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, posix, resolve } from "node:path";
import type { Readable } from "node:stream";
import type { CommandContext } from "../toolkit-cli/command.js";
import { CliStop } from "../toolkit-cli/shared.js";
import type { Answer } from "./answer.js";
import { checkFiles } from "./parts.js";
import { ownership, planned } from "./port.js";
import { HOME, type Rewrite, openRewrite, steady } from "./state.js";

const WRITE_TOOLS = new Set([
  "write", "edit", "multiedit", "notebookedit", "write_file", "edit_file", "replace", "replace_in_file",
  "str_replace_editor", "apply_patch", "applypatch", "patch", "create_file", "write_to_file",
]);
const RECORD_CONFIG = /^rewa\.(app|http|web)(?:\.[\w-]+)?\.json$/;
const RECORD_CASES = new Set(["cases.jsonl", "requests.jsonl", "flows.json"]);
const RECORD_DIR = /^(?:app|http|web)-record(?:-.+)?$/;

export type GuardRule = "outside-port" | "original" | "rewrite-state" | "other-package" | "invalid-path";

export type GuardVerdict = { allow: true } | { allow: false; rule: GuardRule; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

function deny(rule: GuardRule, detail: string, out: string): GuardVerdict {
  const one = detail.replace(/\s+/g, " ").trim();
  return { allow: false, rule, message: `denied (${rule}): ${one}. Write only inside the port folder "${out}".` };
}

/** Strips what Windows ignores in a segment: an NTFS stream suffix and trailing dots and spaces. */
function stripWindowsAliases(p: string): string | undefined {
  const parts = p.split(/[\\/]/);
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    let seg = parts[i]!;
    if (seg === "") {
      out.push("");
      continue;
    }
    if (i === 0 && /^[A-Za-z]:$/.test(seg)) {
      out.push(`${seg[0]!.toUpperCase()}:`);
      continue;
    }
    // `C:foo` is relative to the current folder of drive C, which cannot be checked safely.
    if (i === 0 && /^[A-Za-z]:/.test(seg)) return undefined;
    const colon = seg.indexOf(":");
    if (colon >= 0) seg = seg.slice(0, colon);
    if (seg === "") return undefined;
    const spaced = seg.replace(/ +$/, "");
    if (spaced === "." || spaced === "..") {
      out.push(spaced);
      continue;
    }
    seg = seg.replace(/[. ]+$/, "");
    if (seg === "") return undefined;
    out.push(seg);
  }
  return out.join("/");
}

function splitRoot(p: string, windows: boolean): { root: string; rest: string[] } | undefined {
  const parts = p.split(windows ? /[\\/]/ : /\//);
  if (windows) {
    if (parts[0] !== undefined && /^[A-Za-z]:$/.test(parts[0])) return { root: `${parts[0][0]!.toUpperCase()}:/`, rest: parts.slice(1) };
    if (parts[0] === "" && parts[1] === "" && parts[2] !== undefined && parts[2] !== "" && parts[3] !== undefined && parts[3] !== "") {
      return { root: `//${parts[2]}/${parts[3]}/`, rest: parts.slice(4) };
    }
  }
  if (parts[0] === "") return { root: "/", rest: parts.slice(1) };
  return undefined;
}

/**
 * An absolute path with "/" separators and no `.` or `..`. `windows` reads `\` as a separator and drive
 * letters; `aliases` also drops trailing dots and spaces and NTFS streams, as Windows opens them.
 */
export function canonicalPath(path: string, cwd: string, windows: boolean, aliases: boolean): string | undefined {
  let raw = path;
  if (windows) {
    if (aliases) {
      raw = raw.replace(/^[\\/]{2}[?.][\\/]/, "");
      const stripped = stripWindowsAliases(raw);
      if (stripped === undefined) return undefined;
      raw = stripped;
    } else {
      raw = raw.replaceAll("\\", "/");
    }
  }
  const sep = windows ? /[\\/]/ : /\//;
  const abs = splitRoot(raw, windows);
  let root: string;
  let rest: string[];
  if (abs !== undefined) {
    root = abs.root;
    rest = abs.rest;
  } else {
    if (windows && /^[A-Za-z]:/.test(raw)) return undefined;
    const base = splitRoot(cwd, windows);
    if (base === undefined) return undefined;
    root = base.root;
    rest = [...base.rest, ...raw.split(sep)];
  }
  const out: string[] = [];
  for (const seg of rest) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(seg);
  }
  return `${root}${out.join("/")}`;
}

/** Whether `target` is `dir` or below it. Both are absolute paths with "/" separators. */
export function insidePath(dir: string, target: string, foldCase: boolean): boolean {
  const a = foldCase ? dir.toLowerCase() : dir;
  const b = foldCase ? target.toLowerCase() : target;
  if (b === a) return true;
  const prefix = a.endsWith("/") ? a : `${a}/`;
  return b.startsWith(prefix);
}

function strictlyInside(dir: string, target: string, foldCase: boolean): boolean {
  const a = foldCase ? dir.toLowerCase() : dir;
  const b = foldCase ? target.toLowerCase() : target;
  const prefix = a.endsWith("/") ? a : `${a}/`;
  return b.startsWith(prefix);
}

function relativeInside(dir: string, target: string): string {
  const prefix = dir.endsWith("/") ? dir : `${dir}/`;
  return target.slice(prefix.length);
}

/** The real location of `p`: the real path of its nearest existing ancestor plus the rest. Null for a dangling link. */
function realLocation(p: string): string | null {
  let cur = resolve(p);
  const rest: string[] = [];
  for (;;) {
    try {
      const real = realpathSync.native(cur);
      return rest.length === 0 ? real : join(real, ...rest.reverse());
    } catch {
      try {
        if (lstatSync(cur).isSymbolicLink()) return null;
      } catch {
        // does not exist: try the parent
      }
    }
    const parent = dirname(cur);
    if (parent === cur) return resolve(p);
    rest.push(basename(cur));
    cur = parent;
  }
}

interface PathSet {
  native?: string;
  windows: string;
  real?: string;
  realWin?: string;
}

interface Place {
  win: boolean;
  rootNative: string;
  rootWindows: string;
  realRoot?: string;
  realRootWin?: string;
  portNative: string;
  portWindows: string;
  realPort: string;
  realPortWin: string;
  protectedDirs: PathSet[];
  protectedFiles: PathSet[];
}

function pathSet(abs: string, cwd: string, win: boolean): PathSet | undefined {
  const windows = canonicalPath(abs, cwd, true, true);
  if (windows === undefined) return undefined;
  const native = win ? windows : canonicalPath(abs, cwd, false, false);
  const host = win ? windows : native;
  if (host === undefined) return undefined;
  const realRaw = realLocation(host);
  const real = realRaw === null ? undefined : canonicalPath(realRaw, host, win, win);
  const realWinRaw = realLocation(windows);
  const realWin = realWinRaw === null ? undefined : canonicalPath(realWinRaw, windows, true, true);
  return { ...(native === undefined ? {} : { native }), windows, ...(real === undefined ? {} : { real }), ...(realWin === undefined ? {} : { realWin }) };
}

function protectedOf(r: Rewrite, win: boolean): { dirs: PathSet[]; files: PathSet[] } {
  const dirs: PathSet[] = [];
  const files: PathSet[] = [];
  const addDir = (abs: string): void => {
    const set = pathSet(abs, r.root, win);
    if (set !== undefined) dirs.push(set);
  };
  const addFile = (abs: string): void => {
    const set = pathSet(abs, r.root, win);
    if (set !== undefined) files.push(set);
  };
  addDir(join(r.root, ...HOME.split("/")));
  addDir(join(r.root, "runs"));
  for (const { file } of checkFiles(r)) {
    const abs = join(r.root, ...file.split("/"));
    addFile(abs);
    try {
      const data = JSON.parse(steady(() => readFileSync(abs, "utf8"))) as Record<string, unknown>;
      for (const key of ["cases", "requests", "flows"]) {
        const value = data[key];
        if (typeof value === "string" && value !== "") addFile(resolve(dirname(abs), value.replaceAll("\\", "/")));
      }
    } catch {
      // Only the record file itself is protected when it cannot be read.
    }
  }
  return { dirs, files };
}

function placeOf(r: Rewrite, platform: NodeJS.Platform): Place | undefined {
  const win = platform === "win32";
  const rootWindows = canonicalPath(r.root, r.root, true, true);
  const portWindows = canonicalPath(r.port, r.root, true, true);
  if (rootWindows === undefined || portWindows === undefined) return undefined;
  const rootNative = win ? rootWindows : canonicalPath(r.root, r.root, false, false);
  const portNative = win ? portWindows : canonicalPath(r.port, r.root, false, false);
  if (rootNative === undefined || portNative === undefined) return undefined;
  const rootHost = win ? rootWindows : rootNative;
  const portHost = win ? portWindows : portNative;
  const realRootRaw = realLocation(rootHost);
  const realPortRaw = realLocation(portHost);
  if (realRootRaw === null || realPortRaw === null) return undefined;
  const realRoot = canonicalPath(realRootRaw, rootHost, win, win);
  const realRootWin = canonicalPath(realRootRaw, rootHost, true, true);
  const realPort = canonicalPath(realPortRaw, portHost, win, win);
  const realPortWin = canonicalPath(realPortRaw, portHost, true, true);
  if (realPort === undefined || realPortWin === undefined) return undefined;
  const protectedPaths = protectedOf(r, win);
  return {
    win,
    rootNative,
    rootWindows,
    ...(realRoot === undefined ? {} : { realRoot }),
    ...(realRootWin === undefined ? {} : { realRootWin }),
    portNative,
    portWindows,
    realPort,
    realPortWin,
    protectedDirs: protectedPaths.dirs,
    protectedFiles: protectedPaths.files,
  };
}

interface TargetForms {
  native: string;
  windows: string;
  real: string;
  realWin: string;
}

function isProtected(place: Place, target: TargetForms): boolean {
  const forms: { value: string; fold: boolean }[] = [
    ...(place.win ? [] : [{ value: target.native, fold: false }]),
    { value: target.windows, fold: true },
    { value: target.real, fold: place.win },
    { value: target.realWin, fold: true },
  ];
  for (const form of forms) {
    const base = posix.basename(form.value);
    const name = form.fold ? base.toLowerCase() : base;
    if (RECORD_CONFIG.test(name) || RECORD_CASES.has(name)) return true;
    const segs = form.value.split("/");
    for (let i = 0; i < segs.length - 1; i++) {
      const a = form.fold ? segs[i]!.toLowerCase() : segs[i]!;
      const b = form.fold ? segs[i + 1]!.toLowerCase() : segs[i + 1]!;
      if (a === ".rewa" && RECORD_DIR.test(b)) return true;
    }
  }
  for (const dir of place.protectedDirs) {
    if (!place.win && dir.native !== undefined && insidePath(dir.native, target.native, false)) return true;
    if (insidePath(dir.windows, target.windows, true)) return true;
    if (dir.real !== undefined && insidePath(dir.real, target.real, place.win)) return true;
    if (dir.realWin !== undefined && insidePath(dir.realWin, target.realWin, true)) return true;
  }
  for (const file of place.protectedFiles) {
    if (!place.win && file.native !== undefined && target.native === file.native) return true;
    if (target.windows.toLowerCase() === file.windows.toLowerCase()) return true;
    if (file.real !== undefined && (place.win ? target.real.toLowerCase() === file.real.toLowerCase() : target.real === file.real)) return true;
    if (file.realWin !== undefined && target.realWin.toLowerCase() === file.realWin.toLowerCase()) return true;
  }
  return false;
}

function decidePath(raw: string, payloadCwd: string, r: Rewrite, part: string | undefined, platform: NodeJS.Platform, place: Place): GuardVerdict {
  const win = place.win;
  const targetWin = canonicalPath(raw, payloadCwd, true, true);
  if (targetWin === undefined) return deny("invalid-path", `${raw} cannot be resolved safely`, r.plan.out);
  const targetNative = win ? targetWin : canonicalPath(raw, payloadCwd, false, false);
  if (targetNative === undefined) return deny("invalid-path", `${raw} cannot be resolved safely`, r.plan.out);
  const targetHost = win ? targetWin : targetNative;
  const realRaw = realLocation(targetHost);
  const realWinRaw = realLocation(targetWin);
  if (realRaw === null || realWinRaw === null) return deny("invalid-path", `${raw} does not resolve to a file inside the port folder`, r.plan.out);
  const real = canonicalPath(realRaw, targetHost, win, win);
  const realWin = canonicalPath(realWinRaw, targetWin, true, true);
  if (real === undefined || realWin === undefined) return deny("invalid-path", `${raw} cannot be resolved safely`, r.plan.out);
  const target: TargetForms = { native: targetNative, windows: targetWin, real, realWin };
  if (isProtected(place, target)) return deny("rewrite-state", `${raw} is REWA state, a record or a case`, r.plan.out);
  const fold = win;
  const inPort =
    (win ? insidePath(place.portWindows, targetWin, true) : insidePath(place.portNative, targetNative, false)) &&
    insidePath(place.portWindows, targetWin, true) &&
    strictlyInside(place.realPort, real, fold) &&
    strictlyInside(place.realPortWin, realWin, true);
  if (inPort) {
    if (part !== undefined) {
      const p = r.plan.packages.find((x) => x.id === part);
      if (p === undefined) return deny("other-package", `the writer's package ${part} is not in the plan`, r.plan.out);
      const rel = relativeInside(place.realPort, real);
      const mine = planned(r, p).some((f) => (win ? f.toLowerCase() === rel.toLowerCase() : f === rel));
      const owner = ownership(r);
      const of = owner(rel);
      if (!mine && of !== p) return deny("other-package", `${raw} belongs to ${of === undefined ? "no package" : `package ${of.id}`}; you write package ${p.id}`, r.plan.out);
    }
    return { allow: true };
  }
  if (real === place.realPort || realWin === place.realPortWin) return deny("outside-port", `${raw} is the port folder itself, not a file inside it`, r.plan.out);
  const inRootReal = (place.realRoot !== undefined && insidePath(place.realRoot, real, fold)) || (place.realRootWin !== undefined && insidePath(place.realRootWin, realWin, true));
  if (inRootReal) return deny("original", `${raw} is in the original tree`, r.plan.out);
  const inRootLex = (win ? insidePath(place.rootWindows, targetWin, true) : insidePath(place.rootNative, targetNative, false)) || insidePath(place.rootWindows, targetWin, true);
  if (inRootLex) return deny("outside-port", `${raw} does not resolve inside the port folder`, r.plan.out);
  return deny("outside-port", `${raw} is outside the port folder`, r.plan.out);
}

function writePaths(data: Record<string, unknown>, tool: string): string[] {
  const input = isRecord(data.tool_input) ? data.tool_input : {};
  const out: string[] = [];
  const add = (v: unknown): void => {
    const t = text(v);
    if (t !== undefined) out.push(t);
  };
  for (const source of [data, input]) {
    for (const key of ["file_path", "filePath", "path", "target_file", "file", "filename"]) add(source[key]);
  }
  const bodies: string[] = [];
  if (typeof data.tool_input === "string") bodies.push(data.tool_input);
  for (const source of [data, input]) {
    for (const key of ["patch", "input", "command", "diff"]) {
      const v = text(source[key]);
      if (v !== undefined) bodies.push(v);
    }
  }
  if (tool === "" || WRITE_TOOLS.has(tool)) {
    for (const body of bodies) {
      for (const m of body.matchAll(/^\*\*\* (?:Add|Update|Delete) File:[ \t]*(.+?)[ \t]*$/gm)) out.push(m[1]!);
      for (const m of body.matchAll(/^\*\*\* Move to:[ \t]*(.+?)[ \t]*$/gm)) out.push(m[1]!);
    }
  }
  return [...new Set(out)];
}

function partOf(data: Record<string, unknown>, env: NodeJS.ProcessEnv): string | undefined {
  const input = isRecord(data.tool_input) ? data.tool_input : {};
  for (const source of [data, input]) {
    for (const key of ["part", "package", "rewa_part", "rewaPart", "REWA_PART"]) {
      const t = text(source[key]);
      if (t !== undefined && t.trim() !== "") return t.trim();
    }
  }
  for (const key of ["REWA_PART", "REWA_PACKAGE"]) {
    const t = text(env[key]);
    if (t !== undefined && t.trim() !== "") return t.trim();
  }
  return undefined;
}

/** Finds the open rewrite above `cwd`, or undefined when there is none or its plan cannot be read. */
function rewriteAt(cwd: string): Rewrite | undefined {
  try {
    return openRewrite(cwd);
  } catch {
    return undefined;
  }
}

/** The allow or deny decision for one hook payload. */
export function guardDecision(payload: unknown, env: NodeJS.ProcessEnv, cwd: string): GuardVerdict {
  const data = isRecord(payload) ? payload : {};
  const stated = text(data.cwd);
  const payloadCwd = stated !== undefined && isAbsolute(stated) ? stated : cwd;
  const tool = (text(data.tool_name) ?? text(data.tool) ?? "").toLowerCase();
  const paths = writePaths(data, tool);
  const isWrite = tool === "" ? paths.length > 0 : WRITE_TOOLS.has(tool);
  if (!isWrite) return { allow: true };
  const r = rewriteAt(payloadCwd);
  if (r === undefined) return { allow: true };
  if (paths.length === 0) return deny("invalid-path", "the payload names no file to write", r.plan.out);
  const part = partOf(data, env);
  const platform = process.platform;
  const place = placeOf(r, platform);
  if (place === undefined) return deny("invalid-path", "the port folder named by the plan cannot be resolved", r.plan.out);
  for (const raw of paths) {
    const verdict = decidePath(raw, payloadCwd, r, part, platform, place);
    if (!verdict.allow) return verdict;
  }
  return { allow: true };
}

async function readInput(stream: Readable): Promise<string> {
  if (stream === process.stdin && process.stdin.isTTY === true) return "";
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += bytes.length;
    if (size > 2 * 1024 * 1024) break;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** `rewrite guard --hook`: reads a PreToolUse payload and allows or denies with exit 2 and one line on stderr. */
export async function guardHook(args: { hook?: boolean }, ctx: CommandContext, input: Readable = process.stdin): Promise<Answer> {
  if (args.hook !== true) throw new CliStop(2, "rewrite guard reads a PreToolUse hook payload on standard input. Add --hook.");
  const raw = await readInput(input);
  let payload: unknown = {};
  if (raw.trim() !== "") {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }
  const verdict = guardDecision(payload, ctx.env, ctx.cwd);
  if (verdict.allow) return { exitCode: 0, text: "", json: { schema: "rewa.rewrite-guard/1", decision: "allow" } };
  throw new CliStop(2, verdict.message);
}
