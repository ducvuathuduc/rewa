// `rewrite patch`: the port as a unified diff and a description for a person to apply.

import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HOME } from "../../src/rewrite/state.js";
import { opened } from "./run.js";

const ROUND = "rust/src/money/round.rs";

describe("patch", () => {
  it("writes every text file as a new file diff, lists binary files in the description, and names the verdict", async () => {
    const at = await opened("shop");
    at.write(ROUND, "// round\n");
    at.write("rust/Cargo.toml", "[package]\nname = \"shop\"\n");
    writeFileSync(join(at.root, "rust/picture.bin"), Buffer.from([0, 1, 2, 3]));

    const first = await at.rewa("patch");
    expect(first.exitCode, first.text).toBe(0);
    const patch = at.read(`${HOME}/port.patch`);
    const body = at.read(`${HOME}/port.pr.md`);
    expect(patch).toContain("diff --git a/rust/src/money/round.rs b/rust/src/money/round.rs");
    expect(patch).toContain("new file mode 100644");
    expect(patch).toContain("+// round\n");
    expect(patch).not.toContain("picture.bin");
    expect(body).toContain("Target language: Rust");
    expect(body).toContain("Files: 3 (2 in the patch, 1 binary)");
    expect(body).toContain("Last whole-port verdict: none yet");
    expect(body).toContain("picture.bin");
    expect(body.trimEnd().split("\n").at(-1)).toContain("A person applies this patch");
    expect((first.json as { verdict: unknown }).verdict).toBeNull();

    at.write(`${HOME}/report.json`, `${JSON.stringify({ decision: "passed" })}\n`);
    const second = await at.rewa("patch");
    expect(second.exitCode, second.text).toBe(0);
    expect(at.read(`${HOME}/port.pr.md`)).toContain("Last whole-port verdict: passed");
    expect((second.json as { verdict: unknown }).verdict).toBe("passed");
  });

  it("makes a patch that git apply accepts", async () => {
    const at = await opened("shop");
    at.write(ROUND, "// round\n");
    at.write("rust/Cargo.toml", "[package]\nname = \"shop\"\n");
    expect((await at.rewa("patch")).exitCode).toBe(0);
    const clean = mkdtempSync(join(tmpdir(), "rewa-apply-"));
    try {
      copyFileSync(join(at.root, HOME, "port.patch"), join(clean, "port.patch"));
      const check = spawnSync("git", ["apply", "--check", "port.patch"], { cwd: clean, encoding: "utf8" });
      if (check.error !== undefined) return;
      expect(check.status, check.stderr).toBe(0);
      const applied = spawnSync("git", ["apply", "port.patch"], { cwd: clean, encoding: "utf8" });
      expect(applied.status, applied.stderr).toBe(0);
      expect(readFileSync(join(clean, "rust/src/money/round.rs"), "utf8").replaceAll("\r\n", "\n")).toBe("// round\n");
      expect(readFileSync(join(clean, "rust/Cargo.toml"), "utf8").replaceAll("\r\n", "\n")).toBe("[package]\nname = \"shop\"\n");
    } finally {
      rmSync(clean, { recursive: true, force: true });
    }
  });
});
