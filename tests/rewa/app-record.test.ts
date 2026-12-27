// How `rewa app record` asks the original: several cases at a time, in copies
// of the fresh folders that serve more than one run, and never twice for an
// answer that still holds.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AppCase } from "../../src/rewa/app/config.js";
import { type RecordFile, recordApp } from "../../src/rewa/app/record.js";
import { replayApp } from "../../src/rewa/app/replay.js";
import { REWA } from "../../src/product.js";
import { run as runCli } from "../../src/toolkit-cli.js";
import { APP_COMMANDS } from "../../src/toolkit-cli/commands/app.js";
import { findPython, requireToolchain } from "../helpers/toolchains.js";

let work: string;
let n = 0;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-app-record-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

/** Runs of the original, one line each: the words that it got and the folder it was in. */
interface Run { args: string[]; cwd: string }

interface Project {
  dir: string;
  config: string;
  /** Writes the cases file. */
  cases(cases: readonly (AppCase | string)[]): void;
  /** What ran since the last call. */
  ran(): Run[];
  record: () => RecordFile;
  settings(more: object): void;
}

/** A project whose original notes each of its runs, and then does what `body` says with `word` and `rest`, its arguments. */
function project(body: string, more: object = {}): Project {
  const dir = join(work, `p${++n}`);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "data", "in.txt"), "hello\n");
  writeFileSync(join(dir, "data", "old.txt"), "old\n");
  const runs = join(dir, "runs.log");
  const program = (notes: string): string => `import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [word = "", ...rest] = process.argv.slice(2);
${notes}
${body}
`;
  writeFileSync(join(dir, "cli.mjs"), program(`appendFileSync(${JSON.stringify(runs)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");`));
  writeFileSync(join(dir, "port.mjs"), program(""));
  const config = join(dir, "rewa.app.json");
  const settings = (other: object): void => writeFileSync(config, JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.mjs"] }, candidate: { run: ["node", "port.mjs"] }, fresh: ["data"], cases: "cases.jsonl", ...more, ...other }));
  settings({});
  return {
    dir, config, settings,
    cases: (cases) => writeFileSync(join(dir, "cases.jsonl"), cases.map((c) => `${JSON.stringify(typeof c === "string" ? { name: c, args: [c] } : c)}\n`).join("")),
    ran: () => {
      const all = existsSync(runs) ? readFileSync(runs, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Run) : [];
      rmSync(runs, { force: true });
      return all;
    },
    record: () => JSON.parse(readFileSync(join(dir, ".rewa", "app-record", "record.json"), "utf8")) as RecordFile,
  };
}

const names = (count: number): string[] => Array.from({ length: count }, (_, i) => `c${i}`);
const replay = (p: Project) => replayApp({ configPath: p.config, runsDir: join(work, "runs"), runId: `r${++n}`, extra: 0 });

describe("the copies of the fresh folders", () => {
  it("serve several runs when a run leaves them as they are, but never both runs of one case", async () => {
    const p = project('console.log(word, readFileSync("data/in.txt", "utf8").trim());');
    p.cases(names(12));
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", recorded: 12 });
    const runs = p.ran();
    // Twice for each case, and once more alone for five of them.
    expect(runs).toHaveLength(29);
    const folders = new Set(runs.map((r) => r.cwd));
    expect(folders.size).toBeLessThan(18);
    for (const name of names(12)) expect(new Set(runs.filter((r) => r.args[0] === name).map((r) => r.cwd)).size).toBeGreaterThan(1);
    expect(p.record().cases.map((c) => c.name)).toEqual(names(12));
    // Nothing stays behind.
    for (const folder of folders) expect(existsSync(folder)).toBe(false);
  });

  it.each<[string, string]>([
    ["a new file", 'const at = "data/new.txt";'],
    ["a file beside the working folder", 'const at = "../new.txt";'],
    ["a file in the temporary folder", 'const at = join(process.env.TMP, "new.txt");'],
    ["a file in the home folder", 'const at = join(process.env.HOME, "new.txt");'],
  ])("show no other run %s", async (_, at) => {
    const p = project(`${at}\nconsole.log(existsSync(at) ? "there already" : "new");\nwriteFileSync(at, "x");`);
    p.cases(names(6));
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", recorded: 6 });
    for (const name of names(6)) expect(readFileSync(join(p.dir, ".rewa", "app-record", "cases", `${name}.stdout`), "utf8")).toBe("new\n");
  });

  it("are not used again after a run that changed a file, took one away or only touched one", async () => {
    const p = project('if (word === "change") writeFileSync("data/in.txt", "HELLO\\n");\nif (word === "remove") rmSync("data/in.txt");\nif (word === "touch") utimesSync("data/in.txt", 1000, 1000);\nif (word === "look") console.log(existsSync("data/in.txt") && readFileSync("data/in.txt", "utf8"));');
    p.cases(["change", "remove", "touch", ...["a", "b", "c", "d"].map((name) => ({ name, args: ["look"] }))]);
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", recorded: 7 });
    const runs = p.ran();
    for (const word of ["change", "remove", "touch"]) for (const { cwd } of runs.filter((r) => r.args[0] === word)) expect(runs.filter((r) => r.cwd === cwd).at(-1)!.args[0]).toBe(word);
  });
});

describe("a program that is not the same twice", () => {
  it("is noticed when it changes something that all runs share, or prints where it runs", async () => {
    const shared = join(work, "shared.log");
    const counting = project(`appendFileSync(${JSON.stringify(shared)}, "x");\nconsole.log(readFileSync(${JSON.stringify(shared)}, "utf8").length);`);
    counting.cases(names(3));
    expect(await recordApp({ configPath: counting.config })).toMatchObject({ status: "incomplete", exitCode: 3, recorded: 0, unstable: names(3).map((name) => ({ case: name })) });
    const placed = project('console.log(Buffer.from(process.cwd()).toString("hex"));');
    placed.cases(names(3));
    expect(await recordApp({ configPath: placed.config })).toMatchObject({ status: "incomplete", unstable: names(3).map((name) => ({ case: name })) });
  });
});

describe("an answer that was recorded before", () => {
  const program = 'console.log(word, readdirSync("data").length > 3 ? "many" : "few");';
  /** Changes the answers on purpose, to see which ones were kept. */
  const args = (runs: readonly Run[]): string[] => runs.map((r) => r.args[0]!).sort();

  it("is kept while the original gives it again, and only new and changed cases run twice", async () => {
    const p = project(program);
    p.cases(["a", "b", "c"]);
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", kept: 0, changed: [] });
    const first = p.record();
    p.ran();
    p.cases([{ name: "new", args: ["x"] }, "a", { name: "b", args: ["other"] }, "c"]);
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", total: 4, recorded: 4, kept: 2, changed: [] });
    expect([...new Set(args(p.ran()))]).toEqual(["a", "c", "other", "x"]);
    const second = p.record();
    expect(second.cases.map((c) => c.name)).toEqual(["new", "a", "b", "c"]);
    for (const name of ["a", "c"]) expect(second.cases.find((c) => c.name === name)).toEqual(first.cases.find((c) => c.name === name));
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 4 });
    p.ran();
    expect(await recordApp({ configPath: p.config, fresh: true })).toMatchObject({ kept: 0, recorded: 4 });
    expect(p.ran().length).toBeGreaterThanOrEqual(8);
  });

  it("is replaced when the original answers in another way, also when no file of the command shows a change", async () => {
    const p = project(`console.log(readFileSync(${JSON.stringify(join(work, "word.txt"))}, "utf8") + word);`);
    writeFileSync(join(work, "word.txt"), "good ");
    p.cases(["a", "b"]);
    await recordApp({ configPath: p.config });
    writeFileSync(join(work, "word.txt"), "better ");
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", kept: 0, changed: ["a", "b"] });
    expect(await replay(p)).toMatchObject({ decision: "passed" });
  });

  it("is not kept when the original, the settings or the way to read it changed, or somebody changed the record", async () => {
    const p = project(program);
    p.cases(["a", "b"]);
    await recordApp({ configPath: p.config });
    p.settings({ normalize: ["crlf"] });
    expect(await recordApp({ configPath: p.config })).toMatchObject({ kept: 0, recorded: 2 });
    appendFileSync(join(p.dir, "cli.mjs"), "// another line\n");
    expect(await recordApp({ configPath: p.config })).toMatchObject({ kept: 0, recorded: 2 });
    writeFileSync(join(p.dir, ".rewa", "app-record", "cases", "a.stdout"), "mine\n");
    expect(await recordApp({ configPath: p.config })).toMatchObject({ kept: 1, recorded: 2 });
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 2 });
  });

  it("is enough for a replay after new cases, and is asked for once more after new files", async () => {
    const p = project(program);
    p.cases(["a", "b"]);
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 2 });
    p.ran();
    p.cases(["a", "b", "c"]);
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 3 });
    expect(args(p.ran())).toEqual(["c", "c"]);
    writeFileSync(join(p.dir, "data", "new.txt"), "new\n");
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 3 });
    expect(args(p.ran())).toEqual(["a", "b", "c"]);
    // One more file changes what the original says, and the port with it.
    writeFileSync(join(p.dir, "data", "more.txt"), "more\n");
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 3 });
    expect(readFileSync(join(p.dir, ".rewa", "app-record", "cases", "a.stdout"), "utf8")).toBe("a many\n");
    // A wrong port still fails after all that.
    writeFileSync(join(p.dir, "port.mjs"), 'console.log(process.argv[2], "few");\n');
    expect(await replay(p)).toMatchObject({ decision: "failed", failed: 3 });
  });

  it("is refused by a replay that names each file that changed", async () => {
    const p = project(program);
    p.cases(["a"]);
    await recordApp({ configPath: p.config });
    writeFileSync(join(p.dir, "data", "in.txt"), "changed\n");
    writeFileSync(join(p.dir, "data", "new.txt"), "new\n");
    rmSync(join(p.dir, "data", "old.txt"));
    expect((await replay(p)).reason).toBe("the record is stale: data/in.txt changed, data/old.txt is gone, data/new.txt is new. When that is meant, run rewa app record --config rewa.app.json");
    await recordApp({ configPath: p.config });
    appendFileSync(join(p.dir, "cli.mjs"), "// another line\n");
    expect((await replay(p)).reason).toBe("the record is stale: cli.mjs changed. When that is meant, run rewa app record --config rewa.app.json");
  });
});

/** `rewa app ...` in the folder of a project, with what it prints. */
async function cli(p: Project, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  let [out, err] = ["", ""];
  const code = await runCli(["app", ...argv], { out: (t) => void (out += t), err: (t) => void (err += t) }, REWA, () => "0", { commands: APP_COMMANDS, context: { cwd: p.dir } });
  return { code, out, err };
}

describe("rewa app record in a terminal", () => {
  it("says how many answers were kept and which ones changed, and records all again with --fresh", async () => {
    const p = project('console.log(word, readdirSync("data").length > 2 ? "many" : "few");');
    p.cases(["a", "b"]);
    expect((await cli(p, "record")).out).toMatch(/^REWA app record {3}COMPLETE {3}2\/2 cases recorded in \d+ ms\nRecord /);
    p.cases(["a", "b", "c"]);
    expect((await cli(p, "record")).out).toMatch(/^REWA app record {3}COMPLETE {3}3\/3 cases recorded in \d+ ms\n2 earlier answers were kept, because the original still gives them\. --fresh records every case again\.\nRecord /);
    writeFileSync(join(p.dir, "data", "new.txt"), "new\n");
    expect((await cli(p, "record")).out).toMatch(/cases recorded in \d+ ms\nThe original has another answer now in 3 cases: a, b, c\nRecord /);
    p.ran();
    expect((await cli(p, "record", "--fresh")).out).not.toContain("kept");
    expect(p.ran().length).toBeGreaterThanOrEqual(6);
  });

  it("counts the finished cases while it records", async () => {
    const p = project("console.log(word);");
    p.cases(names(5));
    const seen: [number, number][] = [];
    await recordApp({ configPath: p.config, onCase: (done, total) => seen.push([done, total]) });
    expect(seen).toEqual([1, 2, 3, 4, 5].map((done) => [done, 5]));
    const { err } = await cli(p, "record", "--fresh");
    expect(err).toContain("1 of 5 cases recorded\n");
    expect(err).not.toContain("c0: recorded");
  });
});

describe("a record that was interrupted", () => {
  /** The original stops the whole recording at `stop`, as somebody does who presses Ctrl+C. */
  const interrupted = async (p: Project): Promise<void> => {
    await expect(recordApp({ configPath: p.config, onCase: (done) => { if (done === 3) throw new Error("stopped"); } })).rejects.toThrow("stopped");
  };

  it("does not block the next one, which keeps what was finished", async () => {
    const p = project("await new Promise((end) => setTimeout(end, 600));\nconsole.log(word);");
    p.cases(names(6));
    await interrupted(p);
    expect(p.record()).toMatchObject({ status: "incomplete", unstable: [], refused: [] });
    p.ran();
    const r = await recordApp({ configPath: p.config });
    expect(r).toMatchObject({ status: "complete", recorded: 6 });
    expect(r.kept).toBeGreaterThan(0);
    expect(p.record().cases.map((c) => c.name)).toEqual(names(6));
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 6 });
  });

  it("proves nothing in a replay, which finishes it or says that it is not finished", async () => {
    const p = project("console.log(word);");
    p.cases(names(6));
    await interrupted(p);
    const at = join(p.dir, ".rewa", "app-record");
    const named = await replayApp({ configPath: p.config, recorded: at, runsDir: join(work, "runs"), runId: `r${++n}` });
    expect(named).toMatchObject({ decision: "incomplete", exitCode: 3, reason: "the record is not finished. Run rewa app record again: it keeps the finished cases" });
    expect(await replay(p)).toMatchObject({ decision: "passed", passed: 6 });
  });

  it("of an older version, without a file that says so, is replaced in the folder of REWA and nowhere else", async () => {
    const p = project("console.log(word);");
    p.cases(["a"]);
    const own = join(p.dir, ".rewa", "app-record");
    const other = join(p.dir, "mine");
    for (const dir of [own, other]) {
      mkdirSync(join(dir, "cases"), { recursive: true });
      writeFileSync(join(dir, "cases", "b.stdout"), "x");
    }
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete" });
    expect(existsSync(join(own, "cases", "b.stdout"))).toBe(false);
    await expect(recordApp({ configPath: p.config, out: other })).rejects.toThrow("exists and is not a REWA app record");
    expect(existsSync(join(other, "cases", "b.stdout"))).toBe(true);
  });
});

describe("a program that disturbs itself", () => {
  /** Holds a lock for a moment, and does `busy` when another run has it. */
  const locking = (busy: string): Project => {
    const lock = JSON.stringify(join(work, `lock${++n}`));
    return project(`try {\n  writeFileSync(${lock}, "x", { flag: "wx" });\n  await new Promise((end) => setTimeout(end, 60));\n  console.log(word, "free");\n  rmSync(${lock});\n} catch {\n  ${busy}\n}`);
  };

  it.each<[string, string]>([
    ["answers in another way", 'console.log(word, "busy");'],
    ["fails", 'console.error("the lock is taken");\n  process.exitCode = 1;'],
  ])("runs alone for every case when it %s beside others", async (_, busy) => {
    const p = locking(busy);
    // Few enough that each one is asked alone once more, also when all said the same wrong thing twice.
    p.cases(names(5));
    const lines: string[] = [];
    expect(await recordApp({ configPath: p.config, log: (l) => lines.push(l) })).toMatchObject({ status: "complete", recorded: 5 });
    for (const name of names(5)) expect(readFileSync(join(p.dir, ".rewa", "app-record", "cases", `${name}.stdout`), "utf8")).toBe(`${name} free\n`);
    expect(lines).toContain("the cases disturb each other when several run at once: each one runs alone now");
  });
});

describe("env in the configuration", () => {
  const program = 'console.log(word, process.env.COLOR, process.env.SIZE, process.env.LANG);';

  it("sets variables for both programs; those of a side win over them, and both win over the ones of REWA", async () => {
    const p = project(program, { env: { COLOR: "red", SIZE: "2", LANG: "de_DE.UTF-8" }, source: { run: ["node", "cli.mjs"], env: { SIZE: "3" } }, candidate: { run: ["node", "port.mjs"], env: { SIZE: "3" } } });
    p.cases(["a"]);
    expect(await replay(p)).toMatchObject({ decision: "passed" });
    expect(readFileSync(join(p.dir, ".rewa", "app-record", "cases", "a.stdout"), "utf8")).toBe("a red 3 de_DE.UTF-8\n");
    // The same port without its own variable gets the one of both, and that is another answer.
    p.settings({ candidate: { run: ["node", "port.mjs"] } });
    expect((await replay(p)).cases[0]!.differences.map((d) => d.witness)).toEqual(['stdout line 1: "a red 3 de_DE.UTF-8" (source) vs "a red 2 de_DE.UTF-8" (candidate)']);
  });

  it("belongs to the original: another value makes the record stale, and the extra cases get it too", async () => {
    const p = project(program, { env: { COLOR: "red" } });
    p.cases(["a"]);
    expect(await replayApp({ configPath: p.config, runsDir: join(work, "runs"), runId: `r${++n}`, extra: 10 })).toMatchObject({ decision: "passed", extra: { differing: 0 } });
    p.settings({ env: { COLOR: "blue" } });
    expect((await replay(p)).reason).toContain("the record is stale: the variables of the original changed. ");
    expect(await recordApp({ configPath: p.config })).toMatchObject({ kept: 0 });
    expect(await replay(p)).toMatchObject({ decision: "passed" });
    p.settings({ env: { "NO-NAME": "x" } });
    await expect(replay(p)).rejects.toThrow("/env/NO-NAME");
  });
});

describe("warnings that a runtime writes about itself", () => {
  const WARNS = 'process.emitWarning("old call", "DeprecationWarning");\nif (word === "none") process.emitWarning("nothing was found");\nprocess.exitCode = word === "none" ? 2 : 0;\nconsole.log(word);';
  /** The port, without a warning of its runtime. */
  const port = (p: Project, body: string): void => writeFileSync(join(p.dir, "port.mjs"), `const word = process.argv[2];\n${body}\n`);

  it("do not make a case of Node.js unstable, and no port has to have them", async () => {
    const p = project(WARNS);
    p.cases(["a", "none"]);
    // Each run has another number in its warnings.
    expect(await recordApp({ configPath: p.config })).toMatchObject({ status: "complete", recorded: 2 });
    port(p, 'console.log(word);\nif (word === "none") { console.error("Warning: nothing was found"); process.exitCode = 2; }');
    const right = await cli(p, "replay", "--extra", "0");
    expect(right).toMatchObject({ code: 0, out: expect.stringContaining("\nWarnings of the runtime were left out in 2 cases: there REWA compares all other lines\n") });
    // What the program itself says stays in the comparison.
    port(p, 'console.log(word);\nif (word === "none") process.exitCode = 2;');
    expect((await replay(p)).cases[1]!.differences.map((d) => d.witness)).toEqual(['stderr line 1: "Warning: nothing was found" (source) vs "" (candidate)']);
  });

  it("are not taken for the end of a program through an error, so that the exit code still counts", async () => {
    const p = project(WARNS);
    p.cases([{ name: "a", args: ["a"] }, { name: "number", args: ["7"] }]);
    port(p, "console.log(word);");
    const text = 'process.emitWarning("old call", "DeprecationWarning");\nif (process.argv[2] === "") process.exitCode = 2;\nconsole.log(process.argv[2]);\n';
    writeFileSync(join(p.dir, "cli.mjs"), text);
    port(p, 'if (word === "") process.exitCode = 1;\nconsole.log(word);');
    const r = await replayApp({ configPath: p.config, runsDir: join(work, "runs"), runId: `r${++n}` });
    expect(r.extra!.cases.map((c) => c.differences[0]!.witness)).toEqual(["exit: 2 (source) vs 1 (candidate)"]);
  });

  describe("of Python", () => {
    let python = "python";
    requireToolchain(() => {
      python = findPython();
    });

    it("are left out with the trace of an error, and the program's own words are not", async () => {
      const p = project("");
      p.settings({ source: { run: [python, "cli.py"] }, normalize: ["crlf"] });
      writeFileSync(join(p.dir, "cli.py"), 'import re, sys, warnings\nword = sys.argv[1]\nif word == "own":\n    warnings.warn("no such color")\nre.compile("[a&&b]" if word != "bad" else "[a--b]")\nprint(word)\n');
      p.cases(["good", "bad", "own"]);
      const answers = 'if (word === "own") console.error("UserWarning: no such color");\nif (word === "bad") { console.error("re.PatternError: bad character range a-- at position 1"); process.exitCode = 1; } else console.log(word);';
      port(p, answers);
      const right = await cli(p, "replay", "--extra", "0");
      expect(right).toMatchObject({ code: 0, out: expect.stringContaining("\nStack traces and warnings of the runtime were left out in 3 cases: there REWA compares the error and its message\n") });
      port(p, answers.replace("no such color", "no color"));
      expect((await replay(p)).cases.map((c) => c.status)).toEqual(["passed", "passed", "failed"]);
    });
  });
});
