import ts from "typescript";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Script } from "node:vm";
import type { Said } from "../adapters/lang/near.js";
import { analyze, resolveFile, type Param, type Sources, type Binding } from "./analyze.js";
import { UNTYPED, mine, outsideTypes, probes, type Data, type Probe } from "./cases.js";

function compile(files: Sources, out: string) {
  for (const [file, text] of files) {
    if (!/\.[cm]?tsx?$/.test(file)) continue;
    const path = join(out, file.replace(/\.[cm]?tsx?$/, ".js"));
    mkdirSync(dirname(path), { recursive: true });
    const js = ts.transpileModule(text, {
      fileName: file,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
      },
    }).outputText;
    // Source code can use .js (NodeNext), .ts, or extensionless imports.
    const linked = js.replace(
      /require\((["'])(\.[^"']+)\1\)/g,
      (call, _, s) => {
        const target = resolveFile(files, posix.join(posix.dirname(file), s));
        if (!target) return call;
        const rel = posix
          .relative(posix.dirname(file), target)
          .replace(/\.[cm]?tsx?$/, ".js");
        return (
          "require(" +
          JSON.stringify(rel.startsWith(".") ? rel : "./" + rel) +
          ")"
        );
      },
    );
    writeFileSync(path, linked);
  }
  writeFileSync(join(out, "package.json"), '{"type":"commonjs"}');
}

function clean(value: unknown, depth = 0): Data {
  if (depth > 15) throw Error("Unsupported deep or recursive result");
  if (value === undefined) return { $undefined: true };
  if (value === null || typeof value === "boolean" || typeof value === "string")
    return value;
  if (typeof value === "number") {
    if (Object.is(value, -0)) return { $number: "-0" };
    if (!Number.isFinite(value)) return { $number: String(value) };
    return value;
  }
  if (Array.isArray(value)) {
    // JSON and Go slices have no holes: a hole would silently become null.
    for (let i = 0; i < value.length; i++) {
      if (!(i in value)) throw Error("Unsupported result: sparse array (index " + i + " is a hole)");
    }
    return value.map((x) => clean(x, depth + 1));
  }
  if (value instanceof Uint8Array) return [...value];
  if (
    typeof value !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw Error("Unsupported result: " + typeof value);
  // A property that holds undefined reads like one that is not there, and JSON does not write it.
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined).map(([k, v]) => [k, clean(v, depth + 1)]),
  );
}

/** What a call throws: its text, and its kind unless it is a plain Error (named as harness/node/runner.mjs does). */
function thrown(e: unknown): { error: string; kind?: string } {
  if (e === null || typeof e !== "object" || typeof (e as Error).message !== "string") return { error: String(e) };
  const { name, message } = e as Error;
  const kind = typeof name === "string" && name !== "" && name !== "Error" ? name : (e.constructor?.name ?? "Error");
  return { error: message, ...(kind === "Error" || kind === "Object" ? {} : { kind }) };
}

/**
 * Whether the program made this error itself: its stack starts where the source
 * says `new RangeError(`. The words of such an error are the program's, those of
 * `null.x` or JSON.parse belong to the JavaScript runtime. Undefined for what
 * has no stack, such as a thrown text.
 */
function ownError(e: unknown, source: readonly string[]): boolean | undefined {
  const stack = (e as Error | null)?.stack;
  if (typeof stack !== "string") return undefined;
  const top = /\n\s+at (.*)/.exec(stack)?.[1] ?? "";
  const at = /^(?:.*\()?(.+):(\d+):(\d+)\)?$/.exec(top);
  if (at === null || !source.some((dir) => at[1]!.replace(/^file:\/+/, "").startsWith(dir))) return false;
  if (top.startsWith("new ")) return true;
  const line = readFileSync(at[1]!, "utf8").split("\n")[Number(at[2]) - 1] ?? "";
  const made = /^(?:new\s+)?[\w$.]*?([\w$]+)\s*\(/.exec(line.slice(Number(at[3]) - 1))?.[1];
  return made !== undefined && made === (e as Error).constructor?.name;
}

/** What the calls print. The text is part of what a function does, so a port has to print it too. */
class Printed {
  text = "";
  private readonly write = process.stdout.write;
  constructor() {
    process.stdout.write = ((chunk: string | Uint8Array, encoding?: BufferEncoding | (() => void), done?: () => void) => {
      if (this.text.length <= ANSWER_MAX) this.text += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
      const then = typeof encoding === "function" ? encoding : done;
      if (then !== undefined) process.nextTick(then);
      return true;
    }) as typeof process.stdout.write;
  }
  take(): string {
    const said = this.text;
    this.text = "";
    return said;
  }
  end(): void {
    process.stdout.write = this.write;
  }
}

/** A call that did not come back in time. */
class Endless extends Error {}
/** The longest a call from the tests may take, and one that REWA made up; the second run gives every call more. */
const PATIENCE = { tests: 20_000, made: 1_000, tired: 25 };
const CALL = "__rewaCall";
const calling = new Script(`${CALL}()`);

/** The answer of a call, or Endless: a loop that never ends would otherwise take the check of the whole package with it. */
async function within(ms: number, run: () => unknown): Promise<unknown> {
  (globalThis as Record<string, unknown>)[CALL] = run;
  let answer: unknown;
  try {
    answer = calling.runInThisContext({ timeout: ms });
  } catch (e) {
    throw (e as { code?: string } | null)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT" ? new Endless() : e;
  }
  if (typeof (answer as { then?: unknown } | null | undefined)?.then !== "function") return answer;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise((_, fail) => (timer = setTimeout(() => fail(new Endless()), ms)));
  try {
    return await Promise.race([answer, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether an answer is longer than ANSWER_MAX, seen without writing it down: its JSON may be longer than any string can be. */
function tooLong(value: unknown): boolean {
  let room = ANSWER_MAX;
  const take = (x: unknown): boolean => {
    if (typeof x === "string") room -= x.length;
    else if (typeof x === "object" && x !== null) {
      const parts: ArrayLike<unknown> = Array.isArray(x) || x instanceof Uint8Array ? x : Object.entries(x).flat();
      room -= parts.length;
      for (let i = 0; room >= 0 && i < parts.length; i++) take(parts[i]);
    } else room -= 1;
    return room >= 0;
  };
  return !take(value);
}

/** Limits of the captured file effects of one call. */
export const FILE_EFFECT_LIMITS = { entries: 200, fileBytes: 1024 * 1024 } as const;

/**
 * Files and directories a call left in its scratch directory, sorted by UTF-8
 * path: {path, kind, size, sha256} for files, {path, kind} otherwise. The
 * generated Go test captures the same list (compare_test.go.tmpl effects).
 * Paths outside the scratch directory are not captured.
 */
export function fileEffects(root: string): Data[] {
  const out: { path: string; entry: Data }[] = [];
  const walk = (rel: string) => {
    for (const d of readdirSync(join(root, rel), { withFileTypes: true })) {
      const path = rel ? rel + "/" + d.name : d.name;
      if (out.length >= FILE_EFFECT_LIMITS.entries) throw Error("Unsupported result: file effects exceed " + FILE_EFFECT_LIMITS.entries + " entries");
      const info = lstatSync(join(root, path));
      if (info.isDirectory()) {
        if (path !== ".tmp") out.push({ path, entry: { path, kind: "dir" } });
        walk(path);
      } else if (info.isFile()) {
        if (info.size > FILE_EFFECT_LIMITS.fileBytes) throw Error("Unsupported result: file effect larger than 1 MiB: " + path);
        const sha256 = createHash("sha256").update(readFileSync(join(root, path))).digest("hex");
        out.push({ path, entry: { path, kind: "file", size: info.size, sha256 } });
      } else out.push({ path, entry: { path, kind: "other" } });
    }
  };
  walk("");
  return out.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))).map((x) => x.entry);
}

const TEMP_VARS = ["TMPDIR", "TMP", "TEMP"] as const;

/** Runs a call with an empty scratch directory as cwd and temp dir. The caller gives another one once a call left files in it. */
async function inScratch<T>(scratch: string, run: () => Promise<T>): Promise<{ value: T; files: Data[] }> {
  mkdirSync(join(scratch, ".tmp"), { recursive: true });
  const cwd = process.cwd();
  const saved = TEMP_VARS.map((k) => [k, process.env[k]] as const);
  process.chdir(scratch);
  for (const k of TEMP_VARS) process.env[k] = join(scratch, ".tmp");
  try {
    return { value: await run(), files: [] };
  } finally {
    process.chdir(cwd);
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

export interface Case {
  api: string;
  id: string;
  member: string;
  args: Data[];
  origin: string;
  value: Data;
  /** Whether the program made the error itself, so that its words and its kind count; absent when nobody can tell. */
  own?: boolean;
}

export type Extra = { api: string; args: Data[] };
/** Generated calls of all functions together, so that a large package stays far from the limit of one run. */
const CALLS = 24_000;
/** More rows than this are no longer checked in a minute. */
const ROWS = 60_000;
/** A longer answer to a generated call, such as a text padded to a million characters, is not kept. */
const ANSWER_MAX = 512 * 1024;
const fromTests = (p: { origin: string }) => p.origin.startsWith("test-") || p.origin === "supplied";
/** At most `most` of the generated calls, spread over all of them. */
function thinned(inputs: Probe[], most: number): Probe[] {
  const made = inputs.filter((p) => !fromTests(p));
  if (made.length <= most) return inputs;
  const kept = new Set(Array.from({ length: most }, (_, i) => made[Math.floor((i * made.length) / most)]));
  return inputs.filter((p) => fromTests(p) || kept.has(p));
}
export async function observe(
  files: Sources,
  dir: string,
  seed: number,
  extra: Extra[] = [],
  /** Seed for up to 40 more generated inputs per function. */
  portSeed?: number,
  /** By public name: what each parameter takes, read by the compiler (types.ts). */
  params: Record<string, Param[]> = {},
  /** By public name: what each function says itself (SignatureCache.textOf). */
  near: Record<string, Said> = {},
) {
  const plan = analyze(files);
  for (const b of plan.bindings) b.params = params[b.api] ?? b.params;
  if (plan.unresolved.length || !plan.bindings.length)
    throw Error(
      "Incomplete package inventory: " + JSON.stringify(plan.unresolved),
    );
  const src = join(dir, "source");
  compile(files, src);
  const req = createRequire(pathToFileURL(join(src, "entry.js")));
  // A stack names a file the way Node loaded it: links followed, a short Windows name such as RUNNER~1 kept.
  const own = [src, realpathSync(src), realpathSync.native(src)].map((path) => join(path, "/"));
  const corpus = mine(files);
  // Calls that did not come back in an earlier run of the same inputs.
  const endlessFile = join(dir, "endless.json");
  const earlier = existsSync(endlessFile) ? new Set(JSON.parse(readFileSync(endlessFile, "utf8")) as string[]) : undefined;
  const endless = new Set(earlier);
  const printed = new Printed();
  const withMore = (b: Binding, arity: number) => {
    const inputs = thinned(probes(b, arity, corpus, seed, near[b.api]), Math.max(40, Math.floor(CALLS / plan.bindings.length)));
    if (portSeed === undefined) return inputs;
    const seen = new Set(inputs.map((p) => JSON.stringify(p.args)));
    const more = probes(b, arity, corpus, portSeed, near[b.api]).filter((p) => p.origin === "generated" && !seen.has(JSON.stringify(p.args)));
    return [...inputs, ...more.slice(-40)];
  };
  // Most calls touch no file, and a directory for each of them costs more than the calls.
  rmSync(join(dir, "fs-ts"), { recursive: true, force: true });
  let room = 0;
  const rows: Case[] = [],
    contracts: Record<string, unknown>[] = [];
  const byFunction = new Map<Function, Binding>();
  const roots = new Map<string, any>();
  for (const entry of new Set(plan.bindings.map((b) => b.file))) {
    const mod = req(join(src, entry.replace(/\.[cm]?tsx?$/, ".js")));
    const known = plan.bindings.filter((b) => b.file === entry);
    // An exported type leaves an undefined property after transpilation.
    const extra = Object.keys(mod).filter(
      (k) => mod[k] !== undefined && !known.some((b) => b.symbol === k) && ![...(plan.enums ?? []), ...(plan.errors ?? [])].some((e) => e.file === entry && e.symbol === k),
    );
    if (extra.length)
      throw Error("Unplanned runtime exports: " + extra.join(", "));
    for (const b of known) {
      if (!(b.symbol in mod)) throw Error("Missing runtime export " + b.api);
      roots.set(b.api, mod[b.symbol]);
      if (typeof mod[b.symbol] === "function" && !byFunction.has(mod[b.symbol]))
        byFunction.set(mod[b.symbol], b);
    }
  }
  for (const binding of plan.bindings) {
    const root = roots.get(binding.api);
    const namespace =
      root &&
      typeof root === "object" &&
      Object.values(root).some((v) => typeof v === "function");
    if (typeof root === "function" && /^class\s/.test(String(root)))
      throw Error("Class requires a constructor contract: " + binding.api);
    const members = namespace
      ? [
          ...new Set([
            ...Object.keys(root),
            ...plan.bindings
              .map((x) => x.symbol)
              .filter(
                (k) =>
                  root[k] !== undefined &&
                  (typeof root[k] === "function" ||
                    typeof root[k] !== "object"),
              ),
          ]),
        ]
      : [""];
    const details: Record<string, unknown> = {
      api: binding.api,
      go: binding.target,
      file: binding.file,
    };
    if (namespace) details.members = members;
    if (typeof root === "function")
      details.parameters =
        binding.params?.map(
          (p) =>
            (p.rest ? "..." : "") +
            p.name +
            (p.optional ? "?" : "") +
            ":" +
            (p.literals?.map((v) => JSON.stringify(v)).join("|") ?? p.type),
        ) ?? root.length;
    if (typeof root !== "function" && !namespace) details.kind = "constant";
    for (const member of members) {
      const value = member ? root[member] : root;
      const fn = typeof value === "function";
      const base =
        member || binding.symbol === "default"
          ? (byFunction.get(value) ?? binding)
          : binding;
      const inputs = fn
        ? withMore(base, value.length)
        : [{ origin: "constant", args: [] }];
      // A counter, a cache or a pattern that remembers its place shows when a call comes again.
      if (fn) {
        const first = inputs.filter((p) => p.origin !== UNTYPED);
        const again = [...first, ...first].slice(0, Math.max(2, Math.min(3, first.length)));
        inputs.push(...again.map(({ args }) => ({ args, origin: "again" })));
      }
      if (fn && !member)
        for (const x of extra)
          if (x.api === binding.api)
            inputs.push({ args: x.args, origin: "supplied" });
      let returned = 0;
      let lost = 0;
      const answers = new Set<string>();
      for (const input of inputs) {
        const made = fn && !fromTests(input);
        const name = `${binding.api}${member && "." + member}`;
        const call = `${name}(${JSON.stringify(input.args).slice(1, -1)})`;
        if (made && earlier?.has(call)) {
          lost++;
          continue;
        }
        const args = structuredClone(input.args);
        let output: unknown = value,
          error: { error: string; kind?: string } | undefined,
          mine: boolean | undefined,
          failed: unknown;
        const scratch = join(dir, "fs-ts", String(room));
        printed.take();
        if (fn)
          await inScratch(scratch, async () => {
            try {
              const patience = made ? (lost < 3 ? PATIENCE.made : PATIENCE.tired) : PATIENCE.tests;
              output = await within(patience * (earlier === undefined ? 1 : 5), () => Reflect.apply(value, member ? root : undefined, args));
            } catch (e) {
              failed = e;
              if (e instanceof Endless) return;
              error = thrown(e);
              mine = ownError(e, own);
            }
          });
        if (failed instanceof Endless) {
          if (!made) throw Error(`${call.slice(0, 300)} did not return within ${PATIENCE.tests / 1000} seconds in the original`);
          lost++;
          endless.add(call);
          continue;
        }
        // Deeper than the stack of the original goes: where that ends is a fact of the computer.
        if (error?.kind === "RangeError" && error.error === "Maximum call stack size exceeded") continue;
        const said = printed.take();
        const files = fn ? fileEffects(scratch) : [];
        if (files.length) room++;
        if (made && (said.length > ANSWER_MAX || tooLong(output) || tooLong(args))) continue;
        if (error === undefined) returned++;
        const observation: Record<string, Data> = {
          ...(error ?? { result: clean(output) }),
          after: clean(args),
          ...(said === "" ? {} : { stdout: said }),
          // File effects are part of the observation: a copy is not a move.
          ...(files.length ? { files } : {}),
        };
        rows.push({
          api: binding.api,
          id: String(rows.length),
          member,
          args: input.args,
          origin: input.origin,
          value: observation,
          ...(mine === undefined ? {} : { own: mine }),
        });
        const { after, ...answer } = observation;
        answers.add(JSON.stringify([answer, JSON.stringify(after) === JSON.stringify(input.args) ? 0 : after]));
        if (rows.length > ROWS)
          throw Error("Too many cases for one package run");
      }
      if (lost > 0) details.endless = lost;
      if (fn && answers.size === 1 && inputs.length > 8) details.oneAnswer = true;
      if (!returned)
        throw Error(
          "No successful calls for " +
            binding.api +
            "." +
            member +
            "; needs a typed fixture",
        );
      const untyped = !member && fn ? outsideTypes(base, corpus) : [];
      if (untyped.length)
        details.notCompared = {
          reason: "test calls with a value outside the declared parameter types: compared only when the port has a place for the value",
          calls: untyped.length,
          examples: untyped.slice(0, 3),
        };
      if (!member && fn) {
        details.arities = [...new Set(inputs.map((i) => i.args.length))].sort(
          (a, b) => a - b,
        );
        const samples = rows.filter((r) => r.api === binding.api);
        const declared = inputs.filter((i) => i.origin !== UNTYPED);
        const shape = (x: Data) =>
          Array.isArray(x) ? "array" : x === null ? "null" : typeof x;
        details.inputs = Array.from(
          { length: Math.max(...declared.map((i) => i.args.length)) },
          (_, j) => [
            ...new Set(
              declared.flatMap((i) =>
                i.args.length > j ? [shape(i.args[j])] : [],
              ),
            ),
          ],
        );
        details.outputs = [
          ...new Set(
            samples.map((c) => {
              const v = c.value as any;
              return "error" in v
                ? "error"
                : v.result?.$undefined
                  ? "undefined"
                  : shape(v.result);
            }),
          ),
        ];
      }
    }
    if (!members.length) throw Error("No members for " + binding.api);
    contracts.push(details);
  }
  if (rows.filter((r) => r.origin === "supplied").length !== extra.length)
    throw Error("Extra inputs must name callable public exports");
  printed.end();
  writeFileSync(endlessFile, JSON.stringify([...endless]));
  for (const bin of plan.bins) {
    const file = plan.commands[bin];
    if (!file) throw Error("No TypeScript entry found for bin " + bin);
    const program = join(src, file.replace(/\.[cm]?tsx?$/, ".js"));
    const api = "cli:" + bin;
    for (const args of [
      [],
      ["--help"],
      ["--version"],
      ["example"],
      ["Sài Gòn"],
      ["--invalid-option"],
    ]) {
      const r = spawnSync(process.execPath, [program, ...args], {
        cwd: dir,
        encoding: "utf8",
        windowsHide: true,
        timeout: 15000,
        input: "",
      });
      if (r.status === null)
        throw Error("Could not run " + api + ": " + r.error?.message);
      rows.push({
        api,
        id: String(rows.length),
        member: "",
        origin: "cli",
        args,
        value: { exit: r.status, stdout: r.stdout, stderr: r.stderr },
      });
    }
    contracts.push({
      api,
      file,
      go: "cmd/" + bin,
      arguments: rows.filter((r) => r.api === api).map((r) => r.args),
    });
  }
  writeFileSync(join(dir, "oracle.json"), JSON.stringify({ rows, contracts }));
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const dir = process.cwd();
  const { files, seed, portSeed, extra, params, near } = JSON.parse(
    readFileSync(join(dir, "sources.json"), "utf8"),
  );
  await observe(new Map(files), dir, seed, extra, portSeed, params, near);
}
