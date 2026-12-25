# Python to Go (`python->go`)

Needs Python 3 and Go. Run `rewa doctor` to check them.

## Commands

```sh
rewa record --pair "python->go" --unit "<file>#<symbol>" --repo source --approve
rewa check --pair "python->go" --unit "<file>#<symbol>" --repo source --trace <trace file> --candidate port --json
rewa verify --receipt runs/<check run>/receipt.json --contract runs/<check run>/contract.json --candidate port --json
rewa pairs --pair "python->go"
```

The unit is a `.py` module path relative to `--repo`, then `#` and the exported symbol. Build the port with `go build ./... && go vet ./...` and run its native tests with `go test ./...`.

## Hazards

- Numbers: Python `int` has no size limit and `//` floors toward negative infinity. Go `int64` overflows and `/` truncates toward zero.
- Clock and locale: `datetime.now()` and `time.time()` read the wall clock. `locale` and `strftime` read the host locale.
- Errors: the source signals a raised exception, such as `ValueError`. The port signals a returned `error` value. Follow the error map that `rewa pairs --pair "python->go"` prints.
- Stubs: `panic("not implemented")`, `// TODO` bodies and functions that return only zero values do not count as a port.
