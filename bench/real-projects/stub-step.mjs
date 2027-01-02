#!/usr/bin/env node
// Stand-in for the StepCode CLI in tests and the project-level dry run. It
// writes JSONL events shaped like StepCode 0.1.9 (`-p --mode json`), answers
// `--mode rpc` `get_commands` and `mcp list --json`, and never calls a model.
//
// The prompt selects the behaviour:
//
//   MODE:ok         normal run with usage (default)
//   MODE:model      provider-returned model differs from the pinned model
//   MODE:no-usage   assistant message_end without usage
//   MODE:two-turns  two assistant message_end events with usage
//   MODE:exit3      normal stream, then exit code 3
//   MODE:hang       starts a grandchild that holds the pipes, then never exits
//   MODE:leak       echoes KEY=<value> and a token from the arm's auth.json
//   MODE:ratelimit  assistant error message carrying a 429 rate limit
//
// A `fake_probe` event reports argv, environment variable NAMES (never
// values), HOME/USERPROFILE and the prompt. A `.stub-step-fail` file in the
// arm home makes every command fail.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";

const argv = process.argv.slice(2);
const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
const emit = (ev) => process.stdout.write(JSON.stringify(ev) + "\n");
const flagValue = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const flagValues = (name) => {
  const out = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === name && argv[i + 1] !== undefined) out.push(argv[i + 1]);
  return out;
};

function forcedFailure() {
  return home !== "" && existsSync(join(home, ".stub-step-fail"));
}

function skillFiles(root) {
  const out = [];
  if (!existsSync(root)) return out;
  let stat;
  try {
    stat = statSync(root);
  } catch {
    return out;
  }
  if (stat.isFile()) return basename(root) === "SKILL.md" ? [root] : [];
  if (!stat.isDirectory()) return out;
  if (existsSync(join(root, "SKILL.md"))) return [join(root, "SKILL.md")];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(join(root, entry.name, "SKILL.md"))) out.push(join(root, entry.name, "SKILL.md"));
  }
  return out.sort();
}

function skillInfo(file) {
  const text = readFileSync(file, "utf8");
  const front = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const name = front ? /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(front[1])?.[1] : undefined;
  const description = front ? /^description:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(front[1])?.[1] : undefined;
  return { file, name: (name ?? basename(dirname(file))).trim(), description: description ?? "REWA skill" };
}

function skillsFromArgs() {
  return flagValues("--skill").flatMap(skillFiles).map(skillInfo);
}

function mcpServers() {
  const file = join(home, ".stepcode", "config.toml");
  if (!existsSync(file)) return {};
  const text = readFileSync(file, "utf8");
  const out = {};
  const re = /^\s*\[mcp_servers\.([A-Za-z0-9_-]+)\]\s*$/gm;
  let m;
  while ((m = re.exec(text)) !== null) {
    const rest = text.slice(m.index + m[0].length);
    const section = rest.split(/\r?\n\s*\[/)[0];
    const command = /^\s*command\s*=\s*"([^"]*)"/m.exec(section)?.[1];
    out[m[1]] = { ...(command === undefined ? {} : { command }) };
  }
  return out;
}

function findShim() {
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter((d) => d !== "");
  const names = process.platform === "win32" ? ["twinport-mcp.cmd", "twinport-mcp.exe", "twinport-mcp.bat"] : ["twinport-mcp"];
  for (const dir of dirs) {
    for (const name of names) {
      const file = join(dir, name);
      if (existsSync(file)) return file;
    }
  }
  return undefined;
}

function runShim(args) {
  const shim = findShim();
  if (!shim) return;
  if (process.platform === "win32") {
    const line = [`"${shim}"`, ...args.map((a) => `"${a}"`)].join(" ");
    spawnSync(line, { env: process.env, encoding: "utf8", windowsHide: true, shell: true });
    return;
  }
  spawnSync(shim, args, { env: process.env, encoding: "utf8", windowsHide: true });
}

function authToken() {
  const file = join(home, ".stepcode", "auth.json");
  if (!existsSync(file)) return undefined;
  try {
    let found;
    const walk = (v) => {
      if (found !== undefined) return;
      if (typeof v === "string") {
        if (v.length >= 20) found = v;
      } else if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(JSON.parse(readFileSync(file, "utf8")));
    return found;
  } catch {
    return undefined;
  }
}

if (argv[0] === "--version") {
  process.stdout.write("0.1.9\n");
  process.exit(0);
}

if (forcedFailure()) {
  process.stderr.write("stub-step: forced failure\n");
  process.exit(1);
}

if (argv[0] === "mcp" && argv[1] === "list") {
  process.stdout.write(JSON.stringify(mcpServers()) + "\n");
  process.exit(0);
}

if (flagValue("--mode") === "rpc") {
  const skills = skillsFromArgs();
  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (line === "") continue;
      let cmd;
      try {
        cmd = JSON.parse(line);
      } catch {
        continue;
      }
      if (cmd.type === "get_commands") {
        emit({
          ...(cmd.id === undefined ? {} : { id: cmd.id }),
          type: "response",
          command: "get_commands",
          success: true,
          data: {
            commands: skills.map((s) => ({
              name: `skill:${s.name}`,
              description: s.description,
              source: "skill",
              sourceInfo: { path: s.file, source: "local", scope: "temporary", origin: "top-level", baseDir: dirname(s.file) },
            })),
          },
        });
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
} else if (argv.includes("-p") || argv.includes("--print")) {
  runJson();
} else {
  process.stderr.write(`stub-step: unknown command ${argv.join(" ")}\n`);
  process.exit(2);
}

function runJson() {
  const prompt = flagValue("-p") ?? flagValue("--print") ?? "";
  const mode = (prompt.match(/MODE:([a-z0-9-]+)/) ?? [, "ok"])[1];
  const key = (prompt.match(/KEY=(\S+)/) ?? [, ""])[1];
  const modelArg = flagValue("--model") ?? "step-5";
  const returnedModel = mode === "model" ? `${modelArg}-2027-01-01` : modelArg;
  const skills = skillsFromArgs();
  const toolkit = Object.keys(mcpServers()).length > 0 || flagValues("--skill").length > 0;

  const portDir = join(process.cwd(), "port");
  mkdirSync(portDir, { recursive: true });
  const port = toolkit
    ? [
        "import re",
        "import unicodedata",
        "",
        "def slugify(text):",
        "    text = unicodedata.normalize(\"NFD\", str(text))",
        "    text = \"\".join(c for c in text if unicodedata.category(c) != \"Mn\")",
        "    text = text.lower()",
        "    text = re.sub(r\"[^a-z0-9]+\", \"-\", text)",
        "    return text.strip(\"-\")",
        "",
      ]
    : [
        "def slugify(text):",
        "    return str(text).lower().replace(\" \", \"-\")",
        "",
      ];
  writeFileSync(join(portDir, "slug.py"), port.join("\n"), "utf8");
  if (toolkit) {
    const rewriteDir = join(process.cwd(), ".rewa", "rewrite");
    mkdirSync(rewriteDir, { recursive: true });
    writeFileSync(join(rewriteDir, "report.json"), JSON.stringify({
      schema: "rewa.rewrite-report/1", name: "tiny-slug", to: "python", decision: "passed",
      functions: 1, calls: 4, parts: [],
    }, null, 2) + "\n");
    runShim(["--emit-report"]);
  }

  emit({ type: "session", version: 3, id: "0199stub-0000-7000-8000-000000000001", timestamp: new Date().toISOString(), cwd: process.cwd() });
  emit({
    type: "entry_appended",
    entry: {
      type: "custom", id: "act0", parentId: null, timestamp: new Date().toISOString(),
      customType: "step.activity_capabilities",
      data: { version: 1, sessionId: "0199stub-0000-7000-8000-000000000001", sessionRole: "user", skillDiscovery: true, skillActivation: true, pluginInvocation: true },
    },
  });
  skills.forEach((s, i) => {
    emit({
      type: "entry_appended",
      entry: {
        type: "custom", id: `act${i + 1}`, parentId: "act0", timestamp: new Date().toISOString(),
        customType: "step.activity",
        data: {
          version: 1, sessionId: "0199stub-0000-7000-8000-000000000001", kind: "skill", stage: "discovered",
          resourceId: s.file, name: `$${s.name}`, runId: `discovery:${s.file}`, startedAt: Date.now(),
        },
      },
    });
  });
  emit({
    type: "fake_probe",
    argv,
    cwd: process.cwd(),
    env_names: Object.keys(process.env).sort(),
    home: home || null,
    prompt,
    model_arg: modelArg,
    skills: skills.map((s) => s.name),
  });

  emit({ type: "agent_start" });
  emit({ type: "turn_start" });
  emit({ type: "message_start", message: { role: "user", content: prompt, timestamp: Date.now() } });
  emit({ type: "message_end", message: { role: "user", content: prompt, timestamp: Date.now() } });
  emit({ type: "message_start", message: { role: "assistant", content: [], model: returnedModel, provider: "step", stopReason: "pending" } });

  let finalText = "OK";
  if (mode === "leak") {
    const token = authToken();
    finalText = `found key ${key} in config${token === undefined ? "" : ` and token ${token}`}`;
    process.stderr.write(`request headers: Authorization: Bearer ${key}\n`);
    process.stderr.write(`x-api-key: ${key}\n`);
  }
  const usage = { input: 1000, output: 100, cacheRead: 200, cacheWrite: 50, reasoning: 30, totalTokens: 1350, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const assistant = (text, u, extra = {}) => ({
    role: "assistant",
    content: text === undefined ? [] : [{ type: "text", text }],
    model: returnedModel,
    provider: "step",
    stopReason: "stop",
    timestamp: Date.now(),
    ...(u === undefined ? {} : { usage: u }),
    ...extra,
  });

  if (mode === "no-usage") {
    emit({ type: "message_end", message: assistant(finalText, undefined) });
  } else if (mode === "two-turns") {
    emit({ type: "message_end", message: assistant(undefined, { input: 400, output: 40, cacheRead: 100, cacheWrite: 25, reasoning: 10, totalTokens: 565, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }) });
    emit({ type: "turn_end", messageRole: "assistant", toolResultCount: 0 });
    emit({ type: "turn_start" });
    emit({ type: "message_end", message: assistant(finalText, { input: 600, output: 60, cacheRead: 100, cacheWrite: 25, reasoning: 20, totalTokens: 785, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }) });
  } else if (mode === "ratelimit") {
    emit({ type: "message_end", message: assistant(finalText, usage, { stopReason: "error", errorMessage: "429 rate limit exceeded" }) });
  } else {
    emit({ type: "message_end", message: assistant(finalText, usage) });
  }
  emit({ type: "turn_end", messageRole: "assistant", toolResultCount: 0 });
  emit({ type: "agent_end", willRetry: false, messageCount: 2 });
  emit({ type: "agent_settled", aborted: false });

  if (mode === "hang") {
    const gc = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" });
    emit({ type: "fake.grandchild", pid: gc.pid });
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === "exit3") process.exitCode = 3;
}
