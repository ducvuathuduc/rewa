#!/usr/bin/env node
// REWA entry: the home screen without a command, else the same dispatcher as `twinport` with the REWA commands added.
// Each part is loaded only when it is needed: the home screen must not wait for the dispatcher.
export {};

const argv = process.argv.slice(2);
if (argv.length === 0) {
  const { startHome } = await import("./tui/start.js");
  const { HOME_COMMANDS } = await import("./tui/table.js");
  // These have a screen already; their commands follow.
  const later = new Set(["rewrite", "status", "http", "measure"]);
  process.exitCode = await startHome(HOME_COMMANDS.filter((c) => !later.has(c.name)));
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
  const { runUpstreamCli } = await import("./rewa/upstream/engine.js");
  const upstream = runUpstreamCli(argv);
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
