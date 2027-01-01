// Catalog source data: the Skills with their reference pages and the
// Subagent roles (Requirement 14.5, 17.1, 17.2). Facts about languages come
// from the adapter registry (`./targets.ts`), never from here.

import { P0_PAIR_NAMES } from "../adapters/index.js";

/** One Skill. */
export interface GateSkill {
  /** Name suffix: the Skill name is `<cli>-<slug>`, for example `rewa-port`. */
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
  /** Pages next to the Skill: `templates/skills/references/<name>.md.tmpl` renders to `references/<name>.md`. */
  readonly references: readonly string[];
}

/**
 * One Skill for a whole project, one for single functions and finished ports,
 * one for people who keep contracts, receipts, bundled suites or a Repair
 * Guard store, and one for connecting an agent and changing settings. Details
 * live in the reference pages and in the work order of each part, because
 * every line of a Skill stays in the agent's context.
 */
export const GATE_SKILLS: readonly GateSkill[] = Object.freeze([
  {
    slug: "rewrite",
    title: "rewrite a whole project with many agents",
    template: "rewa-rewrite.md.tmpl",
    editsFiles: true,
    compatibility: "Requires Node.js 22 or later and the compiler or runtime of both languages.",
    references: [],
  },
  {
    slug: "port",
    title: "port code and check it",
    template: "rewa-port.md.tmpl",
    editsFiles: true,
    compatibility: "Requires Node.js 22 or later and the compiler or runtime of both languages.",
    references: ["apps", "servers", "web"],
  },
  {
    slug: "gate",
    title: "contracts, receipts, bundled suites and the Repair Guard",
    template: "rewa-gate.md.tmpl",
    editsFiles: true,
    compatibility: "Requires Node.js 22 or later and the compiler or runtime of both languages.",
    references: ["receipts", "projects"],
  },
  {
    slug: "setup",
    title: "connect an agent and change settings",
    template: "rewa-setup.md.tmpl",
    editsFiles: false,
    compatibility: "Requires Node.js 22 or later.",
    references: [],
  },
].map((k) => Object.freeze(k)));

/** The Skill whose directory holds the page of each target language. */
export const TARGET_SKILL = "port";
/** Template of one target page, under `templates/skills/`. */
export const TARGET_TEMPLATE = "target-reference.md.tmpl";

/** One Subagent role (Requirement 17.2). */
export interface Role {
  /** Name suffix: the Subagent name is `<cli>-<slug>`, for example `rewa-porter`. */
  readonly slug: string;
  /** Role in words. */
  readonly title: string;
  /** Template file under `templates/agents/`. */
  readonly template: string;
}

/** Who works on a rewrite: one writer for each part, one recorder for each program, one independent reader. */
export const ROLES: readonly Role[] = Object.freeze([
  { slug: "porter", title: "writes one part and checks it", template: "rewa-porter.md.tmpl" },
  { slug: "scout", title: "records what the original does", template: "rewa-scout.md.tmpl" },
  { slug: "reviewer", title: "reviews the finished version", template: "rewa-reviewer.md.tmpl" },
].map((r) => Object.freeze(r)));

/** The P0 Language_Pairs the Docs_Site counts. */
export const CATALOG_PAIRS: readonly string[] = P0_PAIR_NAMES;
