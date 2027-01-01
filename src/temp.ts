import { lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Deletes temporary files. On Windows a virus scanner may still hold a program
 * that has just run: what stays behind lies in the temp folder, and it never
 * takes the answer of a finished check with it.
 */
export function removeTemp(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    // Left for the system to clean up.
  }
}

/**
 * Where REWA keeps what it reuses between runs: compiled kits, Cargo build
 * folders and learned signatures. They lie in the cache folder of the user
 * who runs REWA, read and written by that user only. The temporary folder is
 * shared on Linux, where another user could put files there first.
 * `REWA_CACHE_DIR` moves the folder.
 */
export function cacheDir(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, home: string = homedir()): string {
  // A variable that is set to nothing counts as unset, as the XDG specification says; otherwise the cache lands in a folder named `rewa` of whatever directory REWA runs in.
  const set = (value: string | undefined): value is string => value !== undefined && value.trim() !== "";
  if (set(env.REWA_CACHE_DIR)) return env.REWA_CACHE_DIR;
  if (platform === "win32") return join(set(env.LOCALAPPDATA) ? env.LOCALAPPDATA : join(home, "AppData", "Local"), "rewa", "cache");
  return join(set(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : join(home, ".cache"), "rewa");
}

/** The folder `name` under the cache folder, created with access for the user only. */
export function cacheFolder(name: string): string {
  const root = cacheDir();
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return join(root, name);
}

/** Bytes of all regular files below `dir`; links are not followed and a missing folder has size 0. */
export function folderSize(dir: string): number {
  let total = 0;
  const pending = [dir];
  while (pending.length > 0) {
    const current = pending.pop()!;
    let entries;
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const name of entries) {
      const path = join(current, name);
      try {
        const st = lstatSync(path);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) pending.push(path);
        else if (st.isFile()) total += st.size;
      } catch {
        // Gone since the folder was listed.
      }
    }
  }
  return total;
}
