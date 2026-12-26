# Ports to Kotlin

Originals: TypeScript, JavaScript, Python, Java, C#, PHP, Ruby, Rust, C++, Dart, Go. The port needs `javac` on this computer.

```sh
rewa plan --pair "<original language>->kotlin" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write public top-level functions, or functions of an object. REWA compiles the .kt files with kotlinc; jars go in lib/ or REWA_CLASSPATH.
- Throw an exception where the original throws, with exactly the same message. IllegalArgumentException, IllegalStateException or a class named like the original error all count.
- Objects are data classes with the original property names. A list the original changes in place is a MutableList. Return null where the original gives undefined or null.

## Types

Text `String`. Whole number `Long`. Number `Double`. True or false `Boolean`. Decimal `BigDecimal`. Bytes `ByteArray`. Date `Instant`. List `List<T>`. Set `Set<T>`. Map `Map<K, V>`. No value `Unit`.

## Errors

`RuntimeException` for Error, RuntimeError, Exception. `IllegalArgumentException` for RangeError, TypeError, SyntaxError. `IndexOutOfBoundsException` for IndexError, ArrayIndexOutOfBoundsException, StringIndexOutOfBoundsException. `NoSuchElementException` for KeyError, KeyNotFoundException, NotFoundError. `ArithmeticException` for ZeroDivisionError, DivideByZeroException, DivisionByZeroError. `UnsupportedOperationException` for NotImplementedError, NotSupportedException, NotImplementedException.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- PHP, Ruby, Rust, C++, Dart, Go: `round(-2.5)` gives -3. In the port, `(-2.5).roundToLong()` gives -2. Use `BigDecimal(x).setScale(0, RoundingMode.HALF_UP)`.
- Python, Ruby, Dart: `-7 % 3` gives 2. In the port, `-7 % 3` gives -1. Use `a.mod(b)`.
- TypeScript, Python, PHP, Dart: `7 / 2` gives 3.5. In the port, `7 / 2` gives 3. Use `a.toDouble() / b`.
- PHP, Rust, C++, Go: `strlen("é😀")` gives 6. In the port, `"é😀".length` gives 3. Use `s.encodeToByteArray().size`.
- TypeScript, C#, PHP, Rust: `String(1.0)` gives 1. In the port, `1.0.toString()` gives 1.0. Use `x.toLong().toString()` for a whole number below 1e14.
- TypeScript, PHP, Ruby: `Number("")` gives 0. In the port, `"".toDouble()` gives an error. Use `if (s.isBlank()) 0.0 else s.toDouble()`.
