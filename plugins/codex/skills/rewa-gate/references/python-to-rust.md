# Python to Rust (`python->rust`)

Needs Python 3 and rustc. Run `rewa doctor` to check them.

## Commands

```sh
rewa record --pair "python->rust" --unit "<file>#<symbol>" --repo source --approve
rewa check --pair "python->rust" --unit "<file>#<symbol>" --repo source --trace <trace file> --candidate port --json
rewa verify --receipt runs/<check run>/receipt.json --contract runs/<check run>/contract.json --candidate port --json
rewa pairs --pair "python->rust"
```

The unit is a `.py` module path relative to `--repo`, then `#` and the exported symbol. Build the port with `cargo build` and run its native tests with `cargo test`.

## Hazards

- Numbers: Python `int` has no size limit and `//` floors toward negative infinity. Rust `i64` overflows and `/` truncates toward zero.
- Clock and locale: `datetime.now()` and `time.time()` read the wall clock. `locale` and `strftime` read the host locale.
- Errors: the source signals a raised exception, such as `ValueError`. The port signals a returned `Err` value or a panic. Follow the error map that `rewa pairs --pair "python->rust"` prints.
- Stubs: `todo!()`, `unimplemented!()` and functions that return only `Default::default()` do not count as a port.
