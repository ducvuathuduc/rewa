# Ports to Java

Originals: TypeScript, JavaScript, Python, Kotlin, C#, PHP, Ruby, Rust, C++, Dart, Go. The port needs `javac` on this computer.

```sh
rewa plan --pair "<original language>->java" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write public static methods in public classes, in the usual folder layout or in one folder. REWA compiles the .java files with javac; jars go in lib/ or REWA_CLASSPATH.
- Throw an exception where the original throws, with exactly the same message. IllegalArgumentException, IllegalStateException or a class named like the original error all count.
- Objects may be records with the original property names, or Map<String, Object>. Return null where the original gives undefined or null.

## Types

Text `String`. Whole number `long`. Number `double`. True or false `boolean`. Decimal `BigDecimal`. Bytes `byte[]`. Date `Instant`. List `List<T>`. Set `Set<T>`. Map `Map<K, V>`. No value `void`.

## Errors

`RuntimeException` for Error, RuntimeError, Exception. `IllegalArgumentException` for RangeError, TypeError, SyntaxError. `IndexOutOfBoundsException` for IndexError, ArrayIndexOutOfBoundsException, StringIndexOutOfBoundsException. `NoSuchElementException` for KeyError, KeyNotFoundException, NotFoundError. `ArithmeticException` for ZeroDivisionError, DivideByZeroException, DivisionByZeroError. `UnsupportedOperationException` for NotImplementedError, NotSupportedException, NotImplementedException.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- PHP, Ruby, Rust, C++, Dart, Go: `round(-2.5)` gives -3. In the port, `Math.round(-2.5)` gives -2. Use `new BigDecimal(x).setScale(0, RoundingMode.HALF_UP)`.
- Python, Ruby, Dart: `-7 % 3` gives 2. In the port, `-7 % 3` gives -1. Use `Math.floorMod(a, b)`.
- TypeScript, Python, PHP, Dart: `7 / 2` gives 3.5. In the port, `7 / 2` gives 3. Use `(double) a / b`.
- PHP, Rust, C++, Go: `strlen("é😀")` gives 6. In the port, `"é😀".length()` gives 3. Use `s.getBytes(UTF_8).length`.
- TypeScript, C#, PHP, Rust: `String(1.0)` gives 1. In the port, `String.valueOf(1.0)` gives 1.0. Use `String.valueOf((long) x)` for a whole number below 1e14.
- TypeScript, Python, Kotlin, C#, Ruby, Rust, C++, Dart, Go: `"ab".slice(0, 1) == "a"` gives true. In the port, `"ab".substring(0, 1) == "a"` gives false. Use `a.equals(b)`.
