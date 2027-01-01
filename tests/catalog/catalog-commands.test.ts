import { describe, expect, it } from "vitest";
import { commandProblems } from "../../scripts/catalog-commands.js";

describe("commandProblems", () => {
  it("accepts the commands the texts teach, a bare mention and --help", () => {
    const text = [
      "```sh",
      'rewa plan --pair "<original language>->go" --repo <original>',
      "npx -y rewa-agents gate --repo <original> --port-dir <port> --approve --seed <a number>",
      "```",
      "Run `rewa app replay --help`, `rewa doctor` or `rewa mcp --tools all`. Add `--sarif <file>`. The MCP tool `gate` does the same.",
    ].join("\n");
    expect(commandProblems(text)).toEqual([]);
  });

  it("names a command and a flag that the parser rejects", () => {
    expect(commandProblems("Run `rewa porting --repo x`.")).toEqual(['`rewa porting --repo x`: there is no command "porting --repo"']);
    expect(commandProblems("```sh\nrewa gate --repo <original> --candidate <port>\n```\n")).toEqual([expect.stringContaining("--candidate")]);
    expect(commandProblems("`npx -y rewa-agents mcp --all`")).toEqual([expect.stringContaining("--all")]);
    expect(commandProblems("Add `--no-such-flag`.")).toEqual(["`--no-such-flag`: no command takes --no-such-flag"]);
  });

  it("accepts the actions of rewa config and names one it does not have", () => {
    const text = ["\`\`\`sh", "rewa config list --json", "rewa config get theme", "rewa config set <key> <value> --scope user", "rewa config unset theme", "rewa config path", "rewa config validate", "rewa config validate rewa.app.json --json", "\`\`\`", ""].join("\n");
    expect(commandProblems(text)).toEqual([]);
    expect(commandProblems("Run `rewa config frobnicate x`.")).toEqual([expect.stringContaining('there is no action "frobnicate"')]);
    expect(commandProblems("Run `rewa config list theme`.")).toEqual([expect.stringContaining("list takes 0 words after it, not 1")]);
    expect(commandProblems("Run `rewa config list --frob`.")).toEqual([expect.stringContaining("no flag --frob")]);
  });

  it("names a tool that the MCP server hides by default", () => {
    expect(commandProblems("Call the `verify` tool.")).toEqual(["the MCP server does not show the tool verify by default"]);
    expect(commandProblems("allowed-tools: mcp__rewa__generate_go_tests")).toEqual(["the MCP server does not show the tool generate_go_tests by default"]);
    expect(commandProblems("Run `rewa verify --help`, the `gate` tool or `compare`.")).toEqual([]);
    expect(commandProblems("The MCP tool `web_check` does it.")).toEqual(["the MCP server does not show the tool web_check by default"]);
  });
});
