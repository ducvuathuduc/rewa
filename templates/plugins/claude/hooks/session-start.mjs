// {{product}} SessionStart hook: reminds the agent to gate a port before it reports it done.
const text = [
  "When you port or rewrite code in another language, write the whole port first, then run `{{cli}} gate --repo <original> --port-dir <port> --approve` or the MCP tool `gate`.",
  "Repair every function listed as failed, then gate once more. Call the port correct only after the gate prints PASSED. The {{cli}}-port Skill has the details.",
].join("\n");
const output = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } };
process.stdout.write(JSON.stringify(output) + "\n");
