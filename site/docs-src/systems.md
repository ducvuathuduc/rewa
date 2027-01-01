---
title: Large and mixed systems
summary: Rewrite a system that is too large for one go, or that has several languages and services. Take one part at a time, while the rest keeps running.
---

# Large and mixed systems

A large system is not replaced in one day. REWA plans it in pieces that can be finished, checked and used one after the other.

## One folder at a time

Begin with one folder:

```bash
rewa rewrite start --to go --only core
```

When its packages are done, add the next folder with the same command:

```bash
rewa rewrite start --to go --only api
```

```text
Added api: 1 package. What was written and checked before stays, 1 of 2 packages done.
two in Go, only core, api: 2 packages in 2 waves. The packages of one wave can be written at the same time.
  TypeScript 2 files, 7 lines
  REWA found 1 function and compares it with the port.
```

The brief of a new package names the finished code that it uses. `--only .` adds everything that is left, and `rewa rewrite check --all` compares all folders together.

For a project with more than 60,000 lines, `start` lists its parts and recommends one to begin with. It chooses a small part that uses no other one and has tests.

## One service at a time

One command plans services in several languages. This small system has a TypeScript gateway, a Python price service, a Go program, a C library and a COBOL batch:

```bash
rewa rewrite start --to rust --approve
```

```text
3 programs, one after the other: stock (Go, 1 package), pricing (Python, 1 package), gateway (TypeScript, 1 package).
  When the packages of one are done, start its new program in place of the old one. The others stay as they are.
```

Each service gets a program and a check of its own. A service comes after the ones that it calls.

## See how the parts work together

Services work together in ways that no import shows. REWA prints the links that it finds on both sides:

```bash
rewa rewrite map
```

```text
8 links between the parts that no import shows:

Requests:
  gateway/src/server.ts:6 (server) -> pricing/app.py:5 (pricing)   GET /quote

Started programs:
  batch/nightly.sh:2 -> pricing/app.py (pricing)
  batch/CLOSE.jcl:2 -> batch/CLOSE.cbl:2 (batch)   CLOSE-DAY

Files that one part writes and another one reads:
  gateway/src/server.ts:7 (server) -> stock/main.go:6 (stock-main)   orders.jsonl

C functions:
  pricing/native.py:5 (pricing) -> native/round.c:3 (native)   round_half

Database tables:
  batch/CLOSE.cbl:5 (batch) -> db/schema.sql:1   orders

Not rewritten, because REWA does not know their language: batch/CLOSE.jcl, batch/nightly.sh
```

Each brief names the links of its files, so a writer keeps the path, the names and the file format. REWA leaves out a link when it is not sure, so the list can be incomplete.

## Compare live requests

`rewa http shadow` compares both versions while people use the original. The original answers each user, and the port gets a copy of the request afterwards.

```bash
rewa http shadow --to http://127.0.0.1:3000 --copy-to http://127.0.0.1:3001 --listen 4000
```

The shadow command runs until Ctrl+C and was not run here.

Send your users or your app to `http://localhost:4000`. Press Ctrl+C to end and read the report:

```text
✗ 429 of 429 compared requests differ, in 2 ways

✗ GET /quote/*   body /price   the port sends a text, the original a number
    412 times, first at 2026-12-27T09:14:51.076Z
✗ GET /tags   header x-total-count   missing in the port
    17 times, first at 2026-12-27T09:14:51.817Z

! 6 requests can change data, so the port did not get them. When the port has data of its own, add --writes.
```

`rewa http shadow --report` prints the report while the command still runs.

- A slow or stopped port holds up nobody.
- The port gets only requests that read. `--writes` sends the others too. Use it only when the port has data of its own.
- Both versions must read the same data and know the same logins.
- The report holds no value of an answer. `--keep-bodies` stores the first difference of each kind with both values.
- A value that also changes in the original is no difference.
- When requests come in faster than REWA can compare them, some are left out. The report says how many.
- REWA listens without TLS. Put it behind the server that handles HTTPS for you.

Then add a request for each route of the report to `requests.jsonl`. [`rewa http check`](../http/) repeats them while you repair the port.

## A plan for an old system

1. `rewa rewrite map` shows what works together.
2. Record what one service answers and writes today.
3. Rewrite this service alone, and check it.
4. Let `rewa http shadow` compare it with live requests.
5. Start the new service in place of the old one, and take the next.

## What REWA does not do

- It works in one repository or service. It does not route work across many repositories, and it has no dashboard for a migration of hundreds of repositories.
- A person reviews the result. Large migrations that were published kept human review where automated comparison cannot see. That is `unsafe` code, generated code and the parts of a system that no test calls.
- It does not count a green build as done. A build that passes says that the code compiles; the comparison says what it does.
