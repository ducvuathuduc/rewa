import ts from "typescript";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { analyze, resolveFile, type Sources, type Binding } from "./analyze.js";
import { mine, probes, type Data } from "./cases.js";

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
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, clean(v, depth + 1)]),
  );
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

/** Runs a call with a fresh scratch directory as cwd and temp dir; returns its file effects. */
async function inScratch<T>(scratch: string, run: () => Promise<T>): Promise<{ value: T; files: Data[] }> {
  rmSync(scratch, { recursive: true, force: true });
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
}

export type Extra = { api: string; args: Data[] };
export async function observe(
  files: Sources,
  dir: string,
  seed: number,
  extra: Extra[] = [],
) {
  const plan = analyze(files);
  if (plan.unresolved.length || !plan.bindings.length)
    throw Error(
      "Incomplete package inventory: " + JSON.stringify(plan.unresolved),
    );
  const src = join(dir, "source");
  compile(files, src);
  const req = createRequire(pathToFileURL(join(src, "entry.js")));
  const corpus = mine(files);
  const rows: Case[] = [],
    contracts: Record<string, unknown>[] = [];
  const byFunction = new Map<Function, Binding>();
  const roots = new Map<string, any>();
  for (const entry of new Set(plan.bindings.map((b) => b.file))) {
    const mod = req(join(src, entry.replace(/\.[cm]?tsx?$/, ".js")));
    const known = plan.bindings.filter((b) => b.file === entry);
    const extra = Object.keys(mod).filter(
      (k) => !known.some((b) => b.symbol === k),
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
            p.type,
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
        ? probes(base, value.length, corpus, seed)
        : [{ origin: "constant", args: [] }];
      if (fn && !member)
        for (const x of extra)
          if (x.api === binding.api)
            inputs.push({ args: x.args, origin: "supplied" });
      let returned = 0;
      for (const input of inputs) {
        const args = structuredClone(input.args);
        let output: unknown = value,
          error: string | undefined;
        const scratch = join(dir, "fs-ts", String(rows.length));
        if (fn)
          await inScratch(scratch, async () => {
            try {
              output = await Reflect.apply(
                value,
                member ? root : undefined,
                args,
              );
            } catch (e) {
              error = e instanceof Error ? e.message : String(e);
            }
          });
        if (error === undefined) returned++;
        const observation: Record<string, Data> =
          error === undefined
            ? { result: clean(output), after: clean(args) }
            : { error, after: clean(args) };
        // File effects are part of the observation: a copy is not a move.
        const files = fn ? fileEffects(scratch) : [];
        if (files.length) observation.files = files;
        rows.push({
          api: binding.api,
          id: String(rows.length),
          member,
          args: input.args,
          origin: input.origin,
          value: observation,
        });
        if (rows.length > 20000)
          throw Error("Too many cases for one package run");
      }
      if (!returned)
        throw Error(
          "No successful calls for " +
            binding.api +
            "." +
            member +
            "; needs a typed fixture",
        );
      if (!member && fn) {
        details.arities = [...new Set(inputs.map((i) => i.args.length))].sort(
          (a, b) => a - b,
        );
        const samples = rows.filter((r) => r.api === binding.api);
        const shape = (x: Data) =>
          Array.isArray(x) ? "array" : x === null ? "null" : typeof x;
        details.inputs = Array.from(
          { length: Math.max(...inputs.map((i) => i.args.length)) },
          (_, j) => [
            ...new Set(
              inputs.flatMap((i) =>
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
        timeout: 3000,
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
  const { files, seed, extra } = JSON.parse(
    readFileSync(join(dir, "sources.json"), "utf8"),
  );
  await observe(new Map(files), dir, seed, extra);
}
