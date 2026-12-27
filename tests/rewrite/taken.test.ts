// A function whose work something else does in the new program: a person takes it out, and every text says so.

import { describe, expect, it } from "vitest";
import { place, written } from "./run.js";

describe("a function that the new program does not need", () => {
  it("is taken out with a reason, and no check asks for it again", async () => {
    const at = place("tiny");
    await at.rewa("start", { to: "typescript" });
    written(at, "tiny-typescript", "round");
    expect((await at.rewa("check", { package: "round", approve: true })).exitCode).toBe(0);
    written(at, "tiny-typescript", "sum");
    const sum = "typescript/src/cart/sum.ts";
    at.write(sum, at.read(sum).replace("export const label", "const text"));
    const check = () => at.rewa("check", { package: "sum", approve: true });
    const missing = await check();
    expect(missing.exitCode, missing.text).toBe(1);
    expect(missing.text).toContain('When the new program does not need label: rewa rewrite note --skip "label" --why "<what does its work>"');

    await expect(at.rewa("note", { skip: "lable", why: "x" })).resolves.toMatchObject({ exitCode: 2, text: expect.stringContaining("no route, command, option or compared function") });
    const note = await at.rewa("note", { skip: "label", why: "the page writes the text" });
    expect(note.text).toContain("Taken out of the final check: label. The report says so with your reason: the page writes the text");
    const right = await check();
    expect(right.exitCode, right.text).toBe(0);
    expect(right.text).toContain("label: taken out: the page writes the text");
    expect((await at.rewa("brief", { package: "sum", again: true })).text).toContain("label: taken out: the page writes the text");
    // Another reason takes the place of the first one.
    await at.rewa("note", { skip: "label", why: "nobody reads it" });
    expect((await check()).text).toContain("label: taken out: nobody reads it");
  });
});
