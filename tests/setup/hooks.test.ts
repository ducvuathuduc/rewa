import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, expect, test, vi } from "vitest";
import { HOOK_MARKER, checkHook, hookArgv, hookOutput, hookTargets, packageSpec, parseHookMode, stopAlreadyActive } from "../../src/setup/hooks.js";
import { projectKey } from "../../src/setup/trust.js";
import { removeTemp } from "../../src/temp.js";

const cli = resolve("dist/rewa-cli.js");
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) removeTemp(root);
});
function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}
function hook(args: string[], input: unknown, cwd: string, env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(process.execPath, [cli, "hook", ...args], { cwd, env, input: JSON.stringify(input), encoding: "utf8", timeout: 120000 });
}

test("review hooks ignore edits outside port and use a short schedule after a port edit", () => {
  const project = resolve("dummy");
  const review = vi.fn(() => ({ decision: "failed" }));
  expect(checkHook("post-edit", { tool_input: { file_path: "notes.txt" } }, project, review)).toBeUndefined();
  expect(checkHook("post-edit", { file_path: "port-other/example.go" }, project, review)).toBeUndefined();
  expect(review).not.toHaveBeenCalled();
  expect(checkHook("post-edit", { tool_input: { file_path: "port/example.go" } }, project, review)?.reason).toContain("REWA failed");
  expect(review).toHaveBeenCalledWith(expect.arrayContaining(["--budget", "12"]));
  expect(checkHook("post-edit", {
    tool_name: "apply_patch", tool_input: "*** Begin Patch\n*** Update File: port/example.go\n*** End Patch",
  }, project, review)?.block).toBe(true);
});

test("the stop hook requires a passing review and a successful receipt replay", () => {
  const project = resolve("dummy");
  const review = vi.fn()
    .mockReturnValueOnce({ decision: "passed", receipt: "runs/test/receipt.json" })
    .mockReturnValueOnce({ decision: "passed", verified: true })
    .mockReturnValueOnce({ decision: "passed", receipt: "runs/test/receipt.json" })
    .mockReturnValueOnce({ decision: "invalid" })
    .mockReturnValueOnce({ decision: "passed" });
  expect(checkHook("stop", {}, project, review)).toBeUndefined();
  expect(review).toHaveBeenNthCalledWith(1, ["--schedule", "full"]);
  expect(review).toHaveBeenNthCalledWith(2, ["--schedule", "full", "--verify", "runs/test/receipt.json"]);
  expect(checkHook("stop", {}, project, review)).toEqual({ reason: expect.stringContaining("did not replay"), block: true });
  expect(checkHook("stop", {}, project, review)?.reason).toContain("without a receipt");
});

test("a Stop that follows a blocking Stop never blocks again (stop_hook_active, Cursor loop_count)", () => {
  const project = resolve("dummy");
  const failed = () => ({ decision: "failed", reason: "case 3 differs" });
  expect(checkHook("stop", {}, project, failed)?.block).toBe(true);
  expect(checkHook("stop", { stop_hook_active: true }, project, failed)).toEqual({
    reason: expect.stringContaining("will not block this stop again"), block: false,
  });
  expect(stopAlreadyActive({ loop_count: 1 })).toBe(true);
  expect(stopAlreadyActive({ stop_hook_active: false, loop_count: 0 })).toBe(false);
  expect(JSON.parse(hookOutput("claude-code", "stop", "x", false))).toEqual({ systemMessage: "x" });
  expect(hookOutput("cursor", "stop", "x", false)).toBe("x");
});

test("an incomplete Stop caused by a missing toolchain reports rewa doctor and never blocks", () => {
  const project = resolve("dummy");
  const missing = () => ({ decision: "incomplete", reason: "go toolchain not found on PATH" });
  expect(checkHook("stop", {}, project, missing)).toEqual({ reason: expect.stringContaining("rewa doctor"), block: false });
});

test("regression: the CLI Stop hook with stop_hook_active true returns a message instead of blocking", () => {
  const project = temp("rewa-hook-project-");
  const blocking = hook(["--project", project, "--client", "claude-code", "--event", "stop", "--suite", "escape"], {}, project);
  expect(blocking.status, blocking.stderr).toBe(0);
  expect(JSON.parse(blocking.stdout)).toEqual({ decision: "block", reason: expect.stringContaining("port/") });
  const again = hook(["--project", project, "--client", "claude-code", "--event", "stop", "--suite", "escape"], { stop_hook_active: true }, project);
  expect(again.status, again.stderr).toBe(0);
  expect(JSON.parse(again.stdout)).toEqual({ systemMessage: expect.stringContaining("port/") });
});

test("regression: a hook run leaves no rewa-hook-* temp dir and removes its run directory", () => {
  const project = temp("rewa-hook-project-");
  mkdirSync(join(project, "port"));
  cpSync(resolve("review/escape/good/escape.go"), join(project, "port", "escape.go"));
  const leaks = () => readdirSync(tmpdir()).filter((name) => name.startsWith("rewa-hook-") && !name.startsWith("rewa-hook-project-"));
  const before = leaks();
  const result = hook(["--client", "codex", "--event", "post-edit", "--suite", "escape"], { cwd: project, tool_input: { file_path: "port/escape.go" } }, project);
  expect(result.status, result.stderr).toBe(0);
  expect(leaks()).toEqual(before);
  expect(existsSync(join(project, ".rewa"))).toBe(false);
}, 130000);

test("the plugin Stop hook runs only in a project that the user allowed on this computer", () => {
  const project = temp("rewa-hook-project-");
  const home = join(temp("rewa-hook-home-"), "home");
  mkdirSync(home);
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const stop = () => hook(["--client", "claude-code", "--event", "stop", "--opt-in"], { cwd: project }, project, env);
  const notAllowed = { systemMessage: expect.stringContaining("rewa setup --hooks") };
  const none = stop();
  expect(none.status, none.stderr).toBe(0);
  expect(none.stdout.trim()).toBe("{}");

  // A hook file in the project alone starts nothing.
  mkdirSync(join(project, ".rewa"));
  const file = join(project, ".rewa", "hook.json");
  writeFileSync(file, JSON.stringify({ schema: "rewa.hook/1", suite: "escape" }));
  const alone = stop();
  expect(alone.status, alone.stderr).toBe(0);
  expect(JSON.parse(alone.stdout)).toEqual(notAllowed);

  // Setup without a mode allows the file that the project already has, and records the project with the digest of that file.
  // Codex is used here so that the project gets no Claude Code hook of its own and the plugin hook stays the one that answers.
  const allowed = spawnSync(process.execPath, [cli, "setup", "--agent", "codex", "--hooks"], { cwd: project, env, encoding: "utf8", timeout: 60000 });
  expect(allowed.status, allowed.stdout + allowed.stderr).toBe(0);
  expect(allowed.stdout).toContain("The hooks may run REWA in this project.");
  expect(allowed.stdout).toContain("Allowed .rewa/hook.json of this project as it is: suite escape.");
  expect(readFileSync(file, "utf8")).toBe(JSON.stringify({ schema: "rewa.hook/1", suite: "escape" }));
  const trustFile = join(home, ".rewa", "trusted-hooks.json");
  const trust = JSON.parse(readFileSync(trustFile, "utf8"));
  expect(trust.schema).toBe("rewa.trusted-hooks/1");
  expect(Object.keys(trust.projects)).toEqual([projectKey(project)]);
  expect(trust.projects[projectKey(project)]).toMatch(/^[0-9a-f]{64}$/);
  const checked = stop();
  expect(JSON.parse(checked.stdout)).toEqual({ decision: "block", reason: expect.stringContaining("port/") });

  // A record whose folder is spelled with other letters is the same project on Windows.
  if (process.platform === "win32") {
    const spelled = Object.fromEntries(Object.entries(trust.projects).map(([p, d]) => [p.toUpperCase(), d]));
    writeFileSync(trustFile, JSON.stringify({ ...trust, projects: spelled }));
    expect(JSON.parse(stop().stdout)).toEqual({ decision: "block", reason: expect.stringContaining("port/") });
    writeFileSync(trustFile, JSON.stringify(trust));
  }

  // A file that changed after the allowance is not the file that was allowed.
  writeFileSync(file, JSON.stringify({ schema: "rewa.hook/1", suite: "date" }));
  expect(JSON.parse(stop().stdout)).toEqual(notAllowed);

  // A mode of your own does not replace a file that REWA did not write.
  const own = spawnSync(process.execPath, [cli, "setup", "--agent", "claude-code", "--hooks", "--hook-suite", "escape"], { cwd: project, env, encoding: "utf8", timeout: 60000 });
  expect(own.status).toBe(1);
  expect(own.stdout).toContain("without a mode");
  expect(readFileSync(file, "utf8")).toBe(JSON.stringify({ schema: "rewa.hook/1", suite: "date" }));

  mkdirSync(join(project, ".claude"));
  writeFileSync(join(project, ".claude", "settings.local.json"), JSON.stringify({ hooks: { Stop: [{ hooks: [{ command: "x " + HOOK_MARKER }] }] } }));
  const twice = stop();
  expect(twice.stdout.trim()).toBe("{}");
}, 120000);

test("setup merges into an existing hooks array, keeps the user's handler and undo restores the file byte for byte", () => {
  const root = temp("rewa-hook-test-");
  const cwd = join(root, "project test");
  const home = join(root, "isolated home");
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  mkdirSync(home);
  mkdirSync(join(cwd, ".claude"), { recursive: true });
  const file = join(cwd, ".claude", "settings.local.json");
  const existing = '{\n  "permissions": {"allow": ["Read"]},\n  "hooks": {\n    "PostToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": "my-lint"}]}]\n  }\n}\n';
  writeFileSync(file, existing);
  const invoke = (args: string[], expected: number) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, env, encoding: "utf8", timeout: 60000 });
    expect(result.status, result.stdout + result.stderr).toBe(expected);
    return result.stdout;
  };
  const install = ["setup", "--agent", "claude-code", "--hooks", "--hook-suite", "escape"];
  invoke(install, 0);
  const config = JSON.parse(readFileSync(file, "utf8"));
  expect(config.permissions).toEqual({ allow: ["Read"] });
  expect(config.hooks.PostToolUse[0]).toEqual({ matcher: "Bash", hooks: [{ type: "command", command: "my-lint" }] });
  expect(config.hooks.PostToolUse[1].hooks[0].command).toContain(HOOK_MARKER);
  expect(config.hooks.Stop[0].hooks[0].command).toContain(HOOK_MARKER);
  expect(JSON.parse(readFileSync(join(cwd, ".rewa", "hook.json"), "utf8"))).toEqual({ schema: "rewa.hook/1", suite: "escape" });
  const trustFile = join(home, ".rewa", "trusted-hooks.json");
  expect(JSON.parse(readFileSync(trustFile, "utf8")).projects).toEqual({ [projectKey(cwd)]: expect.stringMatching(/^[0-9a-f]{64}$/) });
  expect(invoke(install, 0)).toContain("unchanged " + file);
  invoke(["setup", "--uninstall"], 0);
  expect(readFileSync(file, "utf8")).toBe(existing);
  expect(existsSync(join(cwd, ".rewa", "hook.json"))).toBe(false);
  expect(JSON.parse(readFileSync(trustFile, "utf8")).projects).toEqual({});
}, 60000);

test("setup --hook-manifest pins the owner manifest and digest in the hook command", () => {
  const root = temp("rewa-hook-test-");
  const cwd = join(root, "project");
  const home = join(root, "home");
  mkdirSync(join(cwd, "rewa"), { recursive: true });
  mkdirSync(home);
  writeFileSync(join(cwd, "rewa", "project.json"), "{}\n");
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  const digest = "a".repeat(64);
  const run = (args: string[]) => spawnSync(process.execPath, [cli, "setup", "--agent", "codex", ...args], { cwd, env, encoding: "utf8", timeout: 60000 });
  // Without a mode and without a hook file there is nothing to allow.
  expect(run(["--hooks"]).status).toBe(2);
  const ok = run(["--hooks", "--hook-manifest", "rewa/project.json", "--hook-sha256", digest]);
  expect(ok.status, ok.stdout + ok.stderr).toBe(0);
  const hooks = readFileSync(join(cwd, ".codex", "hooks.json"), "utf8");
  const command: string = JSON.parse(hooks).hooks.Stop[0].hooks[0].command;
  const encoded = /Buffer\.from\('([^']+)'/.exec(command)![1]!;
  expect(JSON.parse(Buffer.from(encoded, "base64").toString("utf8"))).toEqual(
    ["npx", "-y", packageSpec(), "hook", "--client", "codex", "--event", "stop", "--manifest", "rewa/project.json", "--sha256", digest],
  );
  expect(run(["--hooks", "--hook-manifest", "../outside.json", "--hook-sha256", digest]).status).toBe(2);
  expect(run(["--hooks", "--hook-manifest", "rewa/project.json", "--hook-sha256", "xyz"]).status).toBe(2);
  // With the hook file in place, `--hooks` alone would allow it as it is. A manifest runs the code of the project, so setup asks first, and here it has no terminal to ask in.
  const alone = run(["--hooks"]);
  expect(alone.status).toBe(2);
  expect(alone.stdout + alone.stderr).toContain("--hook-manifest <file> --hook-sha256 <digest>");
  // The refused run changed nothing: the record still holds the one allowance of the explicit run.
  const record = JSON.parse(readFileSync(join(home, ".rewa", "trusted-hooks.json"), "utf8"));
  expect(Object.keys(record.projects)).toEqual([projectKey(cwd)]);
  // A manifest outside of the project is never taken from the file.
  writeFileSync(join(cwd, ".rewa", "hook.json"), JSON.stringify({ schema: "rewa.hook/1", manifest: "../outside.json", sha256: digest }));
  const outside = run(["--hooks"]);
  expect(outside.status).toBe(2);
  expect(outside.stdout + outside.stderr).toContain("a manifest inside the project");
}, 60000);

test("generated project hook files hold no absolute path, machine path or Node path", () => {
  const cwd = temp("rewa-hook-paths-");
  const ctx = { home: join(cwd, "home"), cwd, platform: process.platform, env: {} };
  for (const client of ["claude-code", "codex", "cursor", "gemini-cli", "kiro"] as const) {
    for (const mode of [{ suite: "escape" as const }, { manifest: "rewa/project.json", sha256: "b".repeat(64) }]) {
      for (const target of hookTargets(ctx, client, mode)) {
        expect(target.file.startsWith(cwd)).toBe(true);
        const text = target.kind === "text" ? target.text : JSON.stringify(target.value);
        const decoded = [...text.matchAll(/Buffer\.from\('([^']+)'/g)].map((m) => Buffer.from(m[1]!, "base64").toString("utf8")).join("\n");
        for (const body of [text, decoded]) {
          expect(body, client).not.toContain(":\\");
          expect(body, client).not.toContain("/Users/");
          expect(body, client).not.toContain(process.execPath);
          expect(body, client).not.toContain(cwd);
        }
      }
    }
  }
  expect(hookArgv("codex", "stop", { suite: "date" }).slice(0, 3)).toEqual(["npx", "-y", packageSpec()]);
  const mode = (manifest: string) => parseHookMode(Buffer.from(JSON.stringify({ schema: "rewa.hook/1", manifest, sha256: "d".repeat(64) })));
  expect(mode("rewa/project.json")).toEqual({ manifest: "rewa/project.json", sha256: "d".repeat(64) });
  for (const outside of ["../outside.json", "rewa/../../x.json", "/etc/passwd", "C:/Windows/win.ini", "C:win.ini"]) {
    expect(() => mode(outside), outside).toThrow();
  }
  expect(() => hookArgv("codex", "stop", { manifest: "a b.json", sha256: "c".repeat(64) })).toThrow("unsafe");
  expect(JSON.parse(hookOutput("claude-code", "stop", "repair"))).toEqual({ decision: "block", reason: "repair" });
  expect(JSON.parse(hookOutput("codex", "stop", "repair"))).toEqual({ decision: "block", reason: "repair" });
  expect(JSON.parse(hookOutput("cursor", "stop", "repair"))).toEqual({ followup_message: "repair" });
  expect(JSON.parse(hookOutput("gemini-cli", "stop", "repair"))).toEqual({ decision: "deny", reason: "repair" });
  expect(hookOutput("kiro", "stop", "repair")).toBe("repair");
});
