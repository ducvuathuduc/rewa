# Upgrade to 0.3.0-beta.9

## From 0.3.0-beta.8

1. Install it with `npm install -g rewa-agents`, and run `npx -y rewa-agents setup` again. Restart your agents afterwards. Setup now installs a third skill, `rewa-setup`.
2. Nothing changed for ports.
3. The home screen has a command palette (Ctrl+P), a status footer and terminal effects. `rewa config set motion reduced` turns the effects off.
4. New commands: `rewa config`, `rewa config validate`, `rewa skills list`, `rewa cache show`, `rewa cache clear`, `rewa setup --list`, and `rewa init --app`, `--http` or `--web`.
5. `rewa doctor` also checks the setup state, the allowed hook projects and the configuration files of the folder. It has `--summary`, `--ascii` and `--no-color`.

## From 0.3.0-beta.7

1. The package that npm served as 0.3.0-beta.7 was packed from an older tree. Install `0.3.0-beta.8` or a later version with `npm install -g rewa-agents`, and run `npx -y rewa-agents setup` again. Restart your agents afterwards.
2. The older `twinport`, `twinport-mcp` and `migration-agent` commands are no longer installed. Use `rewa`, `rewa-agents` and `rewa-mcp`.
3. `rewa setup --hooks` without a mode now prints what `.rewa/hook.json` asks for. It asks before it allows a manifest, so a script has to pass `--hook-manifest <file> --hook-sha256 <digest>` for one.

## From 0.3.0-beta.5

1. Install it with `npm install -g rewa-agents`, and run `npx -y rewa-agents setup` again. Restart your agents afterwards.
2. A Node or Go run now has a memory limit: 2 GB of heap for a Node original or port and a soft limit of 2 GiB for Go. A function that needs more fails instead of slowing the computer down. `REWA_NODE_MAX_OLD_SPACE_MB` and `REWA_GO_MEMORY_LIMIT` change them.
3. A TypeScript port writes `number` again for a whole number whose range a JavaScript number holds. `bigint` stays for a Python `int` and for other integers beyond 2^53. For an open rewrite, nothing needs to be planned again.
4. A struct that has `Default` keeps its own default when the original leaves a field out. A port with a wrong `Default` fails again.

## From 0.3.0-beta.4

1. Install it with `npm install -g rewa-agents`, and run `npx -y rewa-agents setup` again. Restart your agents afterwards.
2. Nothing else changed for ports. The gate no longer calls a port a hard-coded table when the original itself holds those constants.

## From 0.3.0-beta.3

1. Install it with `npm install -g rewa-agents`, and run `npx -y rewa-agents setup` again. Restart your agents afterwards.
2. Check your ports again. REWA compares more now, so a port that passed before can fail or be incomplete:
   - The gate refuses a port that is a stub, keeps a small table of the original's recorded answers, or reads the harness (a `REWA_*` variable, a call counter, a trace file). It also replays a few recorded calls with a changed expected answer. A port that fails these checks ends with exit code 1.
   - A function that changes files or a database, starts programs or uses the network is no longer called with values that REWA made up. The run names it and stops.
   - `rewa app` now compares the files each program writes in its home folder and its temp folder. A program that writes a file there that the port does not now differs. Records of `rewa app` are made again once, by the next check.
   - Limits stated in comments, docstrings and the README, such as "at most 100", are tried as inputs. A port that only matches other values can fail.
   - An untyped whole number is now tried as an integer, a Python default argument is passed to a port parameter that requires a value, and a Node `Buffer` parameter gets a real `Buffer`. Some right ports that differed before pass now.
3. The rewrite check lists every reason for what no call compared. A script that read its output sees more lines. For an open rewrite, nothing needs to be planned again.

## From 0.3.0-beta.2

1. Install it with `npm install -g rewa-agents`, and run `npx -y rewa-agents setup` again. Restart your agents afterwards.
2. Check your ports again. REWA compares more now, so a port that passed before can fail or be incomplete:
   - A public field declared in the constructor of a TypeScript class is part of what an object shows. The port needs a public field or a getter for it.
   - Methods of objects that a public function returns or a public field holds are no longer internal. A port that lacks them fails.
   - A port that lacks a parameter of an untyped original never passes.
   - A static or class method of a Python class is only compared with the method of the same type in the port, or with a function such as `point_parse`.
   - `__str__` of a Python class is compared with `Display` (`to_string`), `toString` or `to_s`. The other operators are named as not compared.
   - Extra cases of `rewa app` and `rewa http` now include numbers at the edge, rare letters and variables of the environment. A port that only matches the old cases can fail.
3. A function or method of the port that nothing can call is no longer a difference. The run ends incomplete with exit code `3` and names the type. A CI job that treated exit code `1` as this case now gets `3`.
4. The plan of a rewrite leaves out code that users of the package do not get. For an open rewrite, run `rewa rewrite start --to <language> --approve` once; it adds what the new plan finds and keeps what is written. `--only .` brings back files that the plan left out.
5. The hint for a missing Python library names the package (`PyYAML` for `yaml`) and mentions `pyproject.toml`.

## From 0.3.0-beta.1

1. Install it with `npm install -g rewa-agents`, and run `npx -y rewa-agents setup` again. Restart your agents afterwards.
2. Check your ports again. REWA compares more now, so a port that passed before can fail: with methods of classes, long input, extra cases for programs and many requests at once.
3. Records of `rewa app` are made again once, by the next check. Receipts of older versions are reported as stale.
4. For an open rewrite, run `rewa rewrite start --to <language> --approve` once. It adds the functions that this version finds and keeps what is written.

## From 0.2.0-beta.2

Do these steps in order. Most people need only steps 1 to 3.

### 1. Run setup again

```bash
npx -y rewa-agents setup
```

Setup replaces the REWA entry and the skill of each agent that you select. Restart those agents afterwards. The new skill writes the whole port first and then checks it with one command.

To see the changes without writing anything, preview one agent:

```bash
npx -y rewa-agents setup --agent claude-code --dry-run
```

### 2. Remove the old skills

The skills `rewa-review`, `rewa-go` and the other old ones are gone. These are the skills now:

- `rewa-rewrite` leads the rewrite of a whole project. It gives each part to an agent of its own.
- `rewa-port` writes a port of one function or library and checks it. It has one reference file for each target language.
- `rewa-gate` checks a port when an owner asks for contracts and receipts.

`rewa setup` replaces the skills that it installed. Delete copies that you added by hand. When your own instructions name an old skill, write `rewa-port`.

### 3. Check a port with one command

Replace the loop of recording and checking one function at a time with this command:

```bash
rewa gate --repo <original> --port-dir <port> --approve
```

It checks every public function. Before you write a port, run `rewa plan` once for the whole package:

```bash
rewa plan --pair "typescript->go" --repo <original>
```

`rewa plan` now needs `--approve` for originals in C#, PHP and Ruby, because listing their functions runs code in them.

### 4. Change scripts that read exit codes

In beta.2, exit code 2 meant several things. Now each code has one meaning:

| Code | Meaning |
| ---: | --- |
| 0 | Passed. |
| 1 | The port differs or does not build. |
| 2 | The command line is wrong. |
| 3 | Incomplete: something was not compared. |
| 4 | A receipt is not valid. |

A CI job that accepted code 2 as "not decided" must now look for 3. A job that fails on every code other than 0 needs no change.

### 5. Change scripts that read the output

`rewa gate` prints a short summary. It writes every differing call to `.rewa/last/report.md` and `.rewa/last/report.json`. Read the JSON file, or add `--json`. Do not parse the summary.

Add `.rewa/` to `.gitignore` when you do not want these files in your repository.

### 6. Change your MCP configuration

The server now offers five tools: `rewrite`, `plan`, `gate`, `compare` and `doctor`. When your instructions call another tool, choose one of these:

- Use `gate` in place of `record`, `replay`, `fuzz` and `check`. One call checks the whole package.
- Start the server with `--tools all` to get the older tools back.

The tools that run your code need `--approve` in the start command of the server. See [agents](agents.md#let-the-mcp-server-run-code).

### 7. Expect new results for the same port

A port that passed in beta.2 can fail or be incomplete now. These are the usual reasons:

- REWA compares the text of errors that the original wrote itself. Copy the message exactly.
- REWA tries more inputs, such as numbers next to the constants in your source, equal values and regular-expression edge texts.
- REWA also runs both programs call by call in one process. A cache that returns the wrong answer the second time now fails.
- REWA names public classes that no call can reach. The result is then incomplete instead of passed.

Some right ports that beta.2 reported as different pass now. This applies when an optional argument was left out, when a list held NaN and when a parameter was a list of `bigint`.

### 8. Change old addresses

The repository moved to `https://github.com/ducvuathuduc/rewa`. Update plugin sources, submodules and links that use the old address.

## Go back

The configuration that setup writes names the exact version. To return, remove the entries and set up the old version:

```bash
npx -y rewa-agents setup --uninstall
npx -y rewa-agents@0.2.0-beta.2 setup
```
