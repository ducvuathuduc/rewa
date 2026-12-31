// The two halves of every check: a build of the port, and the gate over the
// functions of the plan, each looked up where the plan put it.

import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import type { AdapterPair, BuildResult, TargetAdapter } from "../adapters/types.js";
import { currentKeyValues } from "../config.js";
import { stubCheck } from "../engine/parity-gate.js";
import { traceFileName } from "../engine/recorder.js";
import type { Sandbox } from "../engine/sandbox.js";
import type { StubHit, UnitRef, UnitSignature } from "../engine/types.js";
import { type PackageGateResult, gatePackage } from "../port-project/package-gate.js";
import type { CommandContext } from "../toolkit-cli/command.js";
import type { ProgressLine } from "../toolkit-cli/gate-progress.js";
import { languageName } from "../toolkit-cli/languages.js";
import { checkToolchains, loadRunConfigFile, openRunSandbox, reportFiles, requireWrites, sourceCommit } from "../toolkit-cli/shared.js";
import { lacks } from "./libraries.js";
import { inModules } from "./modules.js";
import { HOME, type PlannedPackage, type Rewrite } from "./state.js";
import { TARGETS, plainBuild } from "./targets.js";
import { type Declared, NO_ANSWER } from "./units.js";

/** What a build for calling functions says about a port that has none. It may compile nevertheless. */
const NO_FUNCTION = /^\s*no public function in /;

/** Compiles the port in `dir`. `calls`: its functions are called afterwards, so what is built for that comes first. */
export async function buildPort(pair: AdapterPair, dir: string, own: readonly string[], calls: boolean): Promise<BuildResult> {
  if (calls) {
    const adapter = pair.target();
    try {
      const built = await adapter.build(dir);
      if (built.exitCode !== 0 && !NO_FUNCTION.test(built.output)) return built;
      calls = built.exitCode === 0;
    } finally {
      adapter.dispose?.();
    }
    // The build for calling functions leaves out the files in which a program begins.
    if (calls && !own.some((f) => TARGETS[pair.targetLang]!.program.test(f))) return { exitCode: 0, output: "" };
  }
  return plainBuild(pair, dir, own);
}

/** What each function is called in a result: by its name, with its file where two have the same one. */
export function apiNames(call: readonly Declared[]): Map<Declared, string> {
  const twice = new Set(call.map((d) => d.name).filter((n, i, all) => all.indexOf(n) !== i));
  return new Map(call.map((d) => [d, twice.has(d.name) ? `${d.unit.file}#${d.name}` : d.name]));
}

/** Runs these functions of the original in the project and those of the port in `dir`, and compares them. */
export async function compareFunctions(ctx: CommandContext, r: Rewrite, pair: AdapterPair, dir: string, own: readonly string[], call: readonly Declared[], line: ProgressLine): Promise<PackageGateResult> {
  const keyValues = currentKeyValues();
  const open = (unit: UnitRef): Sandbox => {
    const sandbox = openRunSandbox(ctx, r.root, { approved: true, allowedHosts: [], engine: "toolkit-cli" });
    sandbox.audit.append("toolkit-cli", "run_start", { command: "rewrite check", pair: pair.pair, unit: `${unit.file}#${unit.symbol}` });
    requireWrites(sandbox, [traceFileName(unit), ...reportFiles(unit)]);
    return sandbox;
  };
  const first = { unit: call[0]!.unit, sandbox: open(call[0]!.unit) };
  const toolchain = await checkToolchains(ctx.registry(), pair, first.sandbox);
  const to = new Map(r.plan.packages.flatMap((p) => p.files.map((f) => [f.path, posix.relative(r.plan.out, f.to)] as const)));
  const names = new Map(call.map((d) => [`${d.unit.file}#${d.unit.symbol}`, d.name]));
  const inPort = (sig: UnitSignature): UnitSignature => {
    const { file, symbol } = sig.unit;
    const name = names.get(`${file}#${symbol}`);
    // The owner in a name like `Cart.total` helps to find the right one, so it stays unless the plan renames it.
    const renamed = name !== undefined && symbol.replace(/\(.*$/, "").split(/[.:\\#]+/).at(-1) !== name;
    return { ...sig, unit: { file: to.get(file) ?? file, symbol: renamed ? name : symbol } };
  };
  // Unfinished places are named by the check itself. Here they would fail every function of the package.
  const whole = own.filter((f) => stubCheck([{ file: f, text: readFileSync(join(dir, f), "utf8") }]).length === 0);
  const ranWith = pair.source().ranWith?.(r.root);
  const result = await gatePackage(
    {
      repoRoot: r.root,
      portDir: dir,
      pair: { ...pair, source: () => inModules(pair.source(), r.plan, pair.sourceLang), target: () => port(pair.target(), inPort, whole) },
      commit: sourceCommit(r.root),
      toolchain,
      keyValues,
      config: (unit) => loadRunConfigFile(undefined, unit, keyValues, {}),
      sandbox: (unit) => (unit === first.unit ? first.sandbox : open(unit)),
      onProgress: line.tell,
      memory: join(r.root, HOME, "failed"),
    },
    { units: [...apiNames(call)].map(([d, api]) => ({ api, unit: d.unit })), notChecked: [] },
  );
  const said = ranWith === undefined ? result : { ...result, ranWith };
  // Then each of them is missing, which only some of them may be.
  if (result.build !== undefined && NO_FUNCTION.test(result.build)) return { decision: "failed", exitCode: 1, units: [...apiNames(call).values()].map((api) => ({ api, verdict: "failed", cases: 0, reason: `the ${languageName(pair.targetLang)} port has no public function for ${api}` })), notChecked: [] };
  if (!result.notChecked.some((n) => NO_ANSWER.test(n.reason))) return said;
  const files = new Set(call.map((d) => d.unit.file));
  const why = await lacks(r, r.plan.packages.filter((p) => p.files.some((f) => files.has(f.path))));
  return why === undefined ? said : { ...said, notChecked: result.notChecked.map((n) => (NO_ANSWER.test(n.reason) ? { ...n, reason: why } : n)) };
}

/** The port's side: each function is looked up where the plan put it, and only finished files count. */
function port(target: TargetAdapter, inPort: (sig: UnitSignature) => UnitSignature, files: readonly string[]): TargetAdapter {
  const [build, one, many] = [target.build.bind(target), target.runCase.bind(target), target.runCases?.bind(target)];
  target.portFiles = () => [...files];
  target.build = (dir, sig) => build(dir, sig === undefined ? undefined : inPort(sig));
  target.runCase = (dir, sig, cs, env) => one(dir, inPort(sig), cs, env);
  if (many !== undefined) target.runCases = (dir, sig, cases, env) => many(dir, inPort(sig), cases, env);
  return target;
}

/**
 * Places of the port that nobody has written yet. A word that the original uses too, such as "todo" in a list of
 * tasks, says nothing there; an empty body does.
 */
export function unwritten(r: Rewrite, p: PlannedPackage, dir: string, own: readonly string[]): StubHit[] {
  if (p.part === "outline") return [];
  const usual = new Set(stubCheck(p.files.map((f) => ({ file: f.path, text: readFileSync(join(r.root, f.path), "utf8") }))).map((h) => h.marker));
  const { empty } = TARGETS[r.plan.to]!;
  return own.flatMap((file) => {
    const text = readFileSync(join(dir, file), "utf8");
    const bodies = text.split("\n").flatMap((l, i) => (l.includes(empty) ? [{ marker: empty, file, line: i + 1 }] : []));
    return [...bodies, ...stubCheck([{ file, text }]).filter((h) => !usual.has(h.marker) && !bodies.some((b) => b.line === h.line))];
  });
}
