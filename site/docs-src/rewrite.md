---
title: Rewrite a whole project
summary: Name the new language. REWA splits the project, your agent gives each part to a sub-agent, and every part is compared with the original.
---

# Rewrite a whole project

Tell your coding agent what you want:

```text
Use REWA to rewrite this project in Go.
```

REWA splits the project into parts. Your agent gives each part to a sub-agent. A part is done when it answers like the original.

## What happens

1. **Plan.** REWA reads the project and puts its packages in order. Each package comes after the ones it uses. It also creates the empty project in the new language.
2. **Record.** REWA names each program, server and set of pages. What the original does there is recorded before anybody writes new code.
3. **Write.** One sub-agent writes one part. Its brief holds the files, the declarations and the calls that behave differently in the new language.
4. **Check.** REWA calls the functions of that part in both versions and shows each call that differs.
5. **Finish.** REWA compares the whole program with the original and writes a report.

The original stays as it is. The new version grows in a folder of its own, such as `go/` or `rust/`.

## Start with your agent

[Setup](../install/) adds the skill `rewa-rewrite` to your agent. It starts by itself when you ask for a rewrite.

In Claude Code with the REWA plugin, one command keeps several writers at work side by side:

```text
/rewa:rewrite go
```

[Skills, agents and hooks](../skills-and-agents/) shows how to call it in Codex and Cursor.

## Start by hand

```bash
rewa rewrite start --to go
```

This small shop has five packages:

```text
shop in Go: 5 packages in 4 waves. The packages of one wave can be written at the same time.
  TypeScript 6 files, 57 lines
  REWA found 8 functions and compares each of them with the port.
```

`rewa rewrite next` prints the parts that can be written now. Each line is the task of one writer.

```text
0 of 5 packages done. 2 can be written now:
  rewa rewrite brief round   # 1 file, 8 lines, 2 functions
  rewa rewrite brief labels  # 1 file, 3 lines, no function to call
```

## What is left out

REWA plans what users of a package get. Its package files say that: `package.json`, `.npmignore`, `pyproject.toml`, `setup.cfg`, `setup.py` or `MANIFEST.in`.

Code that the manifest leaves out, and that nothing shipped loads, is listed with its reason:

```text
Not rewritten: demo.js. Users of the package do not get this code: package.json leaves it out, and nothing that is shipped loads it.
  To rewrite the code that users do not get too: rewa rewrite start --to rust --only .
```

The plan keeps the source that a build makes the shipped files from, and a command whose source lies beside `src`. It also keeps the scripts that `setup.py`, `setup.cfg` and `pyproject.toml` install.

`--only .` brings the left-out code back and plans everything that is left. Scripts that only the pages of an app load stay with the pages. Add `--pages` to rewrite the pages and their scripts too.

## Check one part

```bash
rewa rewrite check round --approve
```

`--approve` allows REWA to run the code of both versions. This part rounds the wrong way:

```text
✗ 2 of 2 functions differ   typescript -> go   956 cases   11.2 s

✗ cents   60 of 326 cases differ
    cents(2.675)   original returns 2.68, port returns 2.67
✗ money   90 of 630 cases differ
    money(-64.4, "")   original returns "-64.40", port returns "-64.41"
```

After the repair:

```text
✓ round passed: 2 of 2 functions match the original in 954 calls, 10.2 s.
```

A function that only the original itself calls may be missing from the port. REWA compares it when it is there, and names the others as internal. A function that users can call must still be in the port. Methods of objects that a public function returns or a public field holds count as public.

A writer that is stuck names the reason, and the others go on:

```bash
rewa rewrite block round --why "needs the exchange rates of the bank"
```

## Classes

For a TypeScript, JavaScript or Python project that goes to Rust, REWA compares the methods of classes too. It makes an object, calls other methods first, and compares the answer and what the object shows after it.

The brief shows each class once:

```text
REWA calls 4 methods and compares each with the original.
  rust/src/lru.rs
    impl LruCache {
      pub fn new(max: f64) -> Result<LruCache, (&'static str, String)>
      pub fn size(&self) -> f64
      pub fn get(&mut self, key: &str) -> Option<f64>
      pub fn set(&mut self, key: &str, value: f64)
      pub fn delete(&mut self, key: &str) -> bool
      pub fn keys(&mut self) -> Vec<String>
    }
```

REWA leaves out a class when any of its code changes files, starts programs or uses the network. The brief and the check name each one with the reason.

## Record everything the original offers

The final check compares what you recorded. REWA reads which routes, commands and options the original has, and names the ones without a record.

```bash
rewa rewrite status
```

```text
The finished program:
  routes (service): rewa.http.json, compared by rewa rewrite check --all --approve
    1 of 3 routes recorded
    Not recorded: GET /tax, POST /orders
```

Add a request for each route, and a case for each command and option. While one is missing, the final check ends with exit code `3` and names it with its file and line. A request that the original answers with 404 does not count.

Take out what nobody needs any more. The report keeps your reason:

```bash
rewa rewrite note --skip "POST /orders" --why "the shop takes no orders any more"
```

The same command takes out a function that the new program does not need, because a library of the new language does its work:

```bash
rewa rewrite note --skip "padLeft" --why "the formatting of the standard library does it"
```

A file name takes out every function that the file declares:

```bash
rewa rewrite note --skip "cart/sum.js" --why "the database adds them up"
```

When the original is also a library, the final check is incomplete until at least one of its functions was compared. When nobody calls the library any more, take it out with `--skip "the library"`.

REWA finds routes in the source of common web frameworks for JavaScript, TypeScript, Python, Go, Java, Kotlin, Ruby, PHP and C#. It also reads OpenAPI files. A route that the program puts together while it runs is not in the list.

## Check the finished project

```bash
rewa rewrite check --all --approve
```

```text
✓ PASSED   shop in Go does what the original does in every compared case

5 of 5 packages done, 8 functions compared in 4,560 calls, 18.2 s.
Only compiled, nothing in them was called: labels, main

The finished program:
  shop (command): passed
```

The full report is `.rewa/rewrite/report.md`. It names what was compared and what was not. For each program and server, the check also says how many extra cases or requests REWA made, and what it saw and did not compare.

- The report counts only calls that ran in the port. A function that no call reached does not count.
- The report names packages that were compared as part of the finished program.
- A blocked package takes part too, when it compiles. The report repeats what its last check found.
- A function can match while the new program never calls it. The final check names such functions, because their match says nothing about the program.
- When the port builds alone but not with the calls that compare its functions, the check shows the first lines of the compiler.

REWA builds a Rust port with an installed toolchain that links. When none links, the check ends with exit code `3` and says what helps. `rewa app`, `rewa http` and `rewa measure` choose the same toolchain for their builds.

A second check takes over the results of packages that have not changed. In this project it takes 0.9 s instead of 9.4 s. End your work with one check of everything:

```bash
rewa rewrite check --all --fresh --approve
```

## Keep a known difference

Some differences are kept on purpose, for example when you left a case out of the record. Note them, so that nobody has to find them again:

```bash
rewa rewrite note --known "prices above 9e15" --why "no shop has them"
```

The headline of the final check then says `PASSED, 1 known difference`, and the report lists it with your reason. A note changes no result: a difference that a check finds still fails.

A note may begin with the name of an option, such as `--trace: no stack of Node`.

## Go on with a newer version

A newer version of REWA can find functions that an older plan lacks. The check names them with the command that adds them. What is written, checked and noted stays:

```bash
rewa rewrite start --to rust --approve
```

On an open rewrite this ends with exit code `0`, also when it adds nothing. It says whether the plan lacked functions.

## Compare a library that REWA cannot call

Some functions take a callback or another value that REWA cannot make. When nothing else is compared, the final check says so:

```text
! INCOMPLETE   walk in Go compiles, but nothing of it was compared
```

Write a small program that calls the library and prints what it gets, once in each language. Then compare both programs with [`rewa app`](../apps/). The check prints an example of the configuration.

## Pass on what a writer learned

The declarations of a package do not show everything. One sentence reaches the writers of all packages that use it:

```bash
rewa rewrite note --for round "Cents rounds halves up, also for negative amounts"
```

`rewa rewrite note "<decision>"` tells every later writer what you decided for the whole project.

When several packages have the same mistake, `rewa rewrite next` starts with one rule for all of them:

```text
The same mistake in 3 packages (cart, tax, fees): a number is rounded another way.
  `Math.round(-2.5)` gives -2. In the port, `math.Round(-2.5)` gives -3. Use `math.Floor(x)`, plus 1 when the rest is at least 0.5, then `math.Copysign(r, x)`.
```

## Backend and frontend

You can rewrite the server and keep the pages. Name the folder of the server:

```bash
rewa rewrite start --to go --only server
```

Then compare its answers with [`rewa http`](../http/), and open the same pages with [`rewa web`](../web/). The pages must show the same with the new server.

Scripts that only the pages load stay with the pages. To rewrite the pages too, add `--pages` to `rewa rewrite start`.

## Stop and go on

Close the computer when you like. `rewa rewrite status` shows the progress, and `rewa rewrite next` goes on. Progress is stored in `.rewa/rewrite/` inside the project.

A part whose writer is gone is free again after two hours. To hand it over at once, run its brief again:

```bash
rewa rewrite brief round --again
```

[Large and mixed systems](../systems/) shows how to rewrite one folder or one service at a time.

## What a pass means

REWA found no difference in anything it tried. It cannot try everything, so read the list of parts that were only compiled. [Limits](../limits/) explains the rest.
