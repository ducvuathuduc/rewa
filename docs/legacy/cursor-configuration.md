# Cursor compatibility fixtures

These examples show the manual format of a Cursor MCP entry. Use the [current installer](../../site/docs-src/install.md) for new projects; it writes the same entry for you.

Add the `rewa` entry to `.cursor/mcp.json` in one project.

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

For all projects, use `~/.cursor/mcp.json` instead. Choose one scope.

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

Restart Cursor and check the connection. See [Cursor's MCP setup guide](https://cursor.com/guides/coding-agent-mcp) for configuration details.
