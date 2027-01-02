import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PROJECT_WALL_LIMIT_MS,
  MAX_PROJECT_WALL_LIMIT_MS,
  MIN_PROJECT_WALL_LIMIT_MS,
  applySnapshotExclusions,
  copyProjectSnapshot,
  excludedSnapshotPaths,
  formatProjectError,
  hiddenCheckDigestProblem,
  projectPair,
  projectTaskPrompt,
  snapshotExcluded,
  validateProjectManifest,
  type ProjectTask,
} from "../../src/bench/project-task.js";
import { fileDigest } from "../../src/bench/held-out.js";

const ROOT = join(import.meta.dirname, "..", "..");
const TINY = join(ROOT, "bench", "real-projects", "tiny-local");

function tinyManifest(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(TINY, "project.json"), "utf8")) as Record<string, unknown>;
}

function tinyTask(): Record<string, unknown> {
  const manifest = tinyManifest();
  return (manifest.tasks as Record<string, unknown>[])[0]!;
}

function errorsOf(input: unknown): string[] {
  return validateProjectManifest(input).errors.map(formatProjectError);
}

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function put(base: string, rel: string, text: string): void {
  const file = join(base, ...rel.split("/"));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

describe("project manifest", () => {
  it("accepts the dry-run manifest and pins its hidden check digest", () => {
    const r = validateProjectManifest(tinyManifest());
    expect(r.errors).toEqual([]);
    expect(r.tasks).toHaveLength(1);
    const task = r.tasks[0]!;
    expect(task.wallLimitMs).toBe(5_400_000);
    expect(task.portContract.portDir).toBe("port");
    expect(task.snapshotExclusions).toEqual(["tests", ".github", "docs"]);
    expect(hiddenCheckDigestProblem(task, readFileSync(join(TINY, "hidden-checks.json")))).toBeUndefined();
    expect(hiddenCheckDigestProblem(task, Buffer.from("other"))).toMatch(/differs from the manifest digest/);
    expect(projectPair(task)).toBe("javascript->python");
  });

  it("accepts the empty project manifest and fills the default wall limit", () => {
    const skeleton = JSON.parse(readFileSync(join(ROOT, "bench", "real-projects", "projects.json"), "utf8")) as unknown;
    const empty = validateProjectManifest(skeleton);
    expect(empty.errors).toEqual([]);
    expect(empty.tasks).toEqual([]);

    const raw = tinyManifest();
    const task = (raw.tasks as Record<string, unknown>[])[0]!;
    delete task.wallLimitMs;
    const r = validateProjectManifest(raw);
    expect(r.errors).toEqual([]);
    expect(r.tasks[0]!.wallLimitMs).toBe(DEFAULT_PROJECT_WALL_LIMIT_MS);
  });

  it("rejects bad fields with the task id and the check name", () => {
    const cases: [string, (task: Record<string, unknown>) => void, RegExp][] = [
      ["repo", (t) => { t.repo = "http://github.com/a/b"; }, /repo-url/],
      ["commit", (t) => { t.commit = "abc"; }, /commit-sha/],
      ["source", (t) => { t.sourceLanguage = "brainfuck"; }, /language/],
      ["same", (t) => { t.targetLanguage = "javascript"; }, /language/],
      ["portDir", (t) => { (t.portContract as Record<string, unknown>).portDir = "../port"; }, /port-contract/],
      ["surface", (t) => { (t.portContract as Record<string, unknown>).surface = ""; }, /port-contract/],
      ["exclusion", (t) => { t.snapshotExclusions = ["../tests"]; }, /exclusions/],
      ["exclusion git", (t) => { t.snapshotExclusions = [".git"]; }, /exclusions/],
      ["hidden digest", (t) => { (t.hiddenChecks as Record<string, unknown>).digest = "xyz"; }, /hidden-checks/],
      ["hidden count", (t) => { (t.hiddenChecks as Record<string, unknown>).count = 0; }, /hidden-checks/],
      ["build", (t) => { t.build = []; }, /commands/],
      ["test", (t) => { t.test = ["python", ""]; }, /commands/],
      ["wall short", (t) => { t.wallLimitMs = MIN_PROJECT_WALL_LIMIT_MS - 1; }, /wall-limit/],
      ["wall long", (t) => { t.wallLimitMs = MAX_PROJECT_WALL_LIMIT_MS + 1; }, /wall-limit/],
      ["spdx", (t) => { t.spdx = "Proprietary"; }, /spdx-osi/],
    ];
    for (const [label, mutate, pattern] of cases) {
      const raw = tinyManifest();
      mutate((raw.tasks as Record<string, unknown>[])[0]!);
      const lines = errorsOf(raw);
      expect(lines.join("\n"), label).toMatch(pattern);
      expect(lines.every((line) => line.startsWith("tiny-slug-py ") || line.startsWith("<project-set> ")), label).toBe(true);
    }
  });

  it("rejects duplicate ids, an id that is not vault-safe, and a bad file shape", () => {
    const raw = tinyManifest();
    const task = (raw.tasks as Record<string, unknown>[])[0]!;
    raw.tasks = [task, { ...task }];
    expect(errorsOf(raw)).toContain("tiny-slug-py id-unique: id is used by tasks[0] and tasks[1]");
    const badId = tinyManifest();
    (badId.tasks as Record<string, unknown>[])[0]!.id = "Tiny_Slug";
    expect(errorsOf(badId)).toContain("Tiny_Slug id-format: id must match [a-z0-9][a-z0-9-]{0,63}");
    expect(errorsOf(null)).toEqual(["<project-set> file-shape: the project manifest is not a JSON object"]);
    expect(errorsOf({ version: 2, tasks: [] })).toContain('<project-set> file-shape: "version" must be 1, got 2');
    expect(errorsOf({ version: 1 })).toEqual(['<project-set> file-shape: "tasks" must be an array']);
  });
});

describe("project prompt", () => {
  it("states the port contract and names no hidden input", () => {
    const task = validateProjectManifest(tinyManifest()).tasks[0]!;
    const prompt = projectTaskPrompt(task);
    expect(prompt).toContain("Rewrite the tiny-slug project in javascript at this repository in python.");
    expect(prompt).toContain("`port/`");
    expect(prompt).toContain(task.portContract.surface);
    expect(prompt).toContain(task.portContract.invocation);
    expect(prompt).not.toContain("hidden-input-marker");
    expect(prompt).not.toContain("REWA");
    const withMaps = projectTaskPrompt({ ...task, portContract: { ...task.portContract, typeMap: "int -> int", errorMap: "ValueError -> ValueError" } });
    expect(withMaps).toContain("- Type_Map: int -> int");
    expect(withMaps).toContain("- Error_Map: ValueError -> ValueError");
  });
});

describe("snapshot exclusions", () => {
  it("copies only the kept files and leaves .git and excluded paths out", () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-project-snap-"));
    const source = join(dir, "source");
    put(source, "src/slug.js", "export const slugify = (s) => s;\n");
    put(source, "README.md", "# tiny\n");
    put(source, "tests/slug.test.js", "test\n");
    put(source, ".github/workflows/ci.yml", "ci\n");
    put(source, "docs/notes.md", "notes\n");
    put(source, ".git/HEAD", "ref: refs/heads/main\n");
    const exclusions = ["tests", ".github", "docs"];
    expect(snapshotExcluded("tests/slug.test.js", exclusions)).toBe(true);
    expect(snapshotExcluded("tests", exclusions)).toBe(true);
    expect(snapshotExcluded("tests2/a.js", exclusions)).toBe(false);
    expect(snapshotExcluded(".git/HEAD", exclusions)).toBe(true);
    expect(excludedSnapshotPaths(source, exclusions)).toEqual([".github", "docs", "tests"]);

    const snapshot = join(dir, "snapshot");
    copyProjectSnapshot(source, snapshot, exclusions);
    expect(existsSync(join(snapshot, "src", "slug.js"))).toBe(true);
    expect(existsSync(join(snapshot, "README.md"))).toBe(true);
    for (const gone of ["tests", ".github", "docs", ".git"]) expect(existsSync(join(snapshot, gone))).toBe(false);
  });

  it("removes excluded paths from an existing directory and reports them", () => {
    dir = mkdtempSync(join(tmpdir(), "rewa-project-apply-"));
    put(dir, "src/slug.js", "x\n");
    put(dir, "tests/slug.test.js", "test\n");
    put(dir, "docs/notes.md", "notes\n");
    expect(applySnapshotExclusions(dir, ["tests", "docs"])).toEqual(["docs", "tests"]);
    expect(existsSync(join(dir, "src", "slug.js"))).toBe(true);
    expect(existsSync(join(dir, "tests"))).toBe(false);
    expect(existsSync(join(dir, "docs"))).toBe(false);
  });
});

describe("hidden check digest", () => {
  it("matches the manifest digest for the exact bytes", () => {
    const task = validateProjectManifest(tinyManifest()).tasks[0]! as ProjectTask;
    const bytes = readFileSync(join(TINY, "hidden-checks.json"));
    expect(hiddenCheckDigestProblem(task, bytes)).toBeUndefined();
    expect(fileDigest(bytes)).toBe(task.hiddenChecks.digest);
  });
});
