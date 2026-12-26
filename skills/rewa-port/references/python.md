# Ports to Python

Originals: TypeScript, JavaScript, Java, Kotlin, C#, PHP, Ruby, Rust, C++, Dart, Go. The port needs `python` on this computer.

```sh
rewa plan --pair "<original language>->python" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write module functions with annotations: float gets a float, int an int, and a dataclass, NamedTuple, TypedDict or Enum its own type.
- Raise an error where the original throws, with exactly the same message. ValueError, RuntimeError or a class named like the original error all count.
- An argument the original changes in place must be changed in place too. Return None where the original gives undefined or null.
- str(1.0) is '1.0' where JavaScript prints 1, and round() rounds halves to even.

## Types

Text `str`. Whole number `int`. Number `float`. True or false `bool`. Decimal `Decimal`. Bytes `bytes`. Date `datetime`. List `list[T]`. Set `set[T]`. Map `dict[K, V]`. No value `None`.

## Errors

`RuntimeError` for Error, RuntimeException, Exception. `ValueError` for RangeError, SyntaxError, IllegalArgumentException. `TypeError` for ClassCastException, NullPointerException, ArgumentNullException. `IndexError` for ArrayIndexOutOfBoundsException, StringIndexOutOfBoundsException, IndexOutOfRangeException. `KeyError` for NoSuchElementException, KeyNotFoundException, NotFoundError. `NotImplementedError` for UnsupportedOperationException, NotSupportedException, NotImplementedException. `ZeroDivisionError` for DivideByZeroException, DivisionByZeroError, ArithmeticError.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- PHP, Ruby, Rust, C++, Dart, Go: `round(2.5)` gives 3. In the port, `round(2.5)` gives 2. Use `Decimal(x).quantize(Decimal(1), ROUND_HALF_UP)`.
- TypeScript, Java, Kotlin, C#, PHP, Rust, C++, Go: `-7 % 3` gives -1. In the port, `-7 % 3` gives 2. Use `abs(a) % abs(b)`, negated when `a` is negative.
- Java, Kotlin, C#, Rust, C++, Go: `7 / 2` gives 3. In the port, `7 / 2` gives 3.5. Use `abs(a) // abs(b)`, negated when the signs differ.
- TypeScript, Java, Kotlin, C#, PHP, Rust, C++, Dart, Go: `Math.trunc(-7 / 2)` gives -3. In the port, `-7 // 2` gives -4. Use `abs(a) // abs(b)`, negated when the signs differ.
- TypeScript, Java, Kotlin, C#, Dart: `"é😀".length` gives 3. In the port, `len("é😀")` gives 2. Use `len(s.encode("utf-16-le")) // 2`.
- TypeScript, C#, PHP, Rust: `String(1.0)` gives 1. In the port, `str(1.0)` gives 1.0. Use `str(int(x))` for a whole number below 1e14.
