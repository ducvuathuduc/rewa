// `rewa config` on the command line: list, get, set, unset and path, the JSON
// output, exit codes and where each message goes.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REWA } from "../src/product.js";
import { SETTING_KEYS } from "../src/settings.js";
import { configCommand } from "../src/toolkit-cli/commands/config.js";
import { run } from "../src/toolkit-cli.js";

const made: string[] = [];
afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
});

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
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => "1.2.3", { commands: [configCommand], context: o });
  return { code, out, err };
}

const writeJson = (file: string, value: unknown): void => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
};

describe("rewa config list", () => {
  it("prints every key with its value, source and default", async () => {
    const { home, cwd, env } = place({ EDITOR: "nano" });
    writeJson(join(cwd, ".rewa", "settings.json"), { theme: "light" });
    const r = await cli(["config", "list"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toMatch(/theme\s+light/);
    expect(r.out).toContain("source: project");
    expect(r.out).toContain("default: auto");
    expect(r.out).toMatch(/color\s+auto/);
    expect(r.out).toMatch(/editor\s+nano/);
    expect(r.out).toContain("source: default");
    expect(r.out).toContain("motion");
    expect(r.out).toContain("ascii");
    expect(r.out).toContain("footer");
    expect(home).toBeTruthy();
  });

  it("prints one JSON document with --json", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, ".rewa", "settings.local.json"), { ascii: true });
    const r = await cli(["config", "list", "--json"], { cwd, env });
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.out) as { settings: { key: string; value: unknown; source: string; default: unknown }[]; problems: unknown[] };
    expect(doc.settings.map((s) => s.key)).toEqual([...SETTING_KEYS]);
    expect(doc.settings.find((s) => s.key === "ascii")).toEqual({ key: "ascii", value: true, source: "local", default: false });
    expect(doc.settings.find((s) => s.key === "editor")).toMatchObject({ value: null, default: null });
    expect(doc.problems).toEqual([]);
  });

  it("reports a bad file on stderr, falls back for that layer, and still exits 0", async () => {
    const { cwd, env } = place();
    const bad = join(cwd, ".rewa", "settings.json");
    writeJson(bad, "{ oops");
    const r = await cli(["config", "list"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toContain(bad);
    expect(r.err).toContain("not valid JSON");
    expect(r.out).toMatch(/theme\s+auto/);
    expect(r.out).toContain("source: default");
  });
});

describe("rewa config get", () => {
  it("prints the default and exits 0 when the key has no value", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "get", "theme"], { cwd, env });
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(r.out).toBe("theme = auto  (default)\n");
  });

  it("prints the value and its layer, as JSON too", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, ".rewa", "settings.local.json"), { motion: "reduced" });
    expect((await cli(["config", "get", "motion"], { cwd, env })).out).toBe("motion = reduced  (local)\n");
    const j = await cli(["config", "get", "motion", "--json"], { cwd, env });
    expect(JSON.parse(j.out)).toEqual({ key: "motion", value: "reduced", source: "local", default: "auto" });
  });

  it("exits 2 for an unknown key and names the allowed ones", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "get", "colour"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain('unknown key "colour"');
    expect(r.err).toContain(SETTING_KEYS.join(", "));
  });
});

describe("rewa config set", () => {
  it("validates, writes the chosen layer and creates the folder", async () => {
    const { home, cwd, env } = place();
    const r = await cli(["config", "set", "theme", "light", "--scope", "project"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toBe("theme = light  (project)\n");
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ theme: "light" });
    expect(existsSync(join(cwd, ".rewa", "settings.local.json"))).toBe(false);
    expect(existsSync(join(home, ".rewa", "settings.json"))).toBe(false);
  });

  it("writes the user and local layers too, and defaults to the project layer", async () => {
    const { home, cwd, env } = place();
    expect((await cli(["config", "set", "color", "never", "--scope", "user"], { cwd, env })).code).toBe(0);
    expect(JSON.parse(readFileSync(join(home, ".rewa", "settings.json"), "utf8"))).toEqual({ color: "never" });
    expect((await cli(["config", "set", "motion", "reduced", "--scope=local"], { cwd, env })).code).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.local.json"), "utf8"))).toEqual({ motion: "reduced" });
    expect((await cli(["config", "set", "footer", "false"], { cwd, env })).code).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ footer: false });
  });

  it("takes a command with spaces for editor", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "set", "editor", "code --wait"], { cwd, env });
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ editor: "code --wait" });
  });

  it("refuses a bad value with the reason and writes nothing", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "set", "theme", "neon"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.out).toBe("");
    expect(r.err).toContain("theme must be one of auto, dark, light, ansi, plain");
    expect(existsSync(join(cwd, ".rewa", "settings.json"))).toBe(false);
    const b = await cli(["config", "set", "ascii", "maybe"], { cwd, env });
    expect(b.code).toBe(2);
    expect(b.err).toContain("ascii must be true or false");
    expect(existsSync(join(cwd, ".rewa", "settings.json"))).toBe(false);
  });

  it("refuses an unknown key or scope", async () => {
    const { cwd, env } = place();
    const k = await cli(["config", "set", "colour", "never"], { cwd, env });
    expect(k.code).toBe(2);
    expect(k.err).toContain('unknown key "colour"');
    const s = await cli(["config", "set", "theme", "dark", "--scope", "galaxy"], { cwd, env });
    expect(s.code).toBe(2);
    expect(s.err).toContain("scope must be one of user, project, local");
    expect(existsSync(join(cwd, ".rewa", "settings.json"))).toBe(false);
  });
});

describe("rewa config unset", () => {
  it("removes the key from that layer and leaves the rest", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, ".rewa", "settings.json"), { theme: "light", footer: false });
    const r = await cli(["config", "unset", "theme", "--scope", "project"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.out).toBe("theme unset  (project)\n");
    expect(JSON.parse(readFileSync(join(cwd, ".rewa", "settings.json"), "utf8"))).toEqual({ footer: false });
    const again = await cli(["config", "unset", "theme"], { cwd, env });
    expect(again.code).toBe(0);
    expect(again.out).toContain("theme is not set in project settings");
  });

  it("exits 2 for an unknown key", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "unset", "nope"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.err).toContain("Allowed keys");
  });
});

describe("rewa config path and help", () => {
  it("prints the three files in scope order", async () => {
    const { home, cwd, env } = place();
    const r = await cli(["config", "path"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.out).toBe(`${join(home, ".rewa", "settings.json")}\n${join(cwd, ".rewa", "settings.json")}\n${join(cwd, ".rewa", "settings.local.json")}\n`);
  });

  it("lists the command and its subcommands in the help", async () => {
    const { cwd, env } = place();
    const own = await cli(["config", "--help"], { cwd, env });
    expect(own.code).toBe(0);
    expect(own.out).toContain("rewa config: read and write settings");
    expect(own.out).toContain("Usage: rewa config");
    expect(own.out).toContain("config list --json");
    const top = await cli(["--help"], { cwd, env });
    expect(top.code).toBe(0);
    expect(top.out).toContain("config");
  });

  it("names the actions when the subcommand is unknown", async () => {
    const { cwd, env } = place();
    const r = await cli(["config", "dance"], { cwd, env });
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown action "dance"');
    expect(r.err).toContain("list, get, set, unset, path, validate, schema or reset");
  });
});

describe("rewa config validate", () => {
  const appConfig = {
    schema: "rewa.app/1",
    source: { run: ["node", "cli.mjs"] },
    candidate: { run: ["./port/cli"] },
    fresh: [],
    cases: "cases.jsonl",
  };
  const httpConfig = {
    schema: "rewa.http/1",
    source: { run: ["node", "server.js"], env: { PORT: "{port}" } },
    candidate: { run: ["./port/server"], env: { PORT: "{port}" } },
    fresh: [],
    requests: "requests.jsonl",
  };
  const webConfig = {
    schema: "rewa.web/1",
    source: { serve: { name: "original", run: ["npm", "start"], ready: "http://localhost:3000/" } },
    candidate: { serve: { name: "port", run: ["npm", "start", "--prefix", "port"], ready: "http://localhost:3001/" } },
    flows: "flows.json",
  };
  const flowsConfig = { schema: "rewa.web-flows/1", flows: [{ name: "login", steps: [{ goto: "/" }, { snapshot: "signed-in" }] }] };

  function writeStarters(cwd: string): void {
    writeJson(join(cwd, "rewa.app.json"), appConfig);
    writeJson(join(cwd, "cases.jsonl"), '{"name":"help","args":["--help"],"stdin":""}\n');
    writeJson(join(cwd, "rewa.http.json"), httpConfig);
    writeJson(join(cwd, "requests.jsonl"), '{"name":"list","path":"/posts"}\n');
    writeJson(join(cwd, "rewa.web.json"), webConfig);
    writeJson(join(cwd, "flows.json"), flowsConfig);
  }

  it("validates rewa.config.json in the current folder when no file is named", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, "rewa.config.json"), { caseBudget: 50 });
    const r = await cli(["config", "validate"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain(join(cwd, "rewa.config.json"));
    expect(r.out).toContain("ok");
  });

  it("validates each comparison kind by its schema or its name, with the real loaders", async () => {
    const { cwd, env } = place();
    writeStarters(cwd);
    const r = await cli(["config", "validate", "rewa.app.json", "rewa.http.json", "rewa.web.json", "flows.json"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.err).toBe("");
    expect(r.out).toContain("rewa.app/1");
    expect(r.out).toContain("rewa.http/1");
    expect(r.out).toContain("rewa.web/1");
    expect(r.out).toContain("rewa.web-flows/1");
  });

  it("recognises a file by its schema even when its name is different", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, "anything.json"), flowsConfig);
    const r = await cli(["config", "validate", "anything.json"], { cwd, env });
    expect(r.code).toBe(0);
    expect(r.out).toContain("rewa.web-flows/1");
  });

  it("prints path, key and expected one line each for a bad run settings file and exits 1", async () => {
    const { cwd, env } = place();
    const path = join(cwd, "rewa.config.json");
    writeJson(path, { caseBudget: "lots" });
    const r = await cli(["config", "validate"], { cwd, env });
    expect(r.code).toBe(1);
    expect(r.err).toBe("");
    expect(r.out).toContain(path);
    expect(r.out).toContain("caseBudget");
    expect(r.out).toContain("integer");
  });

  it("prints one line per problem for bad comparison files and exits 1", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, "rewa.app.json"), { ...appConfig, cases: "missing.jsonl" });
    writeJson(join(cwd, "rewa.http.json"), { ...httpConfig, source: { run: ["node", "server.js"] } });
    writeJson(join(cwd, "rewa.web.json"), { ...webConfig, source: { serve: { name: "original", run: ["npm", "start"], ready: "ftp://localhost/" } } });
    writeJson(join(cwd, "flows.json"), { schema: "rewa.web-flows/1", flows: [] });
    const r = await cli(["config", "validate", "rewa.app.json", "rewa.http.json", "rewa.web.json", "flows.json"], { cwd, env });
    expect(r.code).toBe(1);
    expect(r.err).toBe("");
    expect(r.out).toContain(join(cwd, "rewa.app.json"));
    expect(r.out).toContain("cases");
    expect(r.out).toContain(join(cwd, "rewa.http.json"));
    expect(r.out).toContain("source");
    expect(r.out).toContain("port");
    expect(r.out).toContain(join(cwd, "rewa.web.json"));
    expect(r.out).toContain("source.serve.ready");
    expect(r.out).toContain(join(cwd, "flows.json"));
    expect(r.out).toContain("flows");
  });

  it("prints one JSON document with --json", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, "rewa.config.json"), { caseBudget: 50 });
    writeJson(join(cwd, "rewa.app.json"), { ...appConfig, cases: "missing.jsonl" });
    const r = await cli(["config", "validate", "rewa.config.json", "rewa.app.json", "--json"], { cwd, env });
    expect(r.code).toBe(1);
    const doc = JSON.parse(r.out) as { files: Array<{ path: string; kind: string; ok: boolean; problems: Array<{ key: string; expected: string }> }> };
    expect(doc.files).toHaveLength(2);
    expect(doc.files[0]).toMatchObject({ path: join(cwd, "rewa.config.json"), kind: "run", ok: true, problems: [] });
    expect(doc.files[1]).toMatchObject({ path: join(cwd, "rewa.app.json"), kind: "rewa.app/1", ok: false });
    expect(doc.files[1]!.problems[0]!.key).toBe("cases");
    expect(doc.files[1]!.problems[0]!.expected).toContain("does not exist");
  });

  it("exits 2 for a missing file, an unknown file and an unknown flag", async () => {
    const { cwd, env } = place();
    const missing = await cli(["config", "validate", "nope.json"], { cwd, env });
    expect(missing.code).toBe(2);
    expect(missing.out).toBe("");
    expect(missing.err).toContain("cannot read");
    writeJson(join(cwd, "notes.json"), { hello: true });
    const unknown = await cli(["config", "validate", "notes.json"], { cwd, env });
    expect(unknown.code).toBe(2);
    expect(unknown.err).toContain("cannot tell which kind");
    const scope = await cli(["config", "validate", "--scope", "user"], { cwd, env });
    expect(scope.code).toBe(2);
    expect(scope.err).toContain("--scope works with set, unset and reset");
  });

  it("treats a named file that is not JSON as invalid, not as a usage error", async () => {
    const { cwd, env } = place();
    writeJson(join(cwd, "rewa.app.json"), "{");
    const r = await cli(["config", "validate", "rewa.app.json"], { cwd, env });
    expect(r.code).toBe(1);
    expect(r.out).toContain("valid JSON");
  });

  it("mentions validate in the config help", async () => {
    const { cwd, env } = place();
    const own = await cli(["config", "--help"], { cwd, env });
    expect(own.out).toContain("config validate");
    expect(own.out).toContain("validate");
  });
});
