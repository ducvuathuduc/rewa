---
title: Plan a port
summary: See what the port must declare and which calls behave differently in the new language, before anyone writes it.
---

# Plan a port

`rewa plan` lists every public function of the original with the declaration the port needs.

```bash
rewa plan --pair "typescript->rust" --repo .
```

Run it once, before you write the port. It writes no files.

## Read the plan

This is real output for a package with two functions. The list of traps is shortened.

```text
REWA plan  typescript->rust  2 public functions

src/index.ts#cardTitle
  original  cardTitle(title: string): string
  port      pub fn card_title(title: &str) -> String

src/index.ts#joinTags
  original  joinTags(tags: string[]): string
  port      pub fn join_tags(tags: &[String]) -> String

- Calls in this source that behave differently in Rust:
  - `"é😀".length` gives 3. In the port, `"é😀".len()` gives 6. Use `s.encode_utf16().count()`.
```

For a Rust port with more than four parameters, the plan adds this comment under the declaration:

```text
// Several of these parameters may also be the fields of one struct, under the same names. A Default gives what a call leaves out.
```

One struct can then take several parameters of the original, as fields with the same names. Its `Default` gives what a call leaves out, and a missing field is named.

The plan has three parts:

- **Declarations.** Write the port with these names and types, so that the check can call it.
- **Conventions.** How to return an error, an optional value or an object in the new language.
- **Traps in this source.** Calls that give another answer in the new language, with both values and a replacement.

## Code without declared types

Python, JavaScript, Ruby and PHP functions seldom say what they take. With `--approve`, REWA finds it out in this order:

1. **Declared types.** REWA reads a `.d.ts` file beside the JavaScript file, the `types` file of `package.json`, or a `.pyi` file beside the Python file.
2. **Tests.** REWA takes the values that the tests pass, in a call, a table, a loop, `test.each`, `parametrize` or a file that the test loads.
3. **Code.** For the rest, REWA calls the original with several kinds of values and keeps the kind that works.

```bash
rewa plan --pair "javascript->rust" --repo . --approve
```

The plan marks each type that nobody declared. When nothing shows what a parameter is, REWA names the function and what to do:

```text
! not checked: mustache.js#render: nothing declares what view, partials and config are, and no value REWA tried changes what render gives. Declare the types in mustache.d.ts, or call render with real values in a test. Then run the same command again
```

Put the types into `mustache.d.ts`, beside `mustache.js`. The original stays as it is.

```ts
export function render(template: string, view: Record<string, string>): string;
```

For a Python function that takes `**options`, each name that the code reads is a parameter, with its defaults and allowed values. When the code does not show which names it reads, the plan names the function and the reason.

REWA keeps what it learned until a file of the program changes. For the 42 functions of semver, the first plan took 43 seconds and the second one 3 seconds.

## When it asks for approval

For most originals the plan only reads files. For C#, PHP and Ruby, REWA must load the files to list the functions, and that runs code in them. Allow it with `--approve`.

## Options

| Option | What it does |
| --- | --- |
| `--pair` | The two languages, as `rewa pairs` lists them. Required |
| `--repo` | Folder of the original. Default: the current folder |
| `--json` | Prints the plan as one JSON document |
| `--approve` | Lets REWA run the original to list its functions and find missing types |

Next, write the whole port and [check it](../gate/).
