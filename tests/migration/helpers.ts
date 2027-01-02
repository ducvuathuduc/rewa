// Temporary projects for the migration tests. No test depends on an installed
// toolchain, a real terminal or the wall clock.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll } from "vitest";
import { createRecord, writeRecord, type MigrationRecord } from "../../src/migration/record.js";
import type { SignTerminal } from "../../src/migration/sign.js";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

export interface Project {
  root: string;
  write(path: string, text: string): void;
  read(path: string): string;
  json<T = unknown>(path: string): T;
  exists(path: string): boolean;
  remove(path: string): void;
}

export function project(files: Record<string, string> = {}): Project {
  const root = mkdtempSync(join(tmpdir(), "rewa-migration-"));
  roots.push(root);
  const at = (path: string): string => join(root, ...path.split("/"));
  const p: Project = {
    root,
    write(path, text) {
      mkdirSync(dirname(at(path)), { recursive: true });
      writeFileSync(at(path), text);
    },
    read: (path) => readFileSync(at(path), "utf8"),
    json: <T>(path: string) => JSON.parse(readFileSync(at(path), "utf8")) as T,
    exists: (path) => existsSync(at(path)),
    remove: (path) => rmSync(at(path), { force: true }),
  };
  for (const [path, text] of Object.entries(files)) p.write(path, text);
  return p;
}

export const NOW = "2027-01-01T00:00:00.000Z";

export function startRecord(root: string, from = "typescript", to = "go"): MigrationRecord {
  const record = createRecord({ from, to, now: NOW });
  writeRecord(root, record);
  return record;
}

export function fakeTerminal(answer = true): SignTerminal {
  return {
    stdin: { isTTY: true },
    stdout: { isTTY: true, write: () => undefined },
    confirm: async () => answer,
  };
}

/** Reports every toolchain as ready. */
export const readyProbe = (): string => "1.0.0";

/** Reports the Go toolchain as missing. */
export const missingGo = (command: string): string | undefined => (/(?:^|[\\/])go(?:\.exe)?$/i.test(command) ? undefined : "1.0.0");

export const sha256 = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex");

export function rewritePlan(out = "go", packages: readonly string[] = ["a"]): string {
  return JSON.stringify({
    schema: "rewa.rewrite/1",
    to: "go",
    out,
    languages: [],
    parts: [],
    packages: packages.map((id) => ({ id })),
    waves: 1,
    assets: [],
    stays: [],
    leftOut: [],
  });
}

export function originalDigest(root: string, files: readonly string[]): string {
  const map: Record<string, { sha256: string; size: number; mtimeMs: number }> = {};
  for (const rel of files) {
    const abs = join(root, ...rel.split("/"));
    const bytes = readFileSync(abs);
    const stat = statSync(abs);
    map[rel] = { sha256: sha256(bytes), size: stat.size, mtimeMs: stat.mtimeMs };
  }
  return JSON.stringify({ schema: "rewa.rewrite-original/1", at: NOW, maxBytes: 2 * 2 ** 20, maxFiles: 20000, capped: false, skippedLarge: 0, files: map });
}

/** Records the digest of every file in the project, as `rewrite start` does. */
export function recordOriginalNow(root: string, skip: readonly string[] = [".rewa", "go"]): string {
  const files: string[] = [];
  const walk = (rel: string): void => {
    const abs = rel === "" ? root : join(root, ...rel.split("/"));
    for (const item of readdirSync(abs, { withFileTypes: true })) {
      const child = rel === "" ? item.name : `${rel}/${item.name}`;
      if (rel === "" && skip.includes(item.name)) continue;
      if (item.isDirectory()) walk(child);
      else if (item.isFile()) files.push(child);
    }
  };
  walk("");
  return originalDigest(root, files.sort());
}

export const VALID_SPEC = JSON.stringify({
  schema: "rewa.spec/1",
  rules: [{ id: "r1", rule: "Sum two numbers", criterion: "Same total", check: "sum.test.ts" }],
});

export const VALID_RELEASE = JSON.stringify({
  schema: "rewa.release/1",
  artifact: "go/shop",
  checksums: [{ file: "go/shop", sha256: "a".repeat(64) }],
});
