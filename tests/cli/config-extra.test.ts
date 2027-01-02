// `rewa config schema` and `rewa config reset`: the settings schema and the
// reset of one settings scope.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import { DEFAULT_FOOTER_ITEMS, SETTING_KEYS, THEMES, defaultsOf } from "../../src/settings.js";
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

interface Property {
  type?: string;
  enum?: string[];
  items?: { type?: string; enum?: string[] };
  uniqueItems?: boolean;
  default?: unknown;
  maxLength?: number;
}

interface Schema {
  $schema: string;
  type: string;
  additionalProperties: boolean;
  properties: Record<string, Property>;
}

describe("rewa config schema", () => {
  it("prints a JSON Schema with one property per setting, its type, allowed values and default", async () => {
    const cwd = temp("rewa-config-schema-");
    const home = temp("rewa-config-schema-home-");
    const r = await rewa(["config", "schema"], cwd, { HOME: home, USERPROFILE: home });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    const schema = JSON.parse(r.out) as Schema;
    expect(schema.$schema).toContain("json-schema.org");
    expect(schema.type).toBe("object");
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(schema.properties)).toEqual([...SETTING_KEYS]);
    expect(schema.properties.theme!.enum).toEqual([...THEMES]);
    expect(schema.properties["footer.items"]!.default).toEqual([...DEFAULT_FOOTER_ITEMS]);
    for (const key of SETTING_KEYS) {
      const property = schema.properties[key]!;
      expect(property.type, key).toBeDefined();
      expect(property.default, key).toBeDefined();
    }
    expect(schema.properties.theme!.enum).not.toContain("neon");
  });

  it("accepts the default settings and rejects a bad theme", async () => {
    const cwd = temp("rewa-config-schema-defaults-");
    const home = temp("rewa-config-schema-defaults-home-");
    const env = { HOME: home, USERPROFILE: home, EDITOR: "vi" };
    const r = await rewa(["config", "schema"], cwd, env);
    const schema = JSON.parse(r.out) as Schema;
    const defaults = defaultsOf(env) as unknown as Record<string, unknown>;
    for (const key of SETTING_KEYS) {
      const property = schema.properties[key]!;
      const value = defaults[key];
      if (property.type === "boolean") expect(typeof value, key).toBe("boolean");
      else if (property.type === "string") {
        expect(typeof value, key).toBe("string");
        if (property.enum !== undefined) expect(property.enum, key).toContain(value);
        if (property.maxLength !== undefined) expect((value as string).length, key).toBeLessThanOrEqual(property.maxLength);
      } else if (property.type === "array") {
        expect(Array.isArray(value), key).toBe(true);
        for (const item of value as string[]) expect(property.items?.enum, key).toContain(item);
        expect(new Set(value as string[]).size, key).toBe((value as string[]).length);
      }
    }
    expect(schema.properties.editor!.default).toBe("vi");
    const badTheme = "neon";
    expect(schema.properties.theme!.enum).not.toContain(badTheme);
  });
});

describe("rewa config reset", () => {
  it("removes every key of one scope and leaves the other scopes untouched", async () => {
    const cwd = temp("rewa-config-reset-");
    const home = temp("rewa-config-reset-home-");
    const env = { HOME: home, USERPROFILE: home };
    mkdirSync(join(cwd, ".rewa"), { recursive: true });
    mkdirSync(join(home, ".rewa"), { recursive: true });
    const project = join(cwd, ".rewa", "settings.json");
    const local = join(cwd, ".rewa", "settings.local.json");
    const user = join(home, ".rewa", "settings.json");
    writeFileSync(project, JSON.stringify({ theme: "light", ascii: true }) + "\n");
    writeFileSync(local, JSON.stringify({ theme: "dark", footer: false }) + "\n");
    writeFileSync(user, JSON.stringify({ theme: "ansi", editor: "nano" }) + "\n");

    const r = await rewa(["config", "reset", "--scope", "project"], cwd, env);
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("theme unset  (project)");
    expect(r.out).toContain("ascii unset  (project)");
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({});
    expect(JSON.parse(readFileSync(local, "utf8"))).toEqual({ theme: "dark", footer: false });
    expect(JSON.parse(readFileSync(user, "utf8"))).toEqual({ theme: "ansi", editor: "nano" });

    const listed = await rewa(["config", "list", "--json"], cwd, env);
    const doc = JSON.parse(listed.out) as { settings: { key: string; value: unknown; source: string; default: unknown }[] };
    expect(doc.settings.find((s) => s.key === "theme")).toMatchObject({ value: "dark", source: "local" });
    expect(doc.settings.find((s) => s.key === "ascii")).toMatchObject({ value: false, source: "default" });

    const localReset = await rewa(["config", "reset", "--scope", "local", "--json"], cwd, env);
    expect(localReset.code).toBe(0);
    expect(JSON.parse(localReset.out)).toEqual({ scope: "local", removed: ["theme", "footer"] });
    expect(JSON.parse(readFileSync(local, "utf8"))).toEqual({});

    const after = await rewa(["config", "list", "--json"], cwd, env);
    const afterDoc = JSON.parse(after.out) as { settings: { key: string; value: unknown; source: string }[] };
    expect(afterDoc.settings.find((s) => s.key === "theme")).toMatchObject({ value: "ansi", source: "user" });

    const userReset = await rewa(["config", "reset", "--scope", "user"], cwd, env);
    expect(userReset.code).toBe(0);
    expect(JSON.parse(readFileSync(user, "utf8"))).toEqual({});
    const finalList = await rewa(["config", "list", "--json"], cwd, env);
    const finalDoc = JSON.parse(finalList.out) as { settings: { key: string; value: unknown; source: string }[] };
    expect(finalDoc.settings.find((s) => s.key === "theme")).toMatchObject({ value: "auto", source: "default" });
  });

  it("removes a key whose value is not allowed too", async () => {
    const cwd = temp("rewa-config-reset-invalid-");
    const home = temp("rewa-config-reset-invalid-home-");
    const env = { HOME: home, USERPROFILE: home };
    mkdirSync(join(cwd, ".rewa"), { recursive: true });
    const project = join(cwd, ".rewa", "settings.json");
    writeFileSync(project, JSON.stringify({ theme: "neon", footer: false }) + "\n");
    const r = await rewa(["config", "reset"], cwd, env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("theme unset  (project)");
    expect(r.out).toContain("footer unset  (project)");
    expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({});
  });

  it("says when a scope has no settings and rejects a bad scope", async () => {
    const cwd = temp("rewa-config-reset-empty-");
    const home = temp("rewa-config-reset-empty-home-");
    const env = { HOME: home, USERPROFILE: home };
    const r = await rewa(["config", "reset"], cwd, env);
    expect(r.code).toBe(0);
    expect(r.out).toContain("no settings are set in project settings");
    const bad = await rewa(["config", "reset", "--scope", "global"], cwd, env);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("scope must be one of user, project, local");
  });
});
