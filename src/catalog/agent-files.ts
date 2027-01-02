// One Subagent as each client reads it. The text is the same everywhere: a name,
// a description and the instructions. Only the head of the file differs.

/** Claude Code and the clients that read the same head (Cursor, Grok Build), Gemini CLI, OpenCode, Codex. */
export type AgentFormat = "claude" | "gemini" | "opencode" | "codex";

export interface AgentText {
  name: string;
  description: string;
  /** Value of the optional `front-agent` front matter field. */
  frontAgent?: string;
  body: string;
}

/** The parts of a Subagent file as the generator writes it. */
export function agentText(content: string): AgentText {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n\s*([\s\S]*)$/.exec(content);
  if (m === null) throw new Error("not a Subagent file: it needs a name, a description and instructions");
  const fields: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z][A-Za-z0-9-]*):\s?(.*)$/.exec(line);
    if (kv !== null) fields[kv[1]!] = kv[2]!.trim();
  }
  const name = fields.name;
  const description = fields.description;
  if (name === undefined || name === "" || description === undefined || description === "") {
    throw new Error("not a Subagent file: it needs a name, a description and instructions");
  }
  const frontAgent = fields["front-agent"];
  return { name, description, ...(frontAgent === undefined ? {} : { frontAgent }), body: `${m[2]!.trimEnd()}\n` };
}

/** The file for a client, from the one the generator writes for Claude Code. */
export function agentFile(format: AgentFormat, content: string): string {
  const { name, description, frontAgent, body } = agentText(content);
  const front = frontAgent === undefined ? [] : [`front-agent: ${frontAgent}`];
  const head = (...lines: string[]): string => `---\n${lines.join("\n")}\n---\n\n${body}`;
  switch (format) {
    case "claude":
      return content;
    case "gemini":
      // One part of a rewrite takes longer than the 30 turns and 10 minutes Gemini CLI gives without these.
      return head(`name: ${name}`, `description: ${description}`, ...front, "kind: local", "max_turns: 200", "timeout_mins: 120");
    case "opencode":
      return head(`description: ${description}`, ...front, "mode: subagent");
    case "codex":
      // A TOML literal string takes the text as it is; three quotes in a row would end it.
      if (/'''/.test(body)) throw new Error(`the instructions of ${name} hold three quotes in a row`);
      return `name = ${JSON.stringify(name)}\ndescription = ${JSON.stringify(description)}\ndeveloper_instructions = '''\n${body}'''\n`;
  }
}
