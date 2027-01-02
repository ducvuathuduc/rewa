// `doctor tools`, `doctor fix`, `setup status` and `setup verify`.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REWA } from "../../src/product.js";
import { setupCommand } from "../../src/setup/commands.js";
import { readSetupState } from "../../src/setup/installer.js";
import type { DoctorCheck, DoctorReport } from "../../src/setup/doctor.js";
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

interface Options {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  doctor?: DoctorReport;
}

async function rewa(argv: readonly string[], o: Options = {}): Promise<{ code: number; out: string; err: string }> {
  const home = temp("rewa-doctor-setup-home-");
  const cwd = o.cwd ?? temp("rewa-doctor-setup-cwd-");
  const env = o.env ?? { HOME: home, USERPROFILE: home };
  let out = "";
  let err = "";
  const code = await run(argv, { out: (t) => (out += t), err: (t) => (err += t) }, REWA, () => "0.0.0", {
    commands: [setupCommand, ...REWA_COMMANDS],
    context: { cwd, env, services: o.doctor === undefined ? {} : { doctorReport: () => Promise.resolve(o.doctor) } },
  });
  return { code, out, err };
}

function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      out.push(`${relative(dir, path).split("\\").join("/")}${entry.isDirectory() ? "/" : ""}`);
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return out.sort();
}

const CHECKS: DoctorCheck[] = [
  { name: "node", ok: true, version: "v22.0.0", path: "/bin/node", languages: ["TypeScript"] },
  { name: "go", ok: true, version: "go version go1.23", path: "/bin/go", languages: ["Go"] },
  { name: "tsc", ok: true, version: "Version 5.9.3", path: "/bin/node", languages: ["TypeScript"] },
  { name: "rustc", ok: false, fix: "Install Rust from https://rust-lang.org/tools/install/", languages: ["Rust"] },
  { name: "javac", ok: false, fix: "Install a JDK 21+ from https://adoptium.net/", languages: ["Java"] },
];

describe("rewa doctor tools", () => {
  it("lists only the tools found, with path and version, as text and JSON", async () => {
    const doctor: DoctorReport = { ok: false, checks: CHECKS, ready: ["TypeScript", "Go"] };
    const text = await rewa(["doctor", "tools"], { doctor });
    expect(text.code).toBe(0);
    expect(text.err).toBe("");
    expect(text.out).toContain("node");
    expect(text.out).toContain("v22.0.0");
    expect(text.out).toContain("/bin/node");
    expect(text.out).toContain("go");
    expect(text.out).toContain("go version go1.23");
    expect(text.out).not.toContain("rustc");
    expect(text.out).not.toContain("javac");
    expect(text.out).not.toContain("tsc");

    const json = await rewa(["doctor", "tools", "--json"], { doctor });
    expect(json.code).toBe(0);
    const doc = JSON.parse(json.out) as { schema: string; ok: boolean; tools: { name: string; version: string; path?: string }[] };
    expect(doc.schema).toBe("rewa.doctor-tools/1");
    expect(doc.ok).toBe(true);
    expect(doc.tools).toEqual([
      { name: "node", version: "v22.0.0", path: "/bin/node" },
      { name: "go", version: "go version go1.23", path: "/bin/go" },
    ]);
  });
});

describe("rewa doctor fix", () => {
  it("prints only the fix line of each missing tool and exits 3", async () => {
    const doctor: DoctorReport = { ok: false, checks: CHECKS, ready: ["TypeScript", "Go"] };
    const r = await rewa(["doctor", "fix"], { doctor });
    expect(r.code).toBe(3);
    expect(r.err).toBe("");
    expect(r.out).toBe("Install Rust from https://rust-lang.org/tools/install/\nInstall a JDK 21+ from https://adoptium.net/\n");

    const json = await rewa(["doctor", "fix", "--json"], { doctor });
    expect(json.code).toBe(3);
    expect(JSON.parse(json.out)).toEqual({
      schema: "rewa.doctor-fix/1",
      ok: false,
      fixes: [
        { tool: "rustc", fix: "Install Rust from https://rust-lang.org/tools/install/" },
        { tool: "javac", fix: "Install a JDK 21+ from https://adoptium.net/" },
      ],
    });
  });

  it("exits 0 with no output when every tool is here", async () => {
    const doctor: DoctorReport = {
      ok: true,
      checks: CHECKS.map((c) => (c.ok ? c : { name: c.name, ok: true, version: "1.0", path: `/bin/${c.name}` })),
      ready: ["TypeScript", "Go", "Rust", "Java"],
    };
    const r = await rewa(["doctor", "fix"], { doctor });
    expect(r.code).toBe(0);
    expect(r.out).toBe("");
    expect(r.err).toBe("");
  });
});

describe("rewa setup status", () => {
  it("matches setup --list on a fixture home and changes nothing", async () => {
    const home = temp("rewa-setup-status-home-");
    const cwd = temp("rewa-setup-status-cwd-");
    const emptyPath = temp("rewa-setup-status-path-");
    const env = { HOME: home, USERPROFILE: home, PATH: emptyPath };
    const installed = await rewa(["setup", "--agent", "codex"], { cwd, env });
    expect(installed.code, installed.err).toBe(0);

    const before = tree(home);
    const status = await rewa(["setup", "status"], { cwd, env });
    const list = await rewa(["setup", "--list"], { cwd, env });
    expect(status.code).toBe(0);
    expect(status.err).toBe("");
    expect(status.out).toBe(list.out);
    expect(status.out).toContain("Detected agents:");

    const statusJson = await rewa(["setup", "status", "--json"], { cwd, env });
    const listJson = await rewa(["setup", "--list", "--json"], { cwd, env });
    expect(statusJson.code).toBe(0);
    expect(statusJson.out).toBe(listJson.out);
    const doc = JSON.parse(statusJson.out) as { agents: unknown[]; files: { path: string }[]; trustedProjects: unknown[]; runtime: { node: string } };
    expect(doc.files.length).toBeGreaterThan(0);
    expect(tree(home)).toEqual(before);
  });
});

describe("rewa setup verify", () => {
  it("reports ok and exits 0 for an untouched install, and names edited or missing files with exit 1", async () => {
    const home = temp("rewa-setup-verify-home-");
    const cwd = temp("rewa-setup-verify-cwd-");
    const emptyPath = temp("rewa-setup-verify-path-");
    const env = { HOME: home, USERPROFILE: home, PATH: emptyPath };
    const installed = await rewa(["setup", "--agent", "codex"], { cwd, env });
    expect(installed.code, installed.err).toBe(0);

    const files = readSetupState(home).files;
    expect(files.length).toBeGreaterThanOrEqual(2);
    const ok = await rewa(["setup", "verify"], { cwd, env });
    expect(ok.code).toBe(0);
    expect(ok.err).toBe("");
    expect(ok.out).toContain("ok");
    for (const file of files) expect(ok.out).toContain(file.path);

    const okJson = await rewa(["setup", "verify", "--json"], { cwd, env });
    expect(okJson.code).toBe(0);
    const okDoc = JSON.parse(okJson.out) as { schema: string; ok: boolean; files: { state: string }[] };
    expect(okDoc).toMatchObject({ schema: "rewa.setup-verify/1", ok: true });
    expect(okDoc.files.every((file) => file.state === "ok")).toBe(true);

    const editedFile = files[0]!;
    writeFileSync(editedFile.path, "changed by hand\n");
    const edited = await rewa(["setup", "verify"], { cwd, env });
    expect(edited.code).toBe(1);
    expect(edited.out).toContain("edited");
    expect(edited.out).toContain(editedFile.path);

    const missingFile = files.find((file) => file.path !== editedFile.path)!;
    if (existsSync(missingFile.path)) unlinkSync(missingFile.path);
    const missing = await rewa(["setup", "verify"], { cwd, env });
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("missing");
    expect(missing.out).toContain(missingFile.path);
  });

  it("exits 0 with a plain message when nothing is installed", async () => {
    const home = temp("rewa-setup-verify-empty-home-");
    const cwd = temp("rewa-setup-verify-empty-cwd-");
    const r = await rewa(["setup", "verify"], { cwd, env: { HOME: home, USERPROFILE: home } });
    expect(r.code).toBe(0);
    expect(r.out).toContain("nothing is installed");
  });
});
