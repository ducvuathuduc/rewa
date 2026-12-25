# Automatic TypeScript package checks for Go

Available in 0.2.0-beta.3. The earlier beta.2 release had a verifier specific to a single UUID revision.

## Use from Claude Code

Run setup at the root of a trusted package and choose Claude Code. Opt in to automatic Go checks, confirm the files and restart with editing enabled. The local server ties test execution to the canonical directory and a digest of the package manifest and TypeScript inputs. Run setup again after changing those files. The verifier runs source and generated code with the user's OS permissions. Its temporary directory and restricted child environment do not provide an OS sandbox.

> Use REWA to port this TypeScript repository to Go. Analyze the exports, generate tests and fix the port until the checks pass. Keep the original files intact.

The agent calls generate_go_tests to inspect the module and write an external Go test suite. It implements the public functions, constants, namespaces and commands under go-port/ and adds native tests. It then calls verify_go_port. The server captures the TypeScript results again, builds a copy of the Go candidate, runs native tests and vet, and runs the independent generated caller. It reports differences with case identifiers and example inputs. Calls without the setup opt-in cannot activate execution by adding an approval parameter.

## Reproduce from the CLI

Run the built REWA CLI from this checkout. These examples use a separate package in ../project.

~~~sh
node dist/rewa-cli.js repo --repo ../project
node dist/rewa-cli.js repo --repo ../project --generate-go-tests --approve
node dist/rewa-cli.js repo --repo ../project --verify-go --approve
node dist/rewa-cli.js repo --repo ../project --verify-go --seed 92831 --extra-inputs calls.jsonl --approve
~~~

Optional input rows contain a public API name and an array of arguments. A subpath symbol uses the form ./subpath#exportName. REWA calculates the expected results by running the original.

~~~json
{"api":"sum","args":[[1,2,3]]}
~~~

The reported directory contains generated_test.go, cases.json, source.jsonl, a candidate copy during verification, native and external logs, target.jsonl and report.json. These files can contain source and test data. Keep them local unless they have been reviewed. Generated inputs include test literals, boundary values and seeded combinations derived from the signatures. Namespace aliases can exercise the same behavior more than once. Changing the seed adds variety but can repeat inputs.

## Coverage limits

The library workflow targets self-contained TypeScript packages whose public entries resolve to TypeScript source. It understands common package.json exports, entry aliases, local star re-exports and bins. It transpiles source using TypeScript and loads the result in Node. It checks JSON-compatible functions and values. It samples CLI calls with fixed arguments. It does not install project dependencies or run arbitrary package scripts.

Numbers are compared by exact decimal value on both sides (the generated Go test decodes JSON with UseNumber), so an int64 2^53+1 does not match a TypeScript 2^53. A sparse array result is refused, because JSON and Go slices have no holes. Each call runs with a fresh scratch directory as its working and temp directory; the files and directories it leaves there (path, size, SHA-256) are part of the observation, so a port that copies where the original moves a file fails. Writes to absolute paths outside that directory are not captured. Each check is per public entry: function-level parity reported by `rewa check` is not package parity, and a Go port that drops a public export fails to compile the generated caller.

`rewa repo --expected source.jsonl --actual target.jsonl` exits 0 when every row matches, 1 on a difference and 3 (incomplete) when a row was refused or a public entry has no row; an incomplete run is never reported as a pass. To check a whole command-line program by its exit code, output and file effects instead of its exports, use `rewa app record` and `rewa app replay` with a `rewa.app/1` configuration (schema in `schemas/rewa.app-1.json`).

Class instances, remote services, user interfaces, monorepo orchestration, path plugins, dynamic exports, native extensions, non-JSON inputs, callbacks and unpinned time or randomness may require additional contracts. The Go verifier expects a self-contained module and copies Go source, go.mod and supported text assets. An unsupported or untested entry should be reviewed manually. Passing a finite set of examples cannot prove equivalence for all inputs.

## Source provenance

npm 0.2.0-beta.2 was built from a working tree that was never committed; its inline package planner exists only in that tarball. 0.2.0-beta.3 is built from tracked source: the planner is src/port-project/analyze.ts. For the same packages it differs from beta.2 in two ways, pinned by tests/release/beta2-planner-delta.test.ts. It plans the entries declared in package.json exports instead of src/index.ts, and it skips `declare` statements, so a file with 5 runtime exports lists 5 names instead of 9. Alias and default exports are unchanged. Before a release, `npm run release-check` refuses a dirty tree, packs two fresh clones and compares their SHA-256, checks that every packed dist file has tracked source, then installs the tarball and runs the demo and the regression scenarios.

## Local HTTP applications

For a trusted TypeScript application, install the dependencies from its lockfile first. Use Node 22.15+ with synchronous module hooks and Go 1.23+. The current service workflow detects a single executable declared in package.json, a TypeScript entry using a listening server, literal HTTP routes, and a port option or PORT environment variable. It targets CLIs accepting a JSON fixture and supports simple services without a fixture. Other server frameworks may need explicit configuration.

The generator reads routes, documentation examples, test tables and sample JSON files. It runs the TypeScript CLI twice on fresh copies with its installed packages. It checks whether the observations repeat. The verifier builds cmd/<bin> from the Go module, runs native Go tests and vet and sends the same requests to the Go process. It checks CLI output, status, media type, CORS, JSON or text, the JSON file after writes and reads after restart. For HTML it compares title, links and visible words. Generated IDs on successful POST responses are compared by shape and reuse across requests. Static layout, timing, log text, arbitrary headers and live updates require separate checks.

Use --extra-inputs with JSONL rows such as {"api":"http","args":["GET","/items?limit=2"]}. Calls use loopback only. Protect sample data and audit installed dependencies before running. The process can read files or access the network under the current account. The source digest covers selected source files, documentation, manifests, fixtures, assets and lockfiles. It does not attest installed dependency bytes. Uninstall or rerun setup to revoke the opt-in.
