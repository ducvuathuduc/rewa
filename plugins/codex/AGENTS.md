# REWA gate workflow

Copy the block below into the repository's `AGENTS.md` so Codex runs the REWA gate before it reports a port.

<!-- rewa:gate:start -->
Never report a port, conversion or repair as correct unless `rewa check` reports status `passed` and `rewa verify` replays its receipt with decision `passed`.

### Record the original behavior

```sh
rewa record --pair "typescript->go" --unit "src/dates.ts#addDays" --repo source --approve
```

### Check the candidate

```sh
rewa check --pair "typescript->go" --unit "src/dates.ts#addDays" --repo source --trace <trace file that record printed> --candidate port --json
```

### Read the witness and repair

```sh
rewa evidence show --id <evidence id from the check result> --run runs/<check run>
```

Write a native failing test from the witness, fix the port, and run `rewa check` again.

### Verify the receipt

```sh
rewa verify --receipt runs/<check run>/receipt.json --contract runs/<check run>/contract.json --candidate port --json
```

When `rewa check` or `rewa verify` exits with any code other than 0, stop, do not claim the port is done, and report the status, the receipt path and each witness.

The same steps are available as MCP tools of the `rewa` server and as Skills invoked with `$rewa-gate`.
<!-- rewa:gate:end -->
