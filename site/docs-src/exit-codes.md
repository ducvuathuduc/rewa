---
title: Exit codes and CI
summary: What each exit code means and how to stop a build when a port no longer matches the original.
---

# Exit codes and CI

Every check uses the same codes.

| Code | Meaning | What to do |
| ---: | --- | --- |
| `0` | Passed. Everything was compared and nothing differs | Continue |
| `1` | The port differs or does not build | Fix the port |
| `2` | The command line or a configuration file is wrong | Fix the command or the file. The message names the flag or path |
| `3` | Incomplete. Nothing differs, but something was not compared | Read the reason. Do not treat it as a pass |
| `4` | A receipt or an audit log is not valid, because a file or a digest in it changed | Read the message and run the verify command again |

When REWA itself stops with an error, the command exits with `3`, because it compared nothing.

On Node.js older than 22, `rewa` and `rewa-mcp` exit with `3` before they start. The error names the version found and where to get Node.js 22.

```text
REWA needs Node.js 22 or later; this is Node.js v20.11.0. Install it from https://nodejs.org/en/download
```

`--approve` is missing? The command stops with `3`, because nothing was compared.

A function or method of the port that nothing can call, such as one that takes a closure, also ends incomplete with exit code `3`. The result names the type.

## In a CI job

Run the check as a normal step. Any code other than `0` stops the job.

```bash
npx -y rewa-agents gate --repo . --port-dir go-port --approve
```

A step for GitHub Actions. This file is an example and was not run for these docs.

```yaml
- uses: actions/setup-node@v4
  with:
    node-version: 22
- uses: actions/setup-go@v5
  with:
    go-version: stable
- run: npx -y rewa-agents gate --repo . --port-dir go-port --approve
```

`--approve` runs the code of the pull request. Do not give this job any secrets.

Pin a version, such as `rewa-agents@0.3.0-beta.9`, so that a new release cannot change the result of an old commit.

## Accept an incomplete result

Some packages have parts that REWA cannot call. Accept code `3` only when you test those parts another way.

```bash
rewa gate --repo . --port-dir go-port --approve || [ $? -eq 3 ]
```

This line is for bash. It still stops at `1`, `2` and `4`.

## Read the result in a script

`--json` prints one JSON document on stdout. Progress goes to stderr.

```bash
rewa gate --repo . --port-dir go-port --approve --json
```

`rewa app replay` can also write a report file with `--junit` or `--sarif`.

## Recorded runs

These commands were run on Windows for this site. The table gives each exit code.

| Command | Exit |
| --- | ---: |
| `rewa app record` | 0<!--@cmd-rewa-app-record.exit--> |
| `rewa app replay --case note+12` | 0<!--@cmd-rewa-app-replay-case.exit--> |
| `rewa app replay --extra 1000` | 0<!--@cmd-rewa-app-replay-extra.exit--> |
| `rewa app replay` | 0<!--@cmd-rewa-app-replay.exit--> |
| `rewa gate --repo . --port-dir go-port --approve --json` | 0<!--@cmd-rewa-gate-go-port-json.exit--> |
| `rewa gate --repo . --port-dir go-port --approve \|\| [ $? -eq 3 ]` | 0<!--@cmd-rewa-gate-go-port-or.exit--> |
| `rewa gate --pair "typescript->rust" --port-dir rust-port --approve` | 0<!--@cmd-rewa-gate-pair-ts-rust.exit--> |
| `rewa gate --repo . --port-dir rust-port --approve` | 0<!--@cmd-rewa-gate-rust-port.exit--> |
| `rewa http import --openapi openapi.json --out requests.jsonl` | 0<!--@cmd-rewa-http-import.exit--> |
| `rewa http record` | 0<!--@cmd-rewa-http-record.exit--> |
| `rewa mcp --help` | 0<!--@cmd-rewa-mcp-help.exit--> |
| `rewa pairs --pair "typescript->rust"` | 0<!--@cmd-rewa-pairs-ts-rust.exit--> |
| `rewa pairs` | 0<!--@cmd-rewa-pairs.exit--> |
| `rewa plan --pair "javascript->rust" --repo . --approve` | 0<!--@cmd-rewa-plan-js-rust.exit--> |
| `rewa plan --pair "typescript->rust" --repo .` | 0<!--@cmd-rewa-plan-ts-rust.exit--> |
| `rewa rewrite block round --why "needs the exchange rates of the bank"` | 0<!--@cmd-rewa-rewrite-block.exit--> |
| `rewa rewrite brief round --again` | 0<!--@cmd-rewa-rewrite-brief-again.exit--> |
| `rewa rewrite check --all --fresh --approve` | 0<!--@cmd-rewa-rewrite-check-all-fresh.exit--> |
| `rewa rewrite check --all --approve` | 0<!--@cmd-rewa-rewrite-check-all.exit--> |
| `rewa rewrite check round --approve` | 0<!--@cmd-rewa-rewrite-check-round.exit--> |
| `rewa rewrite map` | 0<!--@cmd-rewa-rewrite-map.exit--> |
| `rewa rewrite note --for round "Cents rounds halves up, also for negative amounts"` | 0<!--@cmd-rewa-rewrite-note-for.exit--> |
| `rewa rewrite note --known "prices above 9e15" --why "no shop has them"` | 0<!--@cmd-rewa-rewrite-note-known.exit--> |
| `rewa rewrite note --skip "cart/sum.js" --why "the database adds them up"` | 0<!--@cmd-rewa-rewrite-note-skip-file.exit--> |
| `rewa rewrite note --skip "padLeft" --why "the formatting of the standard library does it"` | 0<!--@cmd-rewa-rewrite-note-skip-fn.exit--> |
| `rewa rewrite note --skip "POST /orders" --why "the shop takes no orders any more"` | 0<!--@cmd-rewa-rewrite-note-skip-route.exit--> |
| `rewa rewrite start --to go` | 0<!--@cmd-rewa-rewrite-start-go.exit--> |
| `rewa rewrite start --to go --only api` | 0<!--@cmd-rewa-rewrite-start-only-api.exit--> |
| `rewa rewrite start --to go --only core` | 0<!--@cmd-rewa-rewrite-start-only-core.exit--> |
| `rewa rewrite start --to go --only server` | 0<!--@cmd-rewa-rewrite-start-only-server.exit--> |
| `rewa rewrite start --to rust --approve` | 0<!--@cmd-rewa-rewrite-start-rust-approve.exit--> |
| `rewa rewrite status` | 0<!--@cmd-rewa-rewrite-status.exit--> |
| `rewa web check --config rewa.web.json` | 0<!--@cmd-rewa-web-check.exit--> |
| `rewa web record --config rewa.web.json` | 0<!--@cmd-rewa-web-record.exit--> |
| `npx -y rewa-agents setup --agent claude-code --dry-run` | 0<!--@cmd-npx-setup-dryrun.exit--> |
| `npx -y rewa-agents setup` | 0<!--@cmd-npx-setup.exit--> |
| `npx -y rewa-agents doctor` | 0<!--@cmd-npx-doctor.exit--> |
| `npx -y rewa-agents setup --uninstall` | 0<!--@cmd-npx-setup-uninstall.exit--> |
| `npx -y rewa-agents demo` | 0<!--@cmd-npx-demo.exit--> |
| `npm install --global rewa-agents` | 0<!--@cmd-npm-install-global.exit--> |
| `npm install --global rewa-agents@latest` | 0<!--@cmd-npm-install-global-latest.exit--> |
| `rewa http check` | 1<!--@cmd-rewa-http-check.exit--> |
| `rewa measure --config rewa.http.json` | 1<!--@cmd-rewa-measure-http.exit--> |
| `rewa doctor` | 3<!--@cmd-rewa-doctor.exit--> |
