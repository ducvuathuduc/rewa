// Snapshots of a package's files, taken by brief, and undo back to one of them.

import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOME } from "../../src/rewrite/state.js";
import { opened } from "./run.js";

const ROUND = "rust/src/money/round.rs";
const LABELS = "rust/src/names/labels.rs";
const EXTRA = "rust/src/money/round_extra.rs";
const history = (root: string, part: string): string => join(root, HOME, "history", part);
const numbers = (root: string, part: string): number[] =>
  existsSync(history(root, part)) ? readdirSync(history(root, part)).filter((n) => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b) : [];
const meta = (root: string, part: string, n: number): Record<string, any> => JSON.parse(readFileSync(join(history(root, part), String(n), "meta.json"), "utf8")) as Record<string, any>;

describe("snapshots taken by brief", () => {
  it("copies the files of the part, with its state and who took it, and numbers them from 1", async () => {
    const at = await opened("shop");
    at.write(ROUND, "// round 1\n");
    at.write(LABELS, "// labels\n");
    at.write("rust/src/lib.rs", "pub mod money;\n");
    const a = await at.rewa("brief", { package: "round", by: "writer-1" });
    expect(a.exitCode, a.text).toBe(0);
    expect(numbers(at.root, "round")).toEqual([1]);
    expect(at.read(`${HOME}/history/round/1/src/money/round.rs`)).toBe("// round 1\n");
    expect(existsSync(join(history(at.root, "round"), "1/src/names/labels.rs"))).toBe(false);
    expect(existsSync(join(history(at.root, "round"), "1/src/lib.rs"))).toBe(false);
    const first = meta(at.root, "round", 1);
    expect(first).toMatchObject({ by: "writer-1", state: { status: "taken", tries: 0, by: "writer-1" } });
    expect(first.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    at.write(ROUND, "// round 2\n");
    expect((await at.rewa("brief", { package: "round", by: "writer-1" })).exitCode).toBe(0);
    expect(at.read(`${HOME}/history/round/2/src/money/round.rs`)).toBe("// round 2\n");
    // Somebody takes the part over with --again.
    expect((await at.rewa("brief", { package: "round", by: "writer-2", again: true })).exitCode).toBe(0);
    expect(numbers(at.root, "round")).toEqual([1, 2, 3]);
    expect(meta(at.root, "round", 3)).toMatchObject({ by: "writer-2", state: { by: "writer-2" } });
    expect(at.read(`${HOME}/history/round/3/src/money/round.rs`)).toBe("// round 2\n");

    // A brief that is refused writes no snapshot.
    await at.rewa("brief", { package: "labels", by: "a" });
    expect((await at.rewa("brief", { package: "labels", by: "b" })).exitCode).toBe(3);
    expect(numbers(at.root, "labels")).toEqual([1]);
  });

  it("keeps the newest ten snapshots of a part and deletes older ones", async () => {
    const at = await opened("shop");
    at.write(ROUND, "// round\n");
    for (let i = 0; i < 13; i++) expect((await at.rewa("brief", { package: "round", by: "a", again: true })).exitCode).toBe(0);
    expect(numbers(at.root, "round")).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
  });

  it("works for a rewrite made before history existed", async () => {
    const at = await opened("shop");
    rmSync(join(at.root, HOME, "history"), { recursive: true, force: true });
    at.write(ROUND, "// old rewrite\n");
    expect((await at.rewa("brief", { package: "round", by: "a" })).exitCode).toBe(0);
    expect(numbers(at.root, "round")).toEqual([1]);
    expect((await at.rewa("undo", { package: "round", to: "1" })).exitCode).toBe(0);
  });
});

describe("undo", () => {
  it("puts the files and state of a part back, removes files the snapshot did not have, and saves the current files first", async () => {
    const at = await opened("shop");
    at.write(ROUND, "// v1\n");
    await at.rewa("brief", { package: "round", by: "a" });

    at.write(ROUND, "// v2\n");
    at.write(EXTRA, "// extra\n");
    at.state((s) => Object.assign(s.round!, { status: "differs", tries: 3, reason: "1 of 1 function differs" }));
    await at.rewa("brief", { package: "round", by: "a", again: true });
    expect(numbers(at.root, "round")).toEqual([1, 2]);

    at.write(ROUND, "// v3\n");
    const undo = await at.rewa("undo", { package: "round", to: "1" });
    expect(undo.exitCode, undo.text).toBe(0);
    expect(at.read(ROUND)).toBe("// v1\n");
    expect(existsSync(join(at.root, EXTRA))).toBe(false);
    expect(at.state().round).toMatchObject({ status: "taken", tries: 0, by: "a" });
    // What was there before the undo is a snapshot of its own.
    expect(numbers(at.root, "round")).toEqual([1, 2, 3]);
    expect(at.read(`${HOME}/history/round/3/src/money/round.rs`)).toBe("// v3\n");
    expect(at.read(`${HOME}/history/round/3/src/money/round_extra.rs`)).toBe("// extra\n");
    expect(meta(at.root, "round", 3).state).toMatchObject({ status: "differs", tries: 3 });

    const back = await at.rewa("undo", { package: "round", to: "3" });
    expect(back.exitCode, back.text).toBe(0);
    expect(at.read(ROUND)).toBe("// v3\n");
    expect(at.read(EXTRA)).toBe("// extra\n");
    expect(at.state().round).toMatchObject({ status: "differs", tries: 3 });
  });

  it("exits with 2 for an unknown part or snapshot", async () => {
    const at = await opened("shop");
    at.write(ROUND, "// v1\n");
    await at.rewa("brief", { package: "round", by: "a" });
    expect(await at.rewa("undo", { package: "round", to: "9" })).toMatchObject({ exitCode: 2, text: expect.stringContaining("round has no snapshot 9") });
    expect((await at.rewa("undo", { package: "round", to: "x" })).exitCode).toBe(2);
    expect((await at.rewa("undo", { package: "round" })).exitCode).toBe(2);
    expect((await at.rewa("undo", { package: "nope", to: "1" })).exitCode).toBe(2);
    // Nothing changed.
    expect(at.read(ROUND)).toBe("// v1\n");
  });

  it("refuses a snapshot that holds a link instead of a file", async () => {
    const at = await opened("shop");
    at.write(ROUND, "// v1\n");
    await at.rewa("brief", { package: "round", by: "a" });
    const outside = join(at.root, "outside.txt");
    at.write("outside.txt", "keep me\n");
    const snap = join(history(at.root, "round"), "1/src/money/round.rs");
    rmSync(snap);
    try {
      // A link needs a privilege on Windows, and the test is skipped there when it cannot be made.
      const { symlinkSync } = await import("node:fs");
      symlinkSync(outside, snap, "file");
    } catch {
      return;
    }
    const a = await at.rewa("undo", { package: "round", to: "1" });
    expect(a.exitCode).toBe(3);
    expect(at.read("outside.txt")).toBe("keep me\n");
    expect(at.read(ROUND)).toBe("// v1\n");
  });
});
