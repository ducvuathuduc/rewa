---
title: Check a port
summary: Run one command to compare every public function of a port with the original, and learn what each answer means.
---

# Check a port

`rewa gate` runs the original and the port on the same inputs and lists every call that differs.

```bash
rewa gate --repo . --port-dir rust-port --approve
```

`--repo` is the original and `--port-dir` is the port. REWA reads both folders and finds the language pair itself. `--approve` allows it to run the two programs on your computer.

Write the whole port first. Then check it in one run, fix every listed difference and run the same command again.

> [!NOTE]
> The examples write `rewa`. If it is not installed, write `npx -y rewa-agents` instead.

## Read the answer

The first line holds the result. The examples below are real output from a package with two functions and a Rust port.

### Passed

```text
✓ PASSED   2 of 2 functions match   typescript -> rust   570 cases   2.6 s

Nothing was left unchecked. Generated and test inputs only: this is strong evidence, not a proof.
```

Exit code `0`. Every public function was compared and no call differed.

### Differs

```text
✗ 1 of 2 functions differs   typescript -> rust   570 cases   2.7 s

✗ cardTitle   85 of 308 cases differ
    cardTitle("Crème brûlée")   original returns "Crème brûlée", port returns "Crème brûlé…"

✓ 1 matches: joinTags

Next: fix cardTitle in rust-port/src/lib.rs, then run the same command again.
Every differing call: .rewa/last/report.md   Data: .rewa/last/report.json
```

Exit code `1`. REWA shows one differing call for each function. Read `.rewa/last/report.md` for the others. Use `.rewa/last/report.json` in a script.

REWA counts a case once, also when it differs in a fresh process and again after other calls.

Here the port measured the title in bytes. An accented letter takes two bytes, so a short title looked too long.

### Does not build

```text
✗ The port does not build, so nothing was compared   typescript -> rust   2.3 s

    error[E0308]: mismatched types
     --> src/lib.rs:4:16
```

Exit code `1`. The full compiler output is in `.rewa/last/build.txt`.

### Incomplete

```text
! INCOMPLETE   double matches, 1 not checked   typescript -> go   277 cases   2.8 s

! not checked: Counter   not a function; compare its value in a native test

✓ 1 matches: double

Next: nothing to fix from this result. Report the names above as unchecked, or cover them with tests in the port.
```

Exit code `3`. Nothing differs, but REWA could not compare everything. Each missing name comes with its reason. "Not checked" is not a pass.

## What is compared

- The returned value.
- For a method of a class in a Rust port: what the object shows after the call, through its getters and public fields.
- The thrown error: its closest class in the other language, and its text when the original wrote that text itself.
- Arguments that the function changes in place.
- Text printed to stdout.
- Answers that depend on earlier calls. REWA then also runs both sides in one process, in order.
- An object whose keys come out of the input: REWA compares it as a table.

## A port that copies the answers

Before it reports a pass, REWA reads the source files of the port. It fails the result with exit code `1` when the port:

- is a stub: `todo!()`, `unimplemented!()`, `raise NotImplementedError` or `panic!("not implemented")`;
- keeps a small table of the original's answers, such as `match n { 0 => "alpha", 1 => "beta", _ => "gamma" }`;
- reads the harness: a `REWA_*` variable, a call counter, a trace file or the format of a pointer.

Then REWA runs a canary. It takes up to five recorded calls and changes the expected answer of each. A whole number gets 1000003 added, a text gets `rewa-canary-` in front, and true and false are swapped. Then it runs the port again. A port that returns the changed answer read the answers instead of computing them, and fails.

The result names the file and the reason:

```text
✗ add   the port looks like a stub (src/lib.rs): Placeholder or empty function.
```

A method that does nothing, such as `fn flush(&self) {}`, and a pointer comparison in ordinary code are not flagged. `rewa gate --unit`, the MCP gate and the final check of `rewa rewrite` run the same checks.

## Methods of a class

REWA compares classes of TypeScript, JavaScript and Python originals with Rust ports. It makes an object, calls other methods first, and then compares the method:

```text
✗ Basket.drop   77 of 761 cases differ
    new Basket(0).add("", 1).add("a").drop()   original returns "a", port returns ""
```

The result shows the shortest calls that lead to the difference. In other languages, a class is named as not checked.

An object of the port shows its properties in two ways. It has a method with `&self` and no other parameter, or a public field of the struct. When it shows a property in neither way, the result says so:

```text
✗ Price.take   680 of 857 cases differ
    new Price("EUR 20.50").take(0)
      original leaves the object with {"cents": 0, "currency": "EUR", "label": "EUR 0.00"}
      port does not show cents (add a method cents(&self) or a public field cents with a plain value), leaves the object with {"currency": "EUR", "label": "EUR 0.00"}
```

### Forms that a Rust port may have

REWA accepts the forms that Rust programmers usually choose:

- Text: `impl fmt::Display` stands for `toString()` and `__str__`.
- Files: methods may stand in `impl` blocks of other files and private modules, such as `impl super::Cart`.
- Generic types: REWA fills the type parameters of `Cache<K, V>` with values of the original.
- Chaining: a method may return `Self`, `&Self` or `&mut Self`. REWA then compares the object itself.
- New objects: a method may return a new object of its class. REWA compares what it holds.
- Owned `self`: a method may take `self` when its type is `Clone`.
- No `new`: REWA makes the object from its public fields or from its `Default`.
- Wrappers: `Rc<RefCell<T>>`, `Cell`, `Mutex` and `RwLock` show the value inside.
- Many parameters: one struct may take several parameters of the original, as fields with the same names. Its `Default` gives what a call leaves out, and a missing field is named.

A field without a plain value does no harm when it is an `Option` or the struct has a `Default`.

The class needs no declared types. REWA uses the first of these that says enough:

1. A `.d.ts` or `.pyi` file beside the original.
2. The objects and calls in the tests, such as `new Basket(2).add("pear", 2)`.
3. The original itself, called with several kinds of values.

`rewa plan --pair "javascript->rust" --approve` prints what it found and what the port has to offer:

```text
basket.js#Basket.add
  original  Basket.add(name: string, count?: number): null   (new limit, name, count: no declared type, found by calling the original)
  port      impl Basket { pub fn new(limit: f64) -> Basket; pub fn limit(&self) -> f64; pub fn add(&mut self, name: &str, count: Option<f64>) -> Result<(), (&'static str, String)> }
```

After each call REWA also compares what the object shows: its getters and the properties that the constructor sets. In classes without declared types, it leaves out names that begin with `_`, functions, and objects of other classes.

Static and class methods of a Python class are compared as functions with the name `Class.method`. In TypeScript a port may have a static method or a function such as `fontHeight`; in Go a function such as `FontHeight`. Static methods of TypeScript and JavaScript originals are compared as functions named `Class.method`.

A static or class method of a Python class is only compared with the method of the same type in the port. It may also be compared with a function such as `point_parse`. A method of another class never stands in for it. A method of the original is only compared with the type of the same name in the port. A function is no longer matched with a method of some type.

`__str__` of a Python class is compared with the text form of the port, such as `Display` (`to_string`), `toString` or `to_s`. The other operators, such as `__eq__`, `__add__` and `__len__`, are named as not compared.

The port needs every public method that REWA can call, because each one can come before the call that counts.

Some constructors refuse most made-up values. REWA therefore starts from the objects in the tests of the original, such as `new Price("EUR 20.50")`, and changes one argument at a time.

> [!TIP]
> When REWA cannot make an object, add one test to the original that makes it with real values. Then run the same command again.

## Parameters that no call gives

Some values have no form in another language: a callback, a stream, a compiled pattern or an object of a library. When such a parameter has a default, REWA leaves it out of every call and compares the rest:

```text
! no call of render gives hook (Callable has no form in another language): REWA cannot write such a value
```

Your port may leave such a parameter out too. A port that lacks any other parameter never passes. A required parameter of this kind keeps the function from being compared. The same holds for a function that gives back a function, such as a decorator or a middleware. Your port needs no public function for it.

## Functions that REWA cannot call

When nothing can call a function of the port, REWA does not report a difference. This happens when a type has no plain value, such as a closure, a `Regex` or a type of another crate. REWA names the type and its place, and the run is incomplete with exit code `3` when nothing else differs:

```text
! not checked: select   REWA cannot call it in the port: its parameter keep is a function, which has no plain value. Compare a small program that calls it, once in each language: rewa app replay --help
```

## Regular expressions as parameters

A port gets another engine for regular expressions, and engines agree on simple patterns only. When a parameter goes into `re.compile`, `re.search`, `new RegExp` or a similar call, REWA tries about 40 small patterns. Each one comes with short texts on which engines differ, for example `a{,3}`, `(?m)^b$` and `(?i)k`. Another match is a difference.

## Numbers beyond 64 bits

Whole numbers of Python and Ruby have no limit, those of most other languages do. A port that stops with an error at that point is right. A port that goes on with a wrong number for ordinary input is not.

## Python as the original

REWA runs a Python original with the virtual environment of its project. It looks for `.venv`, `venv` and `env` in the project folder, then uses the active environment in `VIRTUAL_ENV`. Set `REWA_PYTHON` to choose another interpreter. `rewa gate` names the interpreter in the result:

```text
The original ran with .venv/Scripts/python.exe.
```

When a library is missing, REWA names it and stops within seconds, with the command that installs it. The hint names the package, such as `PyYAML` for `yaml`, and mentions `pyproject.toml`.

A Python function that takes `**options` gets one parameter for each name that the code reads, with its defaults and allowed values. When the code does not show which names it reads, the function is not checked.

For a Python class, the constructor of a class with several bases comes from the first base that has one. A class that extends `str` under another name is compared as text. A mixin that works only as a base of other classes is named with that reason.

## Where the inputs come from

- Calls found in the tests of the original.
- Edge values for each parameter type.
- Numbers and texts written in the source, and the values one below and one above each number.
- Days that date code gets wrong, such as `1900-02-29`, when the function reads dates.
- Texts that a function looks for with `startsWith`, `endsWith`, `indexOf` or `in`, also inside longer texts.
- Equal values and swapped parts of known texts.
- Random values from a fixed seed. A second run on the same files uses the same inputs.

A function usually gets 250 to 350 inputs. 200 of them are random by default.

A random salt that never shows in an answer does not stop the comparison. A function whose answer changes between two runs is named as not checked, not reported as different.

An input that a port failed once is kept in `.rewa/failed` and tried again in every later check.

> [!TIP]
> Some functions reject almost every generated input, such as a parser. Add one test to the original that calls the function with a valid value. REWA reads that call.

## Long input

A port can answer every short input correctly and still hang on a long text. Whoever can send such a text can stop the program.

When everything else matches, REWA calls the function with texts and lists of up to 100,000 characters or items. It makes them from an input that the original answered.

```text
✗ validRange differs   typescript -> rust   421 cases   24.7 s

✗ validRange   1 of 421 cases differ
    validRange("0" repeated 100,000 times)   original answers in 0.31 s, port did not answer in 13 s
```

This port looked for the end of the text again from every character.

- The original runs first and has one second for each call. The port gets only what the original answered in time.
- The port has 40 times as long as the original, and at least ten seconds.
- REWA repeats a slow call alone on both sides. Only that second run counts, so a busy computer does not fail a port.
- A port also fails when it crashes, fills its stack or gives another answer.

Speed itself is not compared. A port that is slower and still answers in this time passes.

REWA does not compare errors that come from the original's language or library at this size.

## Functions that take long themselves

Some functions need minutes for a large number, such as one that counts up to its argument. The original has one second for each input that REWA made up. Calls from your tests get more time.

When more than half of the inputs are left out, the result says so:

```text
✓ PASSED   2 of 2 functions match   typescript -> rust   277 cases   18.0 s

! countDown: 472 of 539 inputs are left out, because the original itself took too long for them or ran out of stack or memory. Add calls that it answers quickly to its tests
```

When one input is slow or its answer too large, REWA keeps the other inputs and says how many were left out.

## Useful options

| Option | What it does |
| --- | --- |
| `--pair "typescript->rust"` | Names the languages when REWA cannot tell them apart |
| `--unit cardTitle` | Checks one function |
| `--budget 1000` | Sets the number of random inputs for each function |
| `--seed 7` | Chooses other random inputs |
| `--json` | Prints the result as one JSON document |

Run `rewa gate --help` for the full list.

## Next steps

- [Every exit code, and how to use the check in CI](../exit-codes/)
- [What the check does not cover](../limits/)
