// {{product}} SessionStart hook: reminds the agent to gate a port before it reports it done.
const text = [
  "Before reporting a port, conversion or repair as done, run the {{product}} gate ({{cli}} check / MCP check) and verify its receipt.",
  "Use the {{cli}}-gate Skill for the steps: record, check, native failing test, repair, verify.",
].join("\n");
const output = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } };
process.stdout.write(JSON.stringify(output) + "\n");
