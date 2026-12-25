// REWA_REQUIRE_TOOLCHAINS=1 (set by the CI test job) turns a missing Go into
// a failure instead of a silent skip.
import { afterEach, describe, expect, it } from "vitest";
import { MissingToolchainError, goOnPath, toolchainsRequired } from "./toolchains.js";

const saved = { PATH: process.env.PATH, Path: process.env.Path, require: process.env.REWA_REQUIRE_TOOLCHAINS };

afterEach(() => {
  for (const [k, v] of [["PATH", saved.PATH], ["Path", saved.Path], ["REWA_REQUIRE_TOOLCHAINS", saved.require]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

function withoutGo(): void {
  process.env.PATH = "";
  if (process.env.Path !== undefined) process.env.Path = "";
}

describe("REWA_REQUIRE_TOOLCHAINS", () => {
  it("is off unless the variable is exactly 1", () => {
    expect(toolchainsRequired({})).toBe(false);
    expect(toolchainsRequired({ REWA_REQUIRE_TOOLCHAINS: "0" })).toBe(false);
    expect(toolchainsRequired({ REWA_REQUIRE_TOOLCHAINS: "1" })).toBe(true);
  });

  it("returns false for a missing Go without the variable", () => {
    delete process.env.REWA_REQUIRE_TOOLCHAINS;
    withoutGo();
    expect(goOnPath()).toBe(false);
  });

  it("throws for a missing Go with the variable", () => {
    process.env.REWA_REQUIRE_TOOLCHAINS = "1";
    withoutGo();
    expect(() => goOnPath()).toThrow(MissingToolchainError);
  });
});
