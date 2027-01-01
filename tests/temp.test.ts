// What REWA reuses between runs lies in the cache folder of the user who runs
// it, not in the temporary folder that other users of the machine can write to.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cacheDir, cacheFolder, removeTemp } from "../src/temp.js";

const saved = process.env.REWA_CACHE_DIR;
afterEach(() => {
  if (saved === undefined) delete process.env.REWA_CACHE_DIR;
  else process.env.REWA_CACHE_DIR = saved;
});

describe("cacheDir", () => {
  it("lies under the user's cache folder", () => {
    expect(cacheDir({}, "linux", "/home/me")).toBe(join("/home/me", ".cache", "rewa"));
    expect(cacheDir({ XDG_CACHE_HOME: "/xdg" }, "linux", "/home/me")).toBe(join("/xdg", "rewa"));
    expect(cacheDir({}, "win32", "C:\\Users\\me")).toBe(join("C:\\Users\\me", "AppData", "Local", "rewa", "cache"));
    expect(cacheDir({ LOCALAPPDATA: "C:\\Local" }, "win32", "C:\\Users\\me")).toBe(join("C:\\Local", "rewa", "cache"));
  });

  it("moves with REWA_CACHE_DIR", () => {
    expect(cacheDir({ REWA_CACHE_DIR: "/somewhere" }, "linux", "/home/me")).toBe("/somewhere");
    expect(cacheDir({ REWA_CACHE_DIR: "" }, "linux", "/home/me")).toBe(join("/home/me", ".cache", "rewa"));
  });

  it("takes a variable that is set to nothing as unset", () => {
    expect(cacheDir({ XDG_CACHE_HOME: "" }, "linux", "/home/me")).toBe(join("/home/me", ".cache", "rewa"));
    expect(cacheDir({ XDG_CACHE_HOME: "  " }, "linux", "/home/me")).toBe(join("/home/me", ".cache", "rewa"));
    expect(cacheDir({ LOCALAPPDATA: "" }, "win32", "C:\\Users\\me")).toBe(join("C:\\Users\\me", "AppData", "Local", "rewa", "cache"));
    expect(cacheDir({ REWA_CACHE_DIR: " ", XDG_CACHE_HOME: "/xdg" }, "linux", "/home/me")).toBe(join("/xdg", "rewa"));
  });
});

describe("cacheFolder", () => {
  it("creates the folder of a cache", () => {
    const root = mkdtempSync(join(tmpdir(), "rewa-cache-test-"));
    try {
      process.env.REWA_CACHE_DIR = join(root, "cache");
      expect(cacheFolder("rewa-test")).toBe(join(root, "cache", "rewa-test"));
      expect(existsSync(join(root, "cache"))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("removeTemp", () => {
  it("leaves a folder that another program still uses instead of throwing away the answer", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rewa-held-"));
    // Windows does not delete the working directory of a running program.
    const child = spawn(process.execPath, ["-e", 'console.log("up"); setInterval(() => {}, 1000);'], { cwd: dir, windowsHide: true });
    await once(child.stdout, "data");
    expect(() => removeTemp(dir)).not.toThrow();
    child.kill();
    await once(child, "close");
    removeTemp(dir);
    expect(existsSync(dir)).toBe(false);
  }, 20_000);
});
