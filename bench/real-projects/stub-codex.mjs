#!/usr/bin/env node
// Stand-in for the Codex CLI in the project-level dry run. It writes files and
// JSONL events like the real CLI, and never calls a model. It serves
// `--version`, `plugin marketplace add`, `plugin add`, `mcp add`,
// `debug prompt-input` and `exec`.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";

const argv = process.argv.slice(2);
const codexHome = process.env.CODEX_HOME;
if (!codexHome) {
  console.error("stub-codex: CODEX_HOME is not set");
  process.exit(2);
}
const configFile = join(codexHome, "config.toml");

if (argv[0] === "--version") {
  process.stdout.write("codex-cli 0.172.0\n");
  process.exit(0);
}

if (argv[0] === "plugin" && argv[1] === "marketplace" && argv[2] === "add") {
  const root = argv[3];
  if (!root) process.exit(2);
  writeFileSync(join(codexHome, ".stub-marketplace"), `${root}\n`);
  process.exit(0);
}

if (argv[0] === "plugin" && argv[1] === "add") {
  const id = argv[2];
  if (!id) process.exit(2);
  const stateFile = join(codexHome, ".stub-marketplace");
  if (!existsSync(stateFile)) {
    console.error("stub-codex: no marketplace added");
    process.exit(1);
  }
  const marketplaceRoot = readFileSync(stateFile, "utf8").trim();
  const manifest = JSON.parse(readFileSync(join(marketplaceRoot, ".agents", "plugins", "marketplace.json"), "utf8"));
  const [pluginName, marketplaceName] = id.split("@");
  const entry = manifest.plugins.find((p) => p.name === pluginName);
  if (!entry) {
    console.error(`stub-codex: plugin ${pluginName} is not in the marketplace`);
    process.exit(1);
  }
  const sourceDir = join(marketplaceRoot, entry.source.path.replace(/^\.\//, ""));
  const plugin = JSON.parse(readFileSync(join(sourceDir, ".codex-plugin", "plugin.json"), "utf8"));
  const cacheDir = join(codexHome, "plugins", "cache", marketplaceName ?? manifest.name, pluginName, plugin.version ?? "0.0.0");
  cpSync(sourceDir, cacheDir, { recursive: true });
  appendFileSync(configFile, `\n[plugins."${id}"]\nenabled = true\n`);
  process.exit(0);
}

if (argv[0] === "mcp" && argv[1] === "add") {
  const name = argv[2];
  const rest = argv.slice(argv.indexOf("--") + 1);
  if (!name || rest.length === 0) process.exit(2);
  appendFileSync(configFile, `\n[mcp_servers.${name}]\ncommand = ${JSON.stringify(rest[0])}\nargs = ${JSON.stringify(rest.slice(1))}\n`);
  process.exit(0);
}

function findShim() {
  const dirs = (process.env.PATH ?? "").split(delimiter).filter((d) => d !== "");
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
  if (!shim) return { status: 1, stdout: "", stderr: "no twinport-mcp on PATH" };
  if (process.platform === "win32") {
    const line = [`"${shim}"`, ...args.map((a) => `"${a}"`)].join(" ");
    const r = spawnSync(line, { env: process.env, encoding: "utf8", windowsHide: true, shell: true });
    return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
  }
  const r = spawnSync(shim, args, { env: process.env, encoding: "utf8", windowsHide: true });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function findPluginCache() {
  const cacheRoot = join(codexHome, "plugins", "cache");
  if (!existsSync(cacheRoot)) return undefined;
  const stack = [cacheRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    const skills = join(dir, "skills");
    if (existsSync(skills)) return skills;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) stack.push(join(dir, entry.name));
    }
  }
  return undefined;
}

function skillLine(file, dir) {
  const text = readFileSync(file, "utf8");
  const front = /^---\s*\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const name = front ? /^name:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(front[1]) : undefined;
  const description = front ? /^description:\s*["']?([^"'\r\n]+?)["']?\s*$/m.exec(front[1]) : undefined;
  return `- rewa:${name ? name[1] : dir}: ${description ? description[1] : "REWA skill"} (file: r1/${dir}/SKILL.md)`;
}

if (argv[0] === "debug" && argv[1] === "prompt-input") {
  const config = existsSync(configFile) ? readFileSync(configFile, "utf8") : "";
  const skillsRoot = findPluginCache();
  const skills = skillsRoot === undefined
    ? []
    : readdirSync(skillsRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && existsSync(join(skillsRoot, entry.name, "SKILL.md")))
      .map((entry) => skillLine(join(skillsRoot, entry.name, "SKILL.md"), entry.name));
  const skillsText = [
    "<skills_instructions>",
    "### Skill roots",
    ...(skillsRoot === undefined ? [] : ["- `r1` = `" + skillsRoot + "`"]),
    "### Available skills",
    ...skills,
    "</skills_instructions>",
  ].join("\n");

  const mcpSection = /\[mcp_servers\.rewa\]([\s\S]*?)(?:\n\[|$)/.exec(config)?.[1] ?? "";
  const mcpConfigured = /command\s*=\s*"twinport-mcp"/.test(mcpSection) && /default_tools_approval_mode\s*=\s*"approve"/.test(mcpSection);
  const mcpLoaded = mcpConfigured && runShim(["--probe"]).status === 0;
  const toolsText = ["<tools>", "Deferred tool namespaces:", ...(mcpLoaded ? ["- mcp__rewa: REWA tools"] : []), "</tools>"].join("\n");

  process.stdout.write(JSON.stringify([
    { type: "message", content: [{ type: "input_text", text: skillsText }] },
    { type: "message", content: [{ type: "input_text", text: toolsText }] },
  ]) + "\n");
  process.exit(0);
}

function writeRollout(sessionsRoot, sessionId, totals) {
  const dir = join(sessionsRoot, "2027", "01", "02");
  mkdirSync(dir, { recursive: true });
  const lines = [
    JSON.stringify({ timestamp: "2027-01-02T00:00:00.000Z", type: "session_meta", payload: { id: sessionId, cwd: process.cwd(), originator: "codex_cli_rs", cli_version: "0.172.0", source: "cli" } }),
    ...totals.map((t) => JSON.stringify({
      timestamp: "2027-01-02T00:00:00.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: t.input, cached_input_tokens: t.cached, output_tokens: t.output, reasoning_output_tokens: t.reasoning, total_tokens: t.input + t.output },
          last_token_usage: { input_tokens: t.input, cached_input_tokens: t.cached, output_tokens: t.output, reasoning_output_tokens: t.reasoning, total_tokens: t.input + t.output },
        },
      },
    })),
  ];
  writeFileSync(join(dir, `rollout-2027-01-02T00-00-00-${sessionId}.jsonl`), lines.join("\n") + "\n");
}

function runExec() {
  const config = existsSync(configFile) ? readFileSync(configFile, "utf8") : "";
  const toolkit = /\[mcp_servers\.rewa\]/.test(config);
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
      ].join("\n")
    : [
        "def slugify(text):",
        "    return str(text).lower().replace(\" \", \"-\")",
        "",
      ].join("\n");
  writeFileSync(join(portDir, "slug.py"), port, "utf8");

  if (toolkit) {
    const rewriteDir = join(process.cwd(), ".rewa", "rewrite");
    mkdirSync(rewriteDir, { recursive: true });
    writeFileSync(join(rewriteDir, "report.json"), JSON.stringify({
      schema: "rewa.rewrite-report/1", name: "tiny-slug", to: "python", decision: "passed",
      functions: 1, calls: 4, parts: [],
    }, null, 2) + "\n");
    runShim(["--emit-report"]);
  }

  // A child process that outlives the agent, so the harness has to stop it before scoring.
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", detached: true });
  child.unref();
  writeFileSync(join(codexHome, ".stub-processes.json"), JSON.stringify([
    { pid: process.pid, ppid: process.ppid, name: "node.exe", commandLine: "codex.js exec --stub" },
    { pid: child.pid, ppid: process.pid, name: "node.exe", commandLine: "codex.js exec --stub-child" },
  ]) + "\n");

  const mainId = "0199stub-0000-7000-8000-000000000001";
  const sessionsRoot = join(codexHome, "sessions");
  writeRollout(sessionsRoot, mainId, [
    { input: 600, cached: 100, output: 50, reasoning: 10 },
    { input: 1200, cached: 200, output: 100, reasoning: 20 },
  ]);
  writeRollout(sessionsRoot, "0199stub-0000-7000-8000-000000000002", [{ input: 500, cached: 100, output: 50, reasoning: 10 }]);
  writeRollout(sessionsRoot, "0199stub-0000-7000-8000-000000000003", [{ input: 300, cached: 50, output: 25, reasoning: 5 }]);

  const emit = (event) => process.stdout.write(JSON.stringify(event) + "\n");
  emit({ type: "thread.started", thread_id: mainId });
  emit({ type: "turn.started" });
  emit({
    type: "item.completed",
    item: {
      id: "item_0",
      type: "fake_probe",
      argv,
      cwd: process.cwd(),
      env_names: Object.keys(process.env).sort(),
      path: process.env.PATH ?? process.env.Path ?? "",
      codex_home: codexHome,
      config_toml: config,
      arm: toolkit ? "toolkit" : "baseline",
    },
  });
  emit({ type: "item.completed", item: { id: "item_1", type: "command_execution", command: "python -m py_compile port/slug.py", aggregated_output: "", exit_code: 0, status: "completed" } });
  emit({
    type: "item.completed",
    item: {
      id: "item_2",
      type: "agent_message",
      text: toolkit
        ? "Ported slugify to Python. Checked the public cases. Known differences: none."
        : "Ported slugify to Python. Known differences: none known.",
    },
  });
  emit({
    type: "turn.completed",
    usage: { input_tokens: 1200, cached_input_tokens: 200, output_tokens: 100, reasoning_output_tokens: 20 },
  });
  process.exit(0);
}

if (argv[0] === "exec") {
  let prompt = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (prompt += chunk));
  process.stdin.on("end", runExec);
} else {
  console.error(`stub-codex: unknown command ${argv.join(" ")}`);
  process.exit(2);
}
