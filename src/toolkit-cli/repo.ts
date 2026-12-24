import { readFileSync, statSync } from "node:fs";
import type { CommandSpec } from "./command.js";
import { CliStop } from "./shared.js";
import { packagePlan } from "../port-project/analyze.js";
import { runPort } from "../port-project/run.js";
import { parseExact, sameExact, unrepresentable } from "../rewa/exact-json.js";
export { packagePlan };
type Inventory = ReturnType<typeof packagePlan>;

function observations(file: string) {
  const data = new Map<string, Record<string, unknown>>();
  for (const [i, line] of readFileSync(file, "utf8").split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    // Numbers keep their exact source token; binary64 rounding would equate 2^53 and 2^53+1.
    const row = parseExact(line) as Record<string, unknown> | null;
    if (
      !row ||
      typeof row.api !== "string" ||
      !row.api ||
      typeof row.id !== "string" ||
      !row.id ||
      !Object.hasOwn(row, "value")
    )
      throw new Error("Expected {api,id,value} at line " + (i + 1));
    const key = JSON.stringify([row.api, row.id]);
    if (data.has(key)) throw new Error("Duplicate observation " + key);
    // Preserve every observation, including mutations and callback counts.
    data.set(key, row);
  }
  return data;
}

// Files are observations supplied by callers. This checks coverage and differences,
// never certifies the provenance or general correctness of the candidate.
export function comparePackage(
  plan: Inventory,
  expected: string,
  actual: string,
) {
  const a = statSync(expected, { bigint: true }),
    b = statSync(actual, { bigint: true });
  if (
    !a.isFile() ||
    !b.isFile() ||
    a.size > 64 * 2 ** 20 ||
    b.size > 64 * 2 ** 20
  ) {
    throw new Error("Use regular observation files up to 64 MiB each");
  }
  if (a.dev === b.dev && a.ino === b.ino)
    throw new Error("Use separate source and candidate observation files");
  const left = observations(expected),
    right = observations(actual);
  const required = new Set([
    ...plan.exports,
    ...plan.bins.map((b) => "cli:" + b),
  ]);
  const uncovered = new Set(required);
  const supplementary = new Set<string>();
  const differences: string[] = [];
  const refused: string[] = [];
  for (const [key, value] of left) {
    const [api] = JSON.parse(key);
    // Sequence and internal state probes are compared just as strictly.
    // They can never satisfy a missing public entry.
    if (!required.has(api)) supplementary.add(api);
    // A source value no JavaScript number can hold did not come from the
    // original, so neither side can be checked against it.
    const token = unrepresentable(value);
    if (token !== undefined) {
      refused.push(key + ": source value " + token.slice(0, 40) + " is not representable as a JavaScript number");
      continue;
    }
    if (right.has(key)) uncovered.delete(api);
    if (!right.has(key) || !sameExact(value, right.get(key))) differences.push(key);
  }
  for (const key of right.keys()) if (!left.has(key)) differences.push(key);
  const matched =
    required.size > 0 &&
    !plan.unresolved.length &&
    !uncovered.size &&
    !refused.length &&
    !differences.length;
  return {
    matched,
    expected: left.size,
    actual: right.size,
    supplementary: [...supplementary],
    uncovered: [...uncovered],
    unresolved: plan.unresolved,
    refused,
    differences,
  };
}

export const repoCommand: CommandSpec = {
  name: "repo",
  summary:
    "inventory a TypeScript package entry and compare supplied caller observations across every export and CLI",
  usesLlm: false,
  flags: [
    {
      name: "generate-go-tests",
      kind: "boolean",
      description:
        "Record a trusted TypeScript package and generate independent Go tests.",
    },
    {
      name: "verify-go",
      kind: "boolean",
      description: "Generate and run Go tests against go-port/.",
    },
    {
      name: "approve",
      kind: "boolean",
      description:
        "Allow local execution of trusted source and candidate code.",
    },
    { name: "seed", kind: "int", description: "Input generation seed." },
    {
      name: "extra-inputs",
      kind: "file",
      description:
        "Additional JSONL calls, each with api and args. Their expected results are computed from the original.",
    },
    {
      name: "repo",
      kind: "dir",
      description:
        "TypeScript package directory. Defaults to the current directory.",
    },
    {
      name: "expected",
      kind: "file",
      description:
        "Source JSONL with one {api,id,value} per case. Use cli:<bin> for commands.",
    },
    {
      name: "actual",
      kind: "file",
      description: "Candidate JSONL from the same calls and case IDs.",
    },
  ],
  examples: ["repo", "repo --expected source.jsonl --actual go.jsonl"],
  async run(flags, ctx) {
    try {
      const root = String(flags.repo ?? ctx.cwd);
      if (flags["generate-go-tests"] || flags["verify-go"]) {
        if (
          !flags.approve ||
          (flags["generate-go-tests"] && flags["verify-go"]) ||
          flags.actual ||
          flags.expected
        )
          throw Error(
            "Choose one execution mode and supply --approve only on trusted code",
          );
        const extra =
          typeof flags["extra-inputs"] === "string"
            ? readFileSync(flags["extra-inputs"], "utf8")
                .split(/\r?\n/)
                .filter((s) => s.trim())
                .map((line) => {
                  const bad = unrepresentable(parseExact(line));
                  if (bad !== undefined)
                    throw Error("Extra input " + bad.slice(0, 40) + " is not representable as a JavaScript number");
                  return JSON.parse(line);
                })
            : [];
        const report = runPort(
          root,
          flags["verify-go"] === true,
          Number(flags.seed ?? 1),
          undefined,
          extra,
          ctx.runsDir,
        );
        ctx.io.out(JSON.stringify(report, null, 2) + "\n");
        return report.accepted || report.generated ? 0 : 1;
      }
      if (flags.seed !== undefined || flags.approve || flags["extra-inputs"])
        throw Error("Choose --generate-go-tests or --verify-go");
      const plan = packagePlan(root);
      if (flags.expected === undefined && flags.actual === undefined) {
        ctx.io.out(JSON.stringify(plan, null, 2) + "\n");
        return 0;
      }
      if (
        typeof flags.expected !== "string" ||
        typeof flags.actual !== "string"
      )
        throw new Error("Supply both --expected and --actual");
      const result = comparePackage(plan, flags.expected, flags.actual);
      ctx.io.out(JSON.stringify(result, null, 2) + "\n");
      // 0 matched, 1 a difference, 3 incomplete (refused, uncovered or unresolved).
      return result.matched ? 0 : result.differences.length ? 1 : 3;
    } catch (e) {
      throw new CliStop(2, (e as Error).message, true);
    }
  },
};
