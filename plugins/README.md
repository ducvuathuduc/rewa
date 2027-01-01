# REWA host packages

One folder per coding agent. The Claude Code, Codex and Cursor plugins hold the same four Skills. `rewa-port` is for writing a port and checking it in one call. `rewa-rewrite` plans and leads the rewrite of a whole project. `rewa-gate` is for contracts, receipts and the Repair Guard. The Gemini CLI extension reads the same Skills and sub-agents from the repository root.

| Host | Packaged manifest | Source |
| --- | --- | --- |
| Claude Code | [Plugin](claude/.claude-plugin/plugin.json) | [Template](../templates/plugins/claude/.claude-plugin/plugin.json) |
| Codex | [Plugin](codex/.codex-plugin/plugin.json) | [Template](../templates/plugins/codex/.codex-plugin/plugin.json) |
| Cursor | [Plugin](cursor/.cursor-plugin/plugin.json) | [Template](../templates/plugins/cursor/.cursor-plugin/plugin.json) |
| Gemini CLI | [Extension](../gemini-extension.json) | [Template](../templates/plugins/gemini/gemini-extension.json) |
| Any agent that reads the Agent Plugins format | [Plugin](portable/plugin.json) | [Template](../templates/plugins/portable/plugin.json) |
| `rewa setup` | [Skill](rewa-port/SKILL.md) | [Template](../templates/skills/rewa-port.md.tmpl) |

All of these files are generated. Edit the templates, then run `npm run build:scripts`, `npm run catalog-gen` and `npm run catalog-check`, and read the diff. The lists of languages come from the adapter registry.

The Claude Code and Codex plugins also ship the hooks in `hooks/hooks.json`. Codex runs a plugin's hooks only after the user reviews and trusts them in `/hooks`. The Claude Code plugin puts `rewa` on the Bash tool's `PATH` through `bin/`, so claude.ai and Cowork do not install it.
