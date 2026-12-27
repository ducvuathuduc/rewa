# REWA

> REWA checks rewritten code against the original. It runs both on the same inputs and lists every call that differs. npm package `rewa-agents`, command `rewa`, Node.js 22 or later. Without an install, write `npx -y rewa-agents` instead of `rewa`.

## Port a package and check it

1. Print the declarations the port needs and the traps in this source, once. A C#, PHP or Ruby original also needs `--approve`:
   `rewa plan --pair "typescript->rust" --repo <original>`
2. Write the whole port in its own folder and build it. Do not check after each function.
3. Check every public function in one run:
   `rewa gate --repo <original> --port-dir <port> --approve`
4. Fix the cause of every listed difference, then run step 3 again.
5. Stop when the first line says PASSED. Tell the user how many cases were compared and every name under "not checked".

## Read the answer

| Exit | First line | Meaning | Do this |
| ---: | --- | --- | --- |
| 0 | `✓ PASSED` | Everything was compared and nothing differs | Report it as passed, not as proven |
| 1 | `✗ 1 of 5 functions differs` | The port behaves differently | Fix each listed function. All calls: `.rewa/last/report.md` and `.json` |
| 1 | `✗ The port does not build` | Nothing was compared | Fix the build. Full output: `.rewa/last/build.txt` |
| 2 | `rewa gate: ...` | The command line is wrong | Fix the flag or path it names |
| 3 | `! INCOMPLETE` | Nothing differs, but something was not compared | Report the names as not checked. This is not a pass |
| 3 | `approval required` | `--approve` is missing | Ask the user, then add `--approve`. It runs the original and the port on this computer |
| 4 | | REWA itself failed, or a receipt does not match the files | Report the message |

When a function still differs after two repairs, write it again from the source. If it differs again, stop and report it.

Never change the original, a recorded case or a report to get a pass. Never add a branch for one listed input.

## Languages

- From: typescript, javascript, python, java, kotlin, csharp, php, ruby, rust, cpp, dart, go.
- To: typescript, python, java, kotlin, csharp, php, ruby, rust, cpp, dart, go.
- A compiler is missing: `rewa doctor` names it and the fix.
- A whole project: `rewa rewrite start --to go`, then do what each command prints.
- Any other language, or a whole command-line program: `rewa app replay --config rewa.app.json`.
- A web server: `rewa http check --config rewa.http.json`.
- A web application: `rewa web check --config rewa.web.json`.

## MCP

`rewa mcp` offers five tools: `rewrite`, `plan`, `gate`, `compare`, `doctor`. `gate` needs only `portDir` in most cases. `accepted: true` is the only pass.

## Not compared

Order of map entries, stderr of a function, files a function writes, speed, and methods of classes whose constructor needs arguments. The last ones are listed as not checked.
