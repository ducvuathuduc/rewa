// bench/gate-accuracy/run.mjs on a 3-item holdout corpus: counts, the summary
// schema, and the --compare gate that fails when a caught item is no longer
// caught. Runs the built CLI (dist/), like npm run benchmark:gate.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compareSummaries, loadCorpus, observedFor, summarize } from "../../bench/gate-accuracy/run.mjs";

const ROOT = join(__dirname, "..", "..");
const RUN = join(ROOT, "bench", "gate-accuracy", "run.mjs");

const pkg = {
  "pkg/package.json": '{"name":"num","exports":"./src/index.ts"}',
  "pkg/src/index.ts": "export function big(): number { return 2 ** 53; }\n",
  "expected.jsonl": '{"api":"big","id":"1","value":9007199254740992}\n',
};
const corpus = (appExpected: string) => ({
  schema: "rewa.bench.corpus/1",
  items: [
    { id: "repo-differ", kind: "repo", expected: "fail", files: { ...pkg, "actual.jsonl": '{"api":"big","id":"1","value":9007199254740993}\n' }, repo: "pkg", expectedFile: "expected.jsonl", actualFile: "actual.jsonl" },
    { id: "repo-match", kind: "repo", expected: "pass", files: { ...pkg, "actual.jsonl": pkg["expected.jsonl"] }, repo: "pkg", expectedFile: "expected.jsonl", actualFile: "actual.jsonl" },
    {
      id: "app-copy", kind: "app", expected: appExpected, copy: [{ from: join(ROOT, "tests", "fixtures", "app", "mv"), to: "mv" }],
      files: { "mv/b.app.json": { schema: "rewa.app/1", source: { run: ["node", "cli.mjs"] }, candidate: { run: ["node", "bad-copy.mjs"] }, fresh: ["data"], cases: "cases.jsonl" } },
      config: "mv/b.app.json",
    },
  ],
});

let dir: string;
const run = (holdout: string, ...args: string[]) => spawnSync(process.execPath, [RUN, "--holdout", holdout, ...args], { cwd: ROOT, encoding: "utf8", timeout: 300_000 });

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "rewa-gate-bench-"));
  for (const [name, exp] of [["same", "fail"], ["relabeled", "pass"]] as const) {
    mkdirSync(join(dir, name));
    writeFileSync(join(dir, name, "corpus.json"), JSON.stringify(corpus(exp)));
  }
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

describe("benchmark:gate", () => {
  it("runs a holdout corpus through the CLI and writes the summary", () => {
    const out = join(dir, "first.json");
    const r = run(join(dir, "same"), "--out", out);
    expect(r.status, r.stderr + r.stdout).toBe(0);
    const lines = r.stdout.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(lines.slice(0, 3).map((l) => [l.id, l.observed])).toEqual([["repo-differ", "fail"], ["repo-match", "pass"], ["app-copy", "fail"]]);
    const s = JSON.parse(readFileSync(out, "utf8"));
    expect(s).toMatchObject({ schema: "rewa.bench.gate/1", corpus: "holdout", items: 3, falsePass: 0, falseFail: 0, incompleteWhenDecidable: 0, model: null, costUsd: 0 });
    expect(s.caught).toEqual(["repo-differ", "app-copy"]);
    expect(JSON.stringify(s)).not.toContain(JSON.stringify(dir).slice(1, -1));
    const again = run(join(dir, "same"), "--compare", out);
    expect(again.status, again.stderr).toBe(0);
  }, 300_000);

  it("--compare exits 1 when a caught item is removed from the expected-fail set", () => {
    const r = run(join(dir, "relabeled"), "--compare", join(dir, "first.json"));
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("app-copy was caught in the previous run and is not caught now");
  }, 300_000);

  it("counts false PASS, false FAIL and undecided items", () => {
    const res = [
      { id: "a", kind: "check", expected: "fail", observed: "pass", exit: 0, ms: 1 },
      { id: "b", kind: "check", expected: "pass", observed: "fail", exit: 1, ms: 3 },
      { id: "c", kind: "check", expected: "fail", observed: "incomplete", exit: 3, ms: 2 },
      { id: "d", kind: "check", expected: "incomplete", observed: "incomplete", exit: 3, ms: 4 },
    ];
    const s = summarize(res, {});
    expect(s).toMatchObject({ falsePass: 1, falseFail: 1, incompleteWhenDecidable: 1, falsePassRate: 0.5, falseFailRate: 1, matched: 1, medianMs: 3 });
    expect(compareSummaries({ falsePass: 0, caught: ["c"] }, s)).toEqual(["falsePass grew from 0 to 1", "c was caught in the previous run and is not caught now"]);
    expect([0, 1, 3, 2, null].map(observedFor)).toEqual(["pass", "fail", "incomplete", "error", "error"]);
  });

  it("checks the in-repo corpus labels", () => {
    const c = loadCorpus(join(ROOT, "bench", "gate-accuracy", "corpus.json"));
    expect(c.items.length).toBeGreaterThan(60);
    for (const item of c.items) expect(item.about, item.id).toBeTypeOf("string");
  });
});
