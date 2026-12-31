---
title: Speed, memory and size
summary: Measure what a rewrite saves: requests per second, start time, memory and size to ship. Only a port that passes its check is measured.
---

# Speed, memory and size
`rewa measure` shows what a port saves. It works with `rewa.http.json` and `rewa.app.json`.

```bash
rewa measure --config rewa.http.json
```

## Measure a server

It checks the port first. Then it runs both servers in turn, ten times each:

```text
✓ Measured: 2.1x more requests per second, starts 3.9x faster, 2.6x less memory, 8.5x smaller to ship   67 s

                               original                port
  Time, 8 requests in order    12.8 ms (12.3-13.5)     5.04 ms (4.79-5.17)      2.5x faster
  Start to first answer        125 ms (120-127)        32.0 ms (30.1-36.6)      3.9x faster
  Peak memory                  76.4 MB (75.6-76.8)     29.9 MB (29.7-30.5)      2.6x less
  Size to ship                 87.1 MB                 10.3 MB                  8.5x smaller
  Requests/s, 1 connection     8,380 (7,850-10,000)    12,400 (10,900-14,700)   1.5x more
    half within (p50)          100 µs (97.0-113)       71.4 µs (68.6-74.6)      1.4x faster
    99 of 100 within (p99)     357 µs (327-379)        242 µs (202-303)         1.5x faster
  Requests/s, 32 connections   11,600 (9,420-13,400)   24,400 (20,800-33,500)   2.1x more
    half within (p50)          2.34 ms (1.79-3.36)     732 µs (663-834)         3.2x faster
    99 of 100 within (p99)     8.53 ms (5.22-16.1)     23.1 ms (2.56-30.0)      no clear difference

10 runs of each side in turn. In brackets: their spread, without the lowest and the highest. A
difference is named only when the two spreads do not touch.
Original: Node.js 22.23.5. Port: Go 1.27.5.
Computer: 12th Gen Intel(R) Core(TM) i7-12700H, 20 threads, 16 GB memory, Windows 11 Home Single
Language x64. Other programs used 9 % of the processors.
To ship. Original: its own files 5.18 kB, Node.js 87.1 MB. Port: the program 10.3 MB.

For a pull request: .rewa/last/measure.md   Everything: .rewa/last/measure.json
```

- Each number is the median of the runs. The brackets hold their spread.
- REWA names a difference only when the two spreads do not touch.
- "At least" and "not clear" stand where the server can do more than the load client asked for.
- "Size to ship" counts the files that npm packs or pip installs, the packages they need, and the runtime. Tests, development tools and the port are not in it. The result names the folders.
- "Mostly waiting" stands where the original waits for most of a request, such as for a timer or a disk. Such a number says nothing about speed.

When a few requests differ, REWA measures the others, says so and exits with `1`. When more than half differ, it measures nothing.

## Get clear numbers

`--runs 20` makes smaller differences clear. Ten runs of a server take about one minute.

Close other programs first. When they use more than half of the processors, REWA waits up to one minute. If they do not stop, it compares memory and size only.

For `rewa.app.json`, the table shows the time of all cases, the start time, memory and size.

A faithful port often runs at about the same speed as the original. A large gain is worth a check that the port did not drop work: a port that skips work looks faster and can still answer the same on the cases REWA tried.

When the configuration has a Rust `build` command, REWA uses an installed toolchain that links. When none links, it ends with exit code `3` and says what helps.

## Share the result

REWA writes the table for a pull request to `.rewa/last/measure.md`. All numbers are in `.rewa/last/measure.json`.
