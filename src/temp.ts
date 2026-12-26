import { rmSync } from "node:fs";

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
