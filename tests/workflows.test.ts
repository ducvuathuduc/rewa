/**
 * GitHub Actions workflows: every action is pinned to a full commit SHA, the
 * default token is read-only, and write scopes appear only on the jobs that
 * need them. CI runs the repo checks; the release workflow publishes only from
 * a v* tag after the full verification.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", ".github", "workflows");
type Step = { uses?: string; run?: string; name?: string; env?: Record<string, string> };
type Job = { permissions?: Record<string, string>; needs?: string | string[]; steps: Step[]; strategy?: { matrix?: { os?: string[]; part?: number[] } } };
type Workflow = { on: Record<string, unknown>; permissions?: Record<string, string>; jobs: Record<string, Job> };

/** The steps every job shares: compilers, fixtures, the test browser and a fresh build. */
const PREPARE = "./.github/actions/prepare";
const prepare = (parse(readFileSync(join(DIR, "..", "actions", "prepare", "action.yml"), "utf8")) as { runs: { steps: Step[] } }).runs;
const files = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f));
const load = (f: string) => parse(readFileSync(join(DIR, f), "utf8")) as Workflow;
const runs = (job: Job) => job.steps.flatMap((s) => (s.uses === PREPARE ? prepare.steps : [s])).map((s) => s.run ?? "").join("\n");

/** Write scopes each workflow's jobs may hold. */
const ALLOWED_WRITES: Record<string, Record<string, string[]>> = {
  "pages.yml": { deploy: ["pages", "id-token"] },
  "release.yml": { publish: ["contents", "id-token"] },
};

describe("workflows", () => {
  it("includes ci, macos, pages, rattle and release", () => {
    expect(files.sort()).toEqual(["ci.yml", "macos.yml", "pages.yml", "rattle.yml", "release.yml"]);
  });

  it.each(files)("%s pins every action to a 40-hex commit SHA", (f) => {
    const uses = [...prepare.steps, ...Object.values(load(f).jobs).flatMap((j) => j.steps)].map((s) => s.uses).filter((u): u is string => !!u && u !== PREPARE);
    expect(uses.length).toBeGreaterThan(prepare.steps.filter((s) => s.uses).length);
    for (const u of uses) expect(u, u).toMatch(/^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[0-9a-f]{40}$/);
  });

  it.each(files)("%s defaults to a read-only token and grants writes only where listed", (f) => {
    const w = load(f);
    expect(w.permissions).toEqual({ contents: "read" });
    for (const [name, job] of Object.entries(w.jobs)) {
      const writes = Object.entries(job.permissions ?? {}).filter(([, v]) => v === "write").map(([k]) => k).sort();
      expect(writes, `${f} ${name}`).toEqual([...(ALLOWED_WRITES[f]?.[name] ?? [])].sort());
    }
  });

  it("macos runs the same jobs as ci once a day and by hand, so that a missing machine makes no pull request red", () => {
    const [ci, mac] = [load("ci.yml"), load("macos.yml")];
    const steps = (jobs: typeof ci.jobs) => Object.entries(jobs).map(([name, j]) => [name, { ...j, strategy: { ...j.strategy, matrix: { ...j.strategy?.matrix, os: [] } } }]);
    expect(steps(mac.jobs)).toEqual(steps(ci.jobs));
    for (const j of Object.values(mac.jobs)) expect(j.strategy?.matrix?.os).toEqual(["macos-latest"]);
    expect(Object.keys(mac.on).sort()).toEqual(["schedule", "workflow_dispatch"]);
  });

  it("ci runs the repo checks on two systems and requires the toolchains in the test step", () => {
    const { test: tests, package: job } = load("ci.yml").jobs;
    for (const j of [tests, job]) expect(j.strategy?.matrix?.os).toEqual(["ubuntu-latest", "windows-latest"]);
    for (const check of ["catalog-check", "claim-check", "readme-check", "bench-leak-check", "hygiene-check", "secret-scan", "evidence-check", "site-check"]) {
      expect(runs(job), check).toContain(`npm run ${check}`);
    }
    const test = tests.steps.find((s) => s.run?.startsWith("npm test"));
    expect(test?.env?.REWA_REQUIRE_TOOLCHAINS).toBe("1");
    // Every part of the suite runs: the shards of the matrix are all there are.
    const parts = (tests.strategy?.matrix as { part?: number[] }).part ?? [];
    expect(test?.run).toContain(`--shard=\${{ matrix.part }}/${parts.length}`);
    expect(parts).toEqual(parts.map((_, i) => i + 1));
  });

  it("release publishes only from v* tags after verify, with provenance and checksums", () => {
    const w = load("release.yml");
    expect(Object.keys(w.on)).toEqual(["push"]);
    expect(w.on.push).toEqual({ tags: ["v*"] });
    const verify = runs(w.jobs.verify);
    for (const cmd of ["npm ci", "npm run typecheck", "npm run build", "npm test"]) {
      expect(verify, cmd).toContain(cmd);
    }
    // Every part of the suite runs, in parallel; the release waits for all of them.
    const parts = w.jobs.verify.strategy?.matrix?.part ?? [];
    expect(parts).toEqual(parts.map((_, i) => i + 1));
    expect(parts.length).toBeGreaterThan(1);
    expect(verify).toContain(`--shard=\${{ matrix.part }}/${parts.length}`);
    expect(w.jobs.verify.permissions).toBeUndefined();
    expect(w.jobs.provenance.needs).toBe("verify");
    expect(runs(w.jobs.provenance)).toContain("node scripts/release-check.mjs");
    expect(w.jobs.provenance.permissions).toBeUndefined();
    const publish = w.jobs.publish;
    expect(publish.needs).toEqual(["verify", "provenance"]);
    const steps = runs(publish);
    expect(steps).toMatch(/"\$TAG" != "v\$version"/);
    expect(steps).toContain("npm publish ./rewa-agents-*.tgz --provenance --access public");
    expect(steps).toContain("sha256sum rewa-agents-*.tgz > SHA256SUMS");
    expect(steps).toContain("gh release upload");
    expect(steps).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN/);
  });
});
