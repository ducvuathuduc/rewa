<div align="center">

<img src="site/assets/rewa.png" alt="REWA logo" width="96" height="96">

# REWA: Rewrite Anything

**Rewrite any project in another language with your coding agent, and see every call where the new version differs from the original.**

REWA splits the project, and your agent gives each part to a sub-agent. Each part runs on the same inputs as the original. REWA shows the exact call that differs, the original answer and the port answer.

[![GitHub stars](https://img.shields.io/github/stars/ducvuathuduc/rewa?style=flat-square&logo=github)](https://github.com/ducvuathuduc/rewa)
[![Node.js runtime](https://img.shields.io/badge/node-22%2B-333333?style=flat-square)](#install)
[![MIT license](https://img.shields.io/badge/license-MIT-414141?style=flat-square)](LICENSE)
[![Follow on X](https://img.shields.io/badge/X-%40vtech_studio-202020?style=flat-square)](https://x.com/vtech_studio)

<p>English · <a href="README.vi.md">Tiếng Việt</a></p>

</div>

## Example

This TypeScript function shortens a title to 12 characters.

```ts
export function shorten(title: string): string {
  return title.length > 12 ? title.slice(0, 12) + "..." : title;
}
```

This Rust port compiles and looks right.

```rust
pub fn shorten(title: &str) -> String {
    if title.len() > 12 {
        title.chars().take(12).collect::<String>() + "..."
    } else {
        title.to_string()
    }
}
```

REWA runs both and finds the difference.

```bash
rewa gate --port-dir rust-port --approve
```

```text
✗ 1 of 2 functions differs   typescript -> rust   594 cases   2.4 s

✗ shorten   76 of 310 cases differ
    shorten("Crème brûlée")   original returns "Crème brûlée", port returns "Crème brûlée..."

✓ 1 matches: stars

Next: fix shorten in rust-port/src/lib.rs, then run the same command again.
Every differing call: .rewa/last/report.md   Data: .rewa/last/report.json
```

In Rust, `len()` counts bytes. In TypeScript, `length` counts UTF-16 units. After the repair, the same command prints this.

```text
✓ PASSED   2 of 2 functions match   typescript -> rust   594 cases   2.4 s
```

## Install

You need [Node.js](https://nodejs.org/en/download) 22 or later, and the compiler or runtime of both languages. Linux and Windows are tested on every change. macOS is tested on a schedule and is not yet a release gate. Run this in your project. Betas are published under the `latest` tag, so the command always installs the newest version.

```bash
npx -y rewa-agents setup
```

Setup finds the 32 agents it supports on your computer, such as Claude Code, Codex and Cursor. It shows the files it will change and asks before it writes them. Restart the agent, then tell it:

Four agents also take REWA as a plugin, with the same skills and the same MCP server. Use `/plugin install rewa --marketplace ducvuathuduc/rewa` for Claude Code and `codex plugin marketplace add ducvuathuduc/rewa` for Codex. Cursor reads the folder `plugins/cursor` of the repository, and any agent that reads the Agent Plugins format reads `plugins/portable`. [Every way to install](docs/agents.md).

> Use REWA to rewrite this project in Rust.

For one library or a few functions, say:

> Port this package to Go with REWA.

Name any language from the table below. For a port that already exists, say:

> Check the port in rust-port against this package with REWA.

To see REWA catch a planted mistake first, run the demo. It needs Go.

```bash
npx -y rewa-agents demo
```

## Rewrite a whole project

Your agent leads the work with one command. You can run the same steps yourself:

```bash
rewa rewrite start --to go
rewa rewrite next
```

1. **Plan.** REWA orders the packages, so that each one comes after the packages it uses.
2. **Hand out.** `next` prints one line for each part that can be written now. One sub-agent takes one line.
3. **Check.** A part is done when its functions answer like the original.
4. **Finish.** REWA compares the whole program with the original: its command line, its server and its pages.

```text
✓ PASSED   shop in Go does what the original does in every compared case

5 of 5 packages done, 8 functions compared in 4,560 calls, 18.2 s.
Only compiled, nothing in them was called: labels, main
```

This is a small sample project with five packages. [Rewrite a whole project](site/docs-src/rewrite.md) explains each step.

## How REWA works

1. **Plan.** REWA prints the declaration that each public function needs in the port, and the calls in your code that behave differently there.
2. **Write.** Your agent writes the whole port in its own folder.
3. **Run both.** REWA calls every public function in both programs. Inputs come from your tests, edge values, constants in the source and seeded random values.
4. **Compare.** REWA compares return values, errors, changed arguments and printed text. It names each function that differs and each one it did not check.

## Languages

| Language | Original | Port | What you need |
| --- | :---: | :---: | --- |
| TypeScript | ✓ | ✓ | Node.js 22 or later |
| JavaScript | ✓ | | Node.js 22 or later |
| Python | ✓ | ✓ | Python 3 |
| Go | ✓ | ✓ | Go 1.23 or later |
| Rust | ✓ | ✓ | `rustc`, `cargo` and a linker |
| Java | ✓ | ✓ | JDK 21 or later |
| Kotlin | ✓ | ✓ | JDK 21 or later and `kotlinc` |
| C# | ✓ | ✓ | .NET SDK 8 or later |
| C++ | ✓ | ✓ | `clang++`, `g++` or Zig, with C++20 |
| PHP | ✓ | ✓ | PHP 8.2 or later |
| Ruby | ✓ | ✓ | Ruby 3.2 or later |
| Dart | ✓ | ✓ | Dart SDK 3.4 or later |
| Rattle | | experimental | Only from TypeScript and Python, on x86-64 Linux with `REWA_RATTLE_HOME` set |

Each original works with each port in another language. `rewa doctor` lists what is missing on your computer and how to install it.

Three more checks work without a row in this table:

- Command-line programs in any two languages: `rewa app` compares arguments, stdin, files, exit codes, stdout and stderr.
- Web servers in any two languages: `rewa http` compares status, headers, cookies, redirects, bodies and files.
- Web applications: `rewa web` records what a site does in a browser and repeats it against the rewrite.

`rewa measure` then compares the time, memory and size of a server or program that passed its check.

## Results

These numbers come from the benchmarks in this repository. Each page has the method, the result files and the limits.

### Ten real projects, rewritten in Rust

A coding agent rewrote ten open-source programs with REWA: json-server, http-server, semver, mustache.js, js-yaml, tabulate, markdown2, pyfiglet, httpbin and sqlparse.

| Measure | Result |
| --- | ---: |
| Ways to start or call the programs that match in every compared case | 45 of 45 |
| Projects that pass the whole check, with all functions of the library | 5 of 10 |
| Time of the command, compared with the original | 3.1 to 24 times faster |
| Size to ship | 4 to 55 times smaller |

After the first pass, second agents still found 219 kinds of input on which a port differed. Most were repaired, and REWA now tries many of them by itself. The desktop part of OpenCode was rewritten too.

Limits: one Windows laptop, and the same kind of agent wrote and searched. [All results, with what still differs](bench/rewritten-projects/README.md)

### Language matrix

A library of nine functions, written by hand in each language. Each pair gets a right port and a port with nine planted mistakes.

| Measure | Result |
| --- | ---: |
| Language pairs | 110 |
| Right ports that passed | 110 of 110 |
| Wrong ports that passed | 0 |
| Planted mistakes that REWA named | 990 of 990 |
| Compared calls | 983,093 |
| Median time for nine functions | 22.4 s |

Limits: nine small functions, written by the authors of REWA, on Windows only. [Method and results](bench/language-matrix/README.md)

### Gate accuracy

85 real items collected while REWA was built, including every wrong port that once passed.

| Measure | Result |
| --- | ---: |
| Wrong ports stopped | 51 of 53 |
| Wrong ports that passed | 0 |
| Right ports that passed | 29 of 29 |
| Right ports rejected | 0 |
| Could not be decided | 2 |

REWA also stopped 19 of 20 small changes to a Rust port of the npm package `compare-versions`.

Limits: REWA was repaired with these items, so they say little about code it has never seen. [Gate accuracy](bench/gate-accuracy/README.md) · [Rust mutants](bench/rust-mutants/README.md)

### Agent alone and agent with REWA

The same agent, model and task, once alone and once with REWA installed. Hidden checks score both ports.

The same coding agent ported four small npm packages to Go and Rust, 14 times alone and 12 times with REWA.

| | Agent alone | Agent with REWA |
| --- | --- | --- |
| Finished ports | 14 | 12 |
| Ports that match the original on every call REWA tries | 7 | 10 |
| Ports with a difference that nobody had noticed | 7 | 2 |

The differences were small and real: an empty text where the original throws an error, or half of an emoji written in another way. The hidden checks of the comparison had missed them.

Limits: a few tasks and a few runs per side show what happened here, not what you will get. When an agent alone already writes a right port, REWA only adds time and tokens. [Method and all runs](bench/agent-ab/README.md)

### Speed

| Task | Time |
| --- | ---: |
| Gate of five Rust functions in 0.2.0-beta.2 | 195 s |
| The same gate now | 6.4 s |
| One small TypeScript function against a Rust port | about 4 s |

## Commands

| Command | What it does |
| --- | --- |
| `rewa` | Opens the home screen: type `/` for a command, or say what you want |
| `rewa rewrite start --to go` | Plans the rewrite of a whole project |
| `rewa plan --pair "typescript->rust"` | Prints what the port needs, before you write it |
| `rewa gate --port-dir <port> --approve` | Checks every public function of the port |
| `rewa app replay --config rewa.app.json` | Checks a command-line program |
| `rewa http check --config rewa.http.json` | Compares two web servers |
| `rewa web check --config rewa.web.json` | Checks a web application in a browser |
| `rewa measure` | Compares speed, memory and size |
| `rewa pairs` | Prints the language table |
| `rewa doctor` | Lists the compilers and runtimes that are ready |
| `rewa setup` | Connects your coding agent |
| `rewa mcp` | Serves five of these checks to an agent over MCP |

Without a global installation, write `npx -y rewa-agents` in place of `rewa`. `--approve` lets `rewa gate`, `rewa plan` and `rewa rewrite` run the original and the port. Use it only with code you trust. [What REWA does on your computer](SECURITY.md#what-rewa-does-on-your-computer) lists which commands run code.

`rewa gate` exits with 0 when the port passed and with 1 when it differs or does not build. It exits with 3 when something was not checked. [Every command, flag and exit code](docs/usage.md)

## What REWA does not check

- Inputs that did not run. A pass is a check by tests, not a proof.
- Methods of a class, unless the original is TypeScript, JavaScript or Python and the port is Rust. REWA lists them as not checked and exits with 3.
- The order of map entries, the stderr of a function, the files it writes and its speed.

REWA is not a sandbox. Both programs run with your permissions.

## Documentation

- [Command reference](docs/usage.md)
- [Set up each coding agent](docs/agents.md)
- [Upgrade from an older version](docs/upgrade.md)
- [How a gate works, and how to add a language](docs/architecture.md)
- [All documents](docs/README.md) · [Website](https://rewriteanything.tech/) · [Changelog](CHANGELOG.md)

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
