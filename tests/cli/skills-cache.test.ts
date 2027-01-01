// `rewa skills list`, `rewa cache show` and `rewa cache clear` on the command
// line, each in a temporary home folder.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import { setupCommand } from "../../src/setup/commands.js";
import { cacheDir } from "../../src/temp.js";
import { cacheClearCommand, cacheShowCommand } from "../../src/toolkit-cli/commands/cache.js";
import { skillsListCommand } from "../../src/toolkit-cli/commands/skills.js";
import { run } from "../../src/toolkit-cli.js";

const made: string[] = [];
afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
});

const VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

function place(extra: NodeJS.ProcessEnv = {}): { home: string; cwd: string; env: NodeJS.ProcessEnv } {
  const home = mkdtempSync(join(tmpdir(), "rewa-cli-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "rewa-cli-project-"));
  made.push(home, cwd);
  return { home, cwd, env: { HOME: home, USERPROFILE: home, ...extra } };
}

interface Ran {
  code: number;
  out: string;
  err: string;
}

async function cli(argv: readonly string[], o: { cwd: string; env: NodeJS.ProcessEnv }): Promise<Ran> {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => VERSION, {
    commands: [setupCommand, skillsListCommand, cacheShowCommand, cacheClearCommand],
    context: o,
  });
  return { code, out, err };
}

describe("rewa skills list", () => {
  it("says not installed when setup wrote nothing, as text and as JSON", async () => {
    const { cwd, env } = place();
    const text = await cli(["skills", "list"], { cwd, env });
    expect(text.code).toBe(0);
    expect(text.out).toContain("not installed");
    const json = await cli(["skills", "list", "--json"], { cwd, env });
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toEqual({ version: VERSION, installed: false, items: [] });
  });

  it("lists the skills, sub-agents and plugin files with the package version and where setup put them", async () => {
    const { home, cwd, env } = place();
    const installed = await cli(["setup", "--agent", "codex"], { cwd, env });
    expect(installed.code, installed.err).toBe(0);
    const r = await cli(["skills", "list"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`REWA ${VERSION}`);
    expect(r.out).toContain("Skills:");
    expect(r.out).toContain("Sub-agents:");
    expect(r.out).toContain("Plugin files:");
    for (const name of ["rewa-rewrite", "rewa-port", "rewa-porter", "rewa-scout", "rewa-reviewer"]) {
      expect(r.out).toContain(name);
    }
    expect(r.out).toContain(VERSION);
    expect(r.out).toContain(join(home, ".agents", "skills", "rewa-rewrite", "SKILL.md"));
    expect(r.out).toContain(join(home, ".codex", "agents", "rewa-porter.toml"));

    const j = await cli(["skills", "list", "--json"], { cwd, env });
    expect(j.code).toBe(0);
    const doc = JSON.parse(j.out) as {
      version: string;
      installed: boolean;
      items: Array<{ kind: string; name: string; version: string; path: string; agent: string; state: string }>;
    };
    expect(doc.version).toBe(VERSION);
    expect(doc.installed).toBe(true);
    expect(doc.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "skill", name: "rewa-rewrite", version: VERSION, path: join(home, ".agents", "skills", "rewa-rewrite", "SKILL.md"), agent: "shared", state: "ok" }),
      expect.objectContaining({ kind: "sub-agent", name: "rewa-porter", version: VERSION, path: join(home, ".codex", "agents", "rewa-porter.toml"), agent: "codex", state: "ok" }),
    ]));
    expect(doc.items.some((item) => item.kind === "plugin")).toBe(true);

    await cli(["setup", "--uninstall"], { cwd, env });
    const after = await cli(["skills", "list"], { cwd, env });
    expect(after.out).toContain("not installed");
  });

  it("marks a managed skill that changed as edited", async () => {
    const { home, cwd, env } = place();
    await cli(["setup", "--agent", "codex"], { cwd, env });
    writeFileSync(join(home, ".agents", "skills", "rewa-rewrite", "SKILL.md"), "changed\n");
    const r = await cli(["skills", "list", "--json"], { cwd, env });
    const doc = JSON.parse(r.out) as { items: Array<{ name: string; state: string }> };
    expect(doc.items.find((item) => item.name === "rewa-rewrite")!.state).toBe("edited");
  });
});

describe("rewa cache show", () => {
  it("shows the cache folder of this user, its size and one line per sub-folder", async () => {
    const { home, cwd, env } = place();
    const root = cacheDir(env, process.platform, home);
    mkdirSync(join(root, "kits"), { recursive: true });
    mkdirSync(join(root, "cargo"), { recursive: true });
    writeFileSync(join(root, "kits", "a.bin"), Buffer.alloc(1200, 1));
    writeFileSync(join(root, "cargo", "b.bin"), Buffer.alloc(34, 2));
    writeFileSync(join(root, "top.txt"), Buffer.alloc(10, 3));
    const r = await cli(["cache", "show"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain(root);
    expect(r.out).toContain("kits");
    expect(r.out).toContain("cargo");
    const j = await cli(["cache", "show", "--json"], { cwd, env });
    expect(j.code).toBe(0);
    expect(JSON.parse(j.out)).toEqual({
      path: root,
      exists: true,
      size: 1244,
      folders: [{ name: "cargo", size: 34 }, { name: "kits", size: 1200 }],
    });
  });

  it("reports a missing cache folder with size 0", async () => {
    const { cwd, env } = place();
    const j = await cli(["cache", "show", "--json"], { cwd, env });
    const doc = JSON.parse(j.out) as { exists: boolean; size: number; folders: unknown[] };
    expect(doc.exists).toBe(false);
    expect(doc.size).toBe(0);
    expect(doc.folders).toEqual([]);
    const text = await cli(["cache", "show"], { cwd, env });
    expect(text.out).toContain("not created yet");
  });
});

describe("rewa cache clear", () => {
  it("refuses without --yes when this is not a terminal and deletes nothing", async () => {
    const { cwd, env } = place();
    const root = cacheDir(env, process.platform, env.HOME!);
    mkdirSync(join(root, "kits"), { recursive: true });
    writeFileSync(join(root, "kits", "a.bin"), "keep");
    const r = await cli(["cache", "clear"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.err).toContain("--yes");
    expect(readFileSync(join(root, "kits", "a.bin"), "utf8")).toBe("keep");
  });

  it("deletes only the REWA cache folder and leaves files outside it", async () => {
    const { home, cwd, env } = place();
    const root = cacheDir(env, process.platform, home);
    mkdirSync(join(root, "kits", "deep"), { recursive: true });
    writeFileSync(join(root, "kits", "deep", "a.bin"), "cache data");
    const outside = join(dirname(root), "keep.txt");
    mkdirSync(dirname(outside), { recursive: true });
    writeFileSync(outside, "do not delete");
    const sibling = join(home, "project-file.txt");
    writeFileSync(sibling, "do not delete either");
    const r = await cli(["cache", "clear", "--yes"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.out).toContain(`deleted ${root}`);
    expect(existsSync(root)).toBe(false);
    expect(readFileSync(outside, "utf8")).toBe("do not delete");
    expect(readFileSync(sibling, "utf8")).toBe("do not delete either");
  });

  it("moves with REWA_CACHE_DIR and deletes only that folder", async () => {
    const { home, cwd } = place();
    const root = join(home, "my-cache");
    const env = { HOME: home, USERPROFILE: home, REWA_CACHE_DIR: root };
    mkdirSync(join(root, "x"), { recursive: true });
    writeFileSync(join(root, "x", "f"), "1");
    writeFileSync(join(home, "keep.txt"), "keep");
    const r = await cli(["cache", "clear", "--yes"], { cwd, env });
    expect(r.code).toBe(0);
    expect(existsSync(root)).toBe(false);
    expect(readFileSync(join(home, "keep.txt"), "utf8")).toBe("keep");
  });

  it("refuses to delete a folder that holds the home folder", async () => {
    const { home, cwd } = place();
    const env = { HOME: home, USERPROFILE: home, REWA_CACHE_DIR: home };
    writeFileSync(join(home, "keep.txt"), "keep");
    const r = await cli(["cache", "clear", "--yes"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.err).toContain("refusing to delete");
    expect(readFileSync(join(home, "keep.txt"), "utf8")).toBe("keep");
  });

  it("says nothing to delete when the cache folder does not exist", async () => {
    const { cwd, env } = place();
    const r = await cli(["cache", "clear", "--yes"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing to delete");
  });
});
