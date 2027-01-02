// The digest of the original that `rewrite start` records and `rewrite check` compares with.

import { existsSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { originalNotice } from "../../src/rewrite/check.js";
import { HOME, MAX_ORIGINAL_BYTES, ORIGINAL, compareOriginal, openRewrite, recordOriginal, type OriginalRecord } from "../../src/rewrite/state.js";
import { QUICK, opened, place, written } from "./run.js";

describe("the digest of the original", () => {
  it("records the SHA-256, size and time of each original file and leaves out what is not the original", async () => {
    const big = "x".repeat(MAX_ORIGINAL_BYTES + 1);
    const at = place({
      "a.ts": "export function add(a: number, b: number): number {\n  return a + b;\n}\n",
      "node_modules/dep/index.js": "module.exports = 1;\n",
      "big.txt": big,
    });
    const started = await at.rewa("start", { to: "rust" }, QUICK);
    expect(started.exitCode, started.text).toBe(0);
    expect(existsSync(join(at.root, HOME, ORIGINAL))).toBe(true);
    const record = JSON.parse(at.read(`${HOME}/${ORIGINAL}`)) as OriginalRecord;
    expect(record.schema).toBe("rewa.rewrite-original/1");
    expect(record.maxBytes).toBe(MAX_ORIGINAL_BYTES);
    expect(record.files["a.ts"]).toMatchObject({ size: expect.any(Number), mtimeMs: expect.any(Number), sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(record.files["node_modules/dep/index.js"]).toBeUndefined();
    expect(record.files["big.txt"]).toBeUndefined();
    expect(record.files["rust/Cargo.toml"]).toBeUndefined();
    expect(record.files[".rewa/rewrite/plan.json"]).toBeUndefined();
    expect(record.skippedLarge).toBe(1);
    expect(started.text).toContain("larger than 2 MB");
    expect(started.text).toContain("not in the digest of the original");
  });

  it("leaves the original alone when it is unchanged, and a check goes on", async () => {
    const at = place("tiny");
    expect((await at.rewa("start", { to: "typescript" }, QUICK)).exitCode).toBe(0);
    const diff = compareOriginal(openRewrite(at.root));
    expect(diff).toMatchObject({ recorded: true, changed: [], added: [], missing: [], capped: false });
    written(at, "tiny-typescript", "round");
    const checked = await at.rewa("check", { package: "round" });
    expect(checked.exitCode).toBe(3);
    expect(checked.text).toContain("this check runs");
    expect(checked.text).not.toContain("the original changed");
    expect(checked.text).not.toContain("The original was not compared");
  });

  it("exits with 3 and names a changed file, for one package and for the whole port", async () => {
    const at = await opened("tiny");
    const before = at.read("money/round.js");
    at.write("money/round.js", `${before}// changed\n`);
    const diff = compareOriginal(openRewrite(at.root));
    expect(diff.changed).toEqual(["money/round.js"]);
    for (const answer of [await at.rewa("check", { package: "round" }), await at.rewa("check", { all: true, approve: true })]) {
      expect(answer.exitCode).toBe(3);
      expect(answer.text).toContain("the original changed since the rewrite began");
      expect(answer.text).toContain("money/round.js");
    }
  });

  it("names a new file in the original", async () => {
    const at = await opened("tiny");
    at.write("extra.js", "module.exports = 1;\n");
    expect(compareOriginal(openRewrite(at.root)).added).toEqual(["extra.js"]);
    const answer = await at.rewa("check", { package: "round" });
    expect(answer.exitCode).toBe(3);
    expect(answer.text).toContain("new: extra.js");
  });

  it("names a missing file of the original", async () => {
    const at = await opened("tiny");
    rmSync(join(at.root, "cart/sum.js"));
    expect(compareOriginal(openRewrite(at.root)).missing).toEqual(["cart/sum.js"]);
    const answer = await at.rewa("check", { package: "round" });
    expect(answer.exitCode).toBe(3);
    expect(answer.text).toContain("missing: cart/sum.js");
  });

  it("says that the original was not compared when a rewrite has no digest, and goes on", async () => {
    const at = place("tiny");
    const started = await at.rewa("start", { to: "typescript" }, QUICK);
    expect(started.exitCode, started.text).toBe(0);
    rmSync(join(at.root, HOME, ORIGINAL));
    const diff = compareOriginal(openRewrite(at.root));
    expect(diff.recorded).toBe(false);
    expect(originalNotice(diff)).toContain("The original was not compared");
    written(at, "tiny-typescript", "round");
    const checked = await at.rewa("check", { package: "round", approve: true });
    expect(checked.exitCode, checked.text).toBe(0);
    expect(checked.text).toContain("The original was not compared");
    expect(checked.text).toContain("round passed");
  });

  it("reads a file again only when its size or time changed", async () => {
    const at = await opened("tiny");
    const file = join(at.root, "money/round.js");
    const fixed = new Date(1_700_000_000_000);
    utimesSync(file, fixed, fixed);
    recordOriginal(openRewrite(at.root));
    const recorded = (JSON.parse(at.read(`${HOME}/${ORIGINAL}`)) as OriginalRecord).files["money/round.js"]!;
    expect(recorded.mtimeMs).toBe(fixed.getTime());
    // Same size and same time, different bytes: the digest trusts size and time and reads nothing.
    const before = at.read("money/round.js");
    const after = before.replace("Math.round", "Math.floor");
    expect(after.length).toBe(before.length);
    expect(after).not.toBe(before);
    at.write("money/round.js", after);
    utimesSync(file, fixed, fixed);
    expect(compareOriginal(openRewrite(at.root)).changed).toEqual([]);
    // A new time reads the file again, and the bytes are the ones that were recorded.
    const later = new Date(fixed.getTime() + 5_000);
    at.write("money/round.js", before);
    utimesSync(file, later, later);
    expect(compareOriginal(openRewrite(at.root)).changed).toEqual([]);
    // New bytes with a new time are a change.
    at.write("money/round.js", after);
    utimesSync(file, later, later);
    expect(compareOriginal(openRewrite(at.root)).changed).toEqual(["money/round.js"]);
    // New bytes with a new size are a change, also when the time is the same.
    at.write("money/round.js", `${after}// longer\n`);
    utimesSync(file, later, later);
    expect(compareOriginal(openRewrite(at.root)).changed).toEqual(["money/round.js"]);
  });

  it("caps the number of files and says so", async () => {
    const at = await opened("tiny");
    const record = recordOriginal(openRewrite(at.root), 2);
    expect(record.capped).toBe(true);
    expect(Object.keys(record.files)).toHaveLength(2);
    expect(record.maxFiles).toBe(2);
    const diff = compareOriginal(openRewrite(at.root), 2);
    expect(diff.capped).toBe(true);
    expect(originalNotice(diff)).toContain("only up to 2 files");
    expect(originalNotice(diff)).toContain("capped");
  });
});
