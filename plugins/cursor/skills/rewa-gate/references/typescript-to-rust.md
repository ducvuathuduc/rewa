# TypeScript to Rust (`typescript->rust`)

Needs Node.js 22 or later and rustc. Run `rewa doctor` to check them.

## Commands

```sh
rewa record --pair "typescript->rust" --unit "<file>#<symbol>" --repo source --approve
rewa check --pair "typescript->rust" --unit "<file>#<symbol>" --repo source --trace <trace file> --candidate port --json
rewa verify --receipt runs/<check run>/receipt.json --contract runs/<check run>/contract.json --candidate port --json
rewa pairs --pair "typescript->rust"
```

The unit is a `.ts` file path relative to `--repo`, then `#` and the exported symbol. Build the port with `cargo build` and run its native tests with `cargo test`.

## Hazards

- Numbers: TypeScript `number` is a 64-bit float. Rust integer arithmetic panics on overflow in debug builds and wraps in release builds.
- Clock and locale: `new Date()` and `Date.now()` read the wall clock. `Intl` and `toLocaleString` read the host locale and zone.
- Errors: the source signals a thrown `Error` or subclass. The port signals a returned `Err` value or a panic. Follow the error map that `rewa pairs --pair "typescript->rust"` prints.
- Stubs: `todo!()`, `unimplemented!()` and functions that return only `Default::default()` do not count as a port.
