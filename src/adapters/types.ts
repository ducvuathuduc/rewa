// Adapter interfaces (task 3.2; Requirements 2.1, 2.3, 2.4, 2.6; design "Adapter registry").
//
// Every language-specific step sits behind these interfaces: discovering Units,
// reading a Unit_Signature, harvesting Real_Inputs, building, running one Case,
// capturing stdout and mapping errors (Requirement 2.1). The Parity_Engine only
// sees these shapes. Language names live in Adapter_Pair records, which only
// the adapter registry (`./registry.ts`) inspects (Requirement 2.2).

import type { CanonicalTag } from "../engine/canonical.js";
import type { Scanner } from "../engine/refuse.js";
import type { Case, ObservationView, UnitRef, UnitSignature } from "../engine/types.js";

/**
 * The environment one Case runs under: the Pinned_Environment with a single
 * zone and locale picked from its lists (the engine runs every zone x locale
 * combination as a separate call).
 */
export interface CaseEnv {
  /** ISO-8601 instant, for example "2026-01-15T12:00:00.000Z". */
  instant: string;
  /** One IANA zone name. */
  zone: string;
  /** One BCP 47 tag. */
  locale: string;
  seed: number;
  /** User-declared variables passed to the child. */
  vars: Record<string, string>;
  /** In place of the usual limits, for calls that REWA made up: the time for one answer, how much time may be lost on calls without one before the rest is left out, and the time for all answers. */
  limits?: { answerMs: number; lostMs: number; totalMs?: number };
}

/**
 * What an adapter returns for one Case: an Observation, or `missing` with the
 * adapter's reason when it could not produce one (the input cannot be built,
 * the child exited without an outcome, or the stdout cap was exceeded;
 * Requirement 3.7). A Case over the 10 s limit is an Observation of kind
 * "throw" with error kind "timeout", not `missing` (Requirement 2.8).
 */
export type CaseResult = ObservationView;

/** Real_Inputs read from the source project's test files (Requirement 3.4). */
export interface HarvestResult {
  /** Cases with origin "real", in the order they were read; duplicates kept (the Recorder drops them). */
  cases: Case[];
  /** Calls to the Unit skipped because an argument was not a Canonical_Value literal. */
  skipped: number;
}

export interface BuildResult {
  /** Exit code of the build command; 0 means the build passed. */
  exitCode: number;
  /** Combined build output; the engine keeps the last 50 lines on failure. */
  output: string;
  /** The port builds and has the function, but nothing here can call it: why, and what to do. It is then not compared. */
  cannotCall?: string;
  /** Set when the build passed and only this function is not in the port. */
  lacksOnly?: true;
}

/** Known text for generated inputs. */
export interface InputDictionary {
  /** Per parameter, in order: strings seen at that position. */
  params: readonly (readonly string[])[];
  /** Strings with no known position; used where `params` has none. */
  strings: readonly string[];
  /** Strings every text parameter gets once, for what this program does with text. */
  edges?: readonly string[];
  /** Numbers the program is written with: values, lengths and counts on both sides of them are tried. */
  numbers?: readonly string[];
  /** What the function itself says, and what it uses of its program: its texts, limits and regular expressions, and longer texts with what it looks for in them. */
  near?: { strings: readonly string[]; numbers: readonly string[]; patterns: readonly string[]; lookedFor?: readonly string[]; approximate?: true } | undefined;
  /** Texts for one parameter that decide about the others: a regular expression, with the texts it is tried on. */
  pairs?: readonly { param: number; text: string; others: readonly string[] }[];
}

/** Runs a Unit in the source language and returns Observations. */
export interface SourceAdapter {
  /** Set when listing the functions runs code of the repository, because its files are loaded to read them. A person has to approve that first. */
  listingRuns?: true;
  /** The program that runs this original, when it is another one than the command of that name: the interpreter of its virtual environment. */
  ranWith?(repoRoot: string): string | undefined;
  /** Units in the source checkout; `UnitRef.file` is relative to `repoRoot`. */
  discoverUnits(repoRoot: string): Promise<UnitRef[]>;
  /** Public classes whose methods no Case can call: a run names them as not compared instead of passing without them. */
  leftOut?(repoRoot: string): Promise<(UnitRef & { reason: string })[]>;
  /**
   * `evidence`: Real_Input Cases from outside the checkout (a fixture file); an adapter
   * may use their values to infer an untyped parameter. `run`: the original may be called
   * to find out what a parameter without a type takes; without it such a place stays open.
   */
  readSignature(repoRoot: string, unit: UnitRef, evidence?: readonly Case[], run?: boolean): Promise<UnitSignature>;
  harvestRealInputs(repoRoot: string, signature: UnitSignature): Promise<HarvestResult>;
  /**
   * Text the Unit's tests, declared types and source show, for the Fuzzer.
   * Random code points almost never form an input a parser accepts.
   */
  harvestDictionary?(repoRoot: string, signature: UnitSignature): Promise<InputDictionary>;
  /**
   * Runs the Unit once on one Case in a child process with a 10 s wall-clock
   * limit (Requirement 2.7). Stdout capture and error mapping happen here.
   */
  runCase(repoRoot: string, signature: UnitSignature, cs: Case, env: CaseEnv): Promise<CaseResult>;
  /**
   * Runs Cases of the Unit in one process, in the given order. An entry is
   * undefined when that Case has to go through `runCase`. Optional: without it
   * every Case gets a process of its own.
   */
  runCases?(repoRoot: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(CaseResult | undefined)[]>;
  /** Releases temporary files and caches; the adapter is not used afterwards. */
  dispose?(): void;
}

/** Builds and runs the ported Unit in the target language. */
export interface TargetAdapter {
  /** Standalone targets identify the files in scope for stub checks and patches. */
  portFiles?(portDir: string): string[];
  /** Require an observable source outcome for every entry before replay. */
  readonly requiresCompleteTrace?: boolean;
  /** The target language has sparse arrays (holes); other targets cannot compare a source value with holes. */
  readonly supportsArrayHoles?: boolean;
  /** Typed harnesses need the source signature before compiling the entry point. */
  build(portDir: string, signature?: UnitSignature): Promise<BuildResult>;
  /** Same contract as `SourceAdapter.runCase`, run against the built port in `portDir`. */
  runCase(portDir: string, signature: UnitSignature, cs: Case, env: CaseEnv): Promise<CaseResult>;
  /** Same contract as `SourceAdapter.runCases`. */
  runCases?(portDir: string, signature: UnitSignature, cases: readonly Case[], env: CaseEnv): Promise<(CaseResult | undefined)[]>;
  /** Releases temporary build directories and caches; the adapter is not used afterwards. */
  dispose?(): void;
}

/** Marks a Canonical_Value type the language cannot hold. */
export const UNSUPPORTED = "unsupported";

/** Inclusive integer range as decimal digit strings, for example "-9223372036854775808". */
export interface IntRange {
  min: string;
  max: string;
}

/** One Type_Map row: a Canonical_Value type and the source and target types it maps to. */
export interface TypeMapRow {
  canonical: CanonicalTag;
  /** Source type name, or "unsupported". */
  source: string;
  /** Target type name, or "unsupported". */
  target: string;
  /**
   * Integer width of the target type. Required on the "int" row unless the
   * target is "unsupported"; "unbounded" for arbitrary precision.
   */
  targetIntRange?: IntRange | "unbounded";
}

/** One Error_Map row: a source error kind and the target error kind it maps to (Requirement 9). */
export interface ErrorMapRow {
  source: string;
  target: string;
  /** Other names that stand for the same error in the target language. */
  accepts?: readonly string[];
}

/** A toolchain an adapter needs, with the version query run before any LLM call (Requirement 2.3). */
export interface ToolchainReq {
  /** Which adapter of the pair needs it. */
  adapter: "source" | "target";
  /** Toolchain name printed when it is missing, for example the compiler's command name. */
  name: string;
  /**
   * Version query: an executable and its arguments, run without a shell. It
   * must be a real executable on PATH or an absolute path; a `.cmd` shim does
   * not start without a shell on Windows.
   */
  versionQuery: { command: string; args: string[] };
  /** Printed when the toolchain is missing or its version query fails (Requirement 2.4). */
  installHint: string;
  /** Names of parent variables the toolchain needs; passed to its child processes (Requirement 6.9). */
  envVars: string[];
  /**
   * Optional functional probe run after a successful version query, for
   * toolchains whose version answers while the toolchain still cannot build
   * (rustc without a native linker). Resolves to a failure message, or
   * undefined when the toolchain works. A failure is a missing toolchain,
   * never a candidate build failure.
   */
  probe?: () => Promise<string | undefined>;
}

/** One registered Language_Pair (glossary "Adapter_Pair"). */
/** How a port of this pair has to look so the gate can call it; `plan` prints it. */
export interface PortStyle {
  /**
   * Writes the declaration a port needs for each Unit, one after the other. A type stands in front of the first function
   * that uses it and not again. `throws` when the original throws by itself, `makingThrows` when making the object of a
   * method does.
   */
  signatures(): (sig: UnitSignature, throws?: boolean, makingThrows?: boolean) => string;
  /** Conventions a caller cannot guess: files, errors, missing values. */
  rules: readonly string[];
}

export interface AdapterPair {
  /** Language_Pair name, `${sourceLang}->${targetLang}`. */
  pair: string;
  sourceLang: string;
  targetLang: string;
  source: () => SourceAdapter;
  target: () => TargetAdapter;
  /** One row per Canonical_Value type. */
  typeMap: TypeMapRow[];
  /** Includes "timeout" -> "timeout". */
  errorMap: ErrorMapRow[];
  /** A table of the target keeps no order of its own, so both sides get every table with its keys sorted: an answer that shows the order then has one to agree on. */
  sortedTables?: true;
  /** The target keeps text as UTF-8, which has no place for half of a surrogate pair: U+FFFD there equals it. */
  utf8Text?: true;
  /** An object of the port has a place for each of its properties: null there stands for one that the object of the original does not have. */
  nullIsMissing?: true;
  /** Whole numbers of the original grow without end, whatever they count, and those of the port may not (`pastTheEnd`). */
  endlessInts?: true;
  /** Original and port get the same random numbers for the same seed, so an answer that shows them can be compared. */
  sameRandom?: true;
  toolchains: ToolchainReq[];
  style?: PortStyle;
  /** Nondeterminism_Signal scan of a source Unit and its callees (Requirement 6.5), when the source language has one. */
  scanner?: Scanner;
  /**
   * Set on a pair REWA has not verified end to end on its real toolchain. The
   * text is shown by `pairs` and `list_pairs`, which never report such a pair
   * as verified.
   */
  experimental?: string;
}
