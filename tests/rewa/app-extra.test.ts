// The cases that `rewa app replay` makes from the recorded ones. The first part
// looks at the cases alone: what is tried, and what REWA must never try. The
// second part runs tests/fixtures/app/cols with right ports in two languages
// and with wrong ones that match on every recorded case.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type AppCase, loadAppConfig, loadCases } from "../../src/rewa/app/config.js";
import { EXTRA_KINDS, type ExtraCase, type ExtraKind, makeExtras, usualNumber } from "../../src/rewa/app/extra.js";
import { verifyAppReceipt } from "../../src/rewa/app/receipt.js";
import type { StoredCase, StoredFile } from "../../src/rewa/app/record.js";
import { type ReplayOptions, type ReplayOutcome, replayApp } from "../../src/rewa/app/replay.js";
import { REWA } from "../../src/product.js";
import { appReplayCommand } from "../../src/toolkit-cli/commands/app.js";
import { run as runCli } from "../../src/toolkit-cli.js";
import { findGo, findPython, requireToolchain } from "../helpers/toolchains.js";
import { place, written } from "../rewrite/run.js";

let work: string;
let n = 0;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-app-extra-"));
});
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

type Recorded = Partial<Pick<StoredCase, "exit" | "removed">> & { said?: number; written?: string[] };

/** The extra cases of a project with these cases and files; `recorded` says what the original did where that matters. */
function extrasOf(cases: AppCase[], o: { files?: Record<string, string>; recorded?: Record<string, Recorded>; config?: object } = {}): ExtraCase[] {
  const dir = join(work, `p${++n}`);
  mkdirSync(join(dir, "data"), { recursive: true });
  for (const [name, text] of Object.entries(o.files ?? {})) writeFileSync(join(dir, name), text);
  writeFileSync(join(dir, "cases.jsonl"), cases.map((c) => `${JSON.stringify(c)}\n`).join(""));
  writeFileSync(join(dir, "rewa.app.json"), JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.mjs"] }, candidate: { run: ["node", "port.mjs"] }, fresh: ["data"], cases: "cases.jsonl", ...o.config }));
  const config = loadAppConfig(join(dir, "rewa.app.json"));
  const file: StoredFile = { sha256: "", size: 4, stored: true };
  const stored = (c: AppCase): StoredCase => {
    const { exit = "0", removed = [], said = 5, written = [] } = o.recorded?.[c.name] ?? {};
    return { schema: "rewa.app-case/1", name: c.name, args: c.args, exit, removed, stdout: { sha256: "", size: said }, stderr: { sha256: "", size: 0 }, written: Object.fromEntries(written.map((p) => [p, file])), modified: {} };
  };
  return makeExtras(config, loadCases(config), new Map(cases.map((c) => [c.name, stored(c)])));
}

const of = (extras: readonly ExtraCase[], kind: ExtraKind): ExtraCase[] => extras.filter((e) => e.kind === kind);
const args = (extras: readonly ExtraCase[], kind: ExtraKind): string[] => of(extras, kind).map((e) => e.args.join(" ")).sort();
const input = (e: ExtraCase): string => (e.stdinBase64 === undefined ? e.stdin! : Buffer.from(e.stdinBase64, "base64").toString("latin1"));

describe("extra cases", () => {
  it("change the value of an option and of an argument in every way that programs read differently", () => {
    const extras = extrasOf([{ name: "cut", args: ["--width", "80", "text"] }]);
    expect(args(extras, "an empty value")).toEqual(["--width  text", "--width 80 ", "--width= text"]);
    expect(args(extras, "a number in another form")).toEqual(["--width +5 text", "--width -1 text", "--width 080 text", "--width 0x10 text", "--width 1E3 text", "--width 80 +5", "--width 80 -1", "--width 80 0x10", "--width 80 1E3", "--width 80.0 text"]);
    expect(args(extras, "a blank value")).toEqual(["--width   text", "--width 80  "]);
    expect(args(extras, "special letters in a value")).toContain("--width é😀 text");
    expect(of(extras, "a long value").map((e) => Math.max(...e.args.map((a) => a.length))).sort()).toEqual([100, 100, 1001, 1001]);
    expect(args(extras, "an option in another form")).toEqual(["--width=80 text"]);
    expect(args(extras, "an option without its value")).toEqual(["text --width"]);
    expect(args(extras, "an option twice")).toEqual(["--width 80 --width 80 text"]);
    expect(args(extras, "an unknown option")).toEqual(["--width 80 text --rewa-unknown"]);
    expect(extras.find((e) => e.args[1] === "1E3")).toMatchObject({ from: "cut", words: "with --width as 1E3", name: expect.stringMatching(/^cut\+\d+$/) });
  });

  it("read short options, options with an equals sign and words behind two dashes", () => {
    const extras = extrasOf([{ name: "a", args: ["-s", ",", "--sep=;", "--", "-x"] }]);
    expect(args(extras, "an option in another form")).toEqual(["-s , --sep ; -- -x", "-s, --sep=; -- -x", "-s=, --sep=; -- -x"]);
    expect(args(extras, "an unknown option")).toEqual(["-s , --sep=; --rewa-unknown -- -x"]);
    expect(args(extras, "an empty value")).toContain("-s , --sep=; -- ");
    expect(args(extras, "an option without its value")).toContain("--sep=; -s -- -x");
  });

  it("put options together that were recorded alone, behind the same command and with the other values of an option", () => {
    const extras = extrasOf([
      { name: "wide", args: ["list", "--width", "9"] },
      { name: "all", args: ["list", "--all", "--width", "7"] },
      { name: "json", args: ["list", "--json"] },
      { name: "add", args: ["add", "--force", "x"] },
    ]);
    const both = args(extras, "two options together");
    expect(both).toContain("list --width 9 --json");
    expect(both).toContain("list --json --width 9");
    expect(both.filter((a) => a.includes("--force") && a.startsWith("list"))).toEqual([]);
    expect(args(extras, "an option twice")).toContain("list --width 9 --width 7");
  });

  it("change the input in the forms that programs forget", () => {
    const extras = extrasOf([{ name: "sort", args: [], stdin: "bcd\na\n" }]);
    const said = Object.fromEntries(EXTRA_KINDS.flatMap((k) => of(extras, k).filter((e) => e.stdin !== "bcd\na\n").map((e) => [k, input(e)])));
    expect(said).toEqual({
      "empty input": "",
      "input without a last line end": "bcd\na",
      "input with other line ends": "bcd\r\na\r\n",
      "input with a byte order mark": "\ufeffbcd\na\n",
      "input with a zero byte": "bc\0d\na\n",
      "a long line in the input": `bcd\na\n${"a".repeat(70_000)}\n`,
      "input that is not UTF-8": "bc\u00e9d\na\n",
      "input that ends inside of a character": "bcd\na\n\u00c3",
      "special letters in the input": "bcx\u0085y\u2028z\ufeffxd\na\n",
    });
    // The \u20ac has three bytes: two of them stay.
    expect(of(extrasOf([{ name: "sort", args: [], stdin: "5 \u20ac" }]), "input that ends inside of a character").map((e) => [e.words, input(e)])).toEqual([["with the input cut inside of its last letter", "5 \u00e2\u0082"]]);
  });

  it("put numbers where languages part in the place of a number, and rare letters in the place of others", () => {
    const extras = extrasOf([{ name: "cut", args: ["--width", "80", "--title", "a"], stdin: "2026-01-02 v1.2 pear 3 kg\n" }, { name: "none", args: ["--width", "wide"] }]);
    const widths = of(extras, "a number at the edge").filter((e) => e.from === "cut").map((e) => e.args[1]!);
    for (const x of ["0", "65536", "9007199254740993", "9223372036854775808", "99999999999999999999", "1e21", "1e-7", "1e999", "٣"]) expect(widths).toContain(x);
    // As a width, a right port may write 2 GB for it.
    expect(widths).not.toContain("2147483648");
    expect(of(extras, "a number at the edge").every((e) => /^with --width as /.test(e.words))).toBe(true);
    const inputs = of(extras, "a number at the edge in the input").map(input);
    expect(inputs).toContain("2026-01-02 v1.2 pear 1e999 kg\n");
    expect(inputs).toContain("2026-01-02 v1.2 pear 2147483648 kg\n");
    expect(Math.max(...inputs.map((x) => x.length))).toBeGreaterThan(4_301);
    expect(of(extras, "special letters in the input").map((e) => e.words)).toContain("with the input with İßǅ in it");
    expect(args(extras, "special letters in a value")).toContain("--width 80 --title İßǅ");
    // Nothing to change in input without a number and without a letter.
    expect(extrasOf([{ name: "a", args: [], stdin: "+ -\n" }]).filter((e) => /number|letters/.test(e.kind))).toEqual([]);
  });

  it("changes a variable that the source reads or a recorded case sets, and a case can set its own", () => {
    const extras = extrasOf([
      { name: "wide", args: [], env: { WIDTH: "80" } },
      { name: "plain", args: [] },
    ], {
      files: {
        "cli.py": 'import argparse\nimport os\nprint(os.environ.get("HOME_TITLE", "a"), os.environ["WIDTH"])\n',
        "lib.mjs": "export const n = process.env.COLUMNS;\n",
      },
    });
    const env = of(extras, "a variable in the environment");
    expect(env.filter((e) => e.from === "wide").map((e) => e.words)).toEqual(expect.arrayContaining(["with WIDTH empty", "with WIDTH as 20"]));
    expect(env.find((e) => e.from === "wide" && e.words === "with WIDTH empty")?.env).toEqual({ WIDTH: "" });
    // Names from the source: process.env.COLUMNS, os.environ.get("HOME_TITLE", ...), and argparse reads COLUMNS and LINES.
    expect(new Set(env.map((e) => e.words.split(" ")[1]))).toEqual(new Set(["WIDTH", "COLUMNS", "HOME_TITLE", "LINES"]));
    expect(env.filter((e) => e.from === "plain").map((e) => e.env)).toContainEqual({ COLUMNS: "20" });
    // A case keeps the variables it had while another one changes.
    expect(env.find((e) => e.from === "wide" && e.env?.COLUMNS === "20")?.env).toEqual({ WIDTH: "80", COLUMNS: "20" });
  });

  it("change a file that an argument names in the same ways, and the file itself", () => {
    const extras = extrasOf([{ name: "show", args: ["data/in.txt"] }], { files: { "data/in.txt": "bcd\na\n" } });
    expect(of(extras, "empty input")).toMatchObject([{ args: ["data/in.txt"], words: "with data/in.txt empty", files: { "data/in.txt": Buffer.alloc(0) } }]);
    expect(of(extras, "input that is not UTF-8")[0]!.files!["data/in.txt"]).toEqual(Buffer.from("bc\u00e9d\na\n", "latin1"));
    expect(args(extras, "a missing file")).toEqual(["data/no-such-file.txt"]);
    expect(of(extras, "a folder in place of a file")).toMatchObject([{ args: ["data/in.txt"], files: { "data/in.txt": "folder" } }]);
    expect(of(extras, "input that ends inside of a character")[0]!.files!["data/in.txt"]).toEqual(Buffer.from("bcd\na\n\u00c3", "latin1"));
    expect(of(extras, "special letters in a file name")).toMatchObject([{ args: ["data/é in.txt"], files: { "data/é in.txt": Buffer.from("bcd\na\n") } }]);
  });

  it("put a file where the original writes one, longer than what it writes", () => {
    const [extra] = of(extrasOf([{ name: "save", args: ["-o", "out.txt"], stdin: "a" }], { recorded: { save: { written: ["out.txt"] } } }), "an output file that exists");
    expect(extra).toMatchObject({ args: ["-o", "out.txt"], words: "with out.txt there already" });
    expect((extra!.files!["out.txt"] as Buffer).length).toBeGreaterThan(4);
  });

  it("give no empty name to a place where the program writes, and nothing new to a case that reaches outside of its folder", () => {
    const recorded = { save: { written: ["out.txt"] }, move: { removed: ["data/in.txt"], written: ["data/new.txt"] } };
    const extras = extrasOf([
      { name: "save", args: ["--save-as", "out.txt", "--title", "a"] },
      { name: "failed", args: ["--save-as", "other.txt", "none"] },
      { name: "move", args: ["data/in.txt", "data/new.txt"] },
      { name: "folder", args: ["--from", "data", "--output", "build"] },
      { name: "outside", args: ["--title", "b", "../secret"] },
      { name: "root", args: ["/etc/hosts"] },
      { name: "drive", args: ["--in=C:\\Windows\\win.ini"] },
      { name: "address", args: ["--title", "b", "https://example.com/a"] },
      { name: "machine", args: ["localhost:3000"] },
      { name: "remove", args: ["delete", "ada"] },
    ], { files: { "data/in.txt": "a\n" }, recorded });
    const empty = [...of(extras, "an empty value"), ...of(extras, "a blank value"), ...of(extras, "an option without its value")];
    expect([...new Set(empty.map((e) => e.words.split(/[ =]/).slice(0, 2).join(" ")))]).toEqual(["with --title"]);
    expect([...new Set(extras.map((e) => e.from))].sort()).toEqual(["failed", "folder", "move", "save"]);
  });

  it("never touch what holds a program back, and never another server", () => {
    const extras = extrasOf([{ name: "sync", args: ["--dry-run", "yes", "--port", "8080", "--name", "a"] }]);
    expect(extras.every((e) => e.args.join(" ").includes("--dry-run yes") && e.args.join(" ").includes("8080"))).toBe(true);
    expect(extras.filter((e) => /--(?:dry-run|port)/.test(e.words))).toEqual([]);
    // Nor does another case get the option.
    const both = extrasOf([{ name: "serve", args: ["--port", "8080"] }, { name: "other", args: ["--all"] }]);
    expect(both.filter((e) => e.from === "other" && e.args.includes("--port"))).toEqual([]);
  });

  it("are the same for the same files, take turns between the kinds, and leave out the kinds that nobody wants", () => {
    const cases = Array.from({ length: 30 }, (_, i) => ({ name: `c${i}`, args: ["--width", String(i), "--sep", ",", "data/in.txt"], stdin: "a 7\n" }));
    const files = { "data/in.txt": "a b\nc\n" };
    const names = (list: readonly ExtraCase[]): string[] => list.map((e) => e.name);
    const all = extrasOf(cases, { files });
    expect(names(extrasOf(cases, { files }))).toEqual(names(all));
    expect(new Set(names(all)).size).toBe(all.length);
    // This project cannot make these: no variable of the environment, no output file, and its options are always together.
    expect(new Set(all.slice(0, 40).map((e) => e.kind)).size).toBe(EXTRA_KINDS.length - 3);
    expect(new Set(of(all.slice(0, 120), "a number in another form").map((e) => e.words.split(" ")[1])).size).toBeGreaterThan(1);
    const some = extrasOf(cases, { files, config: { ignore: { extra: ["an unknown option"] } } });
    expect(of(some, "an unknown option")).toEqual([]);
    expect(names(some)).toEqual(names(all).filter((name) => names(some).includes(name)));
    expect(() => extrasOf(cases, { files, config: { ignore: { extra: ["a typo"] } } })).toThrow('ignore.extra: "a typo" is no kind of extra case. The kinds: an empty value, ');
  });

  it("are as many as the original answers in a few seconds", () => {
    const extras = Array.from({ length: 1_000 }, () => ({ from: "a" })) as ExtraCase[];
    expect([1, 50, 100, 1_000, 20_000].map((ms) => usualNumber(extras, { a: ms }))).toEqual([300, 300, 160, 60, 3]);
    expect(usualNumber(extras.slice(0, 7), {})).toBe(7);
  });
});

const COLS = join(__dirname, "..", "fixtures", "app", "cols");

/** A new folder with the fixture and another configuration. */
function cols(config: object = {}): { dir: string; replay: (o?: Partial<ReplayOptions> & { config?: object }) => Promise<ReplayOutcome> } {
  const dir = join(work, `cols${++n}`);
  cpSync(COLS, dir, { recursive: true });
  const file = join(dir, "rewa.app.json");
  const base = { ...(JSON.parse(readFileSync(file, "utf8")) as object), ...config };
  return {
    dir,
    replay: ({ config: more = {}, ...o } = {}) => {
      writeFileSync(file, JSON.stringify({ ...base, ...more }));
      return replayApp({ configPath: file, runsDir: join(dir, "runs"), runId: `r${++n}`, ...o });
    },
  };
}

/** One mistake for each kind of extra case: what stands in the original, and what the port has instead. */
const MISTAKES: [ExtraKind, string, string][] = [
  ["an empty value", "sep = take();", 'sep = take() || " ";'],
  ["a number in another form", "!/^[0-9]+$/.test(given)", 'given.trim() === "" || Number.isNaN(Number(given))'],
  // As a language does it whose numbers have 32 bits.
  ["a number at the edge", "width = Number(given);", "width = Number(given) | 0;"],
  ["a variable in the environment", 'const prefix = process.env.COLS_PREFIX ?? "";', 'const prefix = "";'],
  ["special letters in a value", "else writeFileSync(out, said);", 'else writeFileSync(out.normalize("NFD"), said);'],
  ["a blank value", "sep = take();", "sep = take().trim();"],
  ["a long value", "out = take();", "out = take().slice(0, 200);"],
  ["two options together", "if (upper) said", 'if (upper && sep === " ") said'],
  ["an option in another form", 'name.startsWith("--") ? name.indexOf("=") : -1', "-1"],
  ["an option without its value", "?? fail(`${name} needs a value`, 2)", '?? ""'],
  ["an option twice", "sep = take();", 'sep = sep === " " ? take() : (take(), sep);'],
  ["empty input", 'if (lines.at(-1) === "") lines.pop();', 'if (lines.length > 1 && lines.at(-1) === "") lines.pop();'],
  ["input without a last line end", 'if (lines.at(-1) === "") lines.pop();', "lines.pop();"],
  ["input with other line ends", 'text.split("\\n")', "text.split(/\\r?\\n/)"],
  ["input with a byte order mark", 'readFileSync(files[0] ?? 0, "utf8")', 'readFileSync(files[0] ?? 0, "utf8").replace(/^\\ufeff/, "")'],
  ["input with a zero byte", 'readFileSync(files[0] ?? 0, "utf8")', 'readFileSync(files[0] ?? 0, "utf8").split("\\0")[0]'],
  // As the scanner of Go does it, which stops there and says nothing unless it is asked.
  ["a long line in the input", 'text.split("\\n")', 'text.split(/\\n[^\\n]{65536,}/)[0].split("\\n")'],
  ["a number at the edge in the input", "word.padEnd(width)", "(/^\\d+$/.test(word) ? String(Number(word)) : word).padEnd(width)"],
  // As a language does it that has one capital letter for each small one.
  ["special letters in the input", "said.toUpperCase()", 'said.replace(/./gu, (c) => (c.toUpperCase().length === c.length ? c.toUpperCase() : c))'],
  ["input that is not UTF-8", 'readFileSync(files[0] ?? 0, "utf8")', 'new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(files[0] ?? 0))'],
  // A decoder that waits for the rest of the letter, and never says that it did not come.
  ["input that ends inside of a character", 'readFileSync(files[0] ?? 0, "utf8")', 'new TextDecoder("utf-8", { ignoreBOM: true }).decode(readFileSync(files[0] ?? 0), { stream: true })'],
  ["a missing file", "} catch {\n  fail(`cannot read ${files[0]}`, 1);", '} catch {\n  text = "";'],
  ["a folder in place of a file", "} catch {\n  fail(`cannot read ${files[0]}`, 1);", '} catch (e) {\n  if (e.code !== "EISDIR") fail(`cannot read ${files[0]}`, 1);\n  text = "";'],
  ["special letters in a file name", "readFileSync(files[0] ?? 0", 'readFileSync(files[0]?.replace(/[^ -~]/g, "_") ?? 0'],
  ["an output file that exists", "writeFileSync(out, said)", 'writeFileSync(out, said, { flag: "a" })'],
  ["an unknown option", "fail(`unknown option ${name}`, 2)", "undefined"],
];

describe("replay with extra cases", () => {
  it("has a mistake for every kind", () => {
    expect(MISTAKES.map(([kind]) => kind).sort()).toEqual([...EXTRA_KINDS].sort());
  });

  describe("finds a mistake that no recorded case shows", () => {
    let project: ReturnType<typeof cols>;
    beforeAll(() => {
      project = cols();
    });
    it.each(MISTAKES)("%s", async (kind, right, wrong) => {
      const text = readFileSync(join(COLS, "cols.mjs"), "utf8");
      expect(text).toContain(right);
      writeFileSync(join(project.dir, "port.mjs"), text.replace(right, () => wrong));
      const r = await project.replay({ config: { candidate: { run: ["node", "port.mjs"] }, ignore: { extra: EXTRA_KINDS.filter((k) => k !== kind) } }, extra: 40 });
      expect(r).toMatchObject({ decision: "failed", exitCode: 1, total: 9, passed: 9, reason: expect.stringMatching(/^\d+ of \d+ extra cases differs?, although all recorded ones match$/) });
      expect(new Set(r.extra!.cases.map((c) => c.kind))).toEqual(new Set([kind]));
    }, 60_000);
  });

  /** Both programs as the bodies of small scripts that read `word`, the first argument. */
  const tiny = (cases: AppCase[], original: string, port: string, config: object = {}) => {
    const project = cols({ candidate: { run: ["node", "tiny-port.mjs"] }, source: { run: ["node", "tiny.mjs"] }, cases: "tiny.jsonl", ...config });
    const program = (body: string): string => `import { readFileSync } from "node:fs";\nconst [word = ""] = process.argv.slice(2);\nconst end = (code, text) => { console.error(text); process.exit(code); };\n${body}\n`;
    writeFileSync(join(project.dir, "tiny.mjs"), program(original));
    writeFileSync(join(project.dir, "tiny-port.mjs"), program(port));
    writeFileSync(join(project.dir, "tiny.jsonl"), cases.map((c) => `${JSON.stringify(c)}\n`).join(""));
    return project;
  };

  it("does not hold a port to the words of an error until a recorded case shows that it has them", async () => {
    const program = (words: string): string => `if (!/^\\d+$/.test(word)) end(2, ${words}); console.log(word);`;
    const good: AppCase = { name: "four", args: ["4"] };
    const free = await tiny([good], program('"bad number: " + word'), program('"not a number"')).replay();
    expect(free).toMatchObject({ decision: "passed", extra: { cases: [] } });
    expect(free.extra!.words.length).toBeGreaterThan(5);
    const held = await tiny([good, { name: "bad", args: ["x y"] }], program('"bad number: " + word'), program('word === "x y" ? "bad number: x y" : "not a number"')).replay();
    expect(held).toMatchObject({ decision: "failed", passed: 2 });
    expect(held.extra!.cases[0]!.differences.map((d) => d.field)).toEqual(["stderr"]);
  });

  it("leaves the words of the system out of standard output too, and no other line", async () => {
    const program = (why: string, also = ""): string => `try { console.log(readFileSync(word, "utf8").trim()); } catch (e) { console.log("${also}failed: " + ${why}); process.exit(1); }`;
    const cases: AppCase[] = [{ name: "file", args: ["data/in.txt"] }];
    const same = await tiny(cases, program("e.message"), program('"The system cannot find the file specified. (os error 2)"')).replay();
    expect(same).toMatchObject({ decision: "passed", extra: { cases: [] } });
    expect(same.extra!.words.length).toBeGreaterThan(3);
    const other = await tiny(cases, program('"no entry"'), program('"none"')).replay();
    expect(other.decision).toBe("failed");
  });

  it("does not hold a port to the sign for half a letter", async () => {
    const only = (kind: ExtraKind) => ({ ignore: { extra: EXTRA_KINDS.filter((k) => k !== kind) } });
    const cases: AppCase[] = [{ name: "file", args: ["data/in.txt"] }];
    const show = (text: string): string => `try { process.stdout.write(${text}); } catch (e) { end(1, "failed: " + e.message); }`;
    // One language shows a sign for each byte, and another one passes the byte on.
    const half: ExtraKind = "input that ends inside of a character";
    for (const port of ['readFileSync(word, "utf8").replace("\\ufffd", "\\ufffd\\ufffd")', "readFileSync(word)"]) {
      const r = await tiny(cases, show('readFileSync(word, "utf8")'), show(port), only(half)).replay();
      expect(r).toMatchObject({ decision: "passed", extra: { compared: 1, differing: 0 } });
      expect(r.extra!.bytes).toHaveLength(1);
    }
  });

  it("wants a failure where the original breaks down, and no certain exit code", async () => {
    const original = 'if (word.includes("E")) throw new TypeError("no letters"); console.log("fine");';
    const cases: AppCase[] = [{ name: "a", args: ["1"] }];
    expect(await tiny(cases, original, 'if (word.includes("E")) end(101, "panicked"); console.log("fine");').replay()).toMatchObject({ decision: "passed" });
    const quiet = await tiny(cases, original, 'console.log("fine");').replay();
    expect(quiet.extra!.cases[0]!.differences.map((d) => d.witness)).toContain("exit: 1 (source) vs 0 (candidate)");
  });

  it("does not count a case in which the original does not end or changes its answer", async () => {
    const original = 'if (word === "+5") setInterval(() => {}, 1000); else console.log(word === "1E3" ? Math.random() : "fine");';
    const r = await tiny([{ name: "a", args: ["1"] }], original, 'console.log("fine");', { limits: { timeoutMs: 1_500 } }).replay();
    expect(r).toMatchObject({ decision: "passed", extra: { cases: [] } });
    expect(r.extra!.leftOut).toHaveLength(2);
    const slow = await tiny([{ name: "a", args: ["1"] }], 'console.log("fine");', 'if (word === "+5") setInterval(() => {}, 1000); console.log("fine");', { limits: { timeoutMs: 1_500 } }).replay();
    expect(slow.extra!.cases.map((c) => c.differences[0]!.witness)).toEqual(["exit: 0 (source) vs timeout (candidate)"]);
  });

  it("changes a variable of the environment and gives each case its own", async () => {
    const original = 'console.log(process.env.COLUMNS ?? "none");';
    const cases: AppCase[] = [{ name: "plain", args: ["a"] }, { name: "own", args: ["b"], env: { COLUMNS: "40" } }];
    const wrong = await tiny(cases, original, 'console.log("none");').replay({ extra: 200 });
    expect(wrong).toMatchObject({ decision: "failed", passed: 1, failed: 1 });
    expect(wrong.cases.find((c) => c.name === "own")?.differences.map((d) => d.witness)).toContain("stdout line 1: \"40\" (source) vs \"none\" (candidate)");
    expect(wrong.extra!.cases.map((c) => c.words)).toContain("with COLUMNS as 20");
    const right = await tiny(cases, original, original).replay({ extra: 200 });
    expect(right).toMatchObject({ decision: "passed", passed: 2, extra: { cases: [] } });
    expect(right.extra!.compared).toBeGreaterThan(2);
  });

  it("makes none when nobody wants them or most recorded cases differ", async () => {
    const cases: AppCase[] = [{ name: "a", args: ["1"] }, { name: "b", args: ["2"] }, { name: "c", args: ["3"] }];
    const none = await tiny(cases, "console.log(word);", "console.log(word);").replay({ extra: 0 });
    expect([none.decision, none.extra]).toEqual(["passed", undefined]);
    const most = tiny(cases, "console.log(word);", 'console.log(word === "3" ? word : "");');
    const wrong = await most.replay();
    expect([wrong.failed, wrong.extra]).toEqual([2, undefined]);
    let out = "";
    await runCli(["app", "replay"], { out: (t) => (out += t), err: () => undefined }, REWA, () => "0", { commands: [appReplayCommand], context: { cwd: most.dir } });
    expect(out).toContain("\nNo extra cases ran, because most of the recorded ones differ. Repair those first.\n");
    const few = await tiny(cases, "console.log(word);", 'console.log(word === "3" ? "" : word);').replay();
    expect([few.failed, few.extra!.cases, few.reason]).toEqual([1, [], undefined]);
  });

  it("says in the terminal what differs, how to look at one case and what was left out", async () => {
    const project = tiny([{ name: "four", args: ["4"] }], 'if (word === "") end(2, "no word"); console.log(word);', "console.log(word);", { ignore: { extra: ["an unknown option", "a long value"] } });
    await project.replay({ extra: 0 });
    const cli = async (...argv: string[]): Promise<[number, string]> => {
      let out = "";
      const say = (t: string): void => void (out += t);
      const code = await runCli(["app", "replay", ...argv], { out: say, err: (t) => (t.startsWith("rewa ") ? say(t) : undefined) }, REWA, () => "0", { commands: [appReplayCommand], context: { cwd: project.dir } });
      return [code, out];
    };
    const [code, out] = await cli("--junit", "junit.xml");
    expect(code).toBe(1);
    expect(out).toMatch(/^REWA app replay {3}FAILED {3}1\/1 cases and \d+\/\d+ extra cases matched in \d+ ms\n1 of \d+ extra cases differs, although the recorded one matches\nfour\+\d+ {3}with argument 1 empty: exit: 2 \(source\) vs 0 \(candidate\)\n/);
    expect(out).toContain('When no user does this, a person can leave it out: "ignore": {"extra": ["an empty value"]} in rewa.app.json\n');
    expect(out).toContain("Not tried, as rewa.app.json says: an unknown option, a long value\n");
    expect(readFileSync(join(project.dir, "junit.xml"), "utf8")).toContain("(four with argument 1 empty)");
    const name = /Look at one: rewa app replay --case (\S+)\n/.exec(out)![1]!;
    const [again, both] = await cli("--case", name);
    expect(again).toBe(1);
    expect(both).toContain('Case        four with argument 1 empty\nArguments   [""]\nExit code   original 2, port 0\n');
    expect(both).toContain('To keep it, add this line to the cases file: {"name":"four-1","args":[""]}');
    expect(await cli("--case", "four")).toEqual([0, expect.stringMatching(/^REWA app replay {3}PASSED {3}four matches in \d+ ms\nArguments {3}\["4"\]\nExit code {3}original 0, port 0\nstdout of both:\n {2}4\n$/)]);
    expect(await cli("--case", "five")).toEqual([2, expect.stringContaining("there is no case five.")]);
    expect(await cli("--extra", "0")).toEqual([0, expect.stringMatching(/ {3}1\/1 cases matched in /)]);
  });

  it("take part in the final check of a rewrite", async () => {
    const at = place("tiny");
    await at.rewa("start", { to: "typescript" });
    for (const id of ["round", "sum", "cli"]) written(at, "tiny-typescript", id);
    const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
    at.write("rewa.app.json", JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.js"] }, candidate: { build: ["node", tsc, "-p", "typescript"], run: ["node", "typescript/dist/cli.js"] }, fresh: [], cases: "cases.jsonl" }));
    at.write("cases.jsonl", '{"name":"two","args":["1","2"]}\n');
    // parseFloat takes 0x10 for 0, and Number takes it for 16.
    at.write("typescript/src/cli.ts", at.read("typescript/src/cli.ts").replace("map(Number)", "map(parseFloat)"));
    const wrong = await at.rewa("check", { all: true, approve: true });
    expect(wrong.exitCode).toBe(1);
    expect(wrong.text).toMatch(/tiny \(command\): failed, \d+ of \d+ extra cases differ, although the recorded one matches .*\n(?: {4}.*\n)* {4}two\+\d+ \(two with argument [12] as 0x10\): stdout line 1: /);
    at.write("typescript/src/cli.ts", at.read("typescript/src/cli.ts").replace("map(parseFloat)", "map(Number)"));
    const right = await at.rewa("check", { all: true, approve: true });
    expect(right.exitCode, right.text).toBe(0);
  }, 120_000);

  describe("accepts right ports", () => {
    let go = "go";
    let python = "python";
    requireToolchain(() => {
      go = findGo();
      python = findPython();
    });

    it("in Python and in Go, on every case that REWA can make, and verifies the receipt with the same number", async () => {
      const { dir, replay } = cols();
      const exe = process.platform === "win32" ? "cols.exe" : "cols";
      const inPython = await replay({ config: { candidate: { run: [python, "cols.py"] } }, extra: 5_000 });
      expect(inPython.extra!.cases).toEqual([]);
      // Widths above 2^53 make the original stop with a runtime error. The port stops too, with
      // the words of its own runtime, so REWA spares the words and names the four cases of each.
      const stopped = (r: ReplayOutcome): boolean => r.extra!.words.length === 8 && r.extra!.words.every((w) => /^(?:width|narrow)\+\d+$/.test(w));
      expect(inPython).toMatchObject({ decision: "passed", passed: 9, extra: { more: 0, leftOut: [], bytes: [] } });
      expect(stopped(inPython)).toBe(true);
      const inGo = await replay({ config: { candidate: { build: [go, "build", "-C", "go", "-o", exe, "."], run: [`go/${exe}`] } }, extra: 5_000 });
      expect(inGo.build?.ok, inGo.build?.output).toBe(true);
      expect(inGo.extra!.cases).toEqual([]);
      // Go passes a byte that is no text on, and JavaScript writes a sign for it.
      expect(inGo).toMatchObject({ decision: "passed", passed: 9, extra: { more: 0, leftOut: [] } });
      expect(stopped(inGo)).toBe(true);
      expect(inGo.extra!.bytes.length).toBeGreaterThan(0);
      const receipt = JSON.parse(readFileSync(inGo.receiptFile!, "utf8")) as { extra: object };
      expect(receipt.extra).toEqual({ asked: inGo.extra!.asked, compared: inGo.extra!.compared, differing: 0 });
      expect((await verifyAppReceipt(inGo.receiptFile!)).decision).toBe("passed");
    }, 180_000);
  });
});
