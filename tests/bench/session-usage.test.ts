import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NOT_REPORTED, runCodex, type CodexCommand } from "../../src/bench/codex-driver.js";
import { collectSubagentUsage, mergeUsage, parseSessionUsage } from "../../src/bench/session-usage.js";

const FAKE: CodexCommand = { command: process.execPath, prefixArgs: [resolve("tests/fixtures/bench/fake-codex.mjs")] };
const MAIN_ID = "0199fake-0000-7000-8000-000000000001";

const meta = (id: string): string => JSON.stringify({ type: "session_meta", payload: { id, cwd: "/x" } });
const tokenCount = (t: { input: number; cached: number; output: number; reasoning: number }, key: "total_token_usage" | "last_token_usage" = "total_token_usage"): string =>
  JSON.stringify({
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        [key]: {
          input_tokens: t.input, cached_input_tokens: t.cached, output_tokens: t.output, reasoning_output_tokens: t.reasoning,
        },
      },
    },
  });
const lines = (...ls: string[]): string => ls.join("\n") + "\n";

describe("parseSessionUsage", () => {
  it("takes the last cumulative total_token_usage and the session id from session_meta", () => {
    const text = lines(
      meta("sess-1"),
      tokenCount({ input: 100, cached: 10, output: 20, reasoning: 5 }),
      tokenCount({ input: 300, cached: 30, output: 60, reasoning: 15 }),
    );
    expect(parseSessionUsage(text)).toEqual({
      sessionId: "sess-1",
      usage: { input_tokens: 300, cached_input_tokens: 30, output_tokens: 60, reasoning_output_tokens: 15 },
      otherUsage: {},
      hasUsage: true,
      format: "codex-rollout",
    });
  });

  it("sums last_token_usage when no total is present and skips bad lines", () => {
    const text = lines(
      meta("sess-2"),
      "not json",
      tokenCount({ input: 10, cached: 1, output: 2, reasoning: 0 }, "last_token_usage"),
      tokenCount({ input: 20, cached: 2, output: 4, reasoning: 1 }, "last_token_usage"),
    );
    expect(parseSessionUsage(text).usage).toEqual({ input_tokens: 30, cached_input_tokens: 3, output_tokens: 6, reasoning_output_tokens: 1 });
  });

  it("reads codex exec event streams and Claude transcripts", () => {
    const events = lines(JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 50, cached_input_tokens: 5, output_tokens: 10, reasoning_output_tokens: 2 },
    }));
    expect(parseSessionUsage(events)).toMatchObject({
      hasUsage: true, format: "codex-events",
      usage: { input_tokens: 50, cached_input_tokens: 5, output_tokens: 10, reasoning_output_tokens: 2 },
    });
    const claude = lines(JSON.stringify({
      type: "assistant",
      sessionId: "claude-1",
      message: { role: "assistant", usage: { input_tokens: 10, cache_read_input_tokens: 40, cache_creation_input_tokens: 5, output_tokens: 7 } },
    }));
    expect(parseSessionUsage(claude)).toEqual({
      sessionId: "claude-1",
      usage: { input_tokens: 50, cached_input_tokens: 40, output_tokens: 7, reasoning_output_tokens: 0 },
      otherUsage: { cache_write_input_tokens: 5 },
      hasUsage: true,
      format: "claude-transcript",
    });
  });

  it("reports no usage for a file without token counts", () => {
    const parsed = parseSessionUsage(lines(meta("sess-3")));
    expect(parsed.hasUsage).toBe(false);
    expect(Object.values(parsed.usage)).toEqual(Array(4).fill(NOT_REPORTED));
  });
});

describe("collectSubagentUsage and mergeUsage", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "rewa-session-usage-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function put(name: string, text: string): string {
    const file = join(dir, "sessions", "2027", "01", "02", name);
    mkdirSync(join(dir, "sessions", "2027", "01", "02"), { recursive: true });
    writeFileSync(file, text);
    return file;
  }

  it("skips the main session by id and sums the sub-agent sessions", () => {
    put("rollout-main.jsonl", lines(meta(MAIN_ID), tokenCount({ input: 1000, cached: 100, output: 100, reasoning: 10 })));
    put("rollout-a.jsonl", lines(meta("sub-a"), tokenCount({ input: 500, cached: 100, output: 50, reasoning: 10 })));
    put("rollout-b.jsonl", lines(meta("sub-b"), tokenCount({ input: 300, cached: 50, output: 25, reasoning: 5 })));
    put("rollout-empty.jsonl", lines(meta("sub-empty")));
    const found = collectSubagentUsage([join(dir, "sessions")], { excludeSessionIds: [MAIN_ID] });
    expect(found.map((s) => s.sessionId)).toEqual(["sub-a", "sub-b"]);
    const base = { input_tokens: 1200, cached_input_tokens: 200, output_tokens: 100, reasoning_output_tokens: 20 } as const;
    const merged = mergeUsage({ usage: { ...base }, otherUsage: {} }, found);
    expect(merged.sessions).toBe(2);
    expect(merged.usage).toEqual({ input_tokens: 2000, cached_input_tokens: 350, output_tokens: 175, reasoning_output_tokens: 35 });
    expect(mergeUsage({ usage: { ...base }, otherUsage: {} }, []).sessions).toBe(0);
    expect(collectSubagentUsage([join(dir, "none")], { excludeSessionIds: [MAIN_ID] })).toEqual([]);
  });

  it("keeps a field not reported when the main session or a sub-agent leaves it out", () => {
    put("rollout-c.jsonl", lines(meta("sub-c"), JSON.stringify({ type: "turn.completed", usage: { input_tokens: 5, output_tokens: 2 } })));
    const found = collectSubagentUsage([join(dir, "sessions")]);
    const merged = mergeUsage({
      usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 3, reasoning_output_tokens: 1 },
      otherUsage: {},
    }, found);
    expect(merged.usage).toEqual({
      input_tokens: 15, cached_input_tokens: NOT_REPORTED, output_tokens: 5, reasoning_output_tokens: NOT_REPORTED,
    });
  });
});

describe("runCodex sub-agent usage and final message", () => {
  let tmp: string;
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "rewa-codex-sessions-"));
    mkdirSync(join(tmp, "real"), { recursive: true });
    writeFileSync(join(tmp, "real", "auth.json"), JSON.stringify({ tokens: { access_token: "a".repeat(24) } }));
    mkdirSync(join(tmp, "snapshot"), { recursive: true });
    mkdirSync(join(tmp, "heldout"), { recursive: true });
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("adds sub-agent sessions, keeps the main session out, and saves the redacted final message", async () => {
    const sessions = join(tmp, "sessions");
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, "rollout-main.jsonl"), lines(meta(MAIN_ID), tokenCount({ input: 9999, cached: 999, output: 999, reasoning: 99 })));
    writeFileSync(join(sessions, "rollout-sub.jsonl"), lines(meta("sub-1"), tokenCount({ input: 100, cached: 20, output: 10, reasoning: 5 })));
    const armHome = {
      arm: "baseline" as const,
      codexHome: join(tmp, "home"),
      realHome: join(tmp, "real"),
      authDigest: "",
    };
    mkdirSync(armHome.codexHome, { recursive: true });
    writeFileSync(join(armHome.codexHome, "auth.json"), readFileSync(join(tmp, "real", "auth.json")));
    const transcripts = join(tmp, "transcripts");
    const r = await runCodex({
      taskId: "t", arm: "baseline", prompt: "MODE:ok", model: "m", reasoningEffort: "high",
      snapshot: join(tmp, "snapshot"), armHome, transcriptDir: transcripts, heldOutPaths: [join(tmp, "heldout")],
      keyValues: [], codex: FAKE, runId: "run-sessions", sessionDirs: [sessions],
    });
    expect(r.status).toBe("completed");
    expect(r.usage).toEqual({ input_tokens: 12445, cached_input_tokens: 2068, output_tokens: 688, reasoning_output_tokens: 95 });
    expect(r.subagentSessions).toBe(1);
    expect(r.finalMessage).toBe("Ported the function; go build and go test pass.");
    expect(r.finalMessagePath).toBe(join(transcripts, "run-sessions.final-message.txt"));
    expect(readFileSync(r.finalMessagePath!, "utf8")).toBe(r.finalMessage);
    expect(r.transcripts).toHaveLength(2);
  });
});
