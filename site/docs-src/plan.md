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

The plan has three parts:

- **Declarations.** Write the port with these names and types, so that the check can call it.
- **Conventions.** How to return an error, an optional value or an object in the new language.
- **Traps in this source.** Calls that give another answer in the new language, with both values and a replacement.

## Code without types

Python, Ruby, PHP and JavaScript often do not say which values a function takes. With `--approve`, REWA calls the original with simple values and keeps the types that work. The plan marks each of them, so that you can correct one.

```bash
rewa plan --pair "python->go" --repo . --approve
```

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
