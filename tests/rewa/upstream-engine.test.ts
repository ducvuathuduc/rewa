// An external engine runs the code of the project, so it gets the toolchain
// variables and nothing else from the shell.
import { afterEach, describe, expect, it } from "vitest";
import { upstreamEnv } from "../../src/rewa/upstream/engine.js";

const KEYS = ["SIE_API_KEY", "FIREWORKS_API_KEY", "LEBREL_API_KEY", "STEPFUN_API_KEY"] as const;
const saved = KEYS.map((name) => [name, process.env[name]] as const);
afterEach(() => {
  for (const [name, value] of saved) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

describe("upstreamEnv", () => {
  it("keeps the toolchain variables and drops every key and the rest of the shell", () => {
    const key = "a-value-that-stands-for-a-key";
    process.env.SIE_API_KEY = key;
    const env = upstreamEnv({
      PATH: "/usr/bin",
      HOME: "/home/me",
      CARGO_HOME: "/home/me/.cargo",
      GITHUB_TOKEN: "gh-value",
      RANDOM_VARIABLE: "x",
      // A variable that is not a key by name but holds the value of one.
      AUTH_HEADER: key,
      SIE_API_KEY: key,
    });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/me", CARGO_HOME: "/home/me/.cargo" });
  });
});
