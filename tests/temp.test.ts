// What REWA reuses between runs lies in the cache folder of the user who runs
// it, not in the temporary folder that other users of the machine can write to.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cacheDir, cacheFolder } from "../src/temp.js";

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
