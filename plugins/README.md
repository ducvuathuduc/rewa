# REWA host packages

One folder per coding agent. Every package holds the same two Skills. `rewa-port` is for writing a port and checking it in one call. `rewa-gate` is for contracts, receipts and the Repair Guard.

| Host | Packaged manifest | Source |
| --- | --- | --- |
| Claude Code | [Plugin](claude/.claude-plugin/plugin.json) | [Template](../templates/plugins/claude/.claude-plugin/plugin.json) |
| Codex | [Plugin](codex/.codex-plugin/plugin.json) | [Template](../templates/plugins/codex/.codex-plugin/plugin.json) |
| Cursor | [Plugin](cursor/.cursor-plugin/plugin.json) | [Template](../templates/plugins/cursor/.cursor-plugin/plugin.json) |
| Gemini CLI | [Extension](../gemini-extension.json) | [Template](../templates/plugins/gemini/gemini-extension.json) |
| `rewa setup` | [Skill](rewa-port/SKILL.md) | [Template](../templates/skills/rewa-port.md.tmpl) |

All of these files are generated. Edit the templates, then run `npm run build:scripts`, `npm run catalog-gen` and `npm run catalog-check`, and read the diff. The lists of languages come from the adapter registry.
