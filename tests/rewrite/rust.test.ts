// A whole rewrite in Rust: REWA keeps the lists of modules, and files that others are writing never fail a check.

import { describe, expect, it } from "vitest";
import { HOME } from "../../src/rewrite/state.js";
import { rustLinks } from "../helpers/toolchains.js";
import { type Place, place, program, written } from "./run.js";

describe.skipIf(!rustLinks())("a rewrite in Rust by several agents", () => {
  let at: Place;
  const check = (id: string) => at.rewa("check", { package: id, approve: true });

  it("writes the lists of modules, and only for files that are there", async () => {
    at = place("shop");
    program(at, (await at.rewa("start", { to: "rust" })).text);
    written(at, "shop-rust", "round");
    const a = await check("round");
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toMatch(/✓ round passed: 2 of 2 functions match the original in [\d,]+ calls/);
    expect(at.read("rust/src/lib.rs")).toBe("pub mod money;\n");
    expect(at.read("rust/src/money/mod.rs")).toBe("pub mod round;\n");
  });

  it("does not fail because of a file that somebody else is writing", async () => {
    // One belongs to a package in work, one to nobody that REWA knows.
    await at.rewa("brief", { package: "labels" });
    at.write("rust/src/names/labels.rs", "pub fn label(name: &st");
    at.write("rust/src/helpers.rs", "pub fn (");
    at.write("rust/src/money/round.rs", `${at.read("rust/src/money/round.rs")}// once more\n`);
    const a = await check("round");
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("Built without src/helpers.rs: it does not compile now, and round does not use it.");
    expect(at.read("rust/src/names/labels.rs")).toBe("pub fn label(name: &st");
    written(at, "shop-rust", "labels");
    at.write("rust/src/helpers.rs", "");
    const b = await check("labels");
    expect(b.exitCode, b.text).toBe(0);
    expect(at.read("rust/src/lib.rs")).toBe("pub mod money;\npub mod helpers;\npub mod names;\n");
  });

  it("names the place in the writer's own file when that does not compile", async () => {
    written(at, "shop-rust", "cart");
    const right = at.read("rust/src/cart/item.rs");
    at.write("rust/src/cart/item.rs", right.replace("item.price * item.count", "item.prize * item.count"));
    const a = await check("cart");
    expect(a.exitCode).toBe(1);
    expect(a.text).toMatch(/error\[E0609\]: no field `prize`.*\n +--> rust\/src\/cart\/item\.rs:\d+:\d+/);
    // The others are not wrong because of it: what uses it is not done either.
    written(at, "shop-rust", "report");
    const all = await at.rewa("check", { all: true, approve: true });
    expect([all.exitCode, all.text]).toEqual([3, expect.stringMatching(/2 of 5 packages done, 2 functions compared[\s\S]*Not done: cart, report, main\n/)]);
    at.write("rust/src/cart/item.rs", right);
    const b = await check("cart");
    expect(b.exitCode, b.text).toBe(0);
    expect(b.text).toMatch(/✓ cart passed: 5 of 5 functions match/);
    expect(at.read(`${HOME}/good/cart/src/cart/item.rs`)).toBe(right);
  });

  it("ends with the whole port and the finished program", async () => {
    for (const id of ["report", "main"]) written(at, "shop-rust", id);
    const a = await at.rewa("check", { all: true, approve: true });
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("PASSED   shop in Rust does what the original does in every compared case");
    expect(a.text).toMatch(/5 of 5 packages done, 8 functions compared in [\d,]+ calls/);
    expect(a.text).toContain("Compared as part of the finished program, not function by function: main\nOnly compiled, nothing in them was called: labels");
  });
});
