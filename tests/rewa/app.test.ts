// `rewa app record | replay | verify` on tests/fixtures/app/mv: a Node mv
// tool, a correct port, a copy-instead-of-move port, a port with other
// output, an unstable source and a source that writes 300 files. The Go block
// compiles a correct and a copying Go port and replays both.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppUsageError, loadAppConfig } from "../../src/rewa/app/config.js";
import { recordApp } from "../../src/rewa/app/record.js";
import { verifyAppReceipt } from "../../src/rewa/app/receipt.js";
import { replayApp } from "../../src/rewa/app/replay.js";
import { findGo, requireToolchain } from "../helpers/toolchains.js";

const ROOT = join(__dirname, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "app", "mv");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const CLI = join(ROOT, "src", "rewa-cli.ts");

let work: string;
let runs: string;
let n = 0;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "rewa-app-test-"));
  runs = join(work, "runs");
});
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

/** A fresh copy of the fixture with a configuration; returns the configuration path. */
function project(config: Record<string, unknown>): string {
  const dir = join(work, "p" + ++n);
  cpSync(FIXTURE, dir, { recursive: true });
  const file = join(dir, "rewa.app.json");
  writeFileSync(file, JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.mjs"] }, fresh: ["data"], cases: "cases.jsonl", ...config }));
  return file;
}

const replay = (configPath: string) => replayApp({ configPath, runsDir: runs, runId: "r" + ++n });

describe("app record and replay (Node mv tool)", () => {
  it("fails a copy-instead-of-move port with a witness naming the file only the source removed", async () => {
    const config = project({ candidate: { run: ["node", "bad-copy.mjs"] } });
    const rec = await recordApp({ configPath: config });
    expect(rec).toMatchObject({ status: "complete", exitCode: 0, recorded: 1, total: 1 });
    const r = await replay(config);
    expect(r.decision).toBe("failed");
    expect(r.exitCode).toBe(1);
    expect(r.cases).toHaveLength(1);
    expect(r.cases[0].differences).toEqual([{ field: "removed", path: "data/in.txt", witness: "removed: data/in.txt (source) vs kept (candidate)" }]);
    const receipt = JSON.parse(readFileSync(r.receiptFile!, "utf8"));
    expect(receipt).toMatchObject({ schema: "rewa.app-receipt/1", decision: "failed", cases: { move: "failed" } });
    expect((await verifyAppReceipt(r.receiptFile!)).decision).toBe("failed");
  });

  it("passes the correct port, verifies its receipt by replaying it, and calls a flipped byte invalid", async () => {
    const config = project({ candidate: { run: ["node", "good-move.mjs"] } });
    expect((await recordApp({ configPath: config })).exitCode).toBe(0);
    const r = await replay(config);
    expect(r).toMatchObject({ decision: "passed", exitCode: 0, passed: 1, total: 1 });
    const v = await verifyAppReceipt(r.receiptFile!);
    expect(v).toMatchObject({ decision: "passed", exitCode: 0, rerun: { decision: "passed", passed: 1, total: 1 } });

    const text = readFileSync(r.receiptFile!, "utf8");
    const at = text.indexOf('"sha256": "') + '"sha256": "'.length;
    writeFileSync(r.receiptFile!, text.slice(0, at) + (text[at] === "0" ? "1" : "0") + text.slice(at + 1));
    const bad = await verifyAppReceipt(r.receiptFile!);
    expect(bad.decision).toBe("invalid");
    expect(bad.exitCode).toBe(4);
    expect(bad.invalid.map((f) => f.field)).toContain("seal");
  });

  it("accepts a command that names a folder and notices a change of a file in it", async () => {
    const config = project({ candidate: { run: ["node", "./port"] } });
    const port = join(config, "..", "port");
    mkdirSync(port);
    cpSync(join(FIXTURE, "good-move.mjs"), join(port, "main.mjs"));
    writeFileSync(join(port, "package.json"), JSON.stringify({ main: "main.mjs" }));
    expect((await recordApp({ configPath: config })).exitCode).toBe(0);
    const r = await replay(config);
    expect(r).toMatchObject({ decision: "passed", exitCode: 0 });
    expect((await verifyAppReceipt(r.receiptFile!)).decision).toBe("passed");
    writeFileSync(join(port, "main.mjs"), "\n// changed\n", { flag: "a" });
    expect((await verifyAppReceipt(r.receiptFile!)).invalid.map((f) => f.field)).toEqual(["candidate.files"]);
  });

  it("names the first stdout line that differs", async () => {
    const config = project({ candidate: { run: ["node", "bad-stdout.mjs"] } });
    await recordApp({ configPath: config });
    const r = await replay(config);
    expect(r.decision).toBe("failed");
    expect(r.cases[0].differences).toEqual([
      { field: "stdout", witness: 'stdout line 1: "moved data/in.txt -> data/out.txt" (source) vs "renamed data/in.txt to data/out.txt" (candidate)' },
    ]);
  });

  it("refuses an unstable source with exit 3 unless the timestamps normalizer makes it stable", async () => {
    const unstable = project({ source: { run: ["node", "nondeterministic.mjs"] }, candidate: { run: ["node", "nondeterministic.mjs"] } });
    const rec = await recordApp({ configPath: unstable });
    expect(rec.status).toBe("incomplete");
    expect(rec.exitCode).toBe(3);
    expect(rec.unstable).toHaveLength(1);
    expect(rec.unstable[0].witness).toMatch(/^stdout line 1: "moved at \d{13}" \(run 1\) vs "moved at \d{13}" \(run 2\)$/);
    expect(rec.unstable[0].hint).toBe('add "timestamps" to "normalize" in the configuration');
    const r = await replay(unstable);
    expect(r).toMatchObject({ decision: "incomplete", exitCode: 3 });
    expect(r.receiptFile).toBeUndefined();

    const stable = project({ source: { run: ["node", "nondeterministic.mjs"] }, candidate: { run: ["node", "nondeterministic.mjs"] }, normalize: ["timestamps"] });
    expect(await recordApp({ configPath: stable })).toMatchObject({ status: "complete", exitCode: 0 });
    expect((await replay(stable)).decision).toBe("passed");
  });

  it("fails a port that leaves out an empty folder, the start of a long stderr or one odd byte", async () => {
    const config = project({ source: { run: ["node", "source.mjs"] }, candidate: { run: ["node", "port.mjs"] } });
    const dir = join(config, "..");
    writeFileSync(join(dir, "cases.jsonl"), ["folder", "long", "byte"].map((name) => JSON.stringify({ name, args: [name] })).join("\n") + "\n");
    const program = (folder: string, start: string, byte: number): string =>
      `import { mkdirSync } from "node:fs";
const what = process.argv[2];
if (what === "folder") { ${folder} }
if (what === "long") process.stderr.write("${start}\\n" + "x".repeat(70000));
if (what === "byte") process.stderr.write(Buffer.from([${byte}, 65]));
`;
    writeFileSync(join(dir, "source.mjs"), program('mkdirSync("logs");', "disk full", 0xff));
    writeFileSync(join(dir, "port.mjs"), program("", "all is fine", 0xfe));
    expect(await recordApp({ configPath: config })).toMatchObject({ status: "complete", exitCode: 0 });
    const r = await replay(config);
    expect(r.exitCode).toBe(1);
    expect(r.cases.map((c) => c.differences[0]?.field)).toEqual(["written", "stderr", "stderr"]);
  });

  it("refuses a case that writes more files than the limit", async () => {
    const config = project({ source: { run: ["node", "many-files.mjs"] }, candidate: { run: ["node", "many-files.mjs"] } });
    const rec = await recordApp({ configPath: config });
    expect(rec.exitCode).toBe(3);
    expect(rec.refused).toEqual([{ case: "move", reason: "file effects exceed limits: 300 files changed, the limit is 200" }]);
  });

  it("calls a record stale when a fresh file changes after recording", async () => {
    const config = project({ candidate: { run: ["node", "good-move.mjs"] } });
    await recordApp({ configPath: config });
    writeFileSync(join(config, "..", "data", "in.txt"), "changed\n");
    const r = await replay(config);
    expect(r.decision).toBe("incomplete");
    expect(r.reason).toMatch(/^the record is stale/);
    expect(r.reason).toContain("run rewa app record --config rewa.app.json");
  });

  it("records again by itself when only the cases change, and keeps a record for each configuration of a folder", async () => {
    const config = project({ candidate: { run: ["node", "good-move.mjs"] } });
    const second = join(config, "..", "rewa.app.none.json");
    writeFileSync(second, readFileSync(config, "utf8").replace("cases.jsonl", "none.jsonl"));
    writeFileSync(join(config, "..", "none.jsonl"), '{"name":"none","args":[]}\n');
    for (const c of [config, second, config, second]) expect(await replay(c)).toMatchObject({ decision: "passed", total: 1 });
    expect(readdirSync(join(config, "..", ".rewa")).sort()).toEqual(["app-record", "app-record-none"]);
    writeFileSync(join(config, "..", "none.jsonl"), '{"name":"none","args":[]}\n{"name":"one","args":["data/in.txt"]}\n');
    expect(await replay(second)).toMatchObject({ decision: "passed", total: 2, passed: 2 });
  });

  it("compares an error and its message without the stack trace of the runtime", async () => {
    const config = project({ source: { run: ["node", "fails.mjs"] }, candidate: { run: ["node", "plain.mjs"] }, fresh: [], cases: "fails.jsonl" });
    const dir = join(config, "..");
    writeFileSync(join(dir, "fails.mjs"), "console.log(new Error('Unsupported source ' + process.argv[2]));\nprocess.exitCode = 1;\n");
    writeFileSync(join(dir, "plain.mjs"), "console.log('Error: Unsupported source ' + process.argv[2]);\nprocess.exitCode = 1;\n");
    writeFileSync(join(dir, "fails.jsonl"), '{"name":"bad","args":["a.txt"]}\n');
    expect(await replay(config)).toMatchObject({ decision: "passed", traced: ["bad"] });
    writeFileSync(join(dir, "plain.mjs"), "console.log('Error: unsupported source ' + process.argv[2]);\nprocess.exitCode = 1;\n");
    expect((await replay(config)).decision).toBe("failed");
  });

  it("rejects fresh folders and cases outside the configuration folder", () => {
    const config = project({ candidate: { run: ["node", "good-move.mjs"] }, fresh: ["../p1/data"] });
    expect(() => loadAppConfig(config)).toThrow(AppUsageError);
    expect(() => loadAppConfig(config)).toThrow(/outside the configuration folder/);
  });

  it("prints a bounded summary and the documented exit codes through the CLI", () => {
    const config = project({ candidate: { run: ["node", "bad-copy.mjs"] } });
    const cli = (...args: string[]) => spawnSync(process.execPath, ["--import", TSX, CLI, ...args], { cwd: work, encoding: "utf8", timeout: 120_000 });
    const rec = cli("app", "record", "--config", config);
    expect(rec.status, rec.stderr).toBe(0);
    expect(rec.stdout).toMatch(/^REWA app record {3}COMPLETE {3}1\/1 cases recorded/);
    const rep = cli("app", "replay", "--config", config, "--runs-dir", runs);
    expect(rep.status, rep.stderr).toBe(1);
    expect(Buffer.byteLength(rep.stdout)).toBeLessThanOrEqual(1024);
    expect(rep.stdout).toContain("move   removed: data/in.txt (source) vs kept (candidate)");
    const usage = cli("app", "replay", "--config", join(work, "missing.json"));
    expect(usage.status).toBe(2);
    const none = cli("app", "replay");
    expect([none.status, none.stderr]).toEqual([2, expect.stringMatching(/there is no rewa\.app\.json in this folder\. Write one, for example:\n {2}\{"schema":"rewa\.app\/1".*\nOr name another file with --config <file>/)]);
  });
});

const GOOD_GO = `package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "usage: mvtool <src> <dst>")
		os.Exit(2)
	}
	if err := os.Rename(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println("moved " + os.Args[1] + " -> " + os.Args[2])
}
`;

const BAD_GO = `package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) < 3 {
		fmt.Fprintln(os.Stderr, "usage: mvtool <src> <dst>")
		os.Exit(2)
	}
	b, err := os.ReadFile(os.Args[1])
	if err == nil {
		err = os.WriteFile(os.Args[2], b, 0o644)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println("moved " + os.Args[1] + " -> " + os.Args[2])
}
`;

describe("app replay of compiled Go ports", () => {
  let go = "go";
  requireToolchain(() => {
    go = findGo();
  });

  for (const [name, source, decision] of [["good", GOOD_GO, "passed"], ["bad", BAD_GO, "failed"]] as const) {
    it(`builds the ${name} Go port once and ${decision === "passed" ? "passes" : "fails"} it`, async () => {
      const exe = process.platform === "win32" ? "mvtool.exe" : "mvtool";
      const config = project({ candidate: { build: [go, "build", "-o", exe, "."], run: [`port/${exe}`] } });
      const port = join(config, "..", "port");
      mkdirSync(port);
      writeFileSync(join(port, "go.mod"), "module mvtool\n\ngo 1.21\n");
      writeFileSync(join(port, "main.go"), source);
      // The build runs in the configuration folder; point it at the port.
      const cfg = JSON.parse(readFileSync(config, "utf8"));
      cfg.candidate.build = [go, "build", "-C", "port", "-o", exe, "."];
      writeFileSync(config, JSON.stringify(cfg));
      await recordApp({ configPath: config });
      const r = await replay(config);
      expect(r.build?.ok, r.build?.output).toBe(true);
      expect(r.decision).toBe(decision);
      if (decision === "failed") expect(r.cases[0].differences.map((d) => d.witness)).toEqual(["removed: data/in.txt (source) vs kept (candidate)"]);
    }, 180_000);
  }

  it("starts a port that was built without .exe, and both sides have one time zone", async () => {
    const config = project({ source: { run: ["node", "zone.mjs"] }, candidate: { build: [go, "build", "-C", "port", "-o", "zone", "."], run: ["./port/zone"] }, fresh: [], cases: "zone.jsonl" });
    const dir = join(config, "..");
    writeFileSync(join(dir, "zone.mjs"), "console.log(-new Date(Number(process.argv[2]) * 1000).getTimezoneOffset() * 60 || 0);\n");
    writeFileSync(join(dir, "zone.jsonl"), '{"name":"winter","args":["1767225600"]}\n{"name":"summer","args":["1782864000"]}\n');
    mkdirSync(join(dir, "port"));
    writeFileSync(join(dir, "port", "go.mod"), "module zone\n\ngo 1.21\n");
    writeFileSync(join(dir, "port", "main.go"), `package main

import (
	"fmt"
	"os"
	"strconv"
	"time"
)

func main() {
	at, _ := strconv.ParseInt(os.Args[1], 10, 64)
	_, offset := time.Unix(at, 0).Zone()
	fmt.Println(offset)
}
`);
    const r = await replay(config);
    expect(r.build?.ok, r.build?.output).toBe(true);
    expect(r).toMatchObject({ decision: "passed", total: 2 });
    expect((await verifyAppReceipt(r.receiptFile!)).decision).toBe("passed");
  }, 180_000);
});
