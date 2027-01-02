// restore: the last good version of a package; reset: an empty port with the plan and records kept.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { digest } from "../../src/rewrite/port.js";
import { HOME } from "../../src/rewrite/state.js";
import { opened, place, written } from "./run.js";

const ROUND = "typescript/src/money/round.ts";
const RUST_ROUND = "rust/src/money/round.rs";

describe("restore", () => {
  it("copies the good version of a package back and keeps it passed when it is the version that passed", async () => {
    const at = place("tiny");
    await at.rewa("start", { to: "typescript" });
    written(at, "tiny-typescript", "round");
    const check = await at.rewa("check", { package: "round", approve: true });
    expect(check.exitCode, check.text).toBe(0);
    const right = at.read(ROUND);
    at.write(ROUND, "// broken\n");
    at.write("typescript/src/money/round_extra.ts", "export const extra = 1;\n");
    const restored = await at.rewa("restore", { package: "round" });
    expect(restored.exitCode, restored.text).toBe(0);
    expect(at.read(ROUND)).toBe(right);
    expect(existsSync(join(at.root, "typescript/src/money/round_extra.ts"))).toBe(false);
    expect(at.state().round).toMatchObject({ status: "passed", tries: 0 });
    expect((await at.rewa("status")).text).not.toContain("Changed since its check");
  });

  it("does not mark a package passed when the good copy did not come from a passing check", async () => {
    const at = await opened("shop");
    at.write(`${HOME}/good/round/src/money/round.rs`, "// good\n");
    at.write(RUST_ROUND, "// broken\n");
    at.state((s) => Object.assign(s.round!, { status: "differs", tries: 2, reason: "does not build", hash: "of something else" }));
    const restored = await at.rewa("restore", { package: "round" });
    expect(restored.exitCode, restored.text).toBe(0);
    expect(at.read(RUST_ROUND)).toBe("// good\n");
    expect(at.state().round).toMatchObject({ status: "open", tries: 0 });
    expect(restored.text).toContain("needs a check");
  });

  it("marks a package passed again for a rewrite of an older version whose state names the good digest", async () => {
    const at = await opened("shop");
    at.write(`${HOME}/good/round/src/money/round.rs`, "// good\n");
    at.write(RUST_ROUND, "// good\n");
    const hash = digest(join(at.root, "rust"), ["src/money/round.rs"]);
    at.state((s) => Object.assign(s.round!, { status: "passed", tries: 0, hash, stamp: { "src/money/round.rs": "1:1" } }));
    at.write(RUST_ROUND, "// broken\n");
    const restored = await at.rewa("restore", { package: "round" });
    expect(restored.exitCode, restored.text).toBe(0);
    expect(at.state().round).toMatchObject({ status: "passed", tries: 0 });
  });

  it("exits with 3 when the package has no good version, and 2 for an unknown package", async () => {
    const at = await opened("shop");
    expect(await at.rewa("restore", { package: "round" })).toMatchObject({ exitCode: 3, text: expect.stringContaining("round has no good version to restore") });
    expect((await at.rewa("restore", { package: "nope" })).exitCode).toBe(2);
  });
});

describe("reset", () => {
  it("removes what REWA wrote into the port and keeps the plan, notes, records, history, good and foreign files", async () => {
    const at = await opened("shop");
    at.write(RUST_ROUND, "// round\n");
    expect((await at.rewa("brief", { package: "round", by: "a" })).exitCode).toBe(0);
    await at.rewa("note", { text: "Use i64" });
    at.write(`${HOME}/skipped.json`, "[]\n");
    at.write(`${HOME}/known.json`, "[]\n");
    at.write(`${HOME}/good/round/src/money/round.rs`, "// good\n");
    at.write("rewa.app.json", "{}\n");
    at.write("rust/notes.txt", "mine\n");
    at.write("rust/.keep", "hidden\n");
    at.state((s) => {
      Object.assign(s.round!, { status: "passed", tries: 2 });
      Object.assign(s.cart!, { status: "differs", tries: 4 });
    });
    const a = await at.rewa("reset", { yes: true });
    expect(a.exitCode, a.text).toBe(0);
    expect(existsSync(join(at.root, RUST_ROUND))).toBe(false);
    expect(existsSync(join(at.root, "rust/Cargo.toml"))).toBe(false);
    expect(existsSync(join(at.root, "rust/notes.txt"))).toBe(true);
    expect(existsSync(join(at.root, "rust/.keep"))).toBe(true);
    // The original is untouched.
    expect(existsSync(join(at.root, "money/round.ts"))).toBe(true);
    // The plan, notes, records, history and good versions stay.
    expect(existsSync(join(at.root, HOME, "plan.json"))).toBe(true);
    expect(at.read(`${HOME}/notes.md`)).toContain("Use i64");
    expect(existsSync(join(at.root, HOME, "skipped.json"))).toBe(true);
    expect(existsSync(join(at.root, HOME, "known.json"))).toBe(true);
    expect(existsSync(join(at.root, "rewa.app.json"))).toBe(true);
    expect(existsSync(join(at.root, HOME, "history/round/1/meta.json"))).toBe(true);
    expect(existsSync(join(at.root, HOME, "good/round/src/money/round.rs"))).toBe(true);
    // Every part is open again with no failed tries.
    expect(Object.values(at.state()).every((s) => s.status === "open" && s.tries === 0)).toBe(true);
  });

  it("needs --yes when it is not a terminal", async () => {
    const at = await opened("shop");
    at.write(RUST_ROUND, "// round\n");
    const a = await at.rewa("reset");
    expect(a.exitCode).toBe(2);
    expect(a.text).toContain("--yes");
    expect(existsSync(join(at.root, RUST_ROUND))).toBe(true);
  });

  it("refuses when the plan names a port folder outside the project", async () => {
    const at = await opened("shop");
    const plan = JSON.parse(at.read(`${HOME}/plan.json`)) as { out: string };
    at.write("outside/keep.txt", "keep\n");
    at.write(`${HOME}/plan.json`, `${JSON.stringify({ ...plan, out: "../outside" }, null, 1)}\n`);
    const a = await at.rewa("reset", { yes: true });
    expect(a.exitCode).not.toBe(0);
    expect(readFileSync(join(at.root, "outside/keep.txt"), "utf8")).toBe("keep\n");
  });
});
