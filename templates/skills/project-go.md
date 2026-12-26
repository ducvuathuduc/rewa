## This project

The user allowed REWA to run this TypeScript package and its Go port. Work in one turn and do not ask before each step.

1. Call the `plan` tool with `{"pair": "typescript->go", "repoRoot": "."}`.
2. Create `go-port/go.mod` first, then write the whole port in `go-port/`. Write each command as `cmd/<bin>/main.go`. Do not call Node from Go.
3. Call the `gate` tool with `{"portDir": "go-port"}`. Repair every function listed as failed, then call it once more. Stop when `accepted` is true.

When `gate` answers that approval is required, run the command from its `next` field in the terminal.

For an HTTP service, keep every flag, status code, header, JSON field, page text, file on disk and restart behavior. Listen on 127.0.0.1 and use the given port.
