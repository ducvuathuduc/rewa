# Security policy

## Report a vulnerability

Report it in private: [open a security report](https://github.com/ducvuathuduc/rewa/security/advisories/new). Do not open a public issue for it.

Say which version you use, which command you ran, what happened and what you expected. When a key is part of the problem, say where it appeared. Never paste the key itself.

## Supported versions

Only the newest version of [`rewa-agents`](https://www.npmjs.com/package/rewa-agents) on npm gets fixes.

## What REWA does on your computer

REWA compares two programs by running them. It is not a sandbox.

- The original and the port run with your rights. They can read files and use the network, like any program that you start.
- One run of a function has a time limit, a limit on what it prints and a memory limit: 2 GB of heap for a Node original or port, a soft limit of 2 GiB for Go and 1 GB for PHP. Set `REWA_NODE_MAX_OLD_SPACE_MB` or `REWA_GO_MEMORY_LIMIT` to change it.
- `rewa gate`, `rewa plan` and `rewa rewrite` run no code of a project before you allow it with `--approve`.
- `rewa app`, `rewa http` and `rewa web` run the commands in your own configuration file. Read a file of somebody else before you use it.
- The MCP server runs no code unless you start it with `--approve`. An agent cannot give this approval itself.
- REWA has no account and sends nothing about you or your code to anybody.

Check code that you do not trust in a virtual machine or a container without secrets.

## Keys and private data

- Reports in `.rewa/` and `runs/` hold the inputs and answers of your program. Do not commit them when these are private.
- REWA hides the values of keys that it finds in your environment before it writes a report.
- `rewa http capture` stores what goes through it, passwords included. Use test accounts.
