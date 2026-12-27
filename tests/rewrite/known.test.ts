// A difference that somebody knows and keeps stands in the headline and in the report, and changes no result.

import { describe, expect, it } from "vitest";
import type { Answer } from "../../src/rewrite/answer.js";
import { HOME } from "../../src/rewrite/state.js";
import { type Place, place } from "./run.js";

type Json = Record<string, any>;
const SERVER = 'const { createServer } = require("node:http");\ncreateServer((_, answer) => answer.end("ok")).listen(Number(process.env.PORT));\n';
const PORT = 'declare const process: { env: Record<string, string> };\nconsole.log(process.env.PORT);\n';

describe("a known difference", () => {
  let at: Place;
  const all = (result: Json): Promise<Answer> => at.rewa("check", { all: true, approve: true }, { services: { checkHttp: async () => result } });
  const failed = { decision: "failed", differences: [{ requests: ["home"], part: "status", place: "", original: "200", port: "404" }] };

  it("needs its reason", async () => {
    at = place({ "package.json": '{"name":"hello"}', "server.js": SERVER, "rewa.http.json": "{}" });
    await at.rewa("start", { to: "typescript" });
    at.write("typescript/src/server.ts", PORT);
    const no = await at.rewa("note", { known: "words of a JSON error" });
    expect([no.exitCode, no.text]).toEqual([2, expect.stringContaining('rewa rewrite note --known "words of a JSON error" --why "<reason>"')]);
    const nothing = await at.rewa("note", { known: " ", why: "x" });
    expect([nothing.exitCode, nothing.text]).toEqual([2, expect.stringContaining('rewa rewrite note --known "<what differs>" --why "<reason>"')]);
    const before = await all({ decision: "passed" });
    expect([before.exitCode, before.text]).toEqual([0, expect.stringContaining("PASSED   hello in TypeScript does")]);
    expect(before.text).not.toContain("nown difference");
  });

  it("stands in the headline of a check that passes, and in both reports with its reason", async () => {
    const a = await at.rewa("note", { known: "words of a JSON error", why: "the engine words them" });
    expect([a.exitCode, a.text]).toEqual([0, expect.stringContaining("Noted as a known difference: words of a JSON error.")]);
    expect((await all({ decision: "passed" })).text).toContain("PASSED, 1 known difference   hello in TypeScript does what the original does in every compared case");
    await at.rewa("note", { known: "pages as modules", why: "nobody\nwrites them" });
    // The same one again only changes its reason.
    await at.rewa("note", { known: "words of a JSON error", why: "each engine words them" });
    const b = await all({ decision: "passed" });
    expect([b.exitCode, b.text]).toEqual([0, expect.stringContaining("PASSED, 2 known differences   hello in TypeScript")]);
    expect(b.text).toContain("Known differences, kept on purpose and not compared:\n  pages as modules: nobody writes them\n  words of a JSON error: each engine words them\n");
    expect(b.json).toMatchObject({ decision: "passed", knownDifferences: [{ what: "pages as modules", why: "nobody writes them" }, { what: "words of a JSON error", why: "each engine words them" }] });
    expect(at.read(`${HOME}/report.md`)).toMatch(/^# PASSED, 2 known differences: hello in TypeScript[\s\S]*words of a JSON error: each engine words them/);
  });

  it("hides no difference that a check finds, and changes no exit code", async () => {
    await at.rewa("note", { known: "home: status", why: "we want 404" });
    const a = await all(failed);
    expect(a.exitCode).toBe(1);
    expect(a.text).toMatch(/FAILED {3}hello in TypeScript does not do what the original does yet/);
    expect(a.text).toContain("    home: status: original 200, port 404");
    expect(a.text).toContain("  home: status: we want 404\n");
    const open = await all({ decision: "incomplete", reason: "nothing was asked" });
    expect([open.exitCode, open.text]).toEqual([3, expect.stringMatching(/^! INCOMPLETE {3}hello in TypeScript compiles, but nothing of it was compared\n/)]);
  });
});
