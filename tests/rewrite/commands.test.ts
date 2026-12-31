// What `next`, `brief`, `status`, `note` and `block` say and store. `start` and `check` have tests of their own.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import type { Answer } from "../../src/rewrite/answer.js";
import { HOME } from "../../src/rewrite/state.js";
import { REWRITE_COMMANDS } from "../../src/toolkit-cli/commands/rewrite.js";
import { run } from "../../src/toolkit-cli.js";
import { lines } from "./project.js";
import { QUICK, context, opened, place } from "./run.js";

type Json = Record<string, any>;
const json = (a: Answer): Json => a.json as Json;
const ago = (hours: number): string => new Date(Date.now() - hours * 60 * 60_000).toISOString();

describe("next, brief and status", () => {
  it("offers what can be written now, in the order of work", async () => {
    const at = await opened("shop");
    const all = await at.rewa("next");
    expect(all.text).toContain("0 of 5 packages done. 2 can be written now:\n  rewa rewrite brief round   # 1 file, 8 lines, 2 functions\n  rewa rewrite brief labels  # 1 file, 3 lines, no function to call\n");
    expect(all.text).toContain("Waiting for others: cart, report, main");
    expect(json(await at.rewa("next", { count: 1 }))).toMatchObject({ free: 2, packages: [{ package: "round", command: "rewa rewrite brief round" }] });
    expect(await at.rewa("next", { count: 0 })).toMatchObject({ exitCode: 2, text: expect.stringContaining("--count has to be 1 or more") });
    at.state((s) => Object.assign(s.round!, { status: "passed" }));
    expect(json(await at.rewa("next")).packages.map((p: Json) => p.package)).toEqual(["labels", "cart"]);
  });

  it("gives a writer everything, in the order it is needed", async () => {
    const at = await opened("shop");
    await at.rewa("note", { text: "Money is f64,\n  never a decimal type" });
    at.write(`${HOME}/good/round/src/money/round.rs`, "");
    at.state((s) => Object.assign(s.round!, { status: "blocked", reason: "no idea" }));
    const { text, json: data } = await at.rewa("brief", { package: "cart", by: "writer-1" });
    const parts = [
      "cart: package 3 of 5, wave 2. TypeScript to Rust, 2 files,",
      "Read and write:\n",
      "cart/item.ts (",
      "-> rust/src/cart/item.rs",
      "It uses these packages. Read what they declare and call it, never write it again:\n",
      "round (blocked: no idea. Its last version compiles): rust/src/money/round.rs",
      "These use it: report\n",
      "REWA calls 5 functions and compares each with the original.",
      "pub fn ",
      "Decisions that hold for every package:\n  - Money is f64, never a decimal type\n",
      "Rules:\n",
      "Calls in this code that behave differently in Rust:\n",
      "When the files are written:\n",
      "1. rewa rewrite check cart --approve",
      "two repairs",
      '3. When six checks failed: rewa rewrite block cart --why "',
    ];
    const places = parts.map((p) => text.indexOf(p));
    expect(parts.filter((_, i) => places[i] === -1)).toEqual([]);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(data).toMatchObject({ package: "cart", part: "code", status: "taken", usedBy: ["report"], uses: [{ package: "round", status: "blocked" }], notes: ["Money is f64, never a decimal type"], check: "rewa rewrite check cart --approve" });
    expect((data as Json).functions).toHaveLength(5);
    expect((data as Json).functions[0]).toMatchObject({ file: expect.stringMatching(/^cart\//), port: expect.stringContaining("pub fn ") });
  });

  it("shows a declaration as it is, also one that looks like a header with a key", async () => {
    const at = await opened({ "a.ts": "export const signed = (authorization: string): string => authorization.trim();\n" });
    expect((await at.rewa("brief", { package: "a" })).text).toMatch(/pub fn signed\(authorization: &?\w+\) -> String/);
  });

  it("gives a package to one writer only, and not before what it uses", async () => {
    const at = await opened("shop");
    expect((await at.rewa("brief", { package: "labels", by: "a" })).exitCode).toBe(0);
    expect(await at.rewa("brief", { package: "labels", by: "b" })).toMatchObject({ exitCode: 3, text: expect.stringMatching(/somebody works on labels: taken less than a minute ago by a\. Take another one: rewa rewrite next\./) });
    // Its own writer, and somebody who knows that this one is gone.
    expect((await at.rewa("brief", { package: "labels", by: "a" })).exitCode).toBe(0);
    expect((await at.rewa("brief", { package: "labels", by: "c", again: true })).exitCode).toBe(0);
    expect(at.state().labels).toMatchObject({ status: "taken", by: "c" });
    expect(await at.rewa("brief", { package: "report" })).toMatchObject({ exitCode: 3, text: expect.stringContaining("report uses round, labels, cart, which have no version that compiles yet.") });
    expect(at.state().report!.status).toBe("open");
    expect(await at.rewa("brief", { package: "crt" })).toMatchObject({ exitCode: 2, text: expect.stringContaining('this rewrite has no package "crt". Did you mean cart?') });
    expect(await at.rewa("brief")).toMatchObject({ exitCode: 2, text: expect.stringContaining("name a package of this rewrite, for example round") });
  });

  it("offers a package again that somebody took two hours ago and did not check", async () => {
    const at = await opened("shop");
    at.state((s) => {
      Object.assign(s.round!, { status: "taken", by: "gone", since: ago(3), at: ago(3) });
      // A check within the two hours shows that its writer is still there.
      Object.assign(s.labels!, { status: "differs", by: "slow", since: ago(5), at: ago(1), tries: 2, reason: "does not build" });
    });
    const { text } = await at.rewa("next");
    expect(text).toMatch(/1 can be written now:\n {2}rewa rewrite brief round {2}# .*, begun 3 hours ago and left\n/);
    expect(text).toContain("In work: labels: taken 5 hours ago by slow, 2 failed checks (does not build), last one 60 minutes ago");
    expect((await at.rewa("brief", { package: "round", by: "new" })).exitCode).toBe(0);
    expect(at.state().round).toMatchObject({ status: "taken", by: "new", tries: 0 });
    // Both are in somebody's hands now. After a break nobody may be there any more.
    expect((await at.rewa("status")).text).toContain("Next: wait until one of them is done, then rewa rewrite next. When nobody works on one any more, take it over: rewa rewrite brief <package> --again");
    expect((await at.rewa("brief", { package: "labels", by: "new" })).exitCode).toBe(3);
    expect((await at.rewa("brief", { package: "labels", by: "new", again: true })).exitCode).toBe(0);
    // Whoever takes it over has failed no check yet.
    expect(at.state().labels).toMatchObject({ status: "differs", by: "new", tries: 0 });
  });

  it("tells a new session how far everything is and what comes next", async () => {
    const at = await opened("shop");
    at.write("rust/src/names/labels.rs", "// new\n");
    at.state((s) => {
      Object.assign(s.round!, { status: "passed", functions: 2, cases: 400, unchecked: [{ name: "spread", reason: "x is a function" }] });
      Object.assign(s.labels!, { status: "built", hash: "of the old file", stamp: { "src/names/labels.rs": "1:1" } });
      Object.assign(s.cart!, { status: "blocked", reason: "needs a decimal type" });
    });
    await at.rewa("note", { text: "Use anyhow" });
    // A path is one from the folder of the command, not from the one this process runs in.
    const { text, json: data } = await at.rewa("status", { repo: "." });
    expect(text).toContain("shop in Rust, folder rust: 1 of 5 packages done, 8 of 57 lines.");
    expect(text).toMatch(/done +1 +2 functions compared/);
    expect(text).toMatch(/waiting +2 +report, main/);
    expect(text).toContain("Changed since its check: labels. Check it again: rewa rewrite check labels --approve");
    expect(text).toContain("Blocked: cart: needs a decimal type");
    expect(text).toContain("Not compared: spread.");
    expect(text).toContain("shop (command): not checked yet: rewa.app.json is missing");
    expect(text).toContain("1 decision for every writer: .rewa/rewrite/notes.md");
    expect(text.trimEnd().split("\n").at(-1)).toBe("Next: rewa rewrite check labels --approve");
    expect((data as Json).packages.map((p: Json) => p.standing)).toEqual(["done", "changed", "blocked", "waiting", "waiting"]);
  });

  it("blocks a package with a reason, and gives it to the next one who asks for it", async () => {
    const at = await opened("shop");
    expect(await at.rewa("block", { package: "round" })).toMatchObject({ exitCode: 2, text: expect.stringContaining("say what is in the way") });
    const a = await at.rewa("block", { package: "round", why: "no\n idea" });
    expect(a.exitCode).toBe(0);
    expect(a.text).toContain("cart, report need it and cannot start without a version that compiles.");
    expect(json(a)).toMatchObject({ why: "no idea", waiting: ["cart", "report"], free: ["labels"] });
    const { text } = await at.rewa("next");
    expect(text).toContain("Blocked: round: no idea");
    expect(text).toContain("1 can be written now");
    await at.rewa("brief", { package: "round" });
    expect(at.state().round).toMatchObject({ status: "taken" });
    expect(at.state().round!.reason).toBeUndefined();
  });

  it("tells whoever notes a decision who has not seen it", async () => {
    const at = await opened("shop");
    await at.rewa("brief", { package: "round" });
    at.state((s) => Object.assign(s.labels!, { status: "built" }));
    expect(await at.rewa("note", { text: "  " })).toMatchObject({ exitCode: 2, text: expect.stringContaining("there is no text to note") });
    const { text } = await at.rewa("note", { text: "Use anyhow" });
    expect(text).toContain("round is in work and has not seen it.");
    expect(text).toContain("1 package is done already.");
    expect(at.read(`${HOME}/notes.md`)).toBe("- Use anyhow\n");
  });

  it("calls REWA what it is called here, so that an agent can run every command it reads", async () => {
    const at = place("shop");
    const product = { ...REWA, cliName: "npx -y rewa-agents" };
    const said = [(await at.rewa("next", {}, { product })).text, (await at.rewa("start", { to: "rust" }, { ...QUICK, product })).text];
    for (const [action, args] of [["next", {}], ["brief", { package: "round" }], ["brief", { package: "cart" }], ["brief", { package: "none" }], ["check", { package: "round" }], ["check", { all: true }], ["note", {}], ["block", { package: "labels" }], ["status", {}]] as const) said.push((await at.rewa(action, args, { product })).text);
    expect(said.join("")).toContain("npx -y rewa-agents rewrite brief round");
    expect(said.join("").match(/^.*\brewa (?:rewrite|app|http|web) .*$/gm)).toBeNull();
  });

  it("logs every command with its result", async () => {
    const at = await opened("shop");
    await at.rewa("brief", { package: "labels" });
    await at.rewa("brief", { package: "labels" });
    const log = at.read(`${HOME}/log.jsonl`).trim().split("\n").map((l) => JSON.parse(l) as Json);
    expect(log.map((l) => [l.command, l.exit])).toEqual([["start", 0], ["brief labels", 0], ["brief labels", 3]]);
    expect(log[2]).toMatchObject({ at: expect.stringMatching(/^\d{4}-/), ms: expect.any(Number), result: expect.stringContaining("somebody works on labels") });
  });
});

describe("briefs of large packages", () => {
  const functions = (n: number, from = 0): string => Array.from({ length: n }, (_, i) => `export function f${i + from}(a: number, b: string): string {\n  return b.repeat(a);\n}`).join("\n");

  it("stays under 150 lines with 200 functions, and says where the others are", async () => {
    const at = await opened({ "many.ts": `${functions(200)}\n` });
    const { text, json: data } = await at.rewa("brief", { package: "many" });
    expect(text.split("\n").length).toBeLessThanOrEqual(151);
    expect(text).toMatch(/REWA calls 200 functions/);
    expect(text).toMatch(/and \d+ more: "port" in \.rewa\/rewrite\/briefs\/many\.json/);
    expect((data as Json).functions).toHaveLength(200);
    expect(JSON.parse(at.read(`${HOME}/briefs/many.json`))).toHaveLength(200);
  });

  it("asks for the declarations of a long file first, then for its functions one by one", async () => {
    const at = await opened({ "long.ts": lines(1600, functions(3)) });
    const { text } = await at.rewa("brief", { package: "long" });
    expect(text).toContain("written in two steps. First all its types and signatures, each body `todo!()`. Then the bodies, function by function");
  });

  it("lets one writer declare a large circle, and the others fill it at the same time", async () => {
    const at = await opened({
      "m/a.ts": lines(700, `import { b0 } from "./b";\nexport const a0 = (n: number): number => (n > 0 ? b0(n - 1) : 0);`),
      "m/b.ts": lines(700, `import { c0 } from "./c";\nexport const b0 = (n: number): number => (n > 0 ? c0(n - 1) : 1);`),
      "m/c.ts": lines(700, `import { a0 } from "./a";\nexport const c0 = (n: number): number => (n > 0 ? a0(n - 1) : 2);`),
    });
    const outline = await at.rewa("brief", { package: "m-outline" });
    expect(outline.text).toContain("This is an outline: these files all use each other. Write every type, constant and signature in them and no logic: the body of each function is `todo!()`. a, b, c fill the bodies in afterwards");
    expect(outline.text).toContain("pub fn a0(n: f64) -> f64");
    expect(outline.text).toContain("pub fn c0(n: f64) -> f64");
    at.state((s) => Object.assign(s["m-outline"]!, { status: "built" }));
    expect(json(await at.rewa("next")).packages.map((p: Json) => p.package)).toEqual(["a", "b", "c"]);
    const body = await at.rewa("brief", { package: "b" });
    expect(body.text).toContain("All declarations of these files are there, with bodies that fail. Write the bodies and keep the declarations");
    expect(body.text).toContain("pub fn b0(n: f64) -> f64");
    expect(body.text).not.toContain("pub fn a0(n: f64) -> f64");
  });

  it("answers at once in a project of a thousand packages", async () => {
    const files = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`d${i}/part${i}.ts`, lines(45, i % 10 === 0 ? "" : `import { v1 } from "../d${i - (i % 10)}/part${i - (i % 10)}";\nexport const own = v1;`)]));
    const at = await opened(files, "go");
    expect(Object.keys(at.state())).toHaveLength(1000);
    at.state((s) => {
      for (const [i, id] of Object.keys(s).entries()) if (i % 3 === 0) Object.assign(s[id]!, { status: "built", hash: "h", stamp: { [`d${i}/part${i}.go`]: "" } });
    });
    for (const action of ["next", "status", "brief"] as const) {
      const from = Date.now();
      const a = await at.rewa(action, action === "brief" ? { package: json(await at.rewa("next")).packages[0].package } : {});
      expect(a.exitCode).toBe(0);
      // A tenth of it on an idle computer.
      expect(Date.now() - from).toBeLessThan(3000);
    }
  });
});

describe("the command line", () => {
  async function rewa(cwd: string, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
    const [out, err] = [[] as string[], [] as string[]];
    const code = await run(["rewrite", ...argv], { out: (t) => void out.push(t), err: (t) => void err.push(t) }, REWA, () => "1.0.0", { commands: REWRITE_COMMANDS, context: { ...context(cwd), ...QUICK } });
    return { code, out: out.join(""), err: err.join("") };
  }

  it("prints answers to one stream, problems and progress to the other", async () => {
    const at = place("shop");
    expect(await rewa(at.root, "next")).toEqual({ code: 3, out: "", err: expect.stringContaining("no rewrite is open in") });
    expect(await rewa(at.root, "start")).toMatchObject({ code: 2, out: "", err: expect.stringContaining("missing --to") });
    const started = await rewa(at.root, "start", "--to", "rust");
    expect(started).toMatchObject({ code: 0, out: expect.stringContaining("Next: rewa rewrite next") });
    expect(started.err).toContain("Reading the project");
    expect(await rewa(at.root, "brief", "cart")).toEqual({ code: 3, out: "", err: expect.stringContaining("rewa rewrite brief: cart uses round") });
    expect(await rewa(at.root, "note", "Use anyhow")).toMatchObject({ code: 0, err: "" });
  });

  it("prints nothing but JSON with --json, also for a problem", async () => {
    const at = place("shop");
    const started = await rewa(at.root, "start", "--to", "rust", "--json");
    expect(started.err).toBe("");
    expect(JSON.parse(started.out)).toMatchObject({ schema: "rewa.rewrite-start/1", to: "rust" });
    const no = await rewa(at.root, "brief", "cart", "--json");
    expect([no.code, no.err, JSON.parse(no.out)]).toEqual([3, "", { error: expect.stringContaining("cart uses round") }]);
  });

  it("takes a note about an option, whose text begins with its dashes", async () => {
    const at = await opened("shop");
    const known = await rewa(at.root, "note", "--known", "--self-test: the port prints nothing", "--why", "--quiet is the default there");
    expect(known).toMatchObject({ code: 0, out: expect.stringContaining("Noted as a known difference: --self-test: the port prints nothing. The final check names it with your reason: --quiet is the default there") });
    expect(await rewa(at.root, "note", "--color stays an option of its own")).toMatchObject({ code: 0, err: "" });
    expect(at.read(`${HOME}/notes.md`)).toContain("--color stays an option of its own");
    // One word is the name of an option, unless it is a flag of this command.
    expect((await rewa(at.root, "note", "--skip", "--colour", "--why", "x")).err).toContain('no route, command, option or compared function "--colour"');
    expect((await rewa(at.root, "note", "--known", "--why", "x")).err).toContain("missing value for --known");
    expect((await rewa(at.root, "note", "--nothing")).err).toContain("unknown flag --nothing");
  });

  it("works from a folder of the project, and from anywhere with --repo", async () => {
    const at = await opened("shop");
    expect((await rewa(join(at.root, "cart"), "next")).out).toContain("  rewa rewrite brief round ");
    const other = place({ "x.txt": "" });
    const { code, out } = await rewa(other.root, "next", "--repo", at.root);
    expect(code).toBe(0);
    // Every command it prints works in the folder where it was asked.
    const [, line] = /^ {2}rewa rewrite (brief round --repo \S+)/m.exec(out)!;
    expect((await rewa(other.root, ...line!.split(" "))).code).toBe(0);
    expect(at.state().round!.status).toBe("taken");
  });
});
