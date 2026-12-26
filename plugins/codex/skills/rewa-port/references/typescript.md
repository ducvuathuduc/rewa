# Ports to TypeScript

Originals: JavaScript, Python, Java, Kotlin, C#, PHP, Ruby, Rust, C++, Dart, Go. The port needs `node` and `tsc` on this computer.

```sh
rewa plan --pair "<original language>->typescript" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write each module at the same relative path as the original with a .ts extension, or as <name>.ts at the root of the port directory.
- Throw an Error whose name and message equal the original's.
- Use bigint for an integer that can exceed 2^53 (Python int, Java long) and number for a 32-bit one.

## Types

Text `string`. Whole number `number/bigint`. Number `number`. True or false `boolean`. Decimal `string`. Bytes `Uint8Array`. Date `Date`. List `T[]`. Set `Set<T>`. Map `Map<K, V>`. No value `null`.

## Errors

`RangeError` for ValueError, ZeroDivisionError, IllegalArgumentException. `Error` for RuntimeException, Exception, IllegalStateException. `TypeError` for ClassCastException, NullPointerException, ArgumentNullException. `SyntaxError` for DateTimeParseException, ParseException, JsonException.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- PHP, Ruby, Rust, C++, Dart, Go: `round(-2.5)` gives -3. In the port, `Math.round(-2.5)` gives -2. Use `Math.sign(x) * Math.round(Math.abs(x))`.
- Python, Ruby, Dart: `-7 % 3` gives 2. In the port, `-7 % 3` gives -1. Use `((a % b) + b) % b`.
- Java, Kotlin, C#, Rust, C++, Go: `7 / 2` gives 3. In the port, `7 / 2` gives 3.5. Use `Math.trunc(a / b)`.
- PHP, Rust, C++, Go: `strlen("é😀")` gives 6. In the port, `"é😀".length` gives 3. Use `Buffer.byteLength(s)`.
- Python, Java, Kotlin, Ruby, Dart: `str(1.0)` gives 1.0. In the port, `String(1.0)` gives 1. Use `x.toFixed(1)` for a whole number below 1e7.
- Python, Java, Kotlin, C#, PHP, Ruby, Rust, C++, Dart, Go: `sorted([10, 9, 1])` gives 1, 9, 10. In the port, `[10, 9, 1].sort()` gives 1, 10, 9. Use `xs.sort((a, b) => a - b)`.
