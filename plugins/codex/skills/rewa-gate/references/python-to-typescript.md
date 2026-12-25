# Python to TypeScript (`python->typescript`)

Needs Python 3, Node.js 22 or later and tsc. Run `rewa doctor` to check them.

## Commands

```sh
rewa record --pair "python->typescript" --unit "<file>#<symbol>" --repo source --approve
rewa check --pair "python->typescript" --unit "<file>#<symbol>" --repo source --trace <trace file> --candidate port --json
rewa verify --receipt runs/<check run>/receipt.json --contract runs/<check run>/contract.json --candidate port --json
rewa pairs --pair "python->typescript"
```

The unit is a `.py` module path relative to `--repo`, then `#` and the exported symbol. Build the port with `npx tsc --noEmit` and run its native tests with `npx vitest run`.

## Hazards

- Numbers: Python `int` has no size limit, `//` floors and `round()` rounds half to even. TypeScript `number` loses integers above 2^53.
- Clock and locale: `datetime.now()` and `time.time()` read the wall clock. `locale` and `strftime` read the host locale.
- Errors: the source signals a raised exception, such as `ValueError`. The port signals a thrown `Error` subclass. Follow the error map that `rewa pairs --pair "python->typescript"` prints.
- Stubs: `throw new Error("not implemented")` and `// TODO` bodies do not count as a port.
