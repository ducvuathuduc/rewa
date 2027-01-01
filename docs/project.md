# Project checks

Use `rewa project` when an owner must decide which functions of a port are required before a merge. It checks several contracts, repeats each pass on its own and returns one decision. To check a port while you write it, `rewa gate` is enough.

## Try both decisions

This needs a source checkout, Git, Node.js 22 or later and Go 1.23 or later. The first commands download dependencies and the original repositories.

```bash
npm ci
npm run build
node examples/second/smoke.mjs
```

The [example](../examples/second/README.md) has two public functions of es-toolkit. The helper `sum` passes, but its caller `mean` returns zero for an empty array where the original returns NaN. This command exits with 1:

```bash
node dist/rewa-cli.js project --manifest examples/second/project-regression.json --sha256 aab96a7f047a6331992250caa56a18b4384bdedfb3e9edf848bc61c53f4584b5
```

The corrected port exits with 0:

```bash
node dist/rewa-cli.js project --manifest examples/second/project-correct.json --sha256 ed56a97f3b5e390ddd60ab30ea137c0e3504045e4a279ccfd5ca61dc28aca19f
```

## Write a manifest

A manifest is a `rewa.project/1` JSON file. Each row of `contracts` has these fields:

- the path of a contract and its `digest`
- the folder of the port, in `candidate`
- the functions that are required, in `entries`, as `file#symbol`

Look at the [manifest of the example](../examples/second/project-correct.json) for the exact form. Paths start at the current folder. `loadContract(path).digest` from `dist/rewa/contract.js` prints the digest of a contract.

`--sha256` is the SHA-256 of the manifest file. The owner keeps it in the protected settings of CI. Never compute it from the pull request that you check.

To find missing files before any code runs, add `--preflight`. It exits with 0 when everything is ready and with 3 when something is missing.

## Read the result

| Code | Meaning |
| ---: | --- |
| 0 | Every required function passed, and each pass was repeated. |
| 1 | A required function differs. |
| 2 | The command line, the manifest or its digest is wrong. |
| 3 | A recording, a required function or a compiler is missing. |
| 4 | A contract, a receipt or a checked file changed. |

The report names the first differing call and the command that repeats it. After a repair, run the whole project command again.

## Give the task to an agent

> Run the pinned project command. Find the first required failure and its caller. Change only the port. Keep every contract, trace and the manifest as they are. Run the same command again and report the decision, the report path and what was not checked.

Keep REWA, the manifest digest and the recordings outside the folder that the agent can write. In CI, use a separate installation of REWA.

A pass covers the recorded calls of the required functions. It does not find other callers, and it is not a sandbox.

## History

REWA grew out of an earlier tool named Twinport. The commands `twinport`, `twinport-mcp` and `migration-agent` stay in the repository for old scripts. The npm package no longer installs them.
