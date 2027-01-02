// The eight stages of a migration and the exit criteria of each. A criterion
// checks an artifact on disk, runs a REWA command in process, or reads facts
// from the project. Every criterion names the person who does the work.

export const STAGES = ["assess", "specify", "design", "pilot", "build", "verify", "release", "retire"] as const;
export type StageName = (typeof STAGES)[number];

export function isStage(value: string): value is StageName {
  return (STAGES as readonly string[]).includes(value);
}

export type FactsCheck = "toolchains" | "rewrite-packages" | "original-digest" | "two-signatures";

export interface ArtifactCriterion {
  id: string;
  kind: "artifact";
  /** Path from the project root, with "/" between folders. */
  path: string;
  /** Parse the file as JSON and pass the value to `validate`. */
  json?: true;
  /** Why the parsed JSON is invalid, or undefined when it is valid. */
  validate?: (value: unknown) => string | undefined;
  manual: string;
}

export interface RewaCriterion {
  id: string;
  kind: "rewa";
  /** Arguments of the REWA command, without the program name. */
  args: readonly string[];
  /** The command runs code of the project and needs approval. */
  needsApproval: boolean;
  manual: string;
}

export interface FactsCriterion {
  id: string;
  kind: "facts";
  check: FactsCheck;
  manual: string;
}

export type Criterion = ArtifactCriterion | RewaCriterion | FactsCriterion;

export interface StageDefinition {
  name: StageName;
  criteria: readonly Criterion[];
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

/** Why a `migration/spec.json` is invalid, or undefined when it is valid. */
export function validateSpec(value: unknown): string | undefined {
  if (!isObject(value)) return "it must be a JSON object";
  if (value.schema !== "rewa.spec/1") return 'schema must be "rewa.spec/1"';
  if (!Array.isArray(value.rules)) return "rules must be an array";
  if (value.rules.length === 0) return "rules must hold at least one rule";
  const ids = new Set<string>();
  for (const [i, rule] of value.rules.entries()) {
    const at = `rules[${i}]`;
    if (!isObject(rule)) return `${at} must be an object`;
    if (!filled(rule.id)) return `${at}.id must be a non-empty string`;
    if (!filled(rule.rule)) return `${at}.rule must be a non-empty string`;
    if (!filled(rule.criterion)) return `${at}.criterion must be a non-empty string`;
    if (!filled(rule.check)) return `${at}.check must be a non-empty string`;
    if (ids.has(rule.id)) return `${at}.id ${JSON.stringify(rule.id)} is used more than once`;
    ids.add(rule.id);
  }
  return undefined;
}

/** Why a `migration/release.json` is invalid, or undefined when it is valid. */
export function validateRelease(value: unknown): string | undefined {
  if (!isObject(value)) return "it must be a JSON object";
  if (value.schema !== "rewa.release/1") return 'schema must be "rewa.release/1"';
  if (!filled(value.artifact)) return "artifact must be a non-empty string";
  if (!Array.isArray(value.checksums)) return "checksums must be an array";
  if (value.checksums.length === 0) return "checksums must hold at least one file";
  for (const [i, item] of value.checksums.entries()) {
    const at = `checksums[${i}]`;
    if (!isObject(item)) return `${at} must be an object`;
    if (!filled(item.file)) return `${at}.file must be a non-empty string`;
    if (typeof item.sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(item.sha256)) return `${at}.sha256 must be 64 hex characters`;
  }
  return undefined;
}

export const STAGE_DEFINITIONS: Readonly<Record<StageName, StageDefinition>> = {
  assess: {
    name: "assess",
    criteria: [
      { id: "charter", kind: "artifact", path: "migration/charter.md", manual: "The migration lead writes the charter and the team agrees to it." },
      { id: "risks", kind: "artifact", path: "migration/risks.md", manual: "The migration lead lists the risks and names an owner for each." },
      { id: "toolchains", kind: "facts", check: "toolchains", manual: "The build engineer runs `rewa doctor` and installs what the pair needs." },
    ],
  },
  specify: {
    name: "specify",
    criteria: [
      { id: "spec", kind: "artifact", path: "migration/spec.json", json: true, validate: validateSpec, manual: "The specification lead writes the rules and the migration lead reviews them." },
      { id: "oracle-proof", kind: "artifact", path: "migration/oracle-proof.md", manual: "The specification lead shows how the new code is compared with the original." },
    ],
  },
  design: {
    name: "design",
    criteria: [
      { id: "design", kind: "artifact", path: "migration/design.md", manual: "The design lead writes the design and the migration lead reviews it." },
      { id: "translation", kind: "artifact", path: "migration/translation.md", manual: "The design lead writes how each source construct maps to the new language." },
      { id: "rewrite-plan", kind: "artifact", path: ".rewa/rewrite/plan.json", manual: "The design lead runs `rewa rewrite start` to plan the packages." },
    ],
  },
  pilot: {
    name: "pilot",
    criteria: [{ id: "pilot", kind: "artifact", path: "migration/pilot.md", manual: "The pilot lead rewrites one small package and records what it taught." }],
  },
  build: {
    name: "build",
    criteria: [
      { id: "packages", kind: "facts", check: "rewrite-packages", manual: "The writers finish every package or block it with a reason." },
      { id: "original", kind: "facts", check: "original-digest", manual: "Nobody changes the original after `rewa rewrite start`." },
    ],
  },
  verify: {
    name: "verify",
    criteria: [
      {
        id: "rewrite-check",
        kind: "rewa",
        args: ["rewrite", "check", "--all", "--fresh", "--approve"],
        needsApproval: true,
        manual: "A person runs the full check with `--approve` on a trusted computer.",
      },
      { id: "native-tests", kind: "artifact", path: "migration/native-tests.md", manual: "The test lead runs the new project's own tests and records the result." },
      { id: "performance", kind: "artifact", path: "migration/performance.md", manual: "The performance lead compares speed and memory with the original." },
      { id: "security", kind: "artifact", path: "migration/security.md", manual: "The security lead records the review and its findings." },
      { id: "two-signatures", kind: "facts", check: "two-signatures", manual: "Two different people sign the verify stage." },
    ],
  },
  release: {
    name: "release",
    criteria: [
      { id: "release", kind: "artifact", path: "migration/release.json", json: true, validate: validateRelease, manual: "The release engineer builds the artifact and writes its checksums." },
      { id: "rollback", kind: "artifact", path: "migration/rollback.md", manual: "The release engineer writes how to return to the old system." },
      { id: "cutover", kind: "artifact", path: "migration/cutover.md", manual: "The release engineer writes the steps that switch traffic to the new system." },
      { id: "go-no-go", kind: "artifact", path: "migration/go-no-go.md", manual: "The migration lead records who approved the release and why." },
    ],
  },
  retire: {
    name: "retire",
    criteria: [
      { id: "decommission", kind: "artifact", path: "migration/decommission.md", manual: "The operations lead writes how the old system is turned off." },
      { id: "retrospective", kind: "artifact", path: "migration/retrospective.md", manual: "The migration lead records what went well and what did not." },
      { id: "evidence-index", kind: "artifact", path: "migration/evidence-index.md", manual: "The migration lead lists every file that supports the release." },
    ],
  },
};

/** The exit criteria of a stage, in order. */
export function criteriaOf(stage: StageName): readonly Criterion[] {
  return STAGE_DEFINITIONS[stage].criteria;
}
