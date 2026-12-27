// What to write before the first gate run: every public function with the
// declaration the port needs, and the conventions the gate relies on.

import { readFileSync, readdirSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { isOpen } from "../adapters/lang/learn.js";
import { bodyOf } from "../adapters/lang/literals.js";
import { originalSignature } from "../adapters/pairs/style.js";
import type { AdapterPair } from "../adapters/types.js";
import { adviceFor } from "../catalog/advice.js";
import { languageTitle } from "../catalog/targets.js";
import { trapsFor } from "../catalog/traps.js";
import { unitId } from "../engine/run-config.js";
import type { CanonicalType } from "../engine/types.js";
import { type Binding, type Param, analyze, snapshot } from "./analyze.js";
import { gateUnits, isGoPackage } from "./package-gate.js";

export interface BriefUnit {
  unit: string;
  original?: string;
  /** Parameters nothing declares a type for: REWA found the one shown here by reading and calling the original. */
  found?: string[];
  /** The same without permission to call the original: nobody knows their types yet. */
  undeclared?: string[];
  /** Declaration the gate calls in the port, after the types no earlier function has declared. */
  port?: string;
  /** Why the gate cannot call this Unit; port it and test it natively. */
  error?: string;
}

export interface PortBrief {
  pair: string;
  repoRoot: string;
  units: BriefUnit[];
  notChecked: { api: string; reason: string }[];
  rules: readonly string[];
  next: string;
}

/** `run`: the original may be called, which shows what a parameter without a type takes. */
export async function portBrief(pair: AdapterPair, repoRoot: string, check?: (path: string) => string, run = false): Promise<PortBrief> {
  const source = pair.source();
  try {
    const found = await gateUnits(pair, source, repoRoot, undefined, check);
    const whole = isGoPackage(pair, repoRoot, check);
    const files = [...new Set(found.units.map(({ unit }) => join(repoRoot, unit.file)))];
    const sources = sourcesAround(files, check);
    const reached = new Set<string>();
    const bindings = whole ? analyze(snapshot(repoRoot, check).files).bindings : [];
    const known = new Map(bindings.map((b) => [b.api, b] as const));
    const declare = pair.style?.signatures();
    const units: BriefUnit[] = [];
    let tables = false;
    for (const { api, unit } of found.units) {
      const row: BriefUnit = { unit: unitId(unit) };
      const bodies = reachedFrom(sources, unit.symbol);
      for (const body of bodies) reached.add(body);
      const throws = bodies.some((body) => THROWS.test(body));
      try {
        const sig = await source.readSignature(repoRoot, unit, undefined, run);
        const untyped = sig.params.filter((p) => isOpen(p.type)).map((p) => p.name);
        if (untyped.length > 0) {
          units.push({ ...row, undeclared: untyped });
          continue;
        }
        tables ||= pair.sortedTables === true && sig.params.some((p) => hasTable(p.type));
        // The port offers the name that the package gives its users, which is not always the one of the function.
        const named = known.get(api)?.target;
        const inPort = named === undefined ? sig : { ...sig, unit: { ...sig.unit, symbol: named } };
        units.push({ ...row, original: originalSignature(pair.sourceLang, sig), ...(sig.inferred === undefined ? {} : { found: sig.inferred }), ...(declare === undefined ? {} : { port: declare(inPort, throws, sig.calls !== undefined && reachedFrom(sources, unit.symbol.split(".")[0]!).some((body) => THROWS.test(body))) }) });
      } catch (e) {
        // The generated Go tests call a whole package through reflection, so mixed types are no obstacle there.
        const { params, target } = known.get(api) ?? {};
        units.push(whole ? { ...row, ...(params === undefined ? {} : { port: mixedGo(target ?? unit.symbol, params, throws) }) } : { ...row, error: (e as Error).message });
      }
    }
    return {
      pair: pair.pair,
      repoRoot,
      units,
      notChecked: whole ? [] : found.notChecked,
      rules: [...(pair.style?.rules ?? []), ...(whole ? GO_PACKAGE_RULES : []), ...(tables && !whole ? [SORTED_TABLES] : []), ...values(bindings), ...traps(pair, [...files.map((file) => readFileSync(check?.(file) ?? file, "utf8")), ...reached].join("\n"))],
      next: "Write the whole port, then run gate with its directory. Repair every function listed as failed, then run gate once more.",
    };
  } finally {
    source.dispose?.();
  }
}

const SORTED_TABLES = "The original keeps the order in which keys were added to a table; the type of the port does not. REWA passes every table with its keys sorted, so go through them in sorted order wherever the order shows in the answer.";
const hasTable = (t: CanonicalType): boolean => (t.t === "map" ? t.fields === undefined || t.fields.some((f) => hasTable(f.type)) : t.t === "list" ? hasTable(t.of) : t.t === "union" ? t.of.some(hasTable) : t.t === "set");

const SKIP = /^(?:\.|(?:node_modules|target|vendor|dist|build|out|go-port|tests?|__tests__)$)/;

/** Code of these files and of the files of the same kind beside and below them, which hold the helpers they call. */
function sourcesAround(files: readonly string[], check: (path: string) => string = (path) => path): string[] {
  const kinds = new Set(files.map((f) => extname(f)));
  const found = new Map<string, string>();
  const visit = (dir: string): void => {
    for (const f of readdirSync(check(dir), { withFileTypes: true })) {
      const path = join(dir, f.name);
      if (found.size >= 400 || SKIP.test(f.name)) continue;
      if (f.isDirectory()) visit(path);
      else if (f.isFile() && kinds.has(extname(f.name)) && !found.has(path)) found.set(path, readFileSync(check(path), "utf8"));
    }
  };
  for (const file of files) if (!found.has(file)) visit(dirname(file));
  return [...found.values()];
}

/** The body of a function and of every function it calls, as far as these files define them. The name of a class stands for its constructor. */
export function reachedFrom(sources: readonly string[], symbol: string): string[] {
  // By these names it would be the constructor of every class.
  const seen = new Set(["constructor", "__init__", "__post_init__"]);
  const bodies: string[] = [];
  const visit = (name: string): void => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const code of sources) {
      const body = bodyOf(code, name);
      if (body === undefined) continue;
      bodies.push(body);
      const above = /\bsuper\b/.test(body) ? new RegExp(`\\bclass\\s+${name.replace(/\$/g, "\\$&")}\\s*(?:extends\\s+|\\(\\s*)([\\w$]+)`).exec(code)?.[1] : undefined;
      if (above !== undefined) visit(above);
      for (const m of body.matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g)) visit(m[1]!);
    }
  };
  visit(symbol.split(/[.#:]+/).at(-1)!);
  return bodies;
}

const THROWS = /\b(?:throw|raise)\b/;

/** A function whose types the plan cannot write down: the caller accepts `any` for each. */
function mixedGo(symbol: string, params: readonly Param[], throws: boolean): string {
  const required = params.filter((p) => !p.optional && !p.rest);
  const more = params.find((p) => p.optional || p.rest);
  const list = [...required.map((p) => `${p.name} any`), ...(more === undefined ? [] : [`${more.name} ...any`])];
  return `func ${symbol[0]!.toUpperCase()}${symbol.slice(1)}(${list.join(", ")}) ${throws ? "(any, error)" : "any"}`;
}

/** The public values that are no functions, by the names the port gives them. */
function values(bindings: readonly Binding[]): string[] {
  const named = bindings.filter((b) => b.params === undefined).map((b) => `${b.target} for ${b.api}`);
  return named.length === 0 ? [] : [`Public values: ${named.join(", ")}.`];
}

/** The calls of the original that give another result in the language of the port, as one rule. */
function traps(pair: AdapterPair, code: string): string[] {
  const title = languageTitle(pair.targetLang);
  const list = (head: string, lines: readonly string[]): string[] => (lines.length === 0 ? [] : [`${head}:\n${lines.map((line) => `  - ${line}`).join("\n")}`]);
  return [
    ...list(`Calls in this source that behave differently in ${title}`, trapsFor(pair.sourceLang, pair.targetLang, code)),
    ...list(`What this code needs in ${title} to be exact and fast`, adviceFor(pair.sourceLang, pair.targetLang, code)),
  ];
}

/** Conventions of the generated Go tests (templates/port-project/compare_test.go.tmpl). */
const GO_PACKAGE_RULES = [
  "Export every public name of the package, constants included: a missing one fails the check. An enum is a type of its own with one constant per member. Build each bin as cmd/<bin>/main.go.",
  "An optional argument is a pointer, slice or map that is nil when it is left out, or a variadic parameter. Rest arguments are variadic, mixed types are any, objects are structs with JSON tags or map[string]any.",
  'Return map[string]any{"$undefined": true} for undefined and nil for null.',
  "The check also runs go vet and the port's own Go tests, when it has some: both have to pass. Use the standard library only.",
];
