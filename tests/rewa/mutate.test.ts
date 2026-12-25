// rewa mutate (W20): mutation sites, seeded selection, and the CLI on a
// javascript->typescript check and a Go date review. The candidate on disk
// never changes.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { candidateFiles, discoverEdits, languageOf, selectEdits } from "../../src/rewa/mutate.js";
import { goOnPath } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const CLI = join(ROOT, "src", "rewa-cli.ts");
const go = goOnPath();

const sites = (text: string, lang: Parameters<typeof discoverEdits>[2]) => discoverEdits("f", text, lang).map((e) => `${e.line}:${e.original}->${e.replacement}`);

describe("mutation sites", () => {
  it("changes spaced operators, integers and booleans and skips strings, comments, generics and channels", () => {
    const goSrc = 'package p\n\n// a < b in a comment\nfunc F(a, b int, ch chan int) bool {\n\ts := "x < y && 1"\n\tv := <-ch\n\t_ = s\n\treturn a+b < 10 && v != 2 || true\n}\n';
    expect(sites(goSrc, "go")).toEqual(["8:<-><=", "8:10->11", "8:&&->||", "8:!=->==", "8:2->3", "8:||->&&", "8:true->false"]);
    const ts = "const t = `a < ${b} > c`;\nexport function f(x: Array<number>, y: number): boolean {\n  return x.length === y - 1.5;\n}\n";
    expect(sites(ts, "ts")).toEqual(["3:===->!==", "3:-->+"]);
    const rust = "fn f<'a>(s: &'a str, v: Vec<u8>) -> bool {\n    let c = '<';\n    v.len() >= 3 && s != r\"a + b\"\n}\n";
    expect(sites(rust, "rust")).toEqual(["3:>=->>", "3:3->4", "3:&&->||", "3:!=->=="]);
    const py = 'def f(a, b):\n    """a < b"""\n    # a > b\n    return a > b and b == 0 or True\n';
    expect(sites(py, "python")).toEqual(["4:>->>=", "4:and->or", "4:==->!=", "4:0->1", "4:or->and", "4:True->False"]);
  });

  it("selects the same sites for the same seed", () => {
    const edits = discoverEdits("f", "a = 1 + 2 - 3 * 4 < 5 && 6 > 7 || 8 == 9\n", "go");
    expect(edits.length).toBe(17);
    const a = selectEdits(edits, 5, 7).map((e) => e.offset);
    expect(selectEdits(edits, 5, 7).map((e) => e.offset)).toEqual(a);
    expect(selectEdits(edits, 5, 8).map((e) => e.offset)).not.toEqual(a);
    expect([...a].sort((x, y) => x - y)).toEqual(a);
  });

  it("mutates sources only, never tests or declarations", () => {
    expect(["a.go", "a_test.go", "x.d.ts", "y.test.ts", "m.py", "test_m.py", "lib.rs", "z.mjs", "README.md"].map(languageOf))
      .toEqual(["go", undefined, undefined, undefined, "python", undefined, "rust", "ts", undefined]);
  });
});

let root: string;
const cli = (cwd: string, ...args: string[]) => {
  const r = spawnSync(process.execPath, ["--import", TSX, CLI, ...args], { cwd, encoding: "utf8", timeout: 600_000 });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
};
const digest = (dir: string) => createHash("sha256").update(candidateFiles(dir).map((f) => f + "\0" + readFileSync(join(dir, f), "utf8")).join("\0")).digest("hex");

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "rewa-mutate-"));
  const put = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  put("js-src/package.json", '{"name":"jssrc","version":"1.0.0","type":"module"}');
  put("js-src/src/api.js", "/**\n * @param {number} a\n * @param {number} b\n * @returns {number}\n */\nexport function add(a, b) {\n  return a + b;\n}\n");
  put("ts-port/src/api.ts", "export function add(a: number, b: number): number {\n  return a + b - 0;\n}\n");
  const git = (...a: string[]) => spawnSync("git", ["-c", "user.name=rewa", "-c", "user.email=rewa@example.test", "-c", "core.autocrlf=false", ...a], { cwd: join(root, "js-src"), encoding: "utf8" });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "fixture");
}, 60_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("rewa mutate", () => {
  it("kills value changes and reports the equivalent - 0 -> + 0 as a survivor through rewa check", () => {
    const unit = "src/api.js#add";
    const rec = cli(root, "record", "--pair", "javascript->typescript", "--unit", unit, "--repo", "js-src", "--runs-dir", "runs", "--budget", "12", "--approve");
    expect(rec.status, rec.err + rec.out).toBe(0);
    const trace = /trace: (.+\.trace)/.exec(rec.out + rec.err)![1].trim();
    const check = cli(root, "check", "--pair", "javascript->typescript", "--unit", unit, "--repo", "js-src", "--trace", trace, "--candidate", "ts-port", "--runs-dir", "check-runs", "--json");
    expect(check.status, check.out.slice(0, 1500)).toBe(0);
    const contract = JSON.parse(check.out).contract.file as string;
    const before = digest(join(root, "ts-port"));
    const m = cli(root, "mutate", "--candidate", "ts-port", "--contract", contract, "--json");
    expect(m.status, m.err.slice(-1500)).toBe(1);
    const r = JSON.parse(m.out);
    expect(r).toMatchObject({ schema: "rewa.mutate/1", gate: "check", decision: "failed", sites: 3, tested: 3, killed: 2, survived: 1 });
    expect(r.mutants.map((x: { description: string; status: string }) => `${x.description} ${x.status}`)).toEqual(["+ -> - killed", "- -> + survived", "0 -> 1 killed"]);
    expect(digest(join(root, "ts-port"))).toBe(before);
    const usage = cli(root, "mutate", "--candidate", "ts-port", "--contract", contract, "--suite", "escape");
    expect(usage.status).toBe(2);
  }, 600_000);

  it.skipIf(!go)("runs Go date review mutants on a copy of the bundled correct port", () => {
    const candidate = join(ROOT, "review", "date", "good");
    const before = digest(candidate);
    const m = cli(root, "mutate", "--candidate", candidate, "--suite", "date", "--limit", "2", "--json");
    expect([0, 1], m.err.slice(-1500)).toContain(m.status);
    const r = JSON.parse(m.out);
    expect(r).toMatchObject({ schema: "rewa.mutate/1", gate: "review", tested: 2, inconclusive: 0 });
    expect(r.killed + r.survived + r.invalid).toBe(2);
    expect(digest(candidate)).toBe(before);
  }, 600_000);
});
