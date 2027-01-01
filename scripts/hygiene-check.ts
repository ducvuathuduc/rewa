/**
 * Public-repo hygiene check.
 *
 * Fails when the tracked file list (`git ls-files`) holds working notes or
 * machine-specific data that must not reach the public repository:
 *   - root-level LANE-*.md or plan.json (agent working notes and the legacy
 *     planner output; the planner writes its own copy under runs/);
 *   - any *.log file;
 *   - files under .agents/ other than the Codex marketplace manifest;
 *   - a root-level *.md file outside ROOT_MARKDOWN;
 *   - a text file that names a local path (a Windows or macOS user profile
 *     path, a roaming config dir) or the owner's account name, outside the digest-bound evidence
 *     trees and the reviewed files in PATH_ALLOWLIST.
 * Allowlisted files are listed in the output, never skipped silently.
 *
 * Usage (from the repo root): npm run build:scripts && npm run hygiene-check
 * Exit 0 clean, 1 problems found, 2 when git cannot list the files.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT_MARKDOWN = [
  "AGENTS.md",
  "README.md",
  "README.vi.md",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "SECURITY.md",
  "DISCLOSURE.md",
  "THIRD_PARTY_NOTICES.md",
  "CHANGELOG.md",
  "LICENSE",
] as const;

/** Tracked files under .agents/ that are product files, not notes. */
export const AGENTS_ALLOWLIST: Record<string, string> = {
  ".agents/plugins/marketplace.json": "Codex plugin marketplace manifest (installs the REWA plugin by name)",
};

/** Digest-bound evidence may hold the machine paths it was recorded with. */
export const EVIDENCE_PREFIXES = ["docs/evidence/", "examples/"] as const;

/** Files outside the evidence trees whose local-path matches were reviewed. */
export const PATH_ALLOWLIST: Record<string, string> = {
  "src/setup/catalog.ts": "computes the per-user AppData config directory of each agent",
  "src/temp.ts": "computes the per-user cache folder, including the AppData folder on Windows",
  "tests/temp.test.ts": "feeds cacheDir fake Windows home folders",
  "src/rewa/app/run.ts": "points APPDATA at the home folder of the sandbox",
  "src/rewa/app/snapshot.ts": "creates the AppData folders of the sandbox home on Windows",
  "tests/setup/setup.test.ts": "points APPDATA at a temporary fake home",
  "tests/setup/doctor.test.ts": "points APPDATA at a temporary fake home",
  "tests/setup/tier1-dry-run.test.ts": "points APPDATA at a temporary fake home",
  "tests/guard-engine.test.ts": "fake Go path C:\\Users\\x for the guard rule",
  "bench/paired/audit-inputs.json": "frozen benchmark input string C:\\Users\\Public",
  "bench/fixed-candidates/results/2026-12-20/provenance-ga.json": "recorded provenance of the 2026-12-20 Go Anything run",
  "scripts/hygiene-check.ts": "defines the local-path patterns and this allowlist",
  "tests/hygiene-check.test.ts": "feeds the local-path patterns fake file contents",
};

export const LOCAL_PATH_PATTERNS: Array<[string, RegExp]> = [
  ["windows-user-path", /[A-Za-z]:\\{1,2}Users\\{1,2}/i],
  ["unix-user-path", /\/Users\/[A-Za-z0-9._-]+\//],
  // The Windows directory name; the APPDATA / LOCALAPPDATA variable names are fine.
  ["appdata", /AppData/],
  // The owner's local account name, assembled so this file does not contain it.
  ["account-name", new RegExp(["die", "ut"].join(""), "i")],
];

export interface Problem {
  file: string;
  reason: string;
}

export interface HygieneResult {
  problems: Problem[];
  /** Allowlisted files that matched, with the recorded reason. */
  allowlisted: Problem[];
  scanned: number;
}

function isEvidence(file: string): boolean {
  return EVIDENCE_PREFIXES.some((p) => file.startsWith(p));
}

/**
 * Checks a tracked file list. `read` returns a file's text, or null for a
 * binary or unreadable file (not scanned for paths).
 */
export function checkHygiene(files: string[], read: (file: string) => string | null): HygieneResult {
  const problems: Problem[] = [];
  const allowlisted: Problem[] = [];
  let scanned = 0;
  const rootMd = new Set<string>(ROOT_MARKDOWN);
  for (const raw of files) {
    const file = raw.replace(/\\/g, "/");
    const root = !file.includes("/");
    if (root && /^LANE-.*\.md$/i.test(file)) problems.push({ file, reason: "working note (LANE-*.md) at the repo root" });
    else if (root && file === "plan.json") problems.push({ file, reason: "legacy planner output plan.json at the repo root" });
    else if (root && /\.md$/i.test(file) && !rootMd.has(file)) problems.push({ file, reason: "root-level Markdown file outside the allowlist" });
    if (/\.log$/i.test(file)) problems.push({ file, reason: "log file" });
    if (file.startsWith(".agents/")) {
      if (AGENTS_ALLOWLIST[file]) allowlisted.push({ file, reason: AGENTS_ALLOWLIST[file] });
      else problems.push({ file, reason: "file under .agents/" });
    }
    if (isEvidence(file)) continue;
    const text = read(file);
    if (text === null) continue;
    scanned++;
    const hits = LOCAL_PATH_PATTERNS.filter(([, re]) => re.test(text)).map(([kind]) => kind);
    if (hits.length === 0) continue;
    if (PATH_ALLOWLIST[file]) allowlisted.push({ file, reason: `${hits.join(", ")}: ${PATH_ALLOWLIST[file]}` });
    else problems.push({ file, reason: `local path or account name (${hits.join(", ")})` });
  }
  return { problems, allowlisted, scanned };
}

function readText(root: string, file: string): string | null {
  let buf: Buffer;
  try {
    buf = readFileSync(join(root, file));
  } catch {
    return null;
  }
  if (buf.subarray(0, 8192).includes(0)) return null;
  return buf.toString("utf8");
}

export function main(root = process.cwd()): number {
  const r = spawnSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    console.error(`hygiene-check: git ls-files failed: ${r.stderr || r.error?.message}`);
    return 2;
  }
  const files = r.stdout.split("\0").filter(Boolean);
  const result = checkHygiene(files, (f) => readText(root, f));
  for (const a of result.allowlisted) console.log(`ALLOW ${a.file}: ${a.reason}`);
  for (const p of result.problems) console.log(`FAIL ${p.file}: ${p.reason}`);
  console.log(`hygiene-check: ${files.length} tracked file(s), ${result.scanned} scanned for paths, ${result.allowlisted.length} allowlisted, ${result.problems.length} problem(s)`);
  return result.problems.length === 0 ? 0 : 1;
}

function invokedDirectly(): boolean {
  if (!process.argv[1]) return false;
  const self = fileURLToPath(import.meta.url);
  const arg = resolve(process.argv[1]);
  return process.platform === "win32" ? self.toLowerCase() === arg.toLowerCase() : self === arg;
}

if (invokedDirectly()) process.exitCode = main();
