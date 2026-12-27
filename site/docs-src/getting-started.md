---
title: Getting started
summary: Connect your coding agent, ask for a rewrite and read the first answer. Or do the same steps yourself.
---

# Getting started

You need [Node.js](https://nodejs.org/en/download) 22 or later and the compiler or runtime of both languages.

## With a coding agent

Open a terminal in your project and run the [setup](../install/).

```bash
npx -y rewa-agents setup
```

Choose your agent, read the list of changes and confirm. Restart the agent, then ask for a rewrite in your own words.

### Prompts

```text
Use REWA to rewrite this project in Rust. Keep every behavior, and tell me what was not compared.
```

```text
Port this package to Go with REWA. Put the port in go-port/ and leave the original unchanged. Tell me every function that was not checked.
```

```text
Check the Rust port in rust-port/ against this package with REWA. Fix every difference it finds. Add one test for each cause.
```

```text
Rewrite this command-line program in Python with REWA. Compare exit codes, output and files for every option.
```

The agent writes the port. REWA tells it which functions behave differently and shows the exact call.

## By hand

The examples write `rewa`. If it is not installed, write `npx -y rewa-agents` instead.

See what the port must declare:

```bash
rewa plan --pair "typescript->rust" --repo .
```

Write the whole port in its own folder, here `rust-port/`. Then check every public function:

```bash
rewa gate --repo . --port-dir rust-port --approve
```

Fix each listed difference and run the check again until it prints `PASSED`. [How to read the answer](../gate/) explains each result.

## See it work first

The demo needs Go and no project of yours. It checks a port with one planted mistake, then the corrected port.

```bash
npx -y rewa-agents demo
```

The first part prints the call that differs:

```text
✗ escape("'")   original "&#39;"   port "&#x27;"
```

## When a compiler is missing

`rewa doctor` lists the compilers on this computer, the languages they make ready and how to fix each problem.

```bash
rewa doctor
```

## Choose the right check

| You have | Use |
| --- | --- |
| A whole project | [`rewa rewrite`](../rewrite/) |
| Functions or a package in a [supported pair](../language-pairs/) | [`rewa gate`](../gate/) |
| A whole command-line program, in any language | [`rewa app`](../apps/) |
| A web server, in any language | [`rewa http`](../http/) |
| A web application | [`rewa web`](../web/) |
| A port that passed, and you want numbers | [`rewa measure`](../measure/) |
