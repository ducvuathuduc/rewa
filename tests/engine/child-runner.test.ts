// Focused tests for the child runner (task 4.1; Requirements 2.7, 2.8, 3.2, 3.7, 6.9).
// Task 4.5 extends this file.

import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CaseEnv } from "../../src/adapters/types.js";
import {
  CASE_TIME_LIMIT_MS,
  KILL_GRACE_MS,
  asLarge,
  childEnv,
  runCaseInChild,
  mayStartAgain,
  runCasesInChild,
  runChild,
  timeoutObservation,
  type ChildCommand,
} from "../../src/engine/child-runner.js";
import { type Canonical, float, int, str } from "../../src/engine/canonical.js";
import { STDOUT_CAP_BYTES, stdoutLimitReason } from "../../src/engine/harness-protocol.js";
import type { Case, UnitSignature } from "../../src/engine/types.js";

const sig: UnitSignature = { unit: { file: "src/a.ts", symbol: "f" }, params: [], returns: { t: "str" } };
const cs: Case = { origin: "generated", seed: 1, args: [] };
const env: CaseEnv = { instant: "2026-01-15T12:00:00.000Z", zone: "UTC", locale: "en-US", seed: 1, vars: { TWINPORT_USER_VAR: "declared" } };

function node(script: string): ChildCommand {
  return { command: process.execPath, args: ["-e", script], cwd: process.cwd() };
}

/** A child that answers with one return Observation holding `expr` as a string. */
function answer(expr: string): string {
  return `process.stdin.resume();process.stdin.on("end",()=>{process.stdout.write(JSON.stringify({v:1,kind:"return",value:{t:"str",v:${expr}},stdout:"",mutated:[]})+"\\n")});`;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("child runner", () => {
  it("uses a 10 s wall limit and a 2 s kill grace", () => {
    expect(CASE_TIME_LIMIT_MS).toBe(10_000);
    expect(KILL_GRACE_MS).toBe(2_000);
  });

  it("returns the Observation a well-behaved child writes", async () => {
    const r = await runCaseInChild(node(answer(`"ok"`)), sig, cs, env, { toolchainVars: [] });
    expect(r).toEqual({ kind: "return", value: { t: "str", v: "ok" }, stdout: "", mutated: [] });
  });

  it("times out a sleeping child as throw/timeout and ends its process tree within 2 s", async () => {
    const grandchild = `require("child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"})`;
    const script = `const g=${grandchild};process.stderr.write("GRANDCHILD="+g.pid+"\\n");setInterval(()=>{},1000);`;
    const started = Date.now();
    const run = await runChild(node(script), { stdin: "", env: {}, timeoutMs: 1_500 });
    expect(run.kind).toBe("timeout");
    if (run.kind !== "timeout") return;
    expect(run.treeEndedMs).toBeDefined();
    expect(run.treeEndedMs!).toBeLessThanOrEqual(KILL_GRACE_MS);
    expect(Date.now() - started).toBeLessThan(1_500 + KILL_GRACE_MS + 1_000);
    const pid = Number(/GRANDCHILD=(\d+)/.exec(run.stderr)?.[1]);
    expect(pid).toBeGreaterThan(0);
    // taskkill /T /F and SIGKILL to the group are synchronous enough; allow the OS a moment.
    const deadline = Date.now() + KILL_GRACE_MS;
    while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);

    const obs = await runCaseInChild(node("setInterval(()=>{},1000)"), sig, cs, env, { toolchainVars: [], timeoutMs: 1_000 });
    expect(obs.kind).toBe("throw");
    if (obs.kind === "throw") expect(obs.error.kind).toBe("timeout");

    // The next Case of the same run still runs.
    const next = await runCaseInChild(node(answer(`"next"`)), sig, cs, env, { toolchainVars: [] });
    expect(next.kind).toBe("return");
  });

  it("passes only user-declared and toolchain variables; a planted FAKE key never reaches the child", async () => {
    const planted = "TWINPORT_FAKE_PARENT_SECRET";
    const fakeKey = "FAKE-sie-key-value-0123456789abcdef";
    process.env[planted] = "FAKE-planted-value";
    process.env.SIE_API_KEY_TWINPORT_PROBE = "unused";
    const parentEnv: NodeJS.ProcessEnv = {
      ...process.env,
      SIE_API_KEY: fakeKey,
      FIREWORKS_API_KEY: "FAKE-fireworks",
      TOOL_HOME: "/opt/tool",
      COPIES_A_KEY: fakeKey,
    };
    try {
      const r = await runCaseInChild(node(answer("JSON.stringify(process.env)")), sig, cs, env, {
        toolchainVars: ["TOOL_HOME", "SIE_API_KEY", "FIREWORKS_API_KEY", "COPIES_A_KEY"],
        parentEnv,
        keyValues: [fakeKey],
      });
      expect(r.kind).toBe("return");
      if (r.kind !== "return" || r.value.t !== "str") return;
      const seen = JSON.parse(r.value.v) as Record<string, string>;
      const names = Object.keys(seen).map((n) => n.toUpperCase());
      expect(seen.TWINPORT_USER_VAR).toBe("declared");
      expect(seen.TOOL_HOME).toBe("/opt/tool");
      expect(names).not.toContain(planted);
      expect(names).not.toContain("SIE_API_KEY");
      expect(names).not.toContain("FIREWORKS_API_KEY");
      expect(names).not.toContain("COPIES_A_KEY");
      expect(r.value.v).not.toContain(fakeKey);
      expect(r.value.v).not.toContain("FAKE-planted-value");
    } finally {
      delete process.env[planted];
      delete process.env.SIE_API_KEY_TWINPORT_PROBE;
    }
  });

  it("builds the child env from exactly the declared names", () => {
    const out = childEnv({
      toolchainVars: ["Path", "GOROOT", "MISSING"],
      vars: { USER_VAR: "1" },
      parentEnv: { PATH: "/bin", GOROOT: "/go", OTHER: "x", STEPFUN_API_KEY: "k" },
      platform: "win32",
    });
    expect(out).toEqual({ PATH: "/bin", GOROOT: "/go", USER_VAR: "1" });
    const posix = childEnv({ toolchainVars: ["Path"], vars: {}, parentEnv: { PATH: "/bin" }, platform: "linux" });
    expect(posix).toEqual({});
  });

  it("reports a Unit stdout over 1,048,576 bytes as unrecordable", async () => {
    const big = `process.stdin.resume();process.stdin.on("end",()=>{process.stdout.write(JSON.stringify({v:1,kind:"return",value:{t:"null"},stdout:"a".repeat(${STDOUT_CAP_BYTES + 1}),mutated:[]})+"\\n")});`;
    const r = await runCaseInChild(node(big), sig, cs, env, { toolchainVars: [] });
    expect(r).toEqual({ kind: "missing", reason: stdoutLimitReason() });
  });

  it("stops a child that floods stdout and reports it as unrecordable", async () => {
    const flood = `const b=Buffer.alloc(65536,97);function w(){while(process.stdout.write(b)){}process.stdout.once("drain",w)}w();`;
    const r = await runCaseInChild(node(flood), sig, cs, env, { toolchainVars: [], stdoutCapBytes: 16 });
    expect(r).toEqual({ kind: "missing", reason: stdoutLimitReason(16) });
  });

  it("reports a child that exits without an Observation as missing", async () => {
    const r = await runCaseInChild(node(`process.stderr.write("boom");process.exit(3)`), sig, cs, env, { toolchainVars: [] });
    expect(r.kind).toBe("missing");
    if (r.kind === "missing") expect(r.reason).toMatch(/exited with code 3 without reporting an outcome; stderr: boom/);
  });

  // Task 4.5 additions (Requirements 2.7, 2.8, 3.7, 6.9).

  it("in a run of three Cases, a hanging middle Case with a grandchild times out and the run goes on", async () => {
    const hang = `const g=require("child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});require("fs").writeFileSync(process.env.PID_FILE,String(g.pid));setInterval(()=>{},1000);`;
    const pidFile = join(mkdtempSync(join(tmpdir(), "twinport-child-")), "grandchild.pid");
    const limit = 1_500;
    const cases = [node(answer(`"first"`)), node(hang), node(answer(`"third"`))];
    const results = [];
    const started = Date.now();
    let middleEnded = 0;
    for (const [i, cmd] of cases.entries()) {
      results.push(await runCaseInChild(cmd, sig, cs, { ...env, vars: { PID_FILE: pidFile } }, { toolchainVars: ["SYSTEMROOT"], timeoutMs: limit }));
      if (i === 1) middleEnded = Date.now();
    }
    expect(results.map((r) => r.kind)).toEqual(["return", "throw", "return"]);
    expect(results[1]).toEqual(timeoutObservation(limit));
    expect(results[2]).toMatchObject({ value: { t: "str", v: "third" } });
    expect(middleEnded - started).toBeLessThan(limit + KILL_GRACE_MS + 3_000);
    // The grandchild the hanging Case started is gone within 2 s after the limit.
    const pid = Number(readFileSync(pidFile, "utf-8"));
    expect(pid).toBeGreaterThan(0);
    const deadline = Date.now() + KILL_GRACE_MS;
    while (alive(pid) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
    expect(alive(pid)).toBe(false);
  });

  it("a variable planted in the parent's own process.env never reaches the child", async () => {
    const planted = "TWINPORT_PLANTED_FAKE_VAR";
    process.env[planted] = "FAKE-planted-in-parent";
    process.env.STEPFUN_API_KEY_TWINPORT_PROBE = "FAKE-probe";
    try {
      // No parentEnv: the runner reads the real process.env, as the CLI does.
      const r = await runCaseInChild(node(answer("JSON.stringify(process.env)")), sig, cs, env, { toolchainVars: ["SYSTEMROOT", "PATH"] });
      if (r.kind !== "return" || r.value.t !== "str") throw new Error(`unexpected ${JSON.stringify(r)}`);
      const names = Object.keys(JSON.parse(r.value.v) as Record<string, string>).map((n) => n.toUpperCase());
      expect(names).toContain("TWINPORT_USER_VAR");
      expect(names).not.toContain(planted);
      expect(names).not.toContain("STEPFUN_API_KEY_TWINPORT_PROBE");
      expect(r.value.v).not.toContain("FAKE-planted-in-parent");
      // On Windows, libuv adds a fixed set of system variables to every child
      // environment that lacks them; none of them is a key. Nothing else may appear.
      const libuvWindows = ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "PATH", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERDOMAIN", "USERNAME", "USERPROFILE", "WINDIR"];
      const allowed = ["TWINPORT_USER_VAR", "SYSTEMROOT", "PATH", ...(process.platform === "win32" ? libuvWindows : []),
        // CoreFoundation adds this encoding hint when launching a macOS process.
        ...(process.platform === "darwin" ? ["__CF_USER_TEXT_ENCODING"] : [])];
      for (const n of names) expect(allowed).toContain(n);
    } finally {
      delete process.env[planted];
      delete process.env.STEPFUN_API_KEY_TWINPORT_PROBE;
    }
  });

  it("keeps a Unit stdout of exactly 1,048,576 bytes and rejects one byte more", async () => {
    const write = (n: number): string =>
      `process.stdin.resume();process.stdin.on("end",()=>{process.stdout.write(JSON.stringify({v:1,kind:"return",value:{t:"null"},stdout:"a".repeat(${n}),mutated:[]})+"\\n")});`;
    const ok = await runCaseInChild(node(write(STDOUT_CAP_BYTES)), sig, cs, env, { toolchainVars: [] });
    expect(ok.kind).toBe("return");
    if (ok.kind === "return") expect(ok.stdout.length).toBe(STDOUT_CAP_BYTES);
    expect(await runCaseInChild(node(write(STDOUT_CAP_BYTES + 1)), sig, cs, env, { toolchainVars: [] })).toEqual({
      kind: "missing",
      reason: stdoutLimitReason(),
    });
  });
});

describe("several Cases in one child", () => {
  // Answers each Case with its argument and its place in this process; some arguments misbehave.
  const child = node(`
    const lines = require("fs").readFileSync(0, "utf8").trim().split("\\n").map((l) => JSON.parse(l));
    (async () => { let n = 0; for (const c of lines) {
      const v = c.args[0].v;
      if (v === "exit") process.exit(3);
      if (v === "hang") await new Promise(() => setInterval(() => {}, 1000));
      if (v === "slow") await new Promise((r) => setTimeout(r, 700));
      process.stdout.write(v === "junk" ? "not an answer\\n" : JSON.stringify({ v: 1, kind: "return", value: { t: "str", v: v + n++ }, stdout: "", mutated: [] }) + "\\n");
    } })();`);
  const one: UnitSignature = { ...sig, params: [{ name: "s", type: { t: "str" } }] };
  const ask = async (...args: string[]) =>
    (await runCasesInChild(child, one, args.map((v) => ({ ...cs, args: [{ t: "str", v }] })), env, { toolchainVars: [], timeoutMs: 1_500 }))
      .map((o) => (o === undefined ? undefined : o.kind === "return" && o.value.t === "str" ? o.value.v : o.kind));

  it("answers in order and leaves out only the Case a child ended, hung or wrote junk at", async () => {
    expect(await ask("a", "b", "c")).toEqual(["a0", "b1", "c2"]);
    expect(await ask("a", "exit", "b", "junk", "c", "hang", "d", "e")).toEqual(["a0", undefined, "b0", undefined, "c0", undefined, "d0", "e1"]);
  });

  it("gives each Case the time limit, not the whole list", async () => {
    expect(await ask("slow", "slow", "slow")).toEqual(["slow0", "slow1", "slow2"]);
  });

  it("goes on after children that ended, but not after 40 of them or 15 seconds of hanging", async () => {
    expect(await ask("exit", "exit", "exit", "exit", "a", "b")).toEqual([undefined, undefined, undefined, undefined, "a0", "b1"]);
    expect([mayStartAgain(39, 0), mayStartAgain(40, 0), mayStartAgain(5, 12_500), mayStartAgain(6, 15_000)]).toEqual([true, false, true, false]);
  });

  it("leaves out the Cases that are as large as one that hung", () => {
    const large = (args: Canonical[], ...slow: Canonical[]): boolean => asLarge(args, slow);
    expect([large([float(41)], float(40)), large([float(Infinity)], float(40)), large([float(39)], float(40)), large([float(-41)], float(40)), large([float(-41)], float(-40))]).toEqual([true, true, false, false, true]);
    // The number decides, not the text beside it. The same number again may be quick with another text.
    expect([large([str("x"), int(9)], str("long"), int(8)), large([str("x"), int(8)], str("long"), int(8)), large([str("xx")], str("x")), large([float(2)], float(1))]).toEqual([true, false, false, false]);
  });

  it("ends a list of Cases after the time for all of them, and does not count the start of a program for a Case that is slow", async () => {
    // Every start takes 0.6 s, longer than an answer may.
    const child = node(`setTimeout(()=>{let left=require("fs").readFileSync(0,"utf8").trim().split("\\n").map((l)=>JSON.parse(l).args[0].v);
const next=()=>{const s=left.shift();if(s===undefined)return process.exit(0);if(s==="hang")return setInterval(()=>{},1000);const say=()=>process.stdout.write(JSON.stringify({v:1,kind:"return",value:{t:"str",v:s},stdout:"",mutated:[]})+"\\n",next);s==="slow"?setTimeout(say,300):say();};next();},600)`);
    const text: UnitSignature = { ...sig, params: [{ name: "s", type: { t: "str" } }] };
    const run = async (limits: CaseEnv["limits"], ...texts: string[]): Promise<unknown[]> => (await runCasesInChild(child, text, texts.map((s): Case => ({ origin: "generated", args: [str(s)] })), { ...env, limits }, { toolchainVars: [] })).map((o) => (o?.kind === "return" ? (o.value as { v: string }).v : undefined));
    expect(await run({ answerMs: 500, lostMs: 2_000 }, "a", "hang", "b", "hang", "c")).toEqual(["a", undefined, "b", undefined, "c"]);
    expect(await run({ answerMs: 500, lostMs: 1 }, "a", "hang", "b")).toEqual(["a", undefined, undefined]);
    const some = await run({ answerMs: 500, lostMs: 2_000, totalMs: 1_700 }, "a", ...Array.from({ length: 20 }, () => "slow"));
    expect(some[0]).toBe("a");
    expect(some.at(-1)).toBeUndefined();
  });
});
