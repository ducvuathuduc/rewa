// Catalog source data: the four gate Skills, the Subagent roles and the
// per-pair template parameters (Requirement 14.5, 17.1, 17.2). The
// Catalog_Generator renders one Skill per gate Skill, one reference page per
// Language_Pair under the gate Skill, and one Subagent per role from this data
// and `templates/`.

/** One gate Skill. */
export interface GateSkill {
  /** Name suffix: the Skill name is `<cli>-<slug>`, for example `rewa-gate`. */
  readonly slug: string;
  /** What the Skill does, in words. */
  readonly title: string;
  /** Template file under `templates/skills/`. */
  readonly template: string;
  /**
   * True when the Skill tells the agent to create, edit or delete a file other
   * than a Trace_File, a receipt or an Audit_Log entry. Such a Skill must carry
   * the gate rule (Requirement 17.7).
   */
  readonly editsFiles: boolean;
  /** The agentskills.io `compatibility` field: what the Skill needs installed. */
  readonly compatibility: string;
}

/**
 * The four gate Skills. They replace the former pair x task Skills; pair
 * details live in `references/<pair>.md` under the gate Skill.
 */
export const GATE_SKILLS: readonly GateSkill[] = Object.freeze([
  {
    slug: "gate",
    title: "gate a port",
    template: "rewa-gate.md.tmpl",
    editsFiles: true,
    compatibility: "Requires Node.js 22 or later and the toolchain of the language pair: Go for Go targets, Node.js and tsc for TypeScript targets, rustc for Rust targets, Python 3 for Python sources.",
  },
  {
    slug: "review",
    title: "review a port with a bundled suite",
    template: "rewa-review.md.tmpl",
    editsFiles: false,
    compatibility: "Requires Node.js 22 or later, plus Go for target go, rustc or Cargo for target rust or cargo, and Python 3 for target python.",
  },
  {
    slug: "repair-guard",
    title: "accept a repair only when it breaks no passing case",
    template: "rewa-repair-guard.md.tmpl",
    editsFiles: true,
    compatibility: "Requires Node.js 22 or later, plus Go for target go, rustc or Cargo for target rust or cargo, and Python 3 for target python.",
  },
  {
    slug: "package-port",
    title: "port a TypeScript package to Go",
    template: "rewa-package-port.md.tmpl",
    editsFiles: true,
    compatibility: "Requires Node.js 22 or later and Go 1.23 or later. Package scope covers TypeScript to Go only.",
  },
].map((k) => Object.freeze(k)));

/** The gate Skill slug whose directory holds the per-pair reference pages. */
export const REFERENCE_SKILL = "gate";
/** Template of one per-pair reference page, under `templates/skills/`. */
export const PAIR_REFERENCE_TEMPLATE = "pair-reference.md.tmpl";

/** One Subagent role (Requirement 17.2). */
export interface Role {
  /** Subagent name. */
  readonly slug: string;
  /** Role in words, as Requirement 17.2 names it. */
  readonly title: string;
  /** Template file under `templates/agents/`. */
  readonly template: string;
}

/** The 6 roles of Requirement 17.2, in the order it lists them. */
export const ROLES: readonly Role[] = Object.freeze([
  { slug: "planner", title: "planner", template: "planner.md.tmpl" },
  { slug: "recorder", title: "recorder", template: "recorder.md.tmpl" },
  { slug: "porter", title: "porter", template: "porter.md.tmpl" },
  { slug: "parity-reviewer", title: "parity reviewer", template: "parity-reviewer.md.tmpl" },
  { slug: "numeric-auditor", title: "numeric auditor", template: "numeric-auditor.md.tmpl" },
  { slug: "safety-reviewer", title: "safety reviewer", template: "safety-reviewer.md.tmpl" },
].map((r) => Object.freeze(r)));

/**
 * Template parameters for one Language_Pair. Every value is plain text that a
 * Skill_Template can place with `{{key}}`. A key that a template uses and a
 * pair lacks, or leaves empty, stops the render (Requirement 17.9).
 */
export type PairParams = Readonly<Record<string, string>>;

/** One Language_Pair as the Catalog sees it. */
export interface CatalogPair {
  /** Registry name, `<source>-><target>`, as in `src/adapters/registry.ts`. */
  readonly id: string;
  /** Skill name prefix, `<source>-to-<target>`. */
  readonly slug: string;
  readonly params: PairParams;
}

/**
 * The four P0 Language_Pairs in the order Requirement 11 ships them. The
 * Docs_Site counts these; the gate Skill references cover `REFERENCE_PAIRS`.
 */
export const CATALOG_PAIRS: readonly CatalogPair[] = Object.freeze([
  {
    id: "typescript->go",
    slug: "typescript-to-go",
    params: {
      source: "TypeScript",
      target: "Go",
      sourceFile: "`.ts` file",
      targetFile: "`.go` file",
      targetBuild: "go build ./... && go vet ./...",
      targetTest: "go test ./...",
      numericHazards:
        "TypeScript `number` is a 64-bit float. Go `int` division truncates, and `int` overflow wraps without an error.",
      clockHazards:
        "`new Date()` and `Date.now()` read the wall clock. `Intl` and `toLocaleString` read the host locale and zone.",
      sourceErrors: "a thrown `Error` or subclass",
      targetErrors: "a returned `error` value",
      stubMarkers: '`panic("not implemented")`, `// TODO` bodies and functions that return only zero values',
    },
  },
  {
    id: "python->go",
    slug: "python-to-go",
    params: {
      source: "Python",
      target: "Go",
      sourceFile: "`.py` module",
      targetFile: "`.go` file",
      targetBuild: "go build ./... && go vet ./...",
      targetTest: "go test ./...",
      numericHazards:
        "Python `int` has no size limit and `//` floors toward negative infinity. Go `int64` overflows and `/` truncates toward zero.",
      clockHazards:
        "`datetime.now()` and `time.time()` read the wall clock. `locale` and `strftime` read the host locale.",
      sourceErrors: "a raised exception, such as `ValueError`",
      targetErrors: "a returned `error` value",
      stubMarkers: '`panic("not implemented")`, `// TODO` bodies and functions that return only zero values',
    },
  },
  {
    id: "javascript->typescript",
    slug: "javascript-to-typescript",
    params: {
      source: "JavaScript",
      target: "TypeScript",
      sourceFile: "`.js` file",
      targetFile: "`.ts` file",
      targetBuild: "npx tsc --noEmit",
      targetTest: "npx vitest run",
      numericHazards:
        "Both sides use 64-bit floats. A type annotation that adds `Math.trunc`, `parseInt` or `|0` changes the answer.",
      clockHazards:
        "`new Date()` and `Date.now()` read the wall clock. `Intl` and `toLocaleString` read the host locale and zone.",
      sourceErrors: "a thrown `Error` or a thrown non-`Error` value",
      targetErrors: "a thrown `Error` of the same class and message",
      stubMarkers: '`throw new Error("not implemented")` and `// TODO` bodies',
    },
  },
  {
    id: "python->typescript",
    slug: "python-to-typescript",
    params: {
      source: "Python",
      target: "TypeScript",
      sourceFile: "`.py` module",
      targetFile: "`.ts` file",
      targetBuild: "npx tsc --noEmit",
      targetTest: "npx vitest run",
      numericHazards:
        "Python `int` has no size limit, `//` floors and `round()` rounds half to even. TypeScript `number` loses integers above 2^53.",
      clockHazards:
        "`datetime.now()` and `time.time()` read the wall clock. `locale` and `strftime` read the host locale.",
      sourceErrors: "a raised exception, such as `ValueError`",
      targetErrors: "a thrown `Error` subclass",
      stubMarkers: '`throw new Error("not implemented")` and `// TODO` bodies',
    },
  },
].map((p) => Object.freeze({ ...p, params: Object.freeze(p.params) })));

/** The P1 Rust pairs. Registered and listed by `pairs`, not counted on the Docs_Site. */
export const RUST_PAIRS: readonly CatalogPair[] = Object.freeze([
  {
    id: "typescript->rust",
    slug: "typescript-to-rust",
    params: {
      source: "TypeScript",
      target: "Rust",
      sourceFile: "`.ts` file",
      targetFile: "`.rs` file",
      targetBuild: "cargo build",
      targetTest: "cargo test",
      numericHazards:
        "TypeScript `number` is a 64-bit float. Rust integer arithmetic panics on overflow in debug builds and wraps in release builds.",
      clockHazards:
        "`new Date()` and `Date.now()` read the wall clock. `Intl` and `toLocaleString` read the host locale and zone.",
      sourceErrors: "a thrown `Error` or subclass",
      targetErrors: "a returned `Err` value or a panic",
      stubMarkers: "`todo!()`, `unimplemented!()` and functions that return only `Default::default()`",
    },
  },
  {
    id: "python->rust",
    slug: "python-to-rust",
    params: {
      source: "Python",
      target: "Rust",
      sourceFile: "`.py` module",
      targetFile: "`.rs` file",
      targetBuild: "cargo build",
      targetTest: "cargo test",
      numericHazards:
        "Python `int` has no size limit and `//` floors toward negative infinity. Rust `i64` overflows and `/` truncates toward zero.",
      clockHazards:
        "`datetime.now()` and `time.time()` read the wall clock. `locale` and `strftime` read the host locale.",
      sourceErrors: "a raised exception, such as `ValueError`",
      targetErrors: "a returned `Err` value or a panic",
      stubMarkers: "`todo!()`, `unimplemented!()` and functions that return only `Default::default()`",
    },
  },
].map((p) => Object.freeze({ ...p, params: Object.freeze(p.params) })));

/** Toolchains each registered pair needs, as `pairs` lists them. */
export const PAIR_TOOLCHAINS: Readonly<Record<string, string>> = Object.freeze({
  "typescript->go": "Node.js 22 or later and Go",
  "python->go": "Python 3 and Go",
  "javascript->typescript": "Node.js 22 or later and tsc",
  "python->typescript": "Python 3, Node.js 22 or later and tsc",
  "typescript->rust": "Node.js 22 or later and rustc",
  "python->rust": "Python 3 and rustc",
});

/** Every registered Language_Pair; each gets a reference page under the gate Skill. */
export const REFERENCE_PAIRS: readonly CatalogPair[] = Object.freeze([...CATALOG_PAIRS, ...RUST_PAIRS]);
