---
title: MCP server
summary: Five tools for a coding agent, how to allow them to run code, and how to add the server by hand.
---

# MCP server

`rewa mcp` gives your agent the same checks as the command line. [Setup](../install/) adds it for you.

## Tools

| Tool | What the agent gets |
| --- | --- |
| `rewrite` | The rewrite of a whole project, step by step: the plan, the next parts, the brief for one part and its check |
| `plan` | Each public function with the declaration the port needs. Call it once, before writing |
| `gate` | Every public function of the port, checked in one call. Call it after the whole port is written |
| `compare` | A command-line program, a web server or a web application compared with its rewrite |
| `doctor` | The compilers on this computer and how to fix a missing one |

The list of these five tools stays under 8,000 characters, about 2,000 tokens, in the context of the agent that uses it.

`accepted: true` is the only pass. An agent must report every name listed as not checked.

## Allow it to run code

`gate`, `compare` and the check of `rewrite` run the original and the port on your computer. The server starts without that permission. These tools then answer `approval required` and name the terminal command to run instead.

To allow them for a project you trust, start the server with `--approve`. An agent cannot give this approval in a tool call.

## Add the server by hand

Use this for a client that setup does not know:

```json
{
  "mcpServers": {
    "rewa": {
      "command": "npx",
      "args": ["-y", "rewa-agents", "mcp"]
    }
  }
}
```

Add `"--approve"` at the end of `args` to allow the checks that run code.

The server speaks MCP over stdio only. It has no HTTP address, so a client starts it as a command.

## Older tools

Version 0.2 offered one tool for each step, such as `record` and `verify`. Start the server with `--tools all` to get them back.

```bash
rewa mcp --help
```
