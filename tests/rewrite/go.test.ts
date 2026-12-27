// A whole rewrite in Go by several agents: each command that runs beside another one is a process of its own.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOME } from "../../src/rewrite/state.js";
import { goAvailable } from "../helpers/toolchains.js";
import { type Place, place, program, written } from "./run.js";

describe.skipIf(!goAvailable())("a rewrite in Go by several agents", () => {
  let at: Place;
  const check = { approve: true };

  it("gives a package to one of two agents that ask for it at the same moment", async () => {
    at = place("shop");
    program(at, (await at.rewa("start", { to: "go" })).text);
    const both = await Promise.all(["a", "b"].map((by) => at.apart("brief", { package: "round", by })));
    expect(both.map((x) => x.exitCode).sort()).toEqual([0, 3]);
    const winner = both[0]!.exitCode === 0 ? "a" : "b";
    expect(at.state().round).toMatchObject({ status: "taken", by: winner });
    expect(both.find((x) => x.exitCode === 3)!.text).toContain(`somebody works on round: taken less than a minute ago by ${winner}`);
    expect((await at.rewa("brief", { package: "labels", by: "c" })).exitCode).toBe(0);
  });

  it("keeps the results of two checks at the same moment, and no lock", async () => {
    written(at, "shop-go", "labels");
    const first = await at.rewa("check", { package: "labels", ...check });
    expect(first.exitCode, first.text).toBe(0);
    written(at, "shop-go", "round");
    // Another agent is in the middle of its file.
    at.write("go/cart/cart.go", "package cart\n\nfunc Total(items []Ite");
    const both = await Promise.all(["round", "labels"].map((id) => at.apart("check", { package: id, ...check })));
    expect(both.map((x) => [x.exitCode, x.text.split("\n")[0]])).toEqual([[0, expect.stringMatching(/✓ round passed: 2 of 2 functions match the original in [\d,]+ calls/)], [0, expect.stringContaining("✓ labels compiles")]]);
    expect(at.state()).toMatchObject({ round: { status: "passed", functions: 2 }, labels: { status: "built" }, cart: { status: "open" } });
    expect(existsSync(join(at.root, HOME, "lock"))).toBe(false);
    for (const n of readdirSync(join(at.root, HOME, "stage"))) expect(existsSync(join(at.root, HOME, "stage", n, "lock"))).toBe(false);
    expect(at.read(`${HOME}/log.jsonl`).match(/"command":"check \w+"/g)).toHaveLength(3);
  });

  it("shows each writer the decisions of the others, and compares what the files of a circle do", async () => {
    await at.rewa("note", { text: "Prices are float64" });
    const brief = await at.rewa("brief", { package: "cart", by: "a" });
    expect(brief.text).toContain("  - Prices are float64\n");
    // The half-written file of the agent before.
    expect(brief.text).toContain("go/cart/cart.go (there already: read it first)");
    written(at, "shop-go", "cart");
    const right = at.read("go/cart/item.go");
    at.write("go/cart/item.go", right.replace(/not an item: %s/, "no item: %s").replace('"not an item: "', '"no item: "'));
    const wrong = await at.rewa("check", { package: "cart", ...check });
    expect(wrong.exitCode, wrong.text).toBe(1);
    expect(wrong.text).toMatch(/not an item.*no item/);
    expect(at.state().cart).toMatchObject({ status: "differs", by: "a", tries: 1, functions: 5 });
    at.write("go/cart/item.go", right);
    const good = await at.rewa("check", { package: "cart", ...check });
    expect(good.exitCode, good.text).toBe(0);
    expect(good.text).toContain("3 of 5 packages done. 1 package can start now: report");
  });

  it("ends with the whole port and the finished program", async () => {
    for (const id of ["report", "main"]) written(at, "shop-go", id);
    const a = await at.rewa("check", { all: true, ...check });
    expect(a.exitCode, a.text).toBe(0);
    expect(a.text).toContain("PASSED   shop in Go does what the original does in every compared case");
    expect(a.text).toMatch(/5 of 5 packages done, 8 functions compared in [\d,]+ calls/);
    expect((await at.rewa("status")).text).toContain("The whole port was checked less than a minute ago: passed.");
  });
});
