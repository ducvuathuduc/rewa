// Environment facts shared by the MCP tools and the CLI commands. Kept apart
// from `mcp/tools.ts` so a command does not load the whole MCP tool table for them.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { type EnvSupport, DEFAULT_LOCALE, DEFAULT_ZONE } from "../engine/pinned-env.js";

const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile();

/**
 * Zones and locales the adapters can apply. The adapters run on ICU-backed
 * runtimes, so every IANA zone the Node runtime knows (plus "UTC") is
 * accepted, and every locale tag that is already in canonical BCP 47 form.
 */
export function envSupport(raw: unknown): EnvSupport[] {
  const zones = [DEFAULT_ZONE, ...Intl.supportedValuesOf("timeZone")];
  const locales = new Set<string>([DEFAULT_LOCALE]);
  const requested = (raw as { pinned?: { locales?: unknown } } | undefined)?.pinned?.locales;
  if (Array.isArray(requested)) {
    for (const l of requested) {
      if (typeof l !== "string") continue;
      try {
        if (Intl.getCanonicalLocales(l)[0] === l) locales.add(l);
      } catch {
        // Not a BCP 47 tag: left out, so validation names it.
      }
    }
  }
  return [
    { adapter: "source adapter", zones, locales: [...locales] },
    { adapter: "target adapter", zones, locales: [...locales] },
  ];
}

/** The checkout's HEAD commit read from `.git` without running git; "unknown" when there is none. */
export function readGitCommit(repoRoot: string): string {
  try {
    let gitDir = join(repoRoot, ".git");
    if (isFile(gitDir)) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, "utf8"));
      if (m === null) return "unknown";
      gitDir = resolve(repoRoot, m[1].trim());
    }
    const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
    if (/^[0-9a-f]{40}$/.test(head)) return head;
    const ref = /^ref:\s*(.+)$/.exec(head)?.[1];
    if (ref === undefined) return "unknown";
    const commonFile = join(gitDir, "commondir");
    const common = isFile(commonFile) ? resolve(gitDir, readFileSync(commonFile, "utf8").trim()) : gitDir;
    for (const dir of [gitDir, common]) {
      const refFile = join(dir, ref);
      if (isFile(refFile)) {
        const sha = readFileSync(refFile, "utf8").trim();
        if (/^[0-9a-f]{40}$/.test(sha)) return sha;
      }
      const packed = join(dir, "packed-refs");
      if (isFile(packed)) {
        for (const line of readFileSync(packed, "utf8").split(/\r?\n/)) {
          const [sha, name] = line.split(" ");
          if (name === ref && /^[0-9a-f]{40}$/.test(sha)) return sha;
        }
      }
    }
  } catch {
    // Not a git checkout.
  }
  return "unknown";
}
