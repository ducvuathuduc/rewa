// The hooks of the Claude Code and Codex plugins, run as the clients run them:
// one process, the event on stdin, one JSON document on stdout.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A project with an open rewrite whose parts have these states. */
function project(state?: Record<string, string>, report?: string): string {
  const root = mkdtempSync(join(tmpdir(), "rewa-hooks-"));
  roots.push(root);
  if (state === undefined) return root;
  const dir = join(root, ".rewa", "rewrite");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plan.json"), JSON.stringify({ schema: "rewa.rewrite/1", name: "shop", to: "rust", packages: Object.keys(state).map((id) => ({ id })) }));
  writeFileSync(join(dir, "state.json"), JSON.stringify(Object.fromEntries(Object.entries(state).map(([id, status]) => [id, { status }]))));
  if (report !== undefined) {
    writeFileSync(join(dir, "report.json"), JSON.stringify({ decision: report }));
    const later = new Date(Date.now() + 5_000);
    utimesSync(join(dir, "report.json"), later, later);
  }
  return root;
}

interface Said {
  decision?: string;
  reason?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext: string };
}

function hook(client: "claude" | "codex", name: string, cwd: string, event: object = {}): Said {
  const r = spawnSync(process.execPath, [join("plugins", client, "hooks", `${name}.mjs`), client === "codex" ? "codex" : "claude-code"], { input: JSON.stringify({ cwd, ...event }), encoding: "utf8" });
  expect([r.status, r.stderr]).toEqual([0, ""]);
  return JSON.parse(r.stdout) as Said;
}

function transcript(root: string, ...lines: object[]): string {
  const path = join(root, "transcript.jsonl");
  writeFileSync(path, lines.map((line) => JSON.stringify(line)).join("\n"));
  return path;
}
const asked = (text: string): object => ({ type: "user", message: { role: "user", content: text }, origin: { kind: "human" } });
const ran = (command: string): object => ({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } });
const printed = (text: string): object => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: text }] } });
const codexAsked = (text: string): object => ({ type: "event_msg", payload: { type: "user_message", message: text } });
const codexRan = (command: string): object => ({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: JSON.stringify({ command: ["bash", "-lc", command] }) } });

describe.each(["claude", "codex"] as const)("hooks of the %s plugin", (client) => {
  it("tell a new session about an open rewrite, also below the folder of the project", () => {
    const root = project({ cart: "passed", money: "built", shop: "taken", pdf: "blocked" });
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    const { hookSpecificOutput: said } = hook(client, "session-start", join(root, "src", "deep"));
    expect(said!.hookEventName).toBe("SessionStart");
    expect(said!.additionalContext).toContain("being rewritten in rust with REWA: 2 of 4 parts done, 1 blocked");
    expect(said!.additionalContext).toContain("rewa rewrite status");
  });

  it("name the Skill when no rewrite is open, when it is finished and when its files are broken", () => {
    const broken = project({ cart: "open" });
    writeFileSync(join(broken, ".rewa", "rewrite", "state.json"), "{");
    for (const root of [project(), project({ cart: "passed" }, "passed"), broken]) {
      const text = hook(client, "session-start", root).hookSpecificOutput!.additionalContext;
      expect(text).toContain("use the rewa-rewrite Skill");
      expect(text).not.toContain("parts done");
    }
  });

  it("send a writer back until its part is checked or blocked, at most three times", () => {
    const root = project({ "src/cart": "taken", cart: "passed", money: "differs", pdf: "blocked", other: "taken" });
    const brief = (part: string): object => printed(`$ rewa rewrite brief\n${part}: package 3 of 5, wave 1. JavaScript to Rust, 2 files, 40 lines.\n\nThese use it: other`);
    const stop = (...lines: object[]): Said => hook(client, "subagent-stop", root, { agent_transcript_path: transcript(root, ...lines) });
    const first = stop(asked("Run rewa rewrite brief src/cart --approve"), brief("src/cart"));
    expect(first.decision).toBe("block");
    expect(first.reason).toContain('The part src/cart is not finished: its last state is "taken". Run `rewa rewrite check src/cart --approve`');
    expect(first.reason).toContain("rewa rewrite block src/cart --why");
    expect(stop(brief("money")).reason).toContain("The part money");
    expect(stop(brief("cart"))).toEqual({});
    expect(stop(brief("pdf"))).toEqual({});
    // It read about a part, or somebody else had it.
    expect(stop(printed("other: taken 12 minutes ago by writer-2"), ran("rewa rewrite brief other"))).toEqual({});
    const told = printed(first.reason!);
    expect(stop(brief("src/cart"), told, told).decision).toBe("block");
    expect(stop(brief("src/cart"), told, told, told)).toEqual({});
    expect(hook(client, "subagent-stop", project(), {})).toEqual({});
  });

  it("keep the lead at work while each round brings progress, and only in a turn about the rewrite", () => {
    const [user, call] = client === "claude" ? [asked, ran] : [codexAsked, codexRan];
    const root = project({ cart: "passed", money: "open", shop: "open" });
    const stop = (at: string, lines: object[], more: object = {}): Said => hook(client, "stop", at, { transcript_path: transcript(at, ...lines), background_tasks: [], ...more });
    const work = [user("use REWA to rewrite this project in Rust"), call("rewa rewrite next --count 6")];
    const first = stop(root, work);
    expect(first).toEqual({ decision: "block", reason: expect.stringContaining("1 of 3 parts of the rewrite are done. Go on without asking: `rewa rewrite next`") });
    // Nothing moved since the last time it was told.
    expect(stop(root, [...work, printed(first.reason!)])).toEqual({});
    // The user asked something else, or the last request is a new one.
    expect(stop(root, [user("what is a closure?")])).toEqual({});
    expect(stop(root, [...work, user("stop for today, please"), printed("rewa rewrite next prints the free parts")])).toEqual({});
    // Its agents are still at work.
    expect(stop(root, work, { background_tasks: [{ id: "a1", type: "subagent" }] })).toEqual({});
    expect(stop(project(), work)).toEqual({});
    const written = project({ cart: "passed", money: "blocked" });
    expect(stop(written, work).reason).toContain("1 of 2 parts of the rewrite are done and 1 are blocked. Compare the whole program now: `rewa rewrite check --all --approve`");
    expect(stop(project({ cart: "passed", money: "built" }, "passed"), work)).toEqual({});
  });
});
