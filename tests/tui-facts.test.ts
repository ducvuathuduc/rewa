// What the home screen says about a folder, and how it starts other processes:
// real folders and real processes, started from the source as in development.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { startScreen } from "../src/toolkit-cli/help.js";
import type { Facts } from "../src/tui/commands.js";
import { folderFacts } from "../src/tui/facts-main.js";
import { shortFolder } from "../src/tui/home.js";
import { factsOf, script } from "../src/tui/facts.js";

const ROOT = join(__dirname, "..");
const TSX = pathToFileURL(createRequire(join(ROOT, "package.json")).resolve("tsx")).href;
const START = pathToFileURL(join(ROOT, "src", "tui", "start.ts")).href;
const work = mkdtempSync(join(tmpdir(), "rewa-tui-"));
afterAll(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

let folders = 0;
/** A new folder with these files; their text does not matter where only the name counts. */
function folder(...files: (string | [string, string])[]): string {
  const dir = join(work, `f${folders++}`);
  mkdirSync(dir);
  for (const f of files) {
    const [name, text] = typeof f === "string" ? [f, ""] : f;
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return dir;
}
const nothing = { languages: [], ports: [], configs: [] };

describe("what a folder holds", () => {
  it("names the language, the ports, the configurations and the open rewrite", () => {
    const dir = folder(
      "package.json", "src/cart.js", "src/price.js", "src/tax.js", "test/cart.test.js", "tools/gen.py", "rewa.app.json",
      "engine/Cargo.toml", "engine/src/lib.rs", "engine/src/sum.rs", "go-port/go.mod", "go-port/cart.go",
      "node_modules/x/a.ts", "node_modules/x/b.ts", "dist/cart.ts", ".cache/c.ts",
      [".rewa/rewrite/plan.json", JSON.stringify({ to: "go", out: "go-port" })],
    );
    expect(folderFacts(dir)).toEqual({
      holds: "JavaScript package, 4 files, and 2 in Rust",
      languages: [{ id: "javascript", name: "JavaScript" }, { id: "rust", name: "Rust" }, { id: "python", name: "Python" }],
      // Nobody said that the engine is a port, but a person can choose it.
      ports: [{ folder: "go-port", language: "Go" }, { folder: "engine", language: "Rust", maybe: true }],
      configs: ["rewa.app.json"],
      open: "Go",
    });
  });

  it("believes a manifest more than a number of files", () => {
    expect(folderFacts(folder("Cargo.toml", "src/lib.rs", "docs/a.py", "docs/b.py", "docs/c.py"))).toMatchObject({ holds: "Rust crate, 1 file, and 3 in Python" });
    expect(folderFacts(folder("go.mod", "main.go", "a.js"))).toMatchObject({ holds: "Go module, 1 file, and 1 in JavaScript" });
    expect(folderFacts(folder("package.json", "tsconfig.json", "src/a.ts", "src/b.d.ts", "vitest.config.js"))).toMatchObject({ holds: "TypeScript package, 1 file", languages: [{ id: "typescript" }] });
  });

  it("takes the most used of the languages that the manifests name", () => {
    const said = (...files: string[]): string => folderFacts(folder(...files)).holds!.split(",")[0]!;
    // A tool of the documentation, and a tool of the team.
    expect(said("package.json", "requirements.txt", "docs/conf.py", "src/a.js", "src/b.js")).toBe("JavaScript package");
    expect(said("go.mod", "package.json", "main.go", "cmd/run.go", "hooks.js")).toBe("Go module");
    // Without a tsconfig at the root most of the files decide between the two.
    expect(said("package.json", "packages/a/tsconfig.json", "packages/a/x.ts", "packages/a/y.ts", "setup.js")).toBe("TypeScript package");
    expect(said("package.json", "tsconfig.json", "src/a.ts", "examples/a.js", "examples/b.js")).toBe("TypeScript package");
    // Every crate of a workspace has a manifest of its own.
    expect(said("Cargo.toml", "core/Cargo.toml", "core/src/lib.rs", "cli/Cargo.toml", "cli/src/main.rs", "scripts/a.py", "scripts/b.py", "scripts/c.py")).toBe("Rust crate");
    // A manifest without any code says nothing.
    expect(said("go.mod", "a.py")).toBe("Python project");
  });

  it("takes a folder in the language of the project for a part of it, not for a port", () => {
    expect(folderFacts(folder("package.json", "packages/a/package.json", "packages/a/x.js", "port/y.js"))).toMatchObject({ holds: "JavaScript package, 2 files", ports: [] });
  });

  it("knows a port by its name, by the name of a language and by its manifest", () => {
    const at = (...files: string[]): Facts["ports"] => folderFacts(folder("a.py", "b.py", ...files)).ports;
    expect(at("my-port/x.go")).toEqual([{ folder: "my-port", language: "Go" }]);
    expect(at("rewrite.v2/x.rs")).toEqual([{ folder: "rewrite.v2", language: "Rust" }]);
    expect(at("Rust/x.rs")).toEqual([{ folder: "Rust", language: "Rust" }]);
    expect(at("server/go.mod", "server/x.go")).toEqual([{ folder: "server", language: "Go", maybe: true }]);
    expect(at("web/package.json", "web/x.js", "web/y.js", "web/z.go")).toEqual([{ folder: "web", language: "JavaScript", maybe: true }]);
    expect(at("support/x.go")).toEqual([]);
  });

  it("puts the port that is being written first", () => {
    const dir = folder("a.py", "go/a.go", "new/a.rs", [".rewa/rewrite/plan.json", JSON.stringify({ to: "rust", out: "new" })]);
    expect(folderFacts(dir)).toMatchObject({ ports: [{ folder: "new" }, { folder: "go" }], open: "Rust" });
  });

  it("has a word for a folder of ports, an empty one, one that is not there, the home folder and a whole disk", () => {
    expect(folderFacts(folder("python/a.py", "python/b.py", "go/a.go"))).toMatchObject({ holds: "Python project, 2 files", ports: [{ folder: "go", language: "Go" }] });
    expect(folderFacts(folder("back/go.mod", "back/a.go", "back/b.go", "front/package.json", "front/tsconfig.json", "front/a.ts"))).toMatchObject({ holds: "Go project, 2 files, and 1 in TypeScript", ports: [{ folder: "front", maybe: true }] });
    expect(folderFacts(folder())).toEqual({ holds: "No source code here. Start REWA in the folder of a project.", ...nothing });
    expect(folderFacts(join(work, "not-there"))).toEqual({ holds: "No source code here. Start REWA in the folder of a project.", ...nothing });
    const home = folder("a.js");
    expect(folderFacts(home, home)).toEqual({ holds: "Not a project. Start REWA in the folder of one.", ...nothing });
    expect(folderFacts(parse(work).root, home)).toEqual({ holds: "Not a project. Start REWA in the folder of one.", ...nothing });
  });

  it("goes on without a plan it cannot read", () => {
    for (const plan of ["", "{", "null", "[]", '{"to":3}']) expect(folderFacts(folder("a.js", [".rewa/rewrite/plan.json", plan])).open).toBeUndefined();
  });
});

describe("other processes", () => {
  const flags = [...process.execArgv];
  // The test itself does not run under tsx, so a script it starts has to be told.
  beforeEach(() => void process.execArgv.splice(0, Infinity, "--import", TSX));
  afterEach(() => void process.execArgv.splice(0, Infinity, ...flags));

  /** Everything that is told until the source has no more to say. */
  const asked = (source: ReturnType<typeof factsOf>, again: boolean): Promise<Facts[]> =>
    new Promise((done) => {
      const parts: Facts[] = [];
      source((part) => {
        if (part.over) done(parts);
        else parts.push(part);
      }, again);
    });

  it("are started as this one was", () => {
    expect(script("./facts-main", "file:///C:/x/dist/tui/facts.js").at(-1)).toMatch(/[\\/]dist[\\/]tui[\\/]facts-main\.js$/);
    expect(script("../rewa-cli").slice(0, 2)).toEqual(["--import", TSX]);
    expect(script("../rewa-cli").at(-1)).toBe(join(ROOT, "src", "rewa-cli.ts"));
  });

  it("tell what the folder holds first, then which tools work, and that only once", async () => {
    const source = factsOf(folder("package.json", "a.js"), process.env);
    const [first, second, ...more] = await asked(source, false);
    expect(first).toMatchObject({ holds: "JavaScript package, 1 file" });
    expect(first!.pairs).toContain("javascript->go");
    expect(first!.known).toContainEqual({ id: "rust", name: "Rust" });
    expect(first!.ready).toBeUndefined();
    // Node runs this test, so it works.
    expect(second!.ready).toContain("javascript");
    expect(more).toEqual([]);
    const again = await asked(source, true);
    expect(again).toHaveLength(1);
    expect(again[0]!.holds).toBe("JavaScript package, 1 file");
  });

  it("say that nothing will come when they cannot start, and nothing at all once they were stopped", async () => {
    const told: Facts[] = [];
    factsOf(work, process.env)((part) => told.push(part), false)();
    process.execArgv.splice(0, Infinity, "--no-such-flag");
    expect(await asked(factsOf(work, process.env), false)).toEqual([]);
    expect(told).toEqual([]);
  });

  const runner = join(work, "run.mjs");
  writeFileSync(runner, `import { runApart, startHome } from ${JSON.stringify(START)};
const [what, ...argv] = process.argv.slice(2);
if (what === "home") process.exitCode = await startHome();
else {
  const stop = new AbortController();
  if (what === "stopped") stop.abort();
  if (what === "stop") process.once("message", () => stop.abort());
  console.log(\`code \${await runApart(argv, stop.signal)}\`);
  process.exit(0);
}
`);
  const run = (...words: string[]): string => {
    const r = spawnSync(process.execPath, ["--import", TSX, runner, ...words], { cwd: work, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
    expect(r.stderr === "" || words[1] === "nonsense" ? "" : r.stderr).toBe("");
    return r.stdout;
  };

  it("run a command of REWA on this terminal and give its exit code", () => {
    expect(run("run", "--version")).toMatch(/\d+\.\d+\.\d+[\s\S]*code 0\n$/);
    expect(run("run", "nonsense")).toMatch(/code 2\n$/);
    expect(run("stopped", "--version")).toBe("code 130\n");
  });

  it("end soon after Ctrl+C, also a command that does not listen", async () => {
    // The MCP server waits for messages until its input ends, and here it does not end.
    const child = spawn(process.execPath, ["--import", TSX, runner, "stop", "mcp"], { cwd: work, stdio: ["pipe", "pipe", "ignore", "ipc"] });
    let out = "";
    child.stdout!.on("data", (d: Buffer) => (out += d.toString()));
    const ended = new Promise((done) => child.once("close", done));
    await new Promise((done) => setTimeout(done, 1_500));
    expect(out).toBe("");
    const pressed = performance.now();
    child.send("stop");
    await ended;
    expect(out).toMatch(/^code [1-9]\d*\n$/);
    expect(performance.now() - pressed).toBeLessThan(6_000);
  });

  it("print the start text when there is no terminal", () => {
    expect(run("home")).toBe(startScreen((_, text) => text, { folder: shortFolder(work, homedir()), facts: folderFacts(work) }));
  });

  it("end without an error when nobody reads that text", async () => {
    const child = spawn(process.execPath, ["--import", TSX, runner, "home"], { cwd: work, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.destroy();
    let err = "";
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    expect([await new Promise((done) => child.once("close", done)), err]).toEqual([0, ""]);
  });
});

describe("the report of the last run", () => {
  it("is named when .rewa/last/report.json is here", () => {
    expect(folderFacts(folder("a.js", ".rewa/last/report.json"))).toMatchObject({ report: ".rewa/last/report.json" });
    expect(folderFacts(folder("a.js")).report).toBeUndefined();
  });
});
