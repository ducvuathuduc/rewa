#!/usr/bin/env node
// REWA entry: the home screen without a command, else the same dispatcher as `twinport` with the REWA commands added.
// Each part is loaded only when it is needed: the home screen must not wait for the dispatcher.
import { NODE_TOO_OLD_EXIT, nodeVersionProblem } from "./setup/launch.js";
export {};

const oldNode = nodeVersionProblem(process.version);
if (oldNode !== undefined) {
  process.stderr.write(oldNode + "\n");
  process.exitCode = NODE_TOO_OLD_EXIT;
} else {
  const argv = process.argv.slice(2);
  if (argv[0] === "--version" || argv[0] === "-V") {
    // Printed without loading the dispatcher: scripts ask for the version often and must not pay for it.
    const { readFileSync } = await import("node:fs");
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown };
    if (typeof pkg.version !== "string") throw new Error('no "version" string in package.json');
    process.stdout.write(`rewa ${pkg.version}\n`);
  } else if (argv.length === 0) {
    const { startHome } = await import("./tui/start.js");
    const { HOME_COMMANDS } = await import("./tui/table.js");
    process.exitCode = await startHome(HOME_COMMANDS);
  } else if (argv[0] === "mcp") {
    const { main } = await import("./mcp/main.js");
    process.exitCode = await main(argv.slice(1));
  } else {
    // `rewa --help | head -1`: whoever reads has seen enough. The command still ends with its own exit code.
    for (const stream of [process.stdout, process.stderr]) {
      stream.on("error", (e: NodeJS.ErrnoException) => {
        if (e.code !== "EPIPE") throw e;
      });
    }
    // The upstream adapter only answers `record|diff|gate|selftest --engine ...`; loading it otherwise costs every command.
    const separator = argv.indexOf("--");
    const flags = separator === -1 ? argv : argv.slice(0, separator);
    const upstreamWanted = ["record", "diff", "gate", "selftest"].includes(argv[0] ?? "") && flags.some((a) => a === "--engine" || a.startsWith("--engine="));
    const upstream = upstreamWanted ? (await import("./rewa/upstream/engine.js")).runUpstreamCli(argv) : undefined;
    if (upstream !== undefined) process.exitCode = upstream;
    else {
      const { REWA } = await import("./product.js");
      const { REWA_COMMANDS, runMain } = await import("./toolkit-cli.js");
      const { demoCommand, doctorCommand, setupCommand } = await import("./setup/commands.js");
      const { hookCommand } = await import("./setup/hooks.js");
      const { repoCommand } = await import("./toolkit-cli/repo.js");
      runMain(REWA, [demoCommand, doctorCommand, setupCommand, hookCommand, repoCommand, ...REWA_COMMANDS]);
    }
  }
}
