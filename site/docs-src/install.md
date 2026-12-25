---
title: Installation
summary: Connect REWA to your coding agent with one command. Choose an agent and review the changes before saving.
---

# Installation

Open a terminal in your project. With [Node.js](https://nodejs.org/en/download) 22 or later, run

```bash
npx rewa-agents setup
```

## Choose your agent

If npm asks to download `rewa-agents`, confirm. Pick an agent by number or ID. Type `more` to see the full list when REWA shows detected agents first.

## Review the changes

Check the proposed file paths. Confirm with `y` to add REWA, then restart the selected agent. Existing servers stay in place.

> [!NOTE]
> A user configuration follows you across projects. A project configuration applies to this folder. [Find your agent](../catalog/).

## Agent access

In Claude Code, look for the `rewa-port` skill and the REWA MCP tools such as `plan`, `check` and `verify`. Setup leaves MCP write approval off. Claude can still write the requested library, CLI and tests using its own editor permissions. For a trusted project, an individually approved CLI command can record one unit. The MCP server takes write approval only as a startup option. Never pass approval as a tool argument. `verify`, `doctor` and the other read-only tools work without approval.

Run setup again to refresh a managed Claude Code skill and server. If you edited a managed entry, setup leaves it in place. A project-level server in `.mcp.json` can point to a different build, so check which REWA server the client loaded.

Check that your machine has what a task needs with `npx rewa-agents doctor --task review-go` (exit 0 ready, 5 missing), and see REWA catch planted wrong candidates with `npx rewa-agents selftest`.

[Run your first example](../getting-started/).
