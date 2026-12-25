import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DOCTOR_MISSING, DOCTOR_TASKS, doctorReport } from "../../src/setup/doctor.js";

const base = { home: resolve("no-home"), env: {}, platform: "win32" as const };
const present = (versions: Record<string, string>) => (command: string) => versions[command];

describe("doctorReport", () => {
  it("checks only what each task needs", async () => {
    const all = present({ go: "go version go1.23.4", cargo: "cargo 1.80.0", rustc: "rustc 1.80.0", python3: "Python 3.12.1", npx: "10.8.0" });
    const names = async (task?: (typeof DOCTOR_TASKS)[number]) =>
      (await doctorReport({ ...base, task, probe: all, linkProbe: async () => undefined })).checks.map((c) => c.name);
    expect(await names()).toEqual(["node", "go", "cargo"]);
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
        { name: "node", ok: true, version: process.version },
        { name: "go", ok: false, fix: "winget install GoLang.Go" },
      ],
    });
    const mac = await doctorReport({ ...base, platform: "darwin", task: "review-python", probe: present({ python3: "Python 2.7.18" }) });
    expect(mac.checks[1]).toEqual({ name: "python", ok: false, fix: "brew install python" });
  });

  it("fails review-rust when rustc cannot link and names the Windows fix", async () => {
    const report = await doctorReport({
      ...base, task: "review-rust", probe: present({ rustc: "rustc 1.80.0" }),
      linkProbe: async () => "rustc cannot link a program (link.exe not found)",
    });
    expect(report.ok).toBe(false);
    expect(report.checks[1]).toEqual({ name: "rustc", ok: true, version: "rustc 1.80.0" });
    expect(report.checks[2]!.fix).toContain("install the MSVC C++ build tools or select a GNU toolchain");
    const linked = await doctorReport({ ...base, task: "review-rust", probe: present({ rustc: "rustc 1.80.0" }), linkProbe: async () => undefined });
    expect(linked.ok).toBe(true);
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
      rmSync(home, { recursive: true, force: true });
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
      rmSync(home, { recursive: true, force: true });
    }
  };

  it("prints {ok, task, checks} and exits 0 when ready or 5 when a toolchain is missing", () => {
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
