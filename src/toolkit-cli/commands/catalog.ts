// `rewa commands` and `rewa completion`: the command table as a list and as
// shell completion scripts. Both read the table that the dispatcher runs with,
// which `src/toolkit-cli.ts` passes as the `commandTable` service.

import { OWN } from "../../tui/offer.js";
import { HOME_COMMANDS } from "../../tui/table.js";
import type { CommandContext, CommandSpec } from "../command.js";
import { groupOf } from "../help.js";
import { CliStop } from "../shared.js";

export const SHELLS = ["bash", "zsh", "fish", "powershell"] as const;
export type ShellName = (typeof SHELLS)[number];

/** The commands of the run: the dispatcher's table. */
export function commandTable(ctx: CommandContext): readonly CommandSpec[] {
  const table = ctx.services.commandTable;
  return Array.isArray(table) ? (table as readonly CommandSpec[]) : [];
}

export interface CommandRow {
  name: string;
  group: string;
  summary: string;
  approve: boolean;
}

function groupOfCli(name: string): string {
  return groupOf(name);
}

/** Every CLI command and every home-screen command that has no CLI entry, each once. */
export function commandRows(table: readonly CommandSpec[]): CommandRow[] {
  const rows: CommandRow[] = [];
  const seen = new Set<string>();
  for (const spec of table) {
    rows.push({
      name: spec.name,
      group: groupOfCli(spec.name),
      summary: spec.summary,
      approve: spec.flags.some((flag) => flag.name === "approve"),
    });
    seen.add(spec.name);
  }
  for (const home of HOME_COMMANDS) {
    if (seen.has(home.name)) continue;
    rows.push({
      name: home.name,
      group: home.group ?? "Rewrite",
      summary: home.help,
      approve: (home.asks ?? []).some((ask) => ask.flag === "approve"),
    });
    seen.add(home.name);
  }
  for (const own of OWN) {
    if (seen.has(own.name)) continue;
    rows.push({ name: own.name, group: own.group, summary: own.help, approve: false });
    seen.add(own.name);
  }
  return rows;
}

export const commandsCommand: CommandSpec = {
  name: "commands",
  summary: "list every command with its group and one-line summary",
  usesLlm: false,
  flags: [{ name: "json", kind: "boolean", description: "Print one rewa.commands/1 JSON document.", example: "--json" }],
  examples: ["commands", "commands --json"],
  async run(flags, ctx) {
    const rows = commandRows(commandTable(ctx));
    if (flags.json === true) {
      ctx.io.out(`${JSON.stringify({ schema: "rewa.commands/1", ok: true, rows }, null, 2)}\n`);
      return 0;
    }
    const nameWidth = Math.max(...rows.map((r) => r.name.length));
    const groupWidth = Math.max(...rows.map((r) => r.group.length));
    const lines = rows.map((r) => `${r.name.padEnd(nameWidth)}  ${r.group.padEnd(groupWidth)}  ${r.summary}${r.approve ? "  (needs --approve)" : ""}`);
    ctx.io.out(`${lines.join("\n")}\n`);
    return 0;
  },
};

interface CompletionData {
  names: string[];
  flags: string[];
  commands: { name: string; summary: string }[];
}

function completionData(table: readonly CommandSpec[]): CompletionData {
  const flags = new Set<string>(["--help", "--version"]);
  for (const spec of table) for (const flag of spec.flags) flags.add(`--${flag.name}`);
  return {
    names: table.map((spec) => spec.name),
    flags: [...flags],
    commands: table.map((spec) => ({ name: spec.name, summary: spec.summary })),
  };
}

const quoteSingle = (text: string): string => text.replaceAll("'", "'\\''");

function bashScript(data: CompletionData): string {
  return [
    "# rewa completion for bash",
    `_rewa_commands="${data.names.join(" ")}"`,
    `_rewa_flags="${data.flags.join(" ")}"`,
    "_rewa() {",
    '  local cur="${COMP_WORDS[COMP_CWORD]}"',
    '  if [[ "$cur" == -* ]]; then',
    '    COMPREPLY=( $(compgen -W "$_rewa_flags" -- "$cur") )',
    "  else",
    '    COMPREPLY=( $(compgen -W "$_rewa_commands" -- "$cur") )',
    "  fi",
    "}",
    "complete -F _rewa rewa",
    "",
  ].join("\n");
}

function zshScript(data: CompletionData): string {
  return [
    "#compdef rewa",
    "_rewa() {",
    "  local -a commands",
    "  commands=(",
    ...data.commands.map((c) => `    '${quoteSingle(c.name)}:${quoteSingle(c.summary)}'`),
    "  )",
    "  _describe 'command' commands",
    `  compadd -- ${data.flags.join(" ")}`,
    "}",
    '_rewa "$@"',
    "",
  ].join("\n");
}

function fishScript(data: CompletionData): string {
  const lines = ["# rewa completion for fish", `# Flags: ${data.flags.join(" ")}`];
  for (const command of data.commands) {
    lines.push(`complete -c rewa -n '__fish_use_subcommand' -a '${quoteSingle(command.name)}' -d '${quoteSingle(command.summary)}'`);
  }
  for (const flag of data.flags) {
    const name = flag.slice(2);
    if (name === "help" || name === "version") continue;
    lines.push(`complete -c rewa -l ${name} -d '${flag}'`);
  }
  lines.push("complete -c rewa -s h -l help -d 'print help'", "complete -c rewa -s V -l version -d 'print the version'", "");
  return lines.join("\n");
}

function powershellScript(data: CompletionData): string {
  const commands = data.commands.map((c) => `'${c.name.replaceAll("'", "''")}'`).join(", ");
  const flags = data.flags.map((flag) => `'${flag}'`).join(", ");
  return [
    "# rewa completion for PowerShell",
    "Register-ArgumentCompleter -Native -CommandName rewa -ScriptBlock {",
    "  param($wordToComplete, $commandAst, $cursorPosition)",
    `  $commands = @(${commands})`,
    `  $flags = @(${flags})`,
    '  ($commands + $flags) | Where-Object { $_ -like "$wordToComplete*" } | ForEach-Object {',
    '    [System.Management.Automation.CompletionResult]::new($_, $_, "ParameterValue", $_)',
    "  }",
    "}",
    "",
  ].join("\n");
}

function scriptFor(shell: ShellName, data: CompletionData): string {
  switch (shell) {
    case "bash":
      return bashScript(data);
    case "zsh":
      return zshScript(data);
    case "fish":
      return fishScript(data);
    case "powershell":
      return powershellScript(data);
  }
}

export const completionCommand: CommandSpec = {
  name: "completion",
  summary: "print a shell completion script for bash, zsh, fish or PowerShell",
  usesLlm: false,
  flags: [
    {
      name: "shell",
      kind: "string",
      value: "<bash|zsh|fish|powershell>",
      description: "The shell to write the completion script for.",
      required: true,
      example: "--shell bash",
    },
  ],
  positional: "shell",
  examples: ["completion bash", "completion zsh", "completion fish", "completion powershell"],
  async run(flags, ctx) {
    const given = String(flags.shell);
    const shell = given.toLowerCase();
    if (!(SHELLS as readonly string[]).includes(shell)) {
      throw new CliStop(2, `unknown shell ${JSON.stringify(given)}. Use ${SHELLS.join(", ")}.`, true);
    }
    ctx.io.out(scriptFor(shell as ShellName, completionData(commandTable(ctx))));
    return 0;
  },
};
