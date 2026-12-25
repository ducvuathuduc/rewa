// REWA SessionStart hook: reminds the agent to gate a port before it reports it done.
const text = [
  "Before reporting a port, conversion or repair as done, run the REWA gate (rewa check / MCP check) and verify its receipt.",
  "Use the rewa-gate Skill for the steps: record, check, native failing test, repair, verify.",
].join("\n");
const output = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } };
process.stdout.write(JSON.stringify(output) + "\n");
