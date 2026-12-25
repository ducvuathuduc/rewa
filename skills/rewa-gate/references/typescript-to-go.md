# TypeScript to Go (`typescript->go`)

Needs Node.js 22 or later and Go. Run `rewa doctor` to check them.

## Commands

```sh
rewa record --pair "typescript->go" --unit "<file>#<symbol>" --repo source --approve
rewa check --pair "typescript->go" --unit "<file>#<symbol>" --repo source --trace <trace file> --candidate port --json
rewa verify --receipt runs/<check run>/receipt.json --contract runs/<check run>/contract.json --candidate port --json
rewa pairs --pair "typescript->go"
```

The unit is a `.ts` file path relative to `--repo`, then `#` and the exported symbol. Build the port with `go build ./... && go vet ./...` and run its native tests with `go test ./...`.

## Hazards

- Numbers: TypeScript `number` is a 64-bit float. Go `int` division truncates, and `int` overflow wraps without an error.
- Clock and locale: `new Date()` and `Date.now()` read the wall clock. `Intl` and `toLocaleString` read the host locale and zone.
- Errors: the source signals a thrown `Error` or subclass. The port signals a returned `error` value. Follow the error map that `rewa pairs --pair "typescript->go"` prints.
- Stubs: `panic("not implemented")`, `// TODO` bodies and functions that return only zero values do not count as a port.
