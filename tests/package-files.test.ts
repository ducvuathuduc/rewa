/**
 * The published npm package carries only what runs: the compiled CLI and MCP
 * server, the runner harnesses, the Catalog templates and the plugin shells.
 * `npm pack --dry-run --json` lists exactly what `npm publish` would upload.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { LOCAL_PATH_PATTERNS } from "../scripts/hygiene-check.js";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

function npm(args: string[]): string {
  // shell: true so Windows finds npm.cmd; the arguments are fixed strings.
  const r = spawnSync("npm", args, { cwd: REPO, encoding: "utf8", shell: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`npm ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
}

const comparison = [
  "bench/upstream-compare/rust-hh/gate.json",
  "bench/upstream-compare/rust-hh/candidate/port.rs",
  "bench/upstream-compare/rust-hh/escape.ts",
  "bench/upstream-compare/rust-hh/hh-calls.jsonl",
  "bench/upstream-compare/rust-hh/rewa_regression.rs",
];

let files: string[] = [];
let tarballBytes = 0;

beforeAll(() => {
  // A clean checkout runs the tests before the build; the package lists dist/ only once it exists.
  if (!existsSync(join(REPO, "dist", "toolkit-cli.js"))) npm(["run", "build"]);
  const out = npm(["pack", "--dry-run", "--json", "--ignore-scripts"]);
  const [pack] = JSON.parse(out.slice(out.indexOf("["))) as Array<{ size: number; files: Array<{ path: string }> }>;
  files = pack.files.map((f) => f.path.replace(/\\/g, "/"));
  tarballBytes = pack.size;
}, 180_000);

describe("npm package contents", () => {
  it("includes the entry points, harnesses, templates, plugins, README and LICENSE", () => {
    for (const required of [
      "package.json",
      "README.md",
      "LICENSE",
      "THIRD_PARTY_NOTICES.md",
      "docs/agents.md",
      "docs/upgrade.md",
      "docs/parity-with-upstream.md",
      "bench/upstream-compare/README.md",
      "bench/upstream-compare/results.json",
      ...comparison,
      "dist/toolkit-cli.js",
      "dist/mcp/main.js",
      "dist/mcp/rewa-mcp.js",
      "dist/port-project/analyze.js",
      "dist/port-project/oracle.js",
      "dist/port-project/run.js",
      "templates/skills/project-go.md",
      "templates/port-project/compare_test.go.tmpl",
      "docs/package-go.md",
      "dist/rewa/project.js",
      "dist/toolkit-cli/commands/project.js",
      "harness/node/runner.mjs",
      "harness/python/twinport_scan.py",
      "harness/go/go.mod",
      "harness/rust/runner.rs.tmpl",
      "dist/adapters/lang/rust.js",
      "skills/rewa-port/SKILL.md",
      "dist/rewa/review.js",
      "dist/rewa/sequence.js",
      "dist/rewa/escape-targets.js",
      "dist/rewa/cargo.js",
      "dist/rewa/cargo-deps.js",
      "review/integer/contract.json",
      "review/integer/oracle.cjs",
      "review/integer/cargo/good/Cargo.lock",
      "review/integer/cargo/bad/src/lib.rs",
      "review/escape/cargo/good/Cargo.toml",
      "review/escape/unicode.json",
      "review/escape/rust/good/port.rs",
      "review/escape/rust/bad/port.rs",
      "review/escape/python/good/port.py",
      "review/escape/python/bad/port.py",
      "review/escape/main.go",
      "review/date/oracle.cjs",
      "examples/recovered/Recovered.cs",
      "examples/second/rewa.contract.json",
    ]) {
      expect(files, required).toContain(required);
    }
    for (const dir of ["templates/skills/", "templates/agents/", "plugins/claude/", "plugins/codex/", "plugins/cursor/"]) {
      expect(files.some((f) => f.startsWith(dir)), dir).toBe(true);
    }
  });

  it("leaves out tests, docs, site, specs, benchmark data and local files", () => {
    expect(files.filter(f => /\.(?:html?|log|zip|exe|pyc)$/i.test(f))).toEqual([]);
    const forbidden = /^(tests|docs|site|\.kiro|bench|src|scripts|demo|vendor|dist-scripts|node_modules)\/|^\.env|\.test\.js$|\.map$/;
    // The README links to a few top-level documents; they ship, the rest of docs/ and bench/ does not.
    const linked = new Set([...comparison, "docs/agents.md", "docs/upgrade.md", "docs/parity-with-upstream.md", "bench/upstream-compare/README.md", "bench/upstream-compare/results.json", "docs/README.md", "docs/project.md", "docs/architecture.md", "docs/roadmap.md", "docs/benchmark-plan.md", "bench/fixed-candidates/README.md"]);
    for (const file of ["docs/package-go.md", "docs/usage.md", "bench/agent-ab/README.md", "bench/gate-accuracy/README.md", "bench/language-matrix/README.md", "bench/realistic-mistakes/README.md", "bench/rewritten-projects/README.md", "bench/rust-mutants/README.md"]) linked.add(file);
    expect(files.filter((f) => forbidden.test(f) && !linked.has(f))).toEqual([]);
    expect(files.filter((f) => f.startsWith("bench/paired/") || f.includes("/target/") || f.includes("/.cache/") || f.startsWith("runs/"))).toEqual([]);
    // The older entry points stay in the repository and are not installed.
    for (const older of ["dist/cli.js", "try.mjs", "docs/legacy/migration-agent.md"]) expect(files, older).not.toContain(older);
  });
});

describe("release provenance (bug 8)", () => {
  it("every packed dist file comes from tracked source and no packed text file contains CR", () => {
    const tracked = new Set(spawnSync("git", ["ls-files", "src"], { cwd: REPO, encoding: "utf8" }).stdout.split(/\r?\n/).filter(Boolean));
    const orphans = files.filter((f) => /^dist\/.+\.js$/.test(f) && !tracked.has(f.replace(/^dist\//, "src/").replace(/\.js$/, ".ts")));
    expect(orphans).toEqual([]);
    const text = /\.(?:[cm]?js|ts|md|json|tmpl|go|py|rs|toml|txt)$/i;
    const withCr = files.filter((f) => text.test(f) && !/^(?:review|examples)\//.test(f) && readFileSync(join(REPO, f)).includes(13));
    expect(withCr).toEqual([]);
  });
});
describe("package budget and pins", () => {
  it("installs the current commands only", () => {
    const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { bin: Record<string, string> };
    expect(pkg.bin).toEqual({ rewa: "dist/rewa-cli.js", "rewa-agents": "dist/rewa-cli.js", "rewa-mcp": "dist/mcp/rewa-mcp.js" });
  });

  it("pins every runtime dependency to an exact version", () => {
    const pkg = JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(Object.entries(pkg.dependencies).filter(([, v]) => !/^\d+\.\d+\.\d+$/.test(v))).toEqual([]);
    expect(pkg.dependencies.typescript).toBe("5.9.3");
    expect(pkg.dependencies.zod).toBe("3.25.76");
  });

  it("keeps the tarball under 2 MB and packs no .agents path or local path", () => {
    expect(tarballBytes).toBeGreaterThan(0);
    expect(tarballBytes).toBeLessThan(2 * 1024 * 1024);
    expect(files.filter((f) => f.includes(".agents"))).toEqual([]);
    // The appdata pattern matches code (agent config directories), not a recorded path; the other patterns do.
    const patterns = LOCAL_PATH_PATTERNS.filter(([kind]) => kind !== "appdata").map(([, re]) => re);
    expect(files.filter((f) => patterns.some((re) => re.test(readFileSync(join(REPO, f)).toString("latin1"))))).toEqual([]);
  });
});