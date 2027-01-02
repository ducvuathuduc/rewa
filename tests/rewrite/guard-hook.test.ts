// `rewa rewrite guard --hook`: allow or deny a write of an agent's file tool.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalPath, guardDecision, guardHook, insidePath } from "../../src/rewrite/guard-hook.js";
import { CliStop } from "../../src/toolkit-cli/shared.js";
import { project } from "./project.js";
import { context } from "./run.js";

const made: string[] = [];
afterEach(() => {
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

const PLAN = {
  schema: "rewa.rewrite/1",
  to: "rust",
  out: "rust",
  name: "shop",
  unread: [],
  parts: [],
  packages: [
    { id: "round", part: "code", files: [{ path: "money/round.ts", lines: 10, to: "rust/src/money/round.rs" }] },
    { id: "cart", part: "code", files: [{ path: "cart/sum.ts", lines: 10, to: "rust/src/cart/sum.rs" }] },
  ],
};

/** A project with an open rewrite and the given extra files. */
function guardRoot(files: Record<string, string> = {}): string {
  const root = project({
    ".rewa/rewrite/plan.json": JSON.stringify(PLAN),
    ".rewa/rewrite/state.json": "{}",
    "money/round.ts": "export const round = (x: number) => Math.round(x);\n",
    "cart/sum.ts": "export const sum = (a: number, b: number) => a + b;\n",
    "rust/Cargo.toml": '[package]\nname = "shop"\n',
    "rust/src/money/round.rs": "pub fn round(x: f64) -> f64 { x.round() }\n",
    "rust/src/cart/sum.rs": "pub fn sum(a: f64, b: f64) -> f64 { a + b }\n",
    ...files,
  });
  made.push(root);
  return root;
}

const write = (root: string, file: string, more: object = {}): object => ({ cwd: root, tool_name: "Write", tool_input: { file_path: file }, ...more });
const verdict = (root: string, file: string, env: NodeJS.ProcessEnv = {}, more: object = {}): ReturnType<typeof guardDecision> =>
  guardDecision({ cwd: root, tool_name: "Write", tool_input: { file_path: file }, ...more }, env, root);

describe("the guard hook", () => {
  it("allows every write when no rewrite is open", () => {
    const root = mkdtempSync(join(tmpdir(), "rewa-guard-none-"));
    made.push(root);
    expect(guardDecision(write(root, join(root, "anything.txt")), {}, root)).toEqual({ allow: true });
    expect(guardDecision(write(root, join(root, ".rewa/rewrite/plan.json")), {}, root)).toEqual({ allow: true });
    expect(guardDecision(write(root, join(root, "..", "outside.txt")), {}, root)).toEqual({ allow: true });
  });

  it("allows a write inside the port folder, also to a new file when no package is named", () => {
    const root = guardRoot();
    expect(verdict(root, "rust/src/money/round.rs")).toEqual({ allow: true });
    expect(verdict(root, join(root, "rust/src/money/round.rs"))).toEqual({ allow: true });
    expect(verdict(root, "rust/src/extra/new.rs")).toEqual({ allow: true });
    // Without a package name the other package and the manifest are not checked.
    expect(verdict(root, "rust/src/cart/sum.rs")).toEqual({ allow: true });
    expect(verdict(root, "rust/Cargo.toml")).toEqual({ allow: true });
  });

  it("denies a write outside the port folder", () => {
    const root = guardRoot();
    const v = verdict(root, join(root, "..", "elsewhere.txt"));
    expect(v).toMatchObject({ allow: false, rule: "outside-port" });
    if (v.allow) return;
    expect(v.message).toContain("outside-port");
    expect(v.message).toContain('"rust"');
    expect(v.message).not.toContain("\n");
  });

  it("denies a write into the original tree", () => {
    const root = guardRoot();
    for (const file of ["money/round.ts", "cart/sum.ts", "package.json", ".gitignore"]) {
      const v = verdict(root, file);
      expect(v, file).toMatchObject({ allow: false, rule: "original" });
      if (v.allow) continue;
      expect(v.message, file).toContain("original");
      expect(v.message, file).toContain('"rust"');
      expect(v.message, file).not.toContain("\n");
    }
  });

  it("denies a write into REWA state, the reports, the record files and the cases", () => {
    const root = guardRoot({
      "rewa.app.json": JSON.stringify({ schema: "rewa.app/1", source: { run: ["node", "cli.js"] }, cases: "tried/cases.js" }),
      "tried/cases.js": "// cases\n",
    });
    const paths = [
      ".rewa/rewrite/plan.json",
      ".rewa/rewrite/state.json",
      ".rewa/rewrite/good/round/x.rs",
      ".rewa/rewrite/history/round/1/meta.json",
      ".rewa/rewrite/notes.md",
      ".rewa/rewrite/skipped.json",
      ".rewa/rewrite/known.json",
      ".rewa/rewrite/report.md",
      ".rewa/rewrite/report.json",
      ".rewa/rewrite/checks/round/report.md",
      ".rewa/rewrite/original.json",
      ".rewa/app-record/record.json",
      "rewa.app.json",
      "cases.jsonl",
      "requests.jsonl",
      "flows.json",
      "tried/cases.js",
      "rust/cases.jsonl",
      "rust/rewa.http.json",
    ];
    for (const file of paths) {
      const v = verdict(root, file);
      expect(v, file).toMatchObject({ allow: false, rule: "rewrite-state" });
      if (v.allow) continue;
      expect(v.message, file).toContain("rewrite-state");
      expect(v.message, file).toContain('"rust"');
      expect(v.message, file).not.toContain("\n");
    }
  });

  it("keeps a named writer inside its own package", () => {
    const root = guardRoot();
    const env = { REWA_PART: "round" };
    expect(verdict(root, "rust/src/money/round.rs", env)).toEqual({ allow: true });
    expect(verdict(root, "rust/src/money/round_extra.rs", env)).toEqual({ allow: true });
    for (const file of ["rust/src/cart/sum.rs", "rust/Cargo.toml", "rust/src/other.rs"]) {
      const v = verdict(root, file, env);
      expect(v, file).toMatchObject({ allow: false, rule: "other-package" });
      if (v.allow) continue;
      expect(v.message, file).toContain("other-package");
      expect(v.message, file).toContain('"rust"');
      expect(v.message, file).not.toContain("\n");
    }
    expect(guardDecision(write(root, "rust/src/cart/sum.rs", { part: "cart" }), {}, root)).toEqual({ allow: true });
    expect(guardDecision(write(root, "rust/src/cart/sum.rs", { package: "round" }), {}, root)).toMatchObject({ allow: false, rule: "other-package" });
    expect(verdict(root, "rust/src/money/round.rs", { REWA_PART: "nope" })).toMatchObject({ allow: false, rule: "other-package" });
  });

  it("lets the writer of an outline write its declarations", () => {
    const root = project({
      ".rewa/rewrite/plan.json": JSON.stringify({
        ...PLAN,
        packages: [
          { id: "big", part: "outline", files: [{ path: "big.ts", lines: 10, to: "rust/src/big.rs" }] },
          { id: "big-body", part: "code", files: [{ path: "big.ts", lines: 10, to: "rust/src/big.rs" }] },
        ],
      }),
    });
    made.push(root);
    expect(verdict(root, "rust/src/big.rs", { REWA_PART: "big" })).toEqual({ allow: true });
    expect(verdict(root, "rust/src/big.rs", { REWA_PART: "big-body" })).toEqual({ allow: true });
  });

  it("resolves .. and links before deciding", () => {
    const root = guardRoot();
    expect(verdict(root, "rust/../money/round.ts")).toMatchObject({ allow: false, rule: "original" });
    expect(verdict(root, "rust/src/../../money/round.ts")).toMatchObject({ allow: false, rule: "original" });
    mkdirSync(join(root, "rust"), { recursive: true });
    const kind = process.platform === "win32" ? "junction" : "dir";
    symlinkSync(join(root, "money"), join(root, "rust", "escape"), kind);
    expect(verdict(root, "rust/escape/round.ts")).toMatchObject({ allow: false, rule: "original" });
    const outside = mkdtempSync(join(tmpdir(), "rewa-guard-out-"));
    made.push(outside);
    symlinkSync(outside, join(root, "rust", "out"), kind);
    expect(verdict(root, "rust/out/x.rs")).toMatchObject({ allow: false, rule: "outside-port" });
  });

  it("treats trailing dots, spaces, letter case and streams as the same file on every system", () => {
    const root = guardRoot();
    expect(verdict(root, "rust/src/money/round.rs.")).toEqual({ allow: true });
    expect(verdict(root, "rust/src/money/round.rs:stream")).toEqual({ allow: true });
    expect(verdict(root, "rust/.. /money/round.ts")).toMatchObject({ allow: false });
    expect(verdict(root, "rust/../money/round.ts::$DATA")).toMatchObject({ allow: false, rule: "original" });
    expect(verdict(root, "RUST/../money/round.ts")).toMatchObject({ allow: false });
    expect(verdict(root, "rust/...")).toMatchObject({ allow: false, rule: "invalid-path" });
    expect(guardDecision({ cwd: root, tool_name: "Write", tool_input: {} }, {}, root)).toMatchObject({ allow: false, rule: "invalid-path" });
  });

  it("checks every path of an apply_patch payload and the other write tools", () => {
    const root = guardRoot();
    const patch = (body: string) => guardDecision({ cwd: root, tool_name: "apply_patch", tool_input: body }, {}, root);
    expect(patch("*** Begin Patch\n*** Update File: rust/src/money/round.rs\n@@\n*** End Patch")).toEqual({ allow: true });
    expect(patch("*** Begin Patch\n*** Update File: money/round.ts\n@@\n*** End Patch")).toMatchObject({ allow: false, rule: "original" });
    expect(patch("*** Begin Patch\n*** Update File: rust/src/money/round.rs\n*** Move to: money/round.ts\n*** End Patch")).toMatchObject({ allow: false, rule: "original" });
    expect(patch("*** Begin Patch\n*** Add File: rust/src/money/new.rs\n+x\n*** Delete File: rust/src/cart/sum.rs\n*** End Patch")).toEqual({ allow: true });
    expect(guardDecision({ cwd: root, tool_name: "apply_patch", tool_input: { patch: "*** Add File: ../outside.txt\n+x\n" } }, {}, root)).toMatchObject({ allow: false, rule: "outside-port" });
    expect(guardDecision({ cwd: root, tool_name: "MultiEdit", tool_input: { file_path: "rust/src/money/round.rs", edits: [] } }, {}, root)).toEqual({ allow: true });
    expect(guardDecision({ cwd: root, tool_name: "Edit", tool_input: { file_path: "money/round.ts" } }, {}, root)).toMatchObject({ allow: false, rule: "original" });
    expect(guardDecision({ cwd: root, tool_name: "Read", tool_input: { file_path: "money/round.ts" } }, {}, root)).toEqual({ allow: true });
  });

  it("answers the hook with exit 2 and one line on stderr for a deny, and nothing for an allow", async () => {
    const root = guardRoot();
    const ctx = context(root);
    const allowed = await guardHook({ hook: true }, ctx, Readable.from([JSON.stringify(write(root, "rust/src/money/round.rs"))]));
    expect(allowed.exitCode).toBe(0);
    expect(allowed.text).toBe("");
    let error: unknown;
    try {
      await guardHook({ hook: true }, ctx, Readable.from([JSON.stringify(write(root, "money/round.ts"))]));
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(CliStop);
    expect((error as CliStop).exitCode).toBe(2);
    expect((error as CliStop).message).toContain("original");
    expect((error as CliStop).message).toContain('"rust"');
    expect((error as CliStop).message).not.toContain("\n");
    await expect(guardHook({}, ctx, Readable.from(["{}"]))).rejects.toMatchObject({ exitCode: 2 });
  });

  it("runs from the command line with the payload on standard input", () => {
    const root = guardRoot();
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
    const cli = join(import.meta.dirname, "../../src/rewa-cli.ts");
    const run = (payload: object) =>
      spawnSync(process.execPath, ["--import", tsx, cli, "rewrite", "guard", "--hook"], { cwd: root, input: JSON.stringify(payload), encoding: "utf8" });
    const allowed = run(write(root, "rust/src/money/round.rs"));
    expect([allowed.status, allowed.stdout, allowed.stderr]).toEqual([0, "", ""]);
    const denied = run(write(root, "money/round.ts"));
    expect(denied.status).toBe(2);
    expect(denied.stdout).toBe("");
    expect(denied.stderr.trimEnd().split("\n")).toHaveLength(1);
    expect(denied.stderr).toContain("original");
    expect(denied.stderr).toContain('"rust"');
  });
});

describe("path tricks on Windows-style and POSIX-style paths", () => {
  const win = (p: string): string | undefined => canonicalPath(p, "C:\\Work\\Shop", true, true);
  const posix = (p: string): string | undefined => canonicalPath(p, "/work/shop", false, false);

  it("resolves .. segments in both styles", () => {
    expect(win("C:\\Work\\Shop\\rust\\..\\money\\round.ts")).toBe("C:/Work/Shop/money/round.ts");
    expect(win("rust\\src\\..\\..\\money\\round.ts")).toBe("C:/Work/Shop/money/round.ts");
    expect(insidePath("C:/Work/Shop/rust", win("C:\\Work\\Shop\\rust\\src\\a.rs")!, true)).toBe(true);
    expect(insidePath("C:/Work/Shop/rust", win("C:\\Work\\Shop\\rust\\..\\money\\round.ts")!, true)).toBe(false);
    expect(posix("/work/shop/rust/../money/round.ts")).toBe("/work/shop/money/round.ts");
    expect(posix("/work/shop/rust/src/../src/a.rs")).toBe("/work/shop/rust/src/a.rs");
    expect(insidePath("/work/shop/rust", posix("/work/shop/rust/src/../src/a.rs")!, false)).toBe(true);
    expect(insidePath("/work/shop/rust", posix("/work/shop/rust/../money/round.ts")!, false)).toBe(false);
  });

  it("strips trailing dots and spaces as Windows opens them", () => {
    expect(win("C:\\Work\\Shop\\rust\\src\\a.rs.")).toBe("C:/Work/Shop/rust/src/a.rs");
    expect(win("C:\\Work\\Shop\\rust\\src\\a.rs   ")).toBe("C:/Work/Shop/rust/src/a.rs");
    expect(win("C:\\Work\\Shop\\rust\\.. \\money\\round.ts")).toBe("C:/Work/Shop/money/round.ts");
    expect(win("C:\\Work\\Shop\\rust\\src\\a.rs. . ")).toBe("C:/Work/Shop/rust/src/a.rs");
    // On POSIX a trailing dot is part of the name, and still inside the port.
    expect(posix("/work/shop/rust/src/a.rs.")).toBe("/work/shop/rust/src/a.rs.");
    expect(insidePath("/work/shop/rust", posix("/work/shop/rust/src/a.rs.")!, false)).toBe(true);
    // The Windows reading of the same path leaves the port.
    expect(canonicalPath("/work/shop/rust/.. /money/round.ts", "/work/shop", true, true)).toBe("/work/shop/money/round.ts");
  });

  it("folds letter case only where Windows does", () => {
    expect(insidePath("C:/Work/Shop/rust", "C:/WORK/SHOP/RUST/src/a.rs", true)).toBe(true);
    expect(insidePath("C:/Work/Shop/rust", "C:/WORK/SHOP/RUST/src/a.rs", false)).toBe(false);
    expect(insidePath("/work/shop/rust", "/work/shop/RUST/src/a.rs", false)).toBe(false);
    expect(insidePath("/work/shop/rust", "/work/shop/rust/src/a.rs", false)).toBe(true);
  });

  it("strips NTFS streams and refuses names Windows would rewrite", () => {
    expect(win("C:\\Work\\Shop\\rust\\src\\a.rs:stream")).toBe("C:/Work/Shop/rust/src/a.rs");
    expect(win("C:\\Work\\Shop\\rust\\src\\a.rs::$DATA")).toBe("C:/Work/Shop/rust/src/a.rs");
    expect(win("C:\\Work\\Shop\\rust\\..\\money\\round.ts:stream")).toBe("C:/Work/Shop/money/round.ts");
    expect(win("C:\\Work\\Shop\\rust\\...")).toBeUndefined();
    expect(win("C:foo")).toBeUndefined();
    expect(canonicalPath("\\\\server\\share\\rust\\a.rs", "C:\\Work", true, true)).toBe("//server/share/rust/a.rs");
  });
});
