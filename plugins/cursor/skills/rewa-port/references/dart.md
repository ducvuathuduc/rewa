# Ports to Dart

Originals: TypeScript, JavaScript, Python, Java, Kotlin, C#, PHP, Ruby, Rust, C++, Go. The port needs `dart` on this computer.

```sh
rewa plan --pair "<original language>->dart" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write top-level functions, or static methods of a class, in lib/ or in one folder. A package needs the .dart_tool folder that dart pub get makes.
- Throw where the original throws, with exactly the same message: ArgumentError, RangeError, FormatException or StateError. An Exception class named like the original error also counts.
- Objects are classes with public final fields and a constructor that takes them, or records with named fields. Keep the original names. Return null for undefined.
- 1.0.toString() is '1.0' where JavaScript prints 1, List.sort is not stable, and int wraps at 64 bits.

## Types

Text `String`. Whole number `int`. Number `double`. True or false `bool`. Decimal `String`. Bytes `Uint8List`. Date `DateTime`. List `List<T>`. Set `Set<T>`. Map `Map<K, V>`. No value `void`.

## Errors

`Exception` for Error, RuntimeError, RuntimeException. `ArgumentError` for RangeError, ValueError, KeyError. `FormatException` for SyntaxError, DateTimeParseException, ParseException. `RangeError` for OverflowError, IndexError, IndexOutOfBoundsException. `TypeError` for AttributeError, ClassCastException, NullPointerException. `IntegerDivisionByZeroException` for ZeroDivisionError, DivideByZeroException, DivisionByZeroError. `UnsupportedError` for NotImplementedError, UnsupportedOperationException, NotSupportedException.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- TypeScript, Java, Kotlin: `Math.round(-2.5)` gives -2. In the port, `(-2.5).round()` gives -3. Use `x.floor()`, plus 1 when the rest is at least 0.5.
- TypeScript, Java, Kotlin, C#, PHP, Rust, C++, Go: `-7 % 3` gives -1. In the port, `-7 % 3` gives 2. Use `a.remainder(b)`.
- Java, Kotlin, C#, Rust, C++, Go: `7 / 2` gives 3. In the port, `7 / 2` gives 3.5. Use `a ~/ b`.
- PHP, Rust, C++, Go: `strlen("é😀")` gives 6. In the port, `"é😀".length` gives 3. Use `utf8.encode(s).length`.
- C#, PHP, Rust: `1.0.ToString()` gives 1. In the port, `1.0.toString()` gives 1.0. Use `x.toStringAsFixed(0)` for a whole number below 1e14.
- Java, Kotlin, C#: `Integer.MAX_VALUE + 1` gives -2147483648. In the port, `2147483647 + 1` gives 2147483648. Use `x.toSigned(32)`.
