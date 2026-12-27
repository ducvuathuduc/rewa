import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createDefaultRegistry } from "../../src/adapters/index.js";
import { DOCTOR_MISSING, DOCTOR_TASKS, doctorReport, doctorText } from "../../src/setup/doctor.js";
import { removeTemp } from "../../src/temp.js";

const base = { home: resolve("no-home"), env: {}, platform: "win32" as const };
const present = (versions: Record<string, string>) => (command: string) => versions[command];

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
    const home = mkdtempSync(join(tmpdir(), "rewa-doctor-"));
    try {
      mkdirSync(join(home, ".local", "go", "bin"), { recursive: true });
      const seen: string[] = [];
      await doctorReport({
        home, env: { PATH: "nothing" }, platform: process.platform, task: "review-go",
        probe: (_c, _a, env) => { seen.push(String(env.PATH)); return undefined; },
      });
      expect(seen[0]!.startsWith(join(home, ".local", "go", "bin"))).toBe(true);
    } finally {
      removeTemp(home);
    }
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
