#!/usr/bin/env node
// Windows npm shims pass the target's filename to node. Keep a distinct
// basename so the shared server reports the correct name during initialize.
import { NODE_TOO_OLD_EXIT, nodeVersionProblem } from "../setup/launch.js";

const oldNode = nodeVersionProblem(process.version);
if (oldNode !== undefined) {
  process.stderr.write(oldNode + "\n");
  process.exitCode = NODE_TOO_OLD_EXIT;
} else {
  try {
    // npx <tarball> picks the bin matching the package name, rewa-mcp.
    const command = process.argv[2];
    if (command && !command.startsWith("-")) {
      await import("../rewa-cli.js");
    } else {
      const { main } = await import("./main.js");
      const code = await main(process.argv.slice(2));
      if (code !== 0) process.exitCode = code;
    }
  } catch (error) {
    process.stderr.write("rewa-mcp: " + (error instanceof Error ? error.message : String(error)) + "\n");
    process.exitCode = 1;
  }
}
