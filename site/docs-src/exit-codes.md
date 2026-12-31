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

Pin a version, such as `rewa-agents@0.3.0-beta.5`, so that a new release cannot change the result of an old commit.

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
