# JavaScript to TypeScript (`javascript->typescript`)

Needs Node.js 22 or later and tsc. Run `rewa doctor` to check them.

## Commands

```sh
rewa record --pair "javascript->typescript" --unit "<file>#<symbol>" --repo source --approve
rewa check --pair "javascript->typescript" --unit "<file>#<symbol>" --repo source --trace <trace file> --candidate port --json
rewa verify --receipt runs/<check run>/receipt.json --contract runs/<check run>/contract.json --candidate port --json
rewa pairs --pair "javascript->typescript"
```

The unit is a `.js` file path relative to `--repo`, then `#` and the exported symbol. Build the port with `npx tsc --noEmit` and run its native tests with `npx vitest run`.

## Hazards

- Numbers: Both sides use 64-bit floats. A type annotation that adds `Math.trunc`, `parseInt` or `|0` changes the answer.
- Clock and locale: `new Date()` and `Date.now()` read the wall clock. `Intl` and `toLocaleString` read the host locale and zone.
- Errors: the source signals a thrown `Error` or a thrown non-`Error` value. The port signals a thrown `Error` of the same class and message. Follow the error map that `rewa pairs --pair "javascript->typescript"` prints.
- Stubs: `throw new Error("not implemented")` and `// TODO` bodies do not count as a port.
