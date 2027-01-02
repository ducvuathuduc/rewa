/**
 * StepCode driver and arm probe. Runs bench/real-projects/stub-step.mjs in
 * place of `step`; every key value is built at runtime and is fake. No test
 * spawns the real StepCode CLI.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { armDifferences, type ArmEntry } from "../../src/bench/arm-check.js";
import { parseStepCommands, parseStepMcpList, probeStepArmInventory } from "../../src/bench/arm-probe.js";
import { NOT_REPORTED } from "../../src/bench/codex-driver.js";
import { fileDigest } from "../../src/bench/held-out.js";
import {
  buildStepArgs, buildStepChildEnv, buildStepRpcArgs, collectStepKeyValues, countRewaMcpCalls,
  mapStepUsage, parseStepEvents, runStep, writeStepArmConfig,
  type ParsedStepEvents, type StepArmHome, type StepCommand,
} from "../../src/bench/step-driver.js";

const ROOT = join(import.meta.dirname, "..", "..");
const STUB_STEP = join(ROOT, "bench", "real-projects", "stub-step.mjs");
const STEP: StepCommand = { command: process.execPath, prefixArgs: [STUB_STEP] };
const fakeKey = (prefix: string) => prefix + randomBytes(18).toString("hex");

let tmp: string;
let realHome: string;
let heldOut: string;
let snapshot: string;
let transcripts: string;
let skillsDir: string;
let authText: string;
let authToken: string;

function writeSkill(dir: string, name: string): string {
  const skillDir = join(dir, name);
  mkdirSync(skillDir, { recursive: true });
  const file = join(skillDir, "SKILL.md");
  writeFileSync(file, `---\nname: ${name}\ndescription: REWA skill ${name}\n---\n\n# ${name}\n`, "utf-8");
  return file;
}

function armHome(arm: "baseline" | "toolkit", name = `arm-${arm}`): StepArmHome {
  return writeStepArmConfig({
    arm, homeDir: join(tmp, name), realHome, forbiddenRoots: [snapshot], heldOutPaths: [heldOut],
    ...(arm === "toolkit" ? { toolkit: { skillsDir, mcpName: "rewa" } } : {}),
  });
}

function run(prompt: string, extra: Partial<Parameters<typeof runStep>[0]> = {}) {
  const arm = extra.arm ?? "baseline";
  return runStep({
    taskId: "t-demo", arm, prompt, model: "step-5", reasoningEffort: "high",
    snapshot, armHome: extra.armHome ?? armHome(arm), transcriptDir: transcripts,
    heldOutPaths: [heldOut], keyValues: [], step: STEP, runId: `run-${arm}`,
    ...extra,
  });
}

function probeOf(record: { transcripts: string[] }): { argv: string[]; env_names: string[]; home: string; prompt: string; model_arg: string; skills: string[] } {
  for (const file of record.transcripts) {
    for (const line of readFileSync(file, "utf-8").split(/\r?\n/)) {
      if (!line.includes('"fake_probe"')) continue;
      const event = JSON.parse(line) as { type?: string; [key: string]: unknown };
      if (event.type === "fake_probe") return event as unknown as { argv: string[]; env_names: string[]; home: string; prompt: string; model_arg: string; skills: string[] };
    }
  }
  throw new Error("no fake_probe event in the transcripts");
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "step-driver-"));
  realHome = join(tmp, "real-step");
  heldOut = join(tmp, "bench", "private");
  snapshot = join(tmp, "snapshot");
  transcripts = join(tmp, "transcripts");
  skillsDir = join(tmp, "rewa-skills");
  for (const d of [realHome, heldOut, snapshot, skillsDir]) mkdirSync(d, { recursive: true });
  authToken = fakeKey("at");
  authText = JSON.stringify({ mode: "oauth", tokens: { access: authToken, refresh: fakeKey("rt") } });
  writeFileSync(join(realHome, "auth.json"), authText);
  writeSkill(skillsDir, "rewa-rewrite");
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe("parseStepEvents", () => {
  const stream = [
    JSON.stringify({ type: "session", version: 3, id: "sess-1", cwd: "C:/work" }),
    JSON.stringify({ type: "entry_appended", entry: { type: "custom", customType: "step.activity_capabilities", data: { version: 1 } } }),
    JSON.stringify({ type: "entry_appended", entry: { type: "custom", customType: "step.activity", data: { kind: "skill", stage: "discovered", name: "$rewa-rewrite", resourceId: "C:/repo/skills/rewa-rewrite/SKILL.md" } } }),
    JSON.stringify({ type: "entry_appended", entry: { type: "custom", customType: "step.activity", data: { kind: "skill", stage: "discovered", name: "$other-skill", resourceId: "C:/repo/skills/other/SKILL.md" } } }),
    JSON.stringify({ type: "agent_start" }),
    JSON.stringify({ type: "turn_start" }),
    JSON.stringify({ type: "message_end", message: { role: "assistant", model: "step-5", content: [{ type: "text", text: "first" }], usage: { input: 100, output: 10, cacheRead: 20, cacheWrite: 5, reasoning: 3, totalTokens: 135, cost: { total: 0 } } } }),
    "not json",
    JSON.stringify({ type: "turn_end", messageRole: "assistant", toolResultCount: 0 }),
    JSON.stringify({ type: "turn_start" }),
    JSON.stringify({ type: "message_end", message: { role: "assistant", model: "step-5", content: [{ type: "text", text: "final answer" }], usage: { input: 200, output: 20, cacheRead: 40, cacheWrite: 10, reasoning: 7, totalTokens: 270, cost: { total: 0 } } } }),
    JSON.stringify({ type: "turn_end", messageRole: "assistant", toolResultCount: 0 }),
    JSON.stringify({ type: "agent_end", willRetry: false, messageCount: 2 }),
    JSON.stringify({ type: "agent_settled", aborted: false }),
  ].join("\n");

  it("sums assistant usage fields apart, keeps the final text, model, skills and event counts", () => {
    const p: ParsedStepEvents = parseStepEvents(stream, { rewaSkillsRoot: "C:/repo/skills/rewa-rewrite" });
    expect(p.stepUsage).toEqual({ input: 300, output: 30, cacheRead: 60, cacheWrite: 15, reasoning: 10, totalTokens: 405 });
    expect(p.model).toBe("step-5");
    expect(p.finalMessage).toBe("final answer");
    expect(p.sessionId).toBe("sess-1");
    expect(p.turnsCompleted).toBe(2);
    expect(p.badLines).toBe(1);
    expect(p.discoveredSkills).toEqual(["rewa-rewrite", "other-skill"]);
    expect(p.rewaSkillLoads).toBe(1);
    expect(p.eventCounts).toMatchObject({ session: 1, entry_appended: 3, message_end: 2, turn_end: 2, agent_settled: 1 });
    expect(p.errorEvents).toBe(0);
    expect(p.rateLimitSeen).toBe(false);
  });

  it("marks usage not reported with no assistant usage or a missing field, and ignores cost", () => {
    expect(Object.values(parseStepEvents("").stepUsage)).toEqual(Array(6).fill(NOT_REPORTED));
    const p = parseStepEvents(JSON.stringify({ type: "message_end", message: { role: "assistant", model: "step-5", content: "hi", usage: { input: 4, output: 5 } } }));
    expect(p.stepUsage).toEqual({ input: 4, output: 5, cacheRead: NOT_REPORTED, cacheWrite: NOT_REPORTED, reasoning: NOT_REPORTED, totalTokens: NOT_REPORTED });
    expect(p.finalMessage).toBe("hi");
    const mapped = mapStepUsage({ input: 4, output: 5, cacheRead: 1, cacheWrite: 2, reasoning: 3, totalTokens: 12 });
    expect(mapped.usage).toEqual({ input_tokens: 5, cached_input_tokens: 1, output_tokens: 5, reasoning_output_tokens: 3 });
    expect(mapped.otherUsage).toEqual({ cache_write_input_tokens: 2, total_tokens: 12 });
  });

  it("reads a rate limit from an assistant error message", () => {
    const p = parseStepEvents(JSON.stringify({ type: "message_end", message: { role: "assistant", model: "step-5", content: [], stopReason: "error", errorMessage: "429 rate limit exceeded", usage: { input: 1, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 1 } } }));
    expect(p.errorEvents).toBe(1);
    expect(p.rateLimitSeen).toBe(true);
  });
});

describe("command line and child environment", () => {
  it("builds the baseline and toolkit arguments with the prompt as one argument and the model pinned", () => {
    const base = buildStepArgs({ arm: "baseline", prompt: "Reply with the single word OK.", model: "step-5", snapshot: "C:/snap" });
    expect(base).toEqual([
      "-p", "Reply with the single word OK.", "--mode", "json", "--no-session", "-C", "C:/snap", "--no-update-check",
      "--approval-mode", "auto", "--non-interactive-approval", "allow", "--model", "step-5",
      "--no-skills", "--no-extensions", "--no-prompt-templates", "--no-approve",
    ]);
    expect(base.filter((a) => a === "OK.")).toEqual([]);
    const tk = buildStepArgs({ arm: "toolkit", prompt: "p", model: "step-5", snapshot: "C:/snap", skillsDir: "C:/skills" });
    expect(tk).toContain("--no-skills");
    expect(tk.slice(tk.indexOf("--approve"))).toEqual(["--approve", "--skill", "C:/skills"]);
    expect(tk).not.toContain("--no-tools");
    expect(tk).not.toContain("--no-approve");
    expect(() => buildStepArgs({ arm: "baseline", prompt: "p", model: "step-5", snapshot: "s", skillsDir: "C:/skills" })).toThrow(/Baseline_Arm/);
    expect(() => buildStepArgs({ arm: "toolkit", prompt: "p", model: "step-5", snapshot: "s" })).toThrow(/Toolkit_Arm/);
    expect(buildStepRpcArgs({ arm: "toolkit", snapshot: "C:/snap", skillsDir: "C:/skills" })).toEqual([
      "--mode", "rpc", "--no-session", "--no-update-check", "-C", "C:/snap", "--no-skills", "--no-extensions", "--no-prompt-templates",
      "--approve", "--skill", "C:/skills",
    ]);
  });

  it("scrubs keys, the held-out key, StepCode variables and held-out paths from the child environment", () => {
    const key = fakeKey("sk-");
    const vaultKey = fakeKey("vault");
    const env = buildStepChildEnv(
      {
        PATH: "/bin", TEMP: "/tmp", HOME: "/real-home", USERPROFILE: "/real-home", HOMEDRIVE: "C:", HOMEPATH: "\\Users\\x",
        FIREWORKS_API_KEY: key, STEP_API_KEY: key, STEP_MODEL: "other", STEPCODE_CONFIG_PATH: "/x",
        TWINPORT_HELDOUT_KEY: vaultKey, TWINPORT_BENCH_HOME: "/bench", CODEX_HOME: "/codex",
        GOPATH: join(heldOut, "go"), LANG: key, JAVA_HOME: "/jdk", RANDOM_VAR: "1",
      },
      { homeDir: "/arm", heldOutPaths: [heldOut], keyValues: [key, vaultKey] },
    );
    expect(env).toEqual({ PATH: "/bin", TEMP: "/tmp", JAVA_HOME: "/jdk", HOME: "/arm", USERPROFILE: "/arm" });
    writeFileSync(join(tmp, ".env"), `TWINPORT_HELDOUT_KEY=${vaultKey}\nOTHER=1\n`);
    const keys = collectStepKeyValues({ env: { SIE_API_KEY: key, TWINPORT_HELDOUT_KEY: "env-vault-key" }, root: tmp });
    expect(keys).toEqual(expect.arrayContaining([key, "env-vault-key", vaultKey]));
  });
});

describe("arm home", () => {
  it("writes an empty Baseline config and the REWA MCP server for the Toolkit_Arm", () => {
    const b = armHome("baseline");
    expect(readdirSync(b.homeDir).sort()).toEqual([".stepcode", ".twinport-arm"]);
    expect(readFileSync(join(b.codexHome, "config.toml"), "utf-8")).not.toMatch(/mcp_servers|twinport/);
    expect(existsSync(join(b.codexHome, "auth.json"))).toBe(false);

    const t = armHome("toolkit");
    const config = readFileSync(join(t.codexHome, "config.toml"), "utf-8");
    expect(config).toContain("[mcp_servers.rewa]");
    expect(config).toContain("twinport-mcp");
    expect(config).toContain("startup_timeout_sec = 120");
    expect(t.skillsDir).toBe(resolve(skillsDir));
    expect(readFileSync(join(t.homeDir, ".twinport-arm"), "utf-8").trim()).toBe("toolkit");
  });

  it("refuses a foreign directory, an overlap, a missing skills directory and a wrong arm shape", () => {
    const foreign = join(tmp, "foreign");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "keep.txt"), "x");
    expect(() => writeStepArmConfig({ arm: "baseline", homeDir: foreign, realHome, forbiddenRoots: [], heldOutPaths: [heldOut] })).toThrow(/not a Twinport arm home/);
    expect(existsSync(join(foreign, "keep.txt"))).toBe(true);
    expect(() => writeStepArmConfig({ arm: "baseline", homeDir: join(snapshot, "h"), realHome, forbiddenRoots: [snapshot], heldOutPaths: [heldOut] })).toThrow(/overlaps/);
    expect(() => writeStepArmConfig({ arm: "baseline", homeDir: join(realHome, "h"), realHome, forbiddenRoots: [], heldOutPaths: [heldOut] })).toThrow(/overlaps/);
    expect(() => writeStepArmConfig({ arm: "toolkit", homeDir: join(tmp, "h-missing"), realHome, forbiddenRoots: [], heldOutPaths: [heldOut], toolkit: { skillsDir: join(tmp, "nope"), mcpName: "rewa" } })).toThrow(/skills directory is missing/);
    expect(() => writeStepArmConfig({ arm: "baseline", homeDir: join(tmp, "h-a"), realHome, forbiddenRoots: [], heldOutPaths: [heldOut], toolkit: { skillsDir, mcpName: "rewa" } })).toThrow(/Baseline_Arm/);
    expect(() => writeStepArmConfig({ arm: "toolkit", homeDir: join(tmp, "h-b"), realHome, forbiddenRoots: [], heldOutPaths: [heldOut] })).toThrow(/Toolkit_Arm/);
  });
});

describe("runStep with the stub StepCode", () => {
  it("records a completed run with usage sums, final message, pinned model, arm home and a scrubbed env", async () => {
    const key = fakeKey("fw_");
    const r = await run("Reply with the single word OK.", { keyValues: [key], env: { ...process.env, FIREWORKS_API_KEY: key, TWINPORT_HELDOUT_KEY: "vault-key-value" } });
    expect(r.status).toBe("completed");
    expect(r.exitCode).toBe(0);
    expect(r.agent).toBe("step");
    expect(r.requestedModel).toBe("step-5");
    expect(r.returnedModel).toBe("step-5");
    expect(r.stepUsage).toEqual({ input: 1000, output: 100, cacheRead: 200, cacheWrite: 50, reasoning: 30, totalTokens: 1350 });
    expect(r.usage).toEqual({ input_tokens: 1200, cached_input_tokens: 200, output_tokens: 100, reasoning_output_tokens: 30 });
    expect(r.otherUsage).toEqual({ cache_write_input_tokens: 50, total_tokens: 1350 });
    expect(r.finalMessage).toBe("OK");
    expect(r.turnsCompleted).toBe(1);
    expect(r.eventCounts).toMatchObject({ session: 1, entry_appended: 1, message_end: 2, turn_end: 1, agent_settled: 1 });
    expect(r.discoveredSkills).toEqual([]);
    expect(r.rewaSkillLoads).toBe(0);
    expect(r.transcripts).toHaveLength(2);
    const p = probeOf(r);
    expect(p.argv).toContain("--model");
    expect(p.argv[p.argv.indexOf("--model") + 1]).toBe("step-5");
    expect(p.argv).toContain("--no-skills");
    expect(p.argv).toContain("--no-approve");
    expect(p.prompt).toBe("Reply with the single word OK.");
    expect(resolve(p.home)).toBe(resolve(join(tmp, "arm-baseline")));
    const names = p.env_names.map((n) => n.toUpperCase());
    for (const n of ["FIREWORKS_API_KEY", "TWINPORT_HELDOUT_KEY", "STEP_API_KEY", "CODEX_HOME"]) expect(names).not.toContain(n);
    expect(readFileSync(r.transcripts[0]!, "utf-8")).not.toContain(key);
    expect(readFileSync(r.transcripts[0]!, "utf-8")).not.toContain(authToken);
    // The arm home and the copied sign-in file are removed; the real home is untouched.
    expect(existsSync(join(tmp, "arm-baseline"))).toBe(false);
    expect(readFileSync(join(realHome, "auth.json"), "utf-8")).toBe(authText);
    expect(readdirSync(realHome)).toEqual(["auth.json"]);
  });

  it("loads the REWA skills for the Toolkit_Arm and counts the skill activity entries", async () => {
    const r = await run("Reply with the single word OK.", { arm: "toolkit" });
    expect(r.status).toBe("completed");
    expect(r.discoveredSkills).toEqual(["rewa-rewrite"]);
    expect(r.rewaSkillLoads).toBe(1);
    const p = probeOf(r);
    expect(p.argv).toContain("--approve");
    expect(p.argv[p.argv.indexOf("--skill") + 1]).toBe(resolve(skillsDir));
    expect(p.skills).toEqual(["rewa-rewrite"]);
    expect(existsSync(join(tmp, "arm-toolkit"))).toBe(false);
  });

  it("records the returned model, not reported usage, sums two turns, a non-zero exit and a rate limit", async () => {
    expect((await run("MODE:model")).returnedModel).toBe("step-5-2027-01-01");
    const none = await run("MODE:no-usage");
    expect(Object.values(none.stepUsage)).toEqual(Array(6).fill(NOT_REPORTED));
    expect(Object.values(none.usage)).toEqual(Array(4).fill(NOT_REPORTED));
    expect(none.otherUsage).toEqual({});
    const two = await run("MODE:two-turns");
    expect(two.stepUsage).toEqual({ input: 1000, output: 100, cacheRead: 200, cacheWrite: 50, reasoning: 30, totalTokens: 1350 });
    expect(two.turnsCompleted).toBe(2);
    const e = await run("MODE:exit3");
    expect([e.status, e.reason, e.exitCode]).toEqual(["failed", "non-zero exit", 3]);
    const rl = await run("MODE:ratelimit");
    expect(rl.rateLimited).toBe(true);
    expect(rl.errorEvents).toBe(1);
  });

  it("redacts key values, bearer headers and the copied sign-in token before writing transcripts", async () => {
    const key = fakeKey("sk-");
    const r = await run(`MODE:leak KEY=${key}`, { keyValues: [key] });
    expect(r.status).toBe("completed");
    const all = r.transcripts.map((p) => readFileSync(p, "utf-8")).join("\n");
    expect(all).not.toContain(key);
    expect(all).not.toContain(authToken);
    expect(all).toContain("Authorization: [redacted]");
    expect(all).toContain("[redacted]");
  });

  it("fails with transcript redaction and writes nothing when redaction fails", async () => {
    const key = fakeKey("sk-");
    const leaky = await run(`MODE:leak KEY=${key}`, { keyValues: [key], redactFn: (t) => t });
    expect([leaky.status, leaky.reason]).toEqual(["failed", "transcript redaction"]);
    expect(leaky.redactionFindings.length).toBeGreaterThan(0);
    expect(JSON.stringify(leaky)).not.toContain(key);
    expect(JSON.stringify(leaky)).not.toContain(authToken);
    const thrown = await run("MODE:ok", { redactFn: () => { throw new Error("boom"); }, runId: "run-2" });
    expect(thrown.reason).toBe("transcript redaction");
    expect(existsSync(transcripts) ? readdirSync(transcripts) : []).toEqual([]);
  });

  it("stops the whole process tree within 10 s of the wall limit", async () => {
    const r = await run("MODE:hang", { wallLimitMs: 1500 });
    expect([r.status, r.reason, r.timedOut]).toEqual(["failed", "wall-time limit", true]);
    expect(r.stopAfterLimitMs!).toBeLessThan(10_000);
    expect(r.durationMs).toBeLessThan(1500 + 10_000);
    const line = readFileSync(r.transcripts[0]!, "utf-8").split("\n").find((l) => l.includes("fake.grandchild"));
    const pid = JSON.parse(line!).pid as number;
    await new Promise((d) => setTimeout(d, 500));
    expect(() => process.kill(pid, 0)).toThrow();
    expect(existsSync(join(tmp, "arm-baseline"))).toBe(false);
  }, 30_000);

  it("removes the arm home when the sign-in file is missing and refuses a foreign directory", async () => {
    const emptyReal = join(tmp, "empty-real");
    mkdirSync(emptyReal);
    const home = writeStepArmConfig({ arm: "baseline", homeDir: join(tmp, "arm-no-auth"), realHome: emptyReal, forbiddenRoots: [snapshot], heldOutPaths: [heldOut] });
    await expect(runStep({
      taskId: "t", arm: "baseline", prompt: "p", model: "step-5", reasoningEffort: "high", snapshot,
      armHome: home, transcriptDir: transcripts, heldOutPaths: [heldOut], keyValues: [], step: STEP,
    })).rejects.toThrow(/no auth\.json/);
    expect(existsSync(home.homeDir)).toBe(false);

    const foreign = join(tmp, "foreign-run");
    mkdirSync(foreign);
    writeFileSync(join(foreign, "keep.txt"), "x");
    const fakeHome = { arm: "baseline" as const, homeDir: foreign, codexHome: join(foreign, ".stepcode"), realHome, authDigest: "" };
    await expect(runStep({
      taskId: "t", arm: "baseline", prompt: "p", model: "step-5", reasoningEffort: "high", snapshot,
      armHome: fakeHome, transcriptDir: transcripts, heldOutPaths: [heldOut], keyValues: [], step: STEP,
    })).rejects.toThrow(/not a Twinport arm home/);
    expect(readFileSync(join(foreign, "keep.txt"), "utf-8")).toBe("x");
  });

  it("refuses a snapshot or prompt that exposes the held-out directory", async () => {
    await expect(run("MODE:ok", { snapshot: join(heldOut, "snap") })).rejects.toThrow(/held-out/);
    await expect(run(`read ${heldOut}\\traces`)).rejects.toThrow(/held-out/);
  });
});

describe("StepCode arm probe", () => {
  function stepAdditions(): ArmEntry[] {
    const file = join(skillsDir, "rewa-rewrite", "SKILL.md");
    return [{ scope: "user", kind: "skill", name: "skill:rewa-rewrite", fingerprint: `loaded:${fileDigest(readFileSync(file))}` }];
  }

  function probe(arm: "baseline" | "toolkit", home: StepArmHome, expectMcp?: string) {
    return probeStepArmInventory({
      snapshot, homeDir: home.homeDir, arm, env: { ...process.env }, step: STEP,
      ...(home.skillsDir === undefined ? {} : { skillsDir: home.skillsDir }),
      heldOutPaths: [heldOut], keyValues: [], expectMcp,
    });
  }

  it("shows no REWA skill or MCP server in the Baseline_Arm and REWA loaded in the Toolkit_Arm", () => {
    const base = probe("baseline", armHome("baseline"));
    expect(base.problem).toBeUndefined();
    expect(base.inventory).toEqual([]);

    const tkHome = armHome("toolkit");
    const tk = probe("toolkit", tkHome, "rewa");
    expect(tk.problem).toBeUndefined();
    expect(tk.inventory).toEqual(expect.arrayContaining([
      { scope: "user", kind: "mcp", name: "rewa", fingerprint: "loaded" },
      { scope: "user", kind: "skill", name: "skill:rewa-rewrite", fingerprint: stepAdditions()[0]!.fingerprint },
    ]));
    const additions: ArmEntry[] = [{ scope: "user", kind: "mcp", name: "rewa", fingerprint: "loaded" }, ...stepAdditions()];
    expect(armDifferences(base.inventory, tk.inventory, additions, stepAdditions())).toEqual([]);
  });

  it("reports a probe failure and a missing REWA MCP server", () => {
    const failing = armHome("toolkit", "arm-fail");
    writeFileSync(join(failing.homeDir, ".stub-step-fail"), "1");
    const bad = probe("toolkit", failing, "rewa");
    expect(bad.inventory).toEqual([]);
    expect(bad.problem).toMatch(/get_commands failed/);

    // An arm with the skills flag but no MCP server in its config.
    const noMcp = armHome("baseline", "arm-no-mcp");
    const probed = probeStepArmInventory({
      snapshot, homeDir: noMcp.homeDir, arm: "toolkit", skillsDir, env: { ...process.env }, step: STEP,
      heldOutPaths: [heldOut], keyValues: [], expectMcp: "rewa",
    });
    expect(probed.problem).toBeUndefined();
    expect(probed.inventory.some((e) => e.kind === "mcp")).toBe(false);
    const additions: ArmEntry[] = [{ scope: "user", kind: "mcp", name: "rewa", fingerprint: "loaded" }, ...stepAdditions()];
    expect(armDifferences([], probed.inventory, additions, stepAdditions())).toContain("Toolkit missing user mcp rewa");
  });

  it("parses the RPC response and the MCP list, and rejects malformed output", () => {
    const stdout = [
      JSON.stringify({ type: "agent_start" }),
      JSON.stringify({ type: "response", command: "get_commands", success: true, data: { commands: [{ name: "skill:x", source: "skill", sourceInfo: { path: join(skillsDir, "rewa-rewrite", "SKILL.md") } }, { name: "plan", source: "extension" }] } }),
    ].join("\n");
    expect(parseStepCommands(stdout)).toEqual([{ scope: "user", kind: "skill", name: "skill:x", fingerprint: `loaded:${fileDigest(readFileSync(join(skillsDir, "rewa-rewrite", "SKILL.md")))}` }]);
    expect(() => parseStepCommands("")).toThrow(/no response/);
    expect(() => parseStepCommands(JSON.stringify({ type: "response", command: "get_commands", success: false }))).toThrow(/get_commands failed/);
    expect(parseStepMcpList('{"rewa":{"command":"twinport-mcp"}}')).toEqual([{ scope: "user", kind: "mcp", name: "rewa", fingerprint: "loaded" }]);
    expect(parseStepMcpList("{}")).toEqual([]);
    expect(() => parseStepMcpList("[]")).toThrow(/JSON object/);
  });
});

describe("countRewaMcpCalls", () => {
  it("counts real audit tool_call entries and stub invocation log lines", () => {
    const dir = join(tmp, "gates");
    const session = join(dir, "mcp-abc");
    mkdirSync(session, { recursive: true });
    writeFileSync(join(session, "audit.jsonl"), [
      JSON.stringify({ type: "run_start", detail: {} }),
      JSON.stringify({ type: "tool_call", detail: { tool: "plan" } }),
      JSON.stringify({ type: "tool_call", detail: { tool: "gate" } }),
      "not json",
    ].join("\n") + "\n");
    const stub = join(dir, "stub");
    mkdirSync(stub, { recursive: true });
    writeFileSync(join(stub, "mcp-invocations.jsonl"), '{"argv":["--approve"]}\n{"argv":["--emit-report"]}\n');
    expect(countRewaMcpCalls(dir)).toBe(4);
    expect(countRewaMcpCalls(undefined)).toBe(0);
    expect(countRewaMcpCalls(join(tmp, "missing"))).toBe(0);
  });
});
