// `rewa statusline` and `rewa keys`: the footer items in project settings, and
// the key table of the home screen.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import { DEFAULT_FOOTER_ITEMS, FOOTER_ITEMS } from "../../src/settings.js";
import { KEY_BINDINGS } from "../../src/tui/keys.js";
import { REWA_COMMANDS, run } from "../../src/toolkit-cli.js";

const made: string[] = [];
afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

async function rewa(argv: readonly string[], cwd: string, env: NodeJS.ProcessEnv): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => "0.0.0", {
    commands: REWA_COMMANDS,
    context: { cwd, env },
  });
  return { code, out, err };
}

describe("rewa statusline", () => {
  function place(): { cwd: string; env: NodeJS.ProcessEnv; project: string } {
    const cwd = temp("rewa-statusline-");
    const home = temp("rewa-statusline-home-");
    return { cwd, env: { HOME: home, USERPROFILE: home }, project: join(cwd, ".rewa", "settings.json") };
  }

  it("shows the current footer items and the allowed items with no argument", async () => {
    const { cwd, env } = place();
    const r = await rewa(["statusline"], cwd, env);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain(`footer.items: ${DEFAULT_FOOTER_ITEMS.join(", ")}`);
    expect(r.out).toContain(`allowed: ${FOOTER_ITEMS.join(", ")}`);
  });

  it("saves the chosen items in order in project settings", async () => {
    const { cwd, env, project } = place();
    const r = await rewa(["statusline", "cwd", "version", "elapsed"], cwd, env);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("footer.items: cwd, version, elapsed");
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({ "footer.items": ["cwd", "version", "elapsed"] });

    const listed = await rewa(["config", "list", "--json"], cwd, env);
    const doc = JSON.parse(listed.out) as { settings: { key: string; value: unknown; source: string }[] };
    expect(doc.settings.find((s) => s.key === "footer.items")).toMatchObject({ value: ["cwd", "version", "elapsed"], source: "project" });

    const reordered = await rewa(["statusline", "elapsed", "cwd"], cwd, env);
    expect(reordered.code).toBe(0);
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({ "footer.items": ["elapsed", "cwd"] });

    const json = await rewa(["statusline", "--json"], cwd, env);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toEqual({
      schema: "rewa.statusline/1",
      ok: true,
      items: ["elapsed", "cwd"],
      allowed: [...FOOTER_ITEMS],
    });
  });

  it("accepts comma separated items and none", async () => {
    const { cwd, env, project } = place();
    const comma = await rewa(["statusline", "cwd,elapsed"], cwd, env);
    expect(comma.code).toBe(0);
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({ "footer.items": ["cwd", "elapsed"] });
    const none = await rewa(["statusline", "none"], cwd, env);
    expect(none.code).toBe(0);
    expect(none.out).toContain("(none)");
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({ "footer.items": [] });
  });

  it("an unknown item exits 2, lists the allowed items and changes nothing", async () => {
    const { cwd, env, project } = place();
    mkdirSync(join(cwd, ".rewa"), { recursive: true });
    writeFileSync(project, JSON.stringify({ theme: "light" }) + "\n");
    const r = await rewa(["statusline", "cwd", "time"], cwd, env);
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain('unknown item "time"');
    expect(r.err).toContain(FOOTER_ITEMS.join(", "));
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({ theme: "light" });
  });

  it("rejects repeated items and unknown flags with exit 2", async () => {
    const { cwd, env } = place();
    const repeated = await rewa(["statusline", "cwd", "cwd"], cwd, env);
    expect(repeated.code).toBe(2);
    expect(repeated.err).toContain("must not repeat an item");
    const flag = await rewa(["statusline", "--bogus"], cwd, env);
    expect(flag.code).toBe(2);
    expect(flag.err).toContain("unknown flag --bogus.");
  });
});

describe("rewa keys", () => {
  it("prints the key table of src/tui/keys.ts as text and JSON", async () => {
    const cwd = temp("rewa-keys-");
    const home = temp("rewa-keys-home-");
    const env = { HOME: home, USERPROFILE: home };
    const r = await rewa(["keys"], cwd, env);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    const width = Math.max(...KEY_BINDINGS.map((binding) => binding.keys.length));
    const expected = `${KEY_BINDINGS.map((binding) => `${binding.keys.padEnd(width)}  ${binding.action}`).join("\n")}\n`;
    expect(r.out).toBe(expected);
    for (const keys of ["Tab", "Esc", "Ctrl+P, Ctrl+K", "Ctrl+C", "Ctrl+L", "Ctrl+D", "Ctrl+G", "PageUp, PageDown"]) {
      expect(KEY_BINDINGS.some((binding) => binding.keys.includes(keys)), keys).toBe(true);
    }

    const json = await rewa(["keys", "--json"], cwd, env);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.out)).toEqual({ schema: "rewa.keys/1", ok: true, keys: KEY_BINDINGS });
  });
});
