---
title: Install
summary: One command adds the Skills, the sub-agents and the MCP server to the coding agents on your computer.
---

# Install

You need [Node.js](https://nodejs.org/en/download) 22<!--@rewa-npm-node--> or later. Open a terminal in your project and run:

```bash
npx -y rewa-agents setup
```

REWA lists the agents it finds. Choose by number or ID, read the list of file changes and confirm with `y`. Then restart the agent.

In a folder with a `package.json`, setup asks one more question for Claude Code. It asks whether REWA may run this package and its Go port without asking again. Say yes only for a project you trust.

Setup adds the REWA server next to the servers you already have. If you changed a REWA entry yourself, setup leaves it alone.

## Choose an agent by name

Name the agent with `--agent`. Preview the changes with `--dry-run`, which writes nothing.

```bash
npx -y rewa-agents setup --agent claude-code --dry-run
```

User settings follow you to every project. Project settings belong to the current folder.

| Agent | ID | Settings |
| --- | --- | --- |
| Claude Code | `claude-code` | User |
| Codex CLI | `codex` | User |
| Cursor | `cursor` | User |
| Gemini CLI | `gemini-cli` | User |
| VS Code with Copilot | `vscode` | Project |
| Kiro | `kiro` | User |
| OpenCode | `opencode` | User |
| Windsurf | `windsurf` | User |
| Cline CLI | `cline` | User |
| Zed | `zed` | Project |
| Roo Code | `roo-code` | Project |
| Kilo Code | `kilo-code` | Project |
| Continue | `continue` | Project |
| Goose | `goose` | User |
| Amp | `amp` | Project |
| Qwen Code | `qwen-code` | User |
| Crush | `crush` | Project |
| Claude Desktop | `claude-desktop` | User |
| JetBrains Junie CLI | `junie` | User |
| Augment CLI | `augment` | User |
| Warp | `warp` | User |
| Antigravity | `antigravity` | User |
| Factory Droid | `factory-droid` | User |
| GitHub Copilot CLI | `copilot-cli` | User |
| Grok Build | `grok-build` | User |
| Qoder CLI | `qoder` | User |
| Qoder CN CLI (Lingma) | `qoder-cn` | User |
| Pi | `pi` | User |
| Tabnine IDE plugin | `tabnine` | User |
| Kimi Code CLI | `kimi-code` | User |
| Rovo Dev CLI | `rovo-dev` | User |
| Aider | `aider` | Project, instructions only |

Your agent is not in the list? Any client that supports MCP can start [the REWA server](../mcp/). Any agent with a terminal can run `rewa gate`.

## What setup adds

- Three [Skills](../skills-and-agents/), for the 29 agents that read them. They tell the agent how to rewrite a project, how to write and check a port, and how to connect an agent and change settings.
- Three sub-agents, for Claude Code, Codex, Cursor, Gemini CLI, OpenCode and Grok Build. One records the original, one writes a part, and one reviews the result.
- The [MCP server](../mcp/) with five tools.

The plugins for Claude Code, Codex and Cursor add a fourth Skill, `rewa-gate`. It keeps receipts for a port that other people must trust.

The plugins for Claude Code and Codex also add [hooks](../skills-and-agents/#hooks). They keep a long rewrite going until every part is checked.

## Install the command

To type `rewa` instead of `npx -y rewa-agents`:

```bash
npm install --global rewa-agents
```

## Check the compilers

REWA runs both programs, so it needs the tools of both languages.

```bash
npx -y rewa-agents doctor
```

## Remove it

This removes only the files and entries that setup added.

```bash
npx -y rewa-agents setup --uninstall
```
