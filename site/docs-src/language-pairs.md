---
title: Languages and pairs
summary: Twelve languages to port from, eleven to port to, and what each one needs on your computer.
---

# Languages and pairs

`rewa gate` and `rewa plan` work on functions in these languages.

| Language | Port from | Port to | Needs |
| --- | --- | --- | --- |
| TypeScript | Yes | Yes | Node.js |
| JavaScript | Yes | No | Node.js |
| Python | Yes | Yes | Python |
| Java | Yes | Yes | JDK |
| Kotlin | Yes | Yes | Kotlin compiler and JDK |
| C# | Yes | Yes | .NET SDK |
| PHP | Yes | Yes | PHP |
| Ruby | Yes | Yes | Ruby |
| Rust | Yes | Yes | `rustc` and a linker |
| C++ | Yes | Yes | A C++ compiler |
| Dart | Yes | Yes | Dart SDK |
| Go | Yes | Yes | Go |

Any language in the first column can go to any other language that has "Yes" under "Port to". This command prints every pair:

```bash
rewa pairs
```

## Check what is ready here

`rewa doctor` tells you which languages this computer can run and what to install for the others.

```bash
rewa doctor
```

## Name a pair

REWA finds the pair from the files. When it cannot, name it. Use lower case, `csharp` for C# and `cpp` for C++.

```bash
rewa gate --pair "typescript->rust" --port-dir rust-port --approve
```

## See the rules of one pair

This prints how types and errors map from one language to the other.

```bash
rewa pairs --pair "typescript->rust"
```

## A whole TypeScript package to Go

For this pair, REWA also checks command-line entry points and HTTP services. It writes Go tests from the original and runs them against your module.

## Rattle, experimental

Rattle is a research-preview systems language. REWA has an experimental target for it, from TypeScript and Python. It has not been verified on a real Rattle toolchain. It runs on x86-64 Linux only and needs `REWA_RATTLE_HOME` to point at a built checkout.

## Any other language

Compare the two programs from the outside with [`rewa app`](../apps/). For a site, use [`rewa web`](../web/).
