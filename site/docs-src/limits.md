---
title: Limits
summary: What a pass means, what is never compared and what to know before you let REWA run code.
---

# Limits

REWA checks by running tests. A pass means that no difference was found on the inputs it tried. It is not a proof.

## Never compared

- The order of entries in a map.
- What a function prints to stderr.
- Files that a function writes. Use [`rewa app`](../apps/) for a program that writes files.
- Speed and memory use. Only a port that stops answering long input fails.
- Canvas, video, frames, WebSockets, colors and layout in `rewa web`.

## Listed as not checked

REWA names these in the result, and the exit code is `3`.

- Methods of a class, unless the original is TypeScript, JavaScript or Python and the port is Rust.
- Methods that take or give back an object of a class of the program. A method that gives back its own object is compared.
- Functions that give back a function, such as a decorator or a middleware.
- Functions of the port that REWA cannot call, such as one that takes a closure or a `Regex`.
- Functions that gave the same answer to every input. A port that ignores its input would match too.
- Exports that are not functions.
- Commands of the package. Check them with [`rewa app`](../apps/).
- Functions that reject every input REWA tried. Add one test to the original with a valid call.

Cover them with tests in the port, and tell your reviewer about them.

## Can still be missed

- A difference that shows only on an input REWA did not try.
- A port that becomes slow for long input and still answers in time.
- A difference that appears only after thousands of calls.
- Behavior that depends on the time, the network or another service.
- Memory safety, lifetimes or ABI compatibility of `unsafe` code and foreign function interfaces.
- Code that a build step, annotation processor, decorator or macro generates. REWA compares the functions it can call, not what a generator writes.
- A rewrite that left a planned file in the old language or converted only part of a package. REWA compares the functions it finds in the port; it does not count the files that a rewrite asked for.
- In `rewa web`, a page that gets its data from a mock inside the frontend, with no server behind it. REWA compares the pages a browser loads and cannot see which server answered them.

Keep the tests of the original and port them too.

## It runs your code

The checks run the original and the port on your computer with your rights. REWA is not a sandbox. The process can read files and use the network.

- Check only code you trust, or use a virtual machine or container without secrets.
- The MCP server runs nothing of your code until you start it with `--approve`. Some commands, such as `rewa check` and `rewa review`, run your code as soon as you call them. See [which commands run code](https://github.com/ducvuathuduc/rewa/blob/main/SECURITY.md).
- `rewa app` and `rewa web` run the commands in your own configuration file.
- Reports in `.rewa/` and `runs/` contain the inputs and answers. Do not commit them when they hold private data.
- One run of a function has a time limit, a limit on what it prints and a memory limit. A Node original or port gets 2 GB of heap, a Go run a soft limit of 2 GiB and a PHP run 1 GB. Set `REWA_NODE_MAX_OLD_SPACE_MB` or `REWA_GO_MEMORY_LIMIT` to change it. A function that needs more fails instead of slowing the computer down.

## Tested on

The published measurements ran on Windows only. See [benchmarks](../benchmark/) for the details.
