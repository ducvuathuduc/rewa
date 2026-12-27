// What the writer of a package learned, and the writers of the packages that use it have to know.

import { describe, expect, it } from "vitest";
import type { Answer } from "../../src/rewrite/answer.js";
import { opened } from "./run.js";

type Json = Record<string, any>;
const json = (a: Answer): Json => a.json as Json;

describe("the hand-over from one writer to the next", () => {
  it("stands in the brief of every package that uses the part, and in no other", async () => {
    const at = await opened("shop");
    expect(await at.rewa("note", { for: "round", text: "cents takes &str,\n  because the original also gets text" })).toMatchObject({ exitCode: 0, text: expect.stringContaining("Noted for the writers of cart, report: their briefs show it from now on.") });
    await at.rewa("note", { for: "round", text: "money returns String with a comma" });
    at.state((s) => Object.assign(s.round!, { status: "passed" }));
    const cart = await at.rewa("brief", { package: "cart" });
    expect(cart.text).toMatch(/\n {2}round: rust\/src\/money\/round\.rs\n {4}Its writer says: cents takes &str, because the original also gets text\n {4}Its writer says: money returns String with a comma\n/);
    expect(json(cart).uses).toMatchObject([{ package: "round", told: ["cents takes &str, because the original also gets text", "money returns String with a comma"] }]);
    // It is no decision for everybody.
    expect((await at.rewa("brief", { package: "labels" })).text).not.toContain("money returns String");
  });

  it("asks the writer for it, at the end of the brief and after the check", async () => {
    const at = await opened("shop");
    expect((await at.rewa("brief", { package: "round" })).text).toContain('  4. When it has passed, tell the writers of cart, report what your declarations do not show, such as a changed name or type: rewa rewrite note --for round "<one sentence>"\n');
    // Nobody uses this one.
    at.state((s) => Object.values(s).forEach((p) => Object.assign(p, { status: "built" })));
    expect((await at.rewa("brief", { package: "main" })).text).not.toContain("--for");
  });

  it("begins the count of failed checks again for the one who takes a package over", async () => {
    const at = await opened("shop");
    await at.rewa("brief", { package: "round", by: "a" });
    const tries = async (args: { by?: string }): Promise<number> => {
      at.state((s) => void (s.round!.tries = 7));
      expect((await at.rewa("brief", { package: "round", again: true, ...args })).exitCode).toBe(0);
      return at.state().round!.tries;
    };
    // The same writer only reads its brief once more.
    expect([await tries({ by: "a" }), await tries({ by: "b" }), await tries({})]).toEqual([7, 0, 0]);
  });

  it("says who has begun without it", async () => {
    const at = await opened("shop");
    at.state((s) => Object.assign(s.round!, { status: "passed" }));
    await at.rewa("brief", { package: "cart" });
    expect((await at.rewa("note", { for: "round", text: "money may fail" })).text).toContain("cart is in work and has not seen it. Tell its writer.");
  });

  it("refuses an unknown package, an empty text and a story", async () => {
    const at = await opened("shop");
    expect(await at.rewa("note", { for: "rond", text: "x" })).toMatchObject({ exitCode: 2, text: expect.stringContaining("Did you mean round?") });
    expect(await at.rewa("note", { for: "round" })).toMatchObject({ exitCode: 2, text: expect.stringContaining('rewa rewrite note --for round "<one sentence>"') });
    expect(await at.rewa("note", { for: "round", text: "a".repeat(301) })).toMatchObject({ exitCode: 2, text: expect.stringContaining("301 characters. There is room for 300") });
  });
});
