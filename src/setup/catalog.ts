import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { AgentFormat } from "../catalog/agent-files.js";

interface SetupContext {
  home: string;
  cwd: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
}

interface Launch {
  command: string;
  args: string[];
}

export interface AgentAdapter {
  id: string;
  name: string;
  tier: 1 | 2 | 3;
  source: string;
  scope: "user" | "project";
  file: (context: SetupContext) => string;
  format: "json" | "jsonc" | "toml" | "yaml" | "instructions";
  key?: string;
  /** Overrides dot splitting when a property itself contains a dot. */
  keyPath?: readonly string[];
  server?: (launch: Launch) => Record<string, unknown>;
  available?: boolean;
  detection?: string;
  /** The user's folder of Skills; each Skill is a folder in it. */
  skills?: (context: SetupContext) => string;
  skillSource?: string;
  /** The user's folder of sub-agents and how this client writes one. */
  subagents?: { folder: (context: SetupContext) => string; format: AgentFormat; source: string };
  /** The user's folder of workflow scripts. */
  workflows?: (context: SetupContext) => string;
  pathSource?: string;
}

const userFile = (...parts: string[]) => ({ home }: SetupContext) => join(home, ...parts);
const projectFile = (...parts: string[]) => ({ cwd }: SetupContext) => join(cwd, ...parts);
const launchStdio = ({ command, args }: Launch) => ({ type: "stdio", command, args });
const configHome = ({ home, env }: SetupContext) => env.XDG_CONFIG_HOME || join(home, ".config");
const codexHome = ({ home, env }: SetupContext) => env.CODEX_HOME || join(home, ".codex");
const opencodeDirectory = (context: SetupContext) => join(configHome(context), "opencode");
const piAgentDirectory = ({ home, env }: SetupContext) => env.PI_CODING_AGENT_DIR || join(home, ".pi", "agent");
/** Several clients read this folder. */
const sharedSkills = userFile(".agents", "skills");
const copilotSkills = ({ home, env }: SetupContext) => join(env.COPILOT_HOME || join(home, ".copilot"), "skills");
/** One table with the folder of every client. */
const SKILL_FOLDERS = "https://github.com/vercel-labs/skills/blob/main/docs/agents.md";
const launchLocal = ({ command, args }: Launch) => ({ type: "local", command: [command, ...args] });

function existingOrDefault(...paths: string[]): string {
  return paths.find(path => existsSync(path)) ?? paths[0]!;
}

export const agents: readonly AgentAdapter[] = [
  {
    id: "claude-code", name: "Claude Code", tier: 1, detection: "claude",
    source: "https://code.claude.com/docs/en/mcp#user-scope",
    scope: "user", file: userFile(".claude.json"), format: "json",
    key: "mcpServers", server: launchStdio,
    skills: userFile(".claude", "skills"), skillSource: "https://code.claude.com/docs/en/skills#where-skills-live",
    subagents: { folder: userFile(".claude", "agents"), format: "claude", source: "https://code.claude.com/docs/en/sub-agents" },
    workflows: userFile(".claude", "workflows"),
  },
  {
    id: "codex", name: "Codex CLI", tier: 1, detection: "codex",
    source: "https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configure-with-configtoml",
    scope: "user", file: context => join(codexHome(context), "config.toml"),
    // Codex stops a tool call after 60 seconds unless the server says otherwise; a gate compiles and runs both programs.
    format: "toml", key: "mcp_servers", server: ({ command, args }) => ({ command, args, tool_timeout_sec: 600 }),
    skills: sharedSkills, skillSource: "https://developers.openai.com/codex/skills",
    subagents: { folder: context => join(codexHome(context), "agents"), format: "codex", source: "https://developers.openai.com/codex/subagents" },
  },
  {
    id: "cursor", name: "Cursor", tier: 1, detection: "cursor",
    source: "https://cursor.com/docs/context/mcp",
    scope: "user", file: userFile(".cursor", "mcp.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".cursor", "skills"), skillSource: "https://cursor.com/docs/context/skills",
    subagents: { folder: userFile(".cursor", "agents"), format: "claude", source: "https://cursor.com/docs/subagents" },
  },
  {
    id: "gemini-cli", name: "Gemini CLI", tier: 1, detection: "gemini",
    source: "https://geminicli.com/docs/tools/mcp-server/#overview-of-the-mcp-configuration",
    scope: "user", file: userFile(".gemini", "settings.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".gemini", "skills"), skillSource: "https://geminicli.com/docs/cli/skills/",
    subagents: { folder: userFile(".gemini", "agents"), format: "gemini", source: "https://geminicli.com/docs/core/subagents/" },
  },
  {
    id: "vscode", name: "VS Code + Copilot", tier: 1, detection: "code",
    source: "https://code.visualstudio.com/docs/agents/reference/mcp-configuration#portable-copilot-configuration",
    scope: "project", file: projectFile(".mcp.json"), format: "json",
    key: "mcpServers", server: launch => ({ ...launchStdio(launch), tools: ["*"] }),
    skills: copilotSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "kiro", name: "Kiro", tier: 1, detection: "kiro",
    source: "https://kiro.dev/docs/mcp/configuration/",
    scope: "user", file: userFile(".kiro", "settings", "mcp.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".kiro", "skills"), skillSource: "https://kiro.dev/docs/skills/",
  },
  {
    id: "opencode", name: "OpenCode (V2)", tier: 1, detection: "opencode",
    source: "https://opencode.ai/docs/mcp-servers/#config",
    scope: "user",
    pathSource: "https://opencode.ai/docs/config/#global",
    file: context => {
      const directory = opencodeDirectory(context);
      return existingOrDefault(join(directory, "opencode.json"), join(directory, "opencode.jsonc"));
    },
    format: "jsonc", key: "mcp.servers", server: launchLocal,
    skills: context => join(opencodeDirectory(context), "skills"), skillSource: "https://opencode.ai/docs/skills/",
    subagents: { folder: context => join(opencodeDirectory(context), "agents"), format: "opencode", source: "https://opencode.ai/docs/agents/" },
  },
  {
    id: "windsurf", name: "Windsurf Cascade", tier: 1, detection: "windsurf",
    source: "https://docs.windsurf.com/llms-full.txt",
    scope: "user", file: userFile(".codeium", "windsurf", "mcp_config.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".codeium", "windsurf", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "cline", name: "Cline CLI", tier: 1, detection: "cline",
    source: "https://docs.cline.bot/mcp/mcp-overview#manual-config",
    scope: "user", file: ({ home, env }) =>
      env.CLINE_MCP_SETTINGS_PATH || join(home, ".cline", "data", "settings", "cline_mcp_settings.json"),
    format: "json", key: "mcpServers",
    skills: sharedSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "zed", name: "Zed", tier: 1, detection: "zed",
    source: "https://zed.dev/docs/ai/mcp#custom-servers",
    pathSource: "https://zed.dev/blog/secure-by-default",
    scope: "project", file: projectFile(".zed", "settings.json"), format: "jsonc",
    key: "context_servers",
    skills: sharedSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "roo-code", name: "Roo Code", tier: 2,
    source: "https://roocodeinc.github.io/Roo-Code/features/mcp/using-mcp-in-roo/",
    scope: "project", file: projectFile(".roo", "mcp.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".roo", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "kilo-code", name: "Kilo Code", tier: 2, detection: "kilo",
    source: "https://github.com/Kilo-Org/kilocode/blob/main/packages/kilo-docs/pages/automate/mcp/using-in-kilo-code.md",
    scope: "project", file: ({ cwd }) => existingOrDefault(
      join(cwd, "kilo.jsonc"), join(cwd, "kilo.json"), join(cwd, ".kilo", "kilo.jsonc"), join(cwd, ".kilo", "kilo.json"),
    ),
    format: "jsonc", key: "mcp", server: launchLocal,
    skills: userFile(".kilo", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "continue", name: "Continue", tier: 2,
    source: "https://docs.continue.dev/customize/deep-dives/mcp#using-json-mcp-format-from-claude-cursor-cline-etc",
    scope: "project", file: projectFile(".continue", "mcpServers", "rewa.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".continue", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "goose", name: "Goose", tier: 2, detection: "goose",
    source: "https://github.com/aaif-goose/goose/blob/main/documentation/docs/guides/config-files.md#extensions-configuration",
    pathSource: "https://github.com/aaif-goose/goose/blob/main/crates/goose/src/config/paths.rs",
    scope: "user",
    file: ({ home, env, platform }) => {
      if (env.GOOSE_PATH_ROOT && isAbsolute(env.GOOSE_PATH_ROOT)) return join(env.GOOSE_PATH_ROOT, "config", "config.yaml");
      return platform === "win32"
        ? join(env.APPDATA || join(home, "AppData", "Roaming"), "Block", "goose", "config", "config.yaml")
        : join(env.XDG_CONFIG_HOME || join(home, ".config"), "goose", "config.yaml");
    },
    format: "yaml", key: "extensions",
    server: ({ command, args }) => ({ name: "rewa", type: "stdio", cmd: command, args, enabled: true, timeout: 300 }),
    skills: context => join(configHome(context), "goose", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "amp", name: "Amp", tier: 2, detection: "amp",
    source: "https://ampcode.com/docs/customize/mcp",
    scope: "project", file: projectFile(".amp", "settings.json"), format: "json",
    key: "amp.mcpServers", keyPath: ["amp.mcpServers"],
    skills: context => join(configHome(context), "agents", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "qwen-code", name: "Qwen Code", tier: 2, detection: "qwen",
    source: "https://qwenlm.github.io/qwen-code-docs/en/developers/tools/mcp-server/",
    scope: "user", file: userFile(".qwen", "settings.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".qwen", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "crush", name: "Crush", tier: 2, detection: "crush",
    source: "https://next-docs.charm.land/crush/integrations/mcps.html",
    pathSource: "https://next-docs.charm.land/crush/configuration/",
    scope: "project", file: projectFile("crush.json"), format: "json",
    key: "mcp", server: launchStdio,
    skills: context => join(configHome(context), "crush", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "claude-desktop", name: "Claude Desktop", tier: 2,
    source: "https://modelcontextprotocol.io/docs/2026-07-28/develop/connect-local-servers",
    scope: "user",
    file: ({ home, env, platform }) => {
      const directory = platform === "win32" ? env.APPDATA || join(home, "AppData", "Roaming")
        : platform === "darwin" ? join(home, "Library", "Application Support")
        : join(home, ".config");
      return join(directory, "Claude", "claude_desktop_config.json");
    },
    format: "json", key: "mcpServers",
  },
  {
    id: "junie", name: "JetBrains Junie CLI", tier: 2, detection: "junie",
    source: "https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html#add-an-mcp-server-from-json-configuration",
    scope: "user", file: userFile(".junie", "mcp", "mcp.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".junie", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "augment", name: "Augment Auggie CLI", tier: 2, detection: "auggie",
    source: "https://docs.augmentcode.com/cli/settings",
    scope: "user", file: userFile(".augment", "settings.json"), format: "jsonc",
    key: "mcpServers",
    skills: userFile(".augment", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "warp", name: "Warp", tier: 2, detection: "warp",
    source: "https://docs.warp.dev/agents/capabilities/mcp/",
    scope: "user", file: userFile(".warp", ".mcp.json"), format: "json",
    key: "mcpServers",
    skills: sharedSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "antigravity", name: "Antigravity", tier: 2, detection: "agy",
    source: "https://antigravity.google/docs/mcp/",
    scope: "user", file: userFile(".gemini", "config", "mcp_config.json"), format: "json",
    key: "mcpServers",
    skills: userFile(".gemini", "config", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "trae", name: "Trae", tier: 2,
    source: "https://docs.trae.ai/",
    scope: "user", file: () => { throw new Error("Trae config path is unverified"); },
    format: "json", available: false,
  },
  {
    id: "factory-droid", name: "Factory Droid", tier: 2, detection: "droid",
    source: "https://docs.factory.com/harness/mcp#configuration-files",
    scope: "user", file: userFile(".factory", "mcp.json"), format: "json",
    key: "mcpServers", server: launchStdio,
    skills: userFile(".factory", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "copilot-cli", name: "GitHub Copilot CLI", tier: 2, detection: "copilot",
    source: "https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers",
    scope: "user", file: ({ home, env }) => join(env.COPILOT_HOME || join(home, ".copilot"), "mcp-config.json"),
    format: "json", key: "mcpServers", server: ({ command, args }) => ({ type: "local", command, args, tools: ["*"] }),
    skills: copilotSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "grok-build", name: "Grok Build Terminal UI", tier: 2, detection: "grok",
    source: "https://docs.grok.com/build/features/mcp-servers",
    scope: "user", file: userFile(".grok", "config.toml"), format: "toml",
    key: "mcp_servers",
    skills: userFile(".grok", "skills"), skillSource: SKILL_FOLDERS,
    subagents: { folder: userFile(".grok", "agents"), format: "claude", source: "https://cursor.com/docs/subagents" },
  },
  {
    id: "qoder", name: "Qoder CLI", tier: 2, detection: "qoder",
    source: "https://docs.qoder.com/cli/mcp-reference",
    scope: "user", file: userFile(".qoder", "settings.json"), format: "json",
    key: "mcpServers",
    skills: sharedSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "qoder-cn", name: "Qoder CN CLI (Lingma)", tier: 2, detection: "qodercn",
    source: "https://docs.qoder.cn/cli/mcp-reference",
    scope: "user", file: userFile(".qoder-cn", "settings.json"), format: "json",
    key: "mcpServers",
    skills: sharedSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "codebuddy", name: "CodeBuddy CLI", tier: 2, detection: "codebuddy",
    source: "https://codebuddy.cn/docs/cli/mcp",
    scope: "user", file: ({ home }) => existingOrDefault(
      join(home, ".codebuddy", ".mcp.json"), join(home, ".codebuddy", "mcp.json"), join(home, ".codebuddy.json"),
    ),
    format: "jsonc", key: "mcpServers",
    skills: userFile(".codebuddy", "skills"), skillSource: SKILL_FOLDERS,
  },
  {
    id: "pi", name: "Pi", tier: 2, detection: "pi",
    source: "https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/mcp.md",
    scope: "user", file: context => join(piAgentDirectory(context), "mcp.json"), format: "json",
    key: "mcpServers",
    skills: context => join(piAgentDirectory(context), "skills"),
    skillSource: "https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/configuration.md",
  },
  {
    id: "tabnine", name: "Tabnine IDE plugin", tier: 2,
    source: "https://docs.tabnine.com/main/getting-started/tabnine-agent/mcp-intro-and-setup",
    scope: "user", file: userFile(".tabnine", "mcp_servers.json"), format: "json",
    key: "mcpServers",
  },
  {
    id: "kimi-code", name: "Kimi Code CLI", tier: 2, detection: "kimi",
    source: "https://kimi.com/code/docs/en/kimi-code-cli/customization/mcp.html",
    scope: "user", file: ({ home, env }) => join(env.KIMI_CODE_HOME || join(home, ".kimi-code"), "mcp.json"),
    format: "json", key: "mcpServers",
    skills: sharedSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "rovo-dev", name: "Rovo Dev CLI", tier: 2, detection: "acli",
    source: "https://support.atlassian.com/rovo/docs/connect-to-an-mcp-server-in-rovo-dev-cli",
    scope: "user", file: userFile(".rovodev", "mcp.json"), format: "json",
    key: "mcpServers", server: ({ command, args }) => ({ command, args, transport: "stdio" }),
    skills: sharedSkills, skillSource: SKILL_FOLDERS,
  },
  {
    id: "aider", name: "Aider (instructions)", tier: 3, detection: "aider",
    source: "https://aider.chat/docs/usage/conventions.html",
    scope: "project", file: projectFile("AGENTS.md"), format: "instructions",
  },
];
