# Set up REWA for a coding agent

## Run setup

Run this in your project. It needs Node.js 22 or later.

```bash
npx -y rewa-agents setup
```

Setup lists the agents that it finds and asks which ones to connect. It shows the files it will change and writes them after you confirm. Restart the agent, then ask for a port, for example "Port this package to Go with REWA".

To name the agent yourself, for example in a script:

```bash
npx -y rewa-agents setup --agent claude-code
```

To see every change without writing a file:

```bash
npx -y rewa-agents setup --agent all --dry-run
```

To remove what setup wrote:

```bash
npx -y rewa-agents setup --uninstall
```

Uninstall removes only the entries that setup recorded. It leaves an entry that you edited in place, for you to review.

## What setup installs

- An MCP server entry named `rewa` in the settings of the agent. It names the exact version of REWA that you installed.
- Three skills, for the 29 agents that read skills. `rewa-rewrite` leads the rewrite of a whole project, `rewa-port` writes one function or library, and `rewa-setup` connects an agent and changes settings. The plugins add a fourth one, `rewa-gate`, which keeps receipts for a port that other people must trust.
- Three sub-agents, for Claude Code, Codex CLI, Cursor, Gemini CLI, OpenCode and Grok Build. `rewa-scout` records the original, `rewa-porter` writes one part, and `rewa-reviewer` checks the result.
- For Aider, the same instructions in `AGENTS.md`. Start it with `aider --read AGENTS.md`.

A project entry can hold paths of your computer. Look at it before you commit it.

## Let the MCP server run code

The server starts without permission to run code. `doctor` answers right away, and so does `plan`, unless the original is C#, PHP or Ruby, which it must load to list the functions. `rewrite` answers right away for every step except the check. `gate`, `compare` and that check answer with the command for your terminal, where your agent asks you for permission.

To let the agent run these checks through the server, add `"--approve"` to `args` in the `rewa` entry. For Claude Code that is `~/.claude.json`. Do this only when you trust the code of every project that you open with this agent.

In a folder with a `package.json`, setup for Claude Code also asks "Allow these checks for <folder>?". It offers to check a Go version of this TypeScript package without asking each time, and it runs this package and the generated Go code, so say yes only for a project you trust. The default answer is no. With yes, `gate` may run this project and the Go port inside it, but only while the source stays the same.

These are the start options of the server:

| Option | What it does |
| --- | --- |
| `--approve` | Allows the tools that run the original and the port. |
| `--tools all` | Adds the older tools for single functions, receipts and suites. |
| `--runs-dir <dir>` | Sets the folder for logs, recordings and receipts. |
| `--max-parallel <n>` | Limits how many tool calls run code at the same time. Default: half the CPUs, at most 4. |

An approval field inside a tool call has no effect. Only the start option counts.

## MCP tools

| Tool | What it does | Needs `--approve` |
| --- | --- | :---: |
| `rewrite` | Leads the rewrite of a whole project: plan it, hand out its parts, check each part and the finished program | for a check |
| `plan` | Prints what the port of a function or library needs, before the agent writes it | for C#, PHP or Ruby |
| `gate` | Checks every public function of the port | ✓ |
| `compare` | Compares a command-line program, a web server or a web application with its port | ✓ |
| `doctor` | Lists the compilers and runtimes that are ready | |

The list of these five tools stays under 8,000 characters, about 2,000 tokens, in the context of the agent that uses it. `gate` sends progress while it runs. The agent must read `accepted`: `accepted: true` is the only pass.

## Supported agents

| Agent | ID | Settings | Status |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/mcp#user-scope) | `claude-code` | User | tested, server started |
| [Codex CLI](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configure-with-configtoml) | `codex` | User | tested, server started |
| [Cursor](https://cursor.com/docs/context/mcp) | `cursor` | User | tested |
| [Gemini CLI](https://geminicli.com/docs/tools/mcp-server/#overview-of-the-mcp-configuration) | `gemini-cli` | User | tested, server started |
| [VS Code and Copilot](https://code.visualstudio.com/docs/agents/reference/mcp-configuration#portable-copilot-configuration) | `vscode` | Project | tested |
| [Kiro](https://kiro.dev/docs/mcp/configuration/) | `kiro` | User | tested |
| [OpenCode V2](https://opencode.ai/docs/mcp-servers/#config) | `opencode` | User | tested, server started |
| [Windsurf Cascade](https://docs.windsurf.com/llms-full.txt) | `windsurf` | User | tested |
| [Cline CLI](https://docs.cline.bot/mcp/mcp-overview#manual-config) | `cline` | User | tested |
| [Zed](https://zed.dev/docs/ai/mcp#custom-servers) | `zed` | Project | tested |
| [Roo Code](https://roocodeinc.github.io/Roo-Code/features/mcp/using-mcp-in-roo/) | `roo-code` | Project | file only |
| [Kilo Code](https://github.com/Kilo-Org/kilocode/blob/main/packages/kilo-docs/pages/automate/mcp/using-in-kilo-code.md) | `kilo-code` | Project | file only |
| [Continue](https://docs.continue.dev/customize/deep-dives/mcp#using-json-mcp-format-from-claude-cursor-cline-etc) | `continue` | Project | file only |
| [Goose](https://github.com/aaif-goose/goose/blob/main/documentation/docs/guides/config-files.md#extensions-configuration) | `goose` | User | file only |
| [Amp](https://ampcode.com/docs/customize/mcp) | `amp` | Project | file only |
| [Qwen Code](https://qwenlm.github.io/qwen-code-docs/en/developers/tools/mcp-server/) | `qwen-code` | User | file only |
| [Crush](https://next-docs.charm.land/crush/integrations/mcps.html) | `crush` | Project | file only |
| [Claude Desktop](https://modelcontextprotocol.io/docs/2026-07-28/develop/connect-local-servers) | `claude-desktop` | User | file only |
| [JetBrains Junie CLI](https://junie.jetbrains.com/docs/junie-cli-mcp-configuration.html#add-an-mcp-server-from-json-configuration) | `junie` | User | file only |
| [Augment Auggie CLI](https://docs.augmentcode.com/cli/settings) | `augment` | User | file only |
| [Warp](https://docs.warp.dev/agents/capabilities/mcp/) | `warp` | User | file only |
| [Antigravity](https://antigravity.google/docs/mcp/) | `antigravity` | User | file only |
| [Factory Droid](https://docs.factory.com/harness/mcp#configuration-files) | `factory-droid` | User | file only |
| [GitHub Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers) | `copilot-cli` | User | file only |
| [Grok Build Terminal UI](https://docs.grok.com/build/features/mcp-servers) | `grok-build` | User | file only |
| [Qoder CLI](https://docs.qoder.com/cli/mcp-reference) | `qoder` | User | file only |
| [Qoder CN CLI (Lingma)](https://docs.qoder.cn/cli/mcp-reference) | `qoder-cn` | User | file only |
| [Pi](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/mcp.md) | `pi` | User | file only |
| [Tabnine IDE plugin](https://docs.tabnine.com/main/getting-started/tabnine-agent/mcp-intro-and-setup) | `tabnine` | User | file only |
| [Kimi Code CLI](https://kimi.com/code/docs/en/kimi-code-cli/customization/mcp.html) | `kimi-code` | User | file only |
| [Rovo Dev CLI](https://support.atlassian.com/rovo/docs/connect-to-an-mcp-server-in-rovo-dev-cli) | `rovo-dev` | User | file only |
| [Aider](https://aider.chat/docs/usage/conventions.html) | `aider` | Project | file only, no MCP |

"Tested" means that setup, a second unchanged run and uninstall passed with temporary settings. "Server started" means that REWA also started from the written settings and answered. "File only" means that the same round trip wrote and parsed the file, and nobody opened it in the agent. The round trip runs in CI on Linux and Windows on every push and on macOS on a schedule; the windows of the applications were outside these tests. Setup does not support Trae, because its settings path is not confirmed.

## Plugins

The repository also holds plugins with the skills `rewa-port`, `rewa-rewrite`, `rewa-gate` and `rewa-setup`, the sub-agents, the slash commands `port`, `gate`, `rewrite` and `status`, and the MCP server. Their manifests are tested. On 31 Dec 2026 the Claude Code and Codex installs were run in a throwaway home folder; Cursor, Gemini CLI and the portable package were not.

| Client | Install |
| --- | --- |
| Claude Code | `/plugin install rewa --marketplace ducvuathuduc/rewa` (2.1.275 or later), or `/plugin marketplace add ducvuathuduc/rewa` and then install `rewa` |
| Codex | `codex plugin marketplace add ducvuathuduc/rewa`, then `codex plugin add rewa@rewa`. Hooks run after you trust them in `/hooks` |
| Cursor | the folder `plugins/cursor` |
| Gemini CLI | `gemini extensions install https://github.com/ducvuathuduc/rewa` (not run) |
| Any agent that reads the Agent Plugins format | the folder `plugins/portable`: the four skills and the MCP server, without hooks. Its format was checked against the 1.1.0 schemas; it was not run in an agent |

VS Code and Copilot read `.vscode/mcp.json` of a folder. `rewa setup --agent vscode` writes the same server entry to `.mcp.json` of your project.

## Check a Go port after each edit

Hooks are off until you ask for them. They run a check when the agent edits `port/` and again when it ends its turn. They work for a Go port of a bundled suite, `date` or `escape`, and for a [project manifest](project.md).

```bash
npx -y rewa-agents setup --agent claude-code --hooks --hook-suite escape --dry-run
```

Remove `--dry-run` to install the hooks. For a manifest, use `--hook-manifest project.json --hook-sha256 <digest>` in place of `--hook-suite`.

REWA runs a hook only in a project that you allowed this way. It keeps the list of allowed projects, with a digest of each `.rewa/hook.json`, in `~/.rewa/trusted-hooks.json`. A `.rewa/hook.json` in a repository that you cloned does nothing until you run `rewa setup --agent <agent> --hooks` in it, without a mode, which allows that file as it is. Setup prints what the file asks for, and asks before it allows a manifest. A check builds and runs the code of the project: the Go code in `port/` for a suite, and what the manifest lists for `rewa project`. A file that changes after that is not allowed any more. `rewa setup --uninstall` removes the project from the list.

| Client | When the check fails at the end of a turn |
| --- | --- |
| [Claude Code](https://code.claude.com/docs/en/hooks) | The agent must continue |
| [Codex CLI](https://learn.chatgpt.com/docs/hooks) | The agent must continue, after you trust the hook |
| [Gemini CLI](https://geminicli.com/docs/hooks/reference/) | The answer is rejected and the agent tries again |
| [Cursor](https://cursor.com/blog/agent-best-practices) | Cursor asks the agent to continue |
| [Kiro](https://kiro.dev/docs/hooks/) | Kiro shows the result |

A hook never blocks twice in a row. A missing compiler never blocks. It names `rewa doctor` instead.
