// What the Catalog says about each target language, read from the adapter
// registry: a language added there gets its reference page without an edit here.

import { defaultPairs } from "../adapters/index.js";
import { KITS } from "../adapters/lang/kits.js";
import type { AdapterPair } from "../adapters/types.js";
import { UNSUPPORTED } from "../adapters/types.js";
import type { Canonical } from "../engine/canonical.js";
import { trapsInto } from "./traps.js";

/** One target language as its reference page shows it. */
export interface CatalogTarget {
  readonly id: string;
  readonly title: string;
  /** Titles of the original languages. */
  readonly sources: readonly string[];
  /** Commands the port's toolchain needs. */
  readonly toolchains: readonly string[];
  readonly rules: readonly string[];
  /** `Text String`, one entry per kind of value. */
  readonly types: readonly string[];
  /** `ArithmeticException for ZeroDivisionError`, one entry per name a port throws. */
  readonly errors: readonly string[];
  readonly traps: readonly string[];
}

const SPELLING: Readonly<Record<string, string>> = { typescript: "TypeScript", javascript: "JavaScript" };

/** A language as people write it. */
export function languageTitle(id: string): string {
  return KITS.find((k) => k.id === id)?.title ?? SPELLING[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** Pairs a reference page may promise: experimental ones never ran on a real toolchain. */
export const catalogPairs = (): AdapterPair[] => defaultPairs().filter((p) => p.experimental === undefined);

const WORDS: Readonly<Partial<Record<Canonical["t"], string>>> = {
  str: "Text", int: "Whole number", float: "Number", bool: "True or false", decimal: "Decimal", bytes: "Bytes",
  datetime: "Date", list: "List", set: "Set", map: "Map", null: "No value",
};
/** Source errors named per target error; more names only repeat the pattern. */
const NAMED = 3;

const unique = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

function types(pairs: readonly AdapterPair[]): string[] {
  return Object.entries(WORDS).flatMap(([canonical, word]) => {
    // The last pair comes from the general table; the first ones name libraries of their own.
    const names = pairs.flatMap((p) => p.typeMap.filter((r) => r.canonical === canonical && r.target !== UNSUPPORTED).map((r) => r.target));
    return names.length === 0 ? [] : [`${word} \`${names.at(-1)}\``];
  });
}

function errors(pairs: readonly AdapterPair[]): string[] {
  const from = new Map<string, string[]>();
  for (const { source, target } of pairs.flatMap((p) => p.errorMap)) {
    if (source !== target) from.set(target, [...(from.get(target) ?? []), source]);
  }
  return [...from].map(([target, sources]) => `\`${target}\` for ${unique(sources).slice(0, NAMED).join(", ")}`);
}

/** One entry per target language of `pairs`, in registry order. */
export function catalogTargets(pairs: readonly AdapterPair[] = catalogPairs()): CatalogTarget[] {
  return unique(pairs.map((p) => p.targetLang)).map((id) => {
    const own = pairs.filter((p) => p.targetLang === id);
    const sources = own.map((p) => p.sourceLang);
    return {
      id,
      title: languageTitle(id),
      sources: sources.map(languageTitle),
      toolchains: unique(own.flatMap((p) => p.toolchains.filter((t) => t.adapter === "target").map((t) => t.name))),
      rules: own.at(-1)?.style?.rules ?? [],
      types: types(own),
      errors: errors(own),
      traps: trapsInto(id, sources, languageTitle),
    };
  });
}
