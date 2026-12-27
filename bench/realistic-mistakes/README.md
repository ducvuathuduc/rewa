# Realistic mistakes

Twelve functions of the kind that real programs have, and 72 ports of them. A person knows for each port whether it is right. REWA gets every port with the same command. No model takes part.

## Result

| | First run | After the repairs |
| --- | ---: | ---: |
| Wrong ports stopped | 50 of 54 | 54 of 54 |
| Wrong ports that passed | 4 | 0 |
| Right ports that passed | 15 of 18 | 18 of 18 |
| Right ports refused | 3 | 0 |

The first run shows what REWA did with ports it had never seen. Then the losses were repaired, so the second run says little about new code. It keeps the losses from coming back.

Read the first run with care. REWA stopped nine wrong Go ports because of their form and not because of the mistake in them. In the second run it names the mistake.

### What passed in the first run

| Port | Input that shows the mistake | Original | Port |
| --- | --- | --- | --- |
| `ts-months/century`: every fourth year is a leap year | `addMonths("1900-01-31", 1)` | `"1900-02-28"` | `"1900-02-29"` |
| `py-week/calendar-year`: the year of the day, not of the week | `iso_week("2024-12-30")` | `"2025-W01"` | `"2024-W01"` |
| `py-week/february-30`: every month has 31 days | `iso_week("2023-02-30")` | `ValueError` | `"2023-W09"` |
| `py-wrap/bytes`: the width counts bytes | `wrap_text("crème brûlée à la carte", 12)` | two lines | three lines |

REWA now tries days that date code gets wrong, and words outside ASCII with a width that fits them exactly.

## The same ports in other tools

We gave the same files to two other open-source tools on the same Windows 11 laptop on 27 December 2026. This table holds the first run of REWA, before the repairs.

| Rust ports: 12 right, 36 wrong | Rust Anything 6.4.1 | REWA 0.3.0-beta.1 |
| --- | ---: | ---: |
| Wrong ports stopped | 24 | 32 |
| Wrong ports accepted | 12 | 4 |
| Right ports accepted at the first try | 7 | 12 |
| Right ports accepted after the documented steps | 12 | 12 |
| Median time of one check | 9.9 s | 4.5 s |

- We wrote the functions and planted the mistakes, and we make REWA. The ports have the types that `rewa plan` prints. Both are an advantage for REWA.
- One part of Rust Anything, the search for inputs that reach every condition, does not work on Windows in this version. With that line repaired in a copy, it stopped three more wrong ports.
- Go Anything 0.5.1 does not record on Windows, and its guide says that Windows is not tested. So it decided none of the 24 Go ports. With a repair of ours, its comparison alone accepted 6 of 6 right ports and stopped 9 of 18 wrong ones.
- The raw counts are in [other-tools.json](results/2026-12-27-other-tools.json).

## The set

| Function | Language | What it does | Ports |
| --- | --- | --- | --- |
| `ts-initials` | TypeScript | letters for an avatar | Rust |
| `ts-order` | TypeScript | total of an order with tax | Rust, Go |
| `ts-months` | TypeScript | the same day some months later | Rust |
| `ts-sales` | TypeScript | one row for each product | Rust, Go |
| `js-slug` | JavaScript | web address for a title, with options | Rust |
| `js-duration` | JavaScript | `1h30m` as milliseconds | Rust, Go |
| `js-patch` | JavaScript | an edit in which null and missing differ | Rust, Go |
| `js-csv` | JavaScript | a table as CSV text | Rust |
| `py-wrap` | Python | lines of a given width | Rust, Go |
| `py-split` | Python | shares of a bill | Rust, Go |
| `py-week` | Python | name of the calendar week | Rust |
| `py-top` | Python | customers who bought most, in a fixed order | Rust |

Each function has a small test with two to four typical calls. 35 of the 36 wrong Rust ports pass that test.

The labels do not come from REWA. Two programs in `check/` call every port and its original on inputs chosen by hand. All right ports gave the answers of the originals, and all wrong ones differed on at least one input.

## Run it

You need Go, Python and a Rust compiler that can link.

```bash
npm run build
node bench/realistic-mistakes/run.mjs --out result.json
```

It prints one JSON line for each port and then the counts. It exits with `1` when a wrong port passes or a right one is refused.

- `--only py-week` runs the ports of one function, and `--only py-week/right` one port.
- `--target rust` leaves the Go ports out.
- `--seed 7` chooses other random inputs.

The independent check runs with `node bench/realistic-mistakes/check/rust-check.mjs` and `go-check.mjs`.
