# TypeScript packages to Go

A TypeScript package with a `package.json` gets a deeper check when you port it to Go. REWA generates Go tests from the original and runs them against the port. They cover the exports, the command-line entry points and a local HTTP service.

## Check a package

Write the port in its own folder inside the package, for example `go-port/`. Then run this in the package:

```bash
rewa gate --port-dir go-port --approve
```

You do not choose this path. `rewa gate` takes it when the original has a `package.json` and the port is in Go. When the generated tests cannot cover the package, REWA compares it function by function, as for every other language.

To see what the port needs first:

```bash
rewa plan --pair "typescript->go"
```

## What the port needs

- `go.mod` and an importable package at the root of the port folder, with the standard library only.
- Every public name of the original, constants included. A missing name fails the check.
- For each enum, a type of its own with one constant per member. REWA compares an enum through the functions that take or return it.
- For a function that throws, a second result of type `error`. A `panic` with an error or a text counts as a throw too.
- `cmd/<name>/main.go` for each command in the `bin` field of `package.json`.
- Go tests of its own are optional. REWA runs `go vet` and the tests that the port has. A failing test fails the check, and a skipped one is named in the result.

## Which inputs it tries

- The calls in the tests of the package, and the texts and numbers written in its source.
- Values of the declared types: each text of `"asc" | "desc"`, each member of a union, options objects with and without each property.
- Edge values, equal parts and random values with a seed, as in the [other checks](usage.md#rewa-gate).

A callback or another value that JSON cannot hold is never given. The result names each one, so you know what to test yourself.

Some tests cast an argument, as in `parse(null as any)`. REWA compares such a call only when the type in the port can hold the value. Otherwise the result counts it as not compared.

## What REWA compares

- Results of functions and values of constants, as JSON. Numbers are compared by their exact decimal value, so a large `int64` cannot pass for a rounded number.
- Errors. The port must throw where the original throws. The text must be equal when the original wrote it itself, but not when it comes from JavaScript. A crash of the port, such as an index out of range, always fails.
- Files that a call leaves in its working folder. Each call starts in an empty folder.
- Commands, with fixed arguments: output and exit code.
- An HTTP service: status, media type, JSON or text, the data file after a write and reads after a restart.

Sparse arrays are refused, because JSON and Go slices have no holes. Files that a function writes outside its working folder are not seen.

## HTTP services

Install the dependencies of the original first. REWA starts the TypeScript command from `package.json` with its installed packages. It reads routes and sample requests from the source, tests and documents. Then it sends the same requests to both programs on this computer.

It supports a service with one command, literal routes and a port option or a `PORT` variable. Page layout, timing, log text and live updates need a check of their own, for example with `rewa web`.

## Add your own inputs

The older command `rewa repo` runs the same check and accepts more inputs. It expects the port in `go-port/`.

```bash
rewa repo --verify-go --extra-inputs calls.jsonl --approve
```

Each line of `calls.jsonl` names a public function and its arguments:

```json
{"api":"stars","args":[3.5]}
```

For a service, write `{"api":"http","args":["GET","/items?limit=2"]}`. REWA runs the original to get the expected answer.

## What this check does not cover

- Class instances, callbacks and values that JSON cannot hold.
- Packages that belong to a monorepo and need its build, native extensions and dynamic exports.
- Remote services and code that reads the time or random values.

Check a command-line program as a whole with [`rewa app`](usage.md#command-line-programs) when its exports do not tell enough.
