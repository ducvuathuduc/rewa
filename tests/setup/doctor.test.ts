import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { DOCTOR_MISSING, DOCTOR_TASKS, doctorReport, doctorSummary, doctorText } from "../../src/setup/doctor.js";
import { removeTemp } from "../../src/temp.js";

const baseHome = mkdtempSync(join(tmpdir(), "rewa-doctor-home-"));
afterAll(() => removeTemp(baseHome));
const base = { home: baseHome, env: { HOME: baseHome, USERPROFILE: baseHome }, platform: "win32" as const };
const present = (versions: Record<string, string>) => (command: string) => versions[command];
const roots: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
afterEach(() => {
  for (const root of roots.splice(0)) removeTemp(root);
});
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

describe("doctorReport", () => {
  it("checks only what each task needs", async () => {
    const all = present({ go: "go version go1.23.4", cargo: "cargo 1.80.0", rustc: "rustc 1.80.0", python3: "Python 3.12.1", npx: "10.8.0" });
    const names = async (task?: (typeof DOCTOR_TASKS)[number]) =>
      (await doctorReport({ ...base, task, probe: all, linkProbe: async () => undefined })).checks.map((c) => c.name);
    const registry = createDefaultRegistry();
    const all_ = new Set(registry.names().flatMap((n) => registry.get(n).toolchains.map((t) => t.name)));
    expect((await names()).sort()).toEqual([...all_].sort());
    expect(await names("review-go")).toEqual(["node", "go"]);
    expect(await names("review-rust")).toEqual(["node", "rustc", "rustc-link"]);
    expect(await names("review-python")).toEqual(["node", "python"]);
    expect(await names("project")).toEqual(["node", "go"]);
    expect(await names("hooks")).toEqual(["node", "npx", "go"]);
  });

  it("reports a missing toolchain with an install hint for the platform", async () => {
    const report = await doctorReport({ ...base, task: "review-go", probe: present({}) });
    expect(report).toEqual({
      ok: false,
      task: "review-go",
      checks: [
        { name: "node", ok: true, version: process.version, path: process.execPath },
        { name: "go", ok: false, fix: "winget install GoLang.Go" },
      ],
    });
    const mac = await doctorReport({ ...base, platform: "darwin", task: "review-python", probe: present({ python3: "Python 2.7.18" }) });
    expect(mac.checks[1]).toEqual({ name: "python", ok: false, fix: "brew install python" });
  });

  it("fails review-rust when rustc cannot link and names the Windows fix", async () => {
    const report = await doctorReport({
      ...base, task: "review-rust", probe: present({ rustc: "rustc 1.80.0" }),
      linkProbe: async () => "rustc cannot link a program (link.exe not found)", linkingToolchain: () => undefined,
    });
    expect(report.ok).toBe(false);
    expect(report.checks[1]).toEqual({ name: "rustc", ok: true, version: "rustc 1.80.0" });
    expect(report.checks[2]!.fix).toContain("install the MSVC C++ build tools or select a GNU toolchain");
    const linked = await doctorReport({ ...base, task: "review-rust", probe: present({ rustc: "rustc 1.80.0" }), linkProbe: async () => undefined });
    expect(linked.ok).toBe(true);
  });

  it("names every tool with its languages, what is broken and one fix each", async () => {
    const report = await doctorReport({
      ...base, probe: (command) => (/(^|[\\/])go(\.exe)?$/.test(command) ? "go version go1.27.4 windows/amd64" : command === "rustc" ? "rustc 1.100.1 (abc 2026-12-01)" : command === process.execPath ? "Version 5.9.2" : undefined),
      linkProbe: async () => "rustc cannot link a program (error: linker `link.exe` not found)", linkingToolchain: () => "stable-x86_64-pc-windows-gnu",
    });
    const text = doctorText(report, (_, s) => s);
    expect(text).toContain(`✓ node    ${process.versions.node}`);
    expect(text).toMatch(/^✓ go      1\.27\.4/m);
    expect(text).toContain("! rustc   1.100.1\n    It cannot link: the Microsoft linker is missing or does not work.\n    stable-x86_64-pc-windows-gnu is installed and links. Select it with: $env:RUSTUP_TOOLCHAIN = \"stable-x86_64-pc-windows-gnu\"\n    Crates such as tokio also need dlltool.exe: winget install --id BrechtSanders.WinLibs.POSIX.UCRT\n");
    expect(text).toContain("- python  not found   only needed for Python: winget install Python.Python.3.12\n");
    expect(text.trimEnd().split("\n").at(-1)).toBe("Ready for: Go, JavaScript, TypeScript");
    // A compiler that is here and broken needs attention; one that is not here does not.
    expect(report.ok).toBe(false);
    const nothing = await doctorReport({ ...base, probe: (command) => (command === process.execPath ? "5.9.2" : undefined) });
    expect(nothing).toMatchObject({ ok: true, ready: ["JavaScript", "TypeScript"] });
  });

  it("finds Go in ~/.local/go/bin through the shared resolver even when PATH lacks it", async () => {
    const home = tempDir("rewa-doctor-");
    mkdirSync(join(home, ".local", "go", "bin"), { recursive: true });
    const seen: string[] = [];
    await doctorReport({
      home, env: { HOME: home, USERPROFILE: home, PATH: "nothing" }, platform: process.platform, task: "review-go",
      probe: (_c, _a, env) => { seen.push(String(env.PATH)); return undefined; },
    });
    expect(seen[0]!.startsWith(join(home, ".local", "go", "bin"))).toBe(true);
  });
});

describe("doctor checks beyond toolchains", () => {
  const taskBase = { task: "review-go" as const, platform: "win32" as const, probe: present({ go: "go version go1.23.4" }) };
  function writeRecord(home: string, file: string, after: string): void {
    const state = join(home, ".rewa", "setup-v1");
    mkdirSync(state, { recursive: true });
    const key = sha(process.platform === "win32" ? resolve(file).toLowerCase() : resolve(file));
    writeFileSync(join(state, key + ".json"), JSON.stringify({ version: 1, target: { id: "codex", file: resolve(file), kind: "config" }, after }));
  }

  it("reports each managed file as ok, edited or missing", async () => {
    const home = tempDir("rewa-doctor-home-");
    const cwd = tempDir("rewa-doctor-cwd-");
    const okFile = join(home, "ok.json");
    const editedFile = join(home, "edited.json");
    const missingFile = join(home, "missing.json");
    writeFileSync(okFile, "one\n");
    writeFileSync(editedFile, "two\n");
    writeRecord(home, okFile, sha("one\n"));
    writeRecord(home, editedFile, sha("before\n"));
    writeRecord(home, missingFile, sha("gone\n"));
    const report = await doctorReport({ ...taskBase, home, cwd, env: { HOME: home, USERPROFILE: home }, state: true });
    expect(report.setup!.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: okFile, kind: "config", agent: "codex", state: "ok" }),
      expect.objectContaining({ path: editedFile, state: "edited" }),
      expect.objectContaining({ path: missingFile, state: "missing" }),
    ]));
    expect(report.setup!.problems).toEqual([]);
  });

  it("names trusted hook projects as ok, changed or missing, and reports a broken trust file", async () => {
    const home = tempDir("rewa-doctor-home-");
    const cwd = tempDir("rewa-doctor-cwd-");
    const project = join(cwd, "trusted");
    mkdirSync(join(project, ".rewa"), { recursive: true });
    const hook = join(project, ".rewa", "hook.json");
    writeFileSync(hook, JSON.stringify({ schema: "rewa.hook/1", suite: "escape" }));
    const changed = join(cwd, "changed");
    mkdirSync(join(changed, ".rewa"), { recursive: true });
    writeFileSync(join(changed, ".rewa", "hook.json"), JSON.stringify({ schema: "rewa.hook/1", suite: "date" }));
    const gone = join(cwd, "gone");
    mkdirSync(join(home, ".rewa"), { recursive: true });
    const trustPath = join(home, ".rewa", "trusted-hooks.json");
    writeFileSync(trustPath, JSON.stringify({
      schema: "rewa.trusted-hooks/1",
      projects: { [project]: sha(readFileSync(hook)), [changed]: sha("allowed"), [gone]: "a".repeat(64) },
    }));
    const report = await doctorReport({ ...taskBase, home, cwd, env: { HOME: home, USERPROFILE: home }, state: true });
    expect(report.trustedHooks!.projects).toEqual(expect.arrayContaining([
      { path: project, state: "ok" },
      { path: changed, state: "changed" },
      { path: gone, state: "missing" },
    ]));
    writeFileSync(trustPath, "{");
    const broken = await doctorReport({ ...taskBase, home, cwd, env: { HOME: home, USERPROFILE: home }, state: true });
    expect(broken.trustedHooks!.problems).toEqual([{ path: trustPath, problem: "not valid JSON" }]);
  });

  it("checks the run configurations of the current folder", async () => {
    const home = tempDir("rewa-doctor-home-");
    const cwd = tempDir("rewa-doctor-cwd-");
    writeFileSync(join(cwd, "rewa.app.json"), JSON.stringify({ schema: "rewa.app/1" }));
    writeFileSync(join(cwd, "rewa.http.admin.json"), JSON.stringify({ schema: "rewa.http/1" }));
    writeFileSync(join(cwd, "rewa.web.json"), "{");
    writeFileSync(join(cwd, "notes.json"), "{}");
    const report = await doctorReport({ ...taskBase, home, cwd, env: { HOME: home, USERPROFILE: home }, state: true });
    expect(report.configs).toEqual([
      { path: join(cwd, "rewa.app.json"), ok: true, schema: "rewa.app/1" },
      { path: join(cwd, "rewa.http.admin.json"), ok: true, schema: "rewa.http/1" },
      { path: join(cwd, "rewa.web.json"), ok: false, problem: "not valid JSON" },
    ]);
  });

  it("reports a broken state file and a missing home folder with their paths", async () => {
    const root = tempDir("rewa-doctor-root-");
    const home = join(root, "home");
    mkdirSync(join(home, ".rewa", "setup-v1"), { recursive: true });
    const broken = join(home, ".rewa", "setup-v1", "bad.json");
    writeFileSync(broken, "{");
    const report = await doctorReport({ ...taskBase, home, cwd: root, env: { HOME: home, USERPROFILE: home }, state: true });
    expect(report.setup!.problems).toEqual([{ path: broken, problem: "cannot parse setup state" }]);
    const missingHome = join(root, "not-there");
    const missing = await doctorReport({ ...taskBase, home: missingHome, cwd: root, env: { HOME: missingHome, USERPROFILE: missingHome }, state: true });
    expect(missing.setup!.problems).toEqual([{ path: missingHome, problem: "home folder does not exist" }]);
  });

  it("keeps the exit code on toolchains only", async () => {
    const home = tempDir("rewa-doctor-home-");
    const cwd = tempDir("rewa-doctor-cwd-");
    writeFileSync(join(cwd, "rewa.app.json"), "{");
    mkdirSync(join(home, ".rewa", "setup-v1"), { recursive: true });
    writeFileSync(join(home, ".rewa", "setup-v1", "bad.json"), "{");
    const ready = await doctorReport({ ...taskBase, home, cwd, env: { HOME: home, USERPROFILE: home }, state: true });
    expect(ready.ok).toBe(true);
    const missing = await doctorReport({ ...taskBase, task: "review-go", probe: present({}), home, cwd, env: { HOME: home, USERPROFILE: home }, state: true });
    expect(missing.ok).toBe(false);
  });
});

describe("doctorText and doctorSummary formats", () => {
  it("prints ASCII signs only with ascii, and one line per tool in the summary", async () => {
    const report = await doctorReport({ ...base, probe: (command) => (command === process.execPath ? "5.9.2" : undefined) });
    const plain = (_style: string, text: string) => text;
    expect(doctorText(report, plain)).toContain("✓");
    const ascii = doctorText(report, plain, { ascii: true });
    expect(ascii).toContain("+ node");
    expect(ascii).not.toMatch(/[✓✗─│┌┐└┘├┤┬┴┼]/);
    const summary = doctorSummary(report, plain);
    const lines = summary.trimEnd().split("\n");
    expect(lines.at(-1)).toBe("Ready for: JavaScript, TypeScript");
    expect(lines.filter((line) => line !== "" && !line.startsWith("Ready for:"))).toHaveLength(report.checks.filter((c) => !(c.ok && c.name === "tsc")).length);
    expect(summary).not.toContain("only needed for");
    const asciiSummary = doctorSummary(report, plain, { ascii: true });
    expect(asciiSummary).toContain("+ node");
    expect(asciiSummary).not.toMatch(/[✓✗]/);
  });
});

describe("rewa doctor --task --json", () => {
  const cli = resolve("dist/rewa-cli.js");
  const run = (args: string[]) => {
    const home = mkdtempSync(join(tmpdir(), "rewa-doctor-cli-"));
    try {
      // Keep the Go version probe from starting telemetry in the disposable Windows profile.
      if (process.platform === "win32") {
        mkdirSync(join(home, "AppData", "Roaming", "go", "telemetry"), { recursive: true });
        writeFileSync(join(home, "AppData", "Roaming", "go", "telemetry", "mode"), "off\n");
      }
      return spawnSync(process.execPath, [cli, "doctor", ...args], {
        env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming") }, encoding: "utf8", timeout: 120000,
      });
    } finally {
      removeTemp(home);
    }
  };

  it("prints {ok, task, checks} and exits 0 when ready or 3 when a toolchain is missing", () => {
    const r = run(["--task", "review-go", "--json"]);
    const report = JSON.parse(r.stdout) as { ok: boolean; task: string; checks: Array<{ name: string; ok: boolean }> };
    expect(report.task).toBe("review-go");
    expect(report.checks.map((c) => c.name)).toEqual(["node", "go"]);
    expect(r.status).toBe(report.ok ? 0 : DOCTOR_MISSING);
  }, 130000);

  it("exits 2 on an unknown task", () => {
    const r = run(["--task", "bogus"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("review-go");
  }, 130000);
});

describe("rewa doctor flags and state", () => {
  const cli = resolve("dist/rewa-cli.js");
  function sandbox() {
    const root = tempDir("rewa-doctor-cli-");
    const home = join(root, "home");
    const cwd = join(root, "project");
    const empty = join(root, "empty-bin");
    mkdirSync(home);
    mkdirSync(cwd);
    mkdirSync(empty);
    if (process.platform === "win32") {
      mkdirSync(join(home, "AppData", "Roaming", "go", "telemetry"), { recursive: true });
      writeFileSync(join(home, "AppData", "Roaming", "go", "telemetry", "mode"), "off\n");
    }
    const env = {
      ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"), XDG_CONFIG_HOME: join(home, ".config"),
      CODEX_HOME: join(home, ".codex"),
    };
    return { root, home, cwd, empty, env };
  }
  function run(ctx: ReturnType<typeof sandbox>, args: string[], extra: NodeJS.ProcessEnv = {}) {
    return spawnSync(process.execPath, [cli, ...args], { cwd: ctx.cwd, env: { ...ctx.env, NO_COLOR: undefined, ...extra }, encoding: "utf8", timeout: 120000 });
  }
  const noTools = (ctx: ReturnType<typeof sandbox>): NodeJS.ProcessEnv => ({ PATH: ctx.empty, Path: ctx.empty });

  it("prints a summary with one line per tool and ASCII signs with --ascii", () => {
    const ctx = sandbox();
    const full = run(ctx, ["doctor"], noTools(ctx));
    expect(full.stdout).toContain("only needed for");
    const summary = run(ctx, ["doctor", "--summary"], noTools(ctx));
    expect(summary.status).toBe(full.status);
    expect(summary.stdout).toContain("Ready for:");
    expect(summary.stdout).not.toContain("only needed for");
    for (const line of summary.stdout.trimEnd().split(/\r?\n/)) expect(line.startsWith(" ")).toBe(false);
    const ascii = run(ctx, ["doctor", "--ascii"], noTools(ctx));
    expect(ascii.stdout).toContain("+ node");
    expect(ascii.stdout).not.toMatch(/[✓✗─│┌┐└┘├┤┬┴┼]/);
    const summaryJson = run(ctx, ["doctor", "--summary", "--json"], noTools(ctx));
    const report = JSON.parse(summaryJson.stdout) as Record<string, unknown>;
    expect(report).toHaveProperty("checks");
    expect(report).toHaveProperty("setup");
    expect(report).toHaveProperty("trustedHooks");
    expect(report).toHaveProperty("configs");
    expect(report.ready).toBeInstanceOf(Array);
  }, 130000);

  it("prints no ANSI bytes with --no-color, and NO_COLOR still works", () => {
    const ctx = sandbox();
    const forced = run(ctx, ["doctor", "--task", "review-go"], { ...noTools(ctx), FORCE_COLOR: "1" });
    expect(forced.stdout).toContain("\u001b");
    const plain = run(ctx, ["doctor", "--task", "review-go", "--no-color"], { ...noTools(ctx), FORCE_COLOR: "1" });
    expect(plain.stdout).not.toContain("\u001b");
    const noColor = run(ctx, ["doctor", "--task", "review-go"], { ...noTools(ctx), FORCE_COLOR: "1", NO_COLOR: "1" });
    expect(noColor.stdout).not.toContain("\u001b");
  }, 130000);

  it("reports setup files, run configurations and broken state, and keeps the exit code on toolchains", () => {
    const ctx = sandbox();
    const install = run(ctx, ["setup", "--agent", "codex"]);
    expect(install.status, install.stdout + install.stderr).toBe(0);
    writeFileSync(join(ctx.cwd, "rewa.app.json"), JSON.stringify({ schema: "rewa.app/1" }));
    writeFileSync(join(ctx.cwd, "rewa.web.json"), "{");
    const configFile = join(ctx.home, ".codex", "config.toml");
    let report = JSON.parse(run(ctx, ["doctor", "--task", "review-go", "--json"], noTools(ctx)).stdout) as {
      ok: boolean; setup: { files: Array<{ path: string; kind: string; state: string }>; problems: unknown[] }; configs: Array<{ path: string; ok: boolean; schema?: string }>;
    };
    expect(report.setup.files).toEqual(expect.arrayContaining([expect.objectContaining({ path: configFile, kind: "config", state: "ok" })]));
    expect(report.configs).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: join(ctx.cwd, "rewa.app.json"), ok: true, schema: "rewa.app/1" }),
      expect.objectContaining({ path: join(ctx.cwd, "rewa.web.json"), ok: false }),
    ]));
    writeFileSync(configFile, readFileSync(configFile, "utf8") + "\n# edit\n");
    report = JSON.parse(run(ctx, ["doctor", "--task", "review-go", "--json"], noTools(ctx)).stdout);
    expect(report.setup.files.find((f) => f.path === configFile)!.state).toBe("edited");
    unlinkSync(configFile);
    report = JSON.parse(run(ctx, ["doctor", "--task", "review-go", "--json"], noTools(ctx)).stdout);
    expect(report.setup.files.find((f) => f.path === configFile)!.state).toBe("missing");
    const broken = join(ctx.home, ".rewa", "setup-v1", "bad.json");
    writeFileSync(broken, "{");
    const result = run(ctx, ["doctor", "--task", "review-go", "--json"], noTools(ctx));
    report = JSON.parse(result.stdout);
    expect(report.setup.problems).toEqual([{ path: broken, problem: "cannot parse setup state" }]);
    expect(result.status).toBe(report.ok ? 0 : DOCTOR_MISSING);
  }, 130000);

  it("names trusted hook projects and reports a missing home folder in the full report", () => {
    const ctx = sandbox();
    const project = join(ctx.cwd, "hooked");
    mkdirSync(join(project, ".rewa"), { recursive: true });
    const hook = join(project, ".rewa", "hook.json");
    writeFileSync(hook, JSON.stringify({ schema: "rewa.hook/1", suite: "escape" }));
    mkdirSync(join(ctx.home, ".rewa"), { recursive: true });
    writeFileSync(join(ctx.home, ".rewa", "trusted-hooks.json"), JSON.stringify({
      schema: "rewa.trusted-hooks/1", projects: { [project]: sha(readFileSync(hook)) },
    }));
    let report = JSON.parse(run(ctx, ["doctor", "--task", "review-go", "--json"], noTools(ctx)).stdout) as {
      trustedHooks: { projects: Array<{ path: string; state: string }> };
    };
    expect(report.trustedHooks.projects).toEqual([{ path: project, state: "ok" }]);
    writeFileSync(hook, JSON.stringify({ schema: "rewa.hook/1", suite: "date" }));
    report = JSON.parse(run(ctx, ["doctor", "--task", "review-go", "--json"], noTools(ctx)).stdout);
    expect(report.trustedHooks.projects).toEqual([{ path: project, state: "changed" }]);
    rmSync(project, { recursive: true, force: true });
    report = JSON.parse(run(ctx, ["doctor", "--task", "review-go", "--json"], noTools(ctx)).stdout);
    expect(report.trustedHooks.projects).toEqual([{ path: project, state: "missing" }]);
    const missingHome = join(ctx.root, "missing-home");
    const missing = run(ctx, ["doctor", "--ascii", "--no-color"], { ...noTools(ctx), HOME: missingHome, USERPROFILE: missingHome });
    expect(missing.stdout).toContain(missingHome);
    expect(missing.stdout).toContain("home folder does not exist");
  }, 130000);
});
