# Ports to PHP

Originals: TypeScript, JavaScript, Python, Java, Kotlin, C#, Ruby, Rust, C++, Dart, Go. The port needs `php` on this computer.

```sh
rewa plan --pair "<original language>->php" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write functions, or public static methods of a class, one class per file. A docblock says what an array holds: @param list<float> $values, @return array{start: int, end: int}.
- Throw an exception where the original throws, with exactly the same message. An SPL exception or a class named like the original error counts.
- Objects are arrays with the original keys, or classes with public properties. An array the original changes in place is a parameter by reference: array &$items.
- Use mb_ functions or preg with /u for text, and strict comparison (===) everywhere.

## Types

Text `string`. Whole number `int`. Number `float`. True or false `bool`. Decimal `string`. Bytes `string`. Date `\DateTimeImmutable`. List `array`. Set `array`. Map `array`. No value `void`.

## Errors

`RuntimeException` for Error, RuntimeError, Exception. `InvalidArgumentException` for RangeError, SyntaxError, ValueError. `RangeException` for OverflowError, IndexOutOfBoundsException, ArithmeticException. `TypeError` for AttributeError, ClassCastException, NullPointerException. `OutOfBoundsException` for IndexError, KeyError, ArrayIndexOutOfBoundsException. `DivisionByZeroError` for ZeroDivisionError, DivideByZeroException, DivideByZeroError. `BadMethodCallException` for NotImplementedError, UnsupportedOperationException, NotSupportedException.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- TypeScript, Java, Kotlin: `Math.round(-2.5)` gives -2. In the port, `round(-2.5)` gives -3. Use `floor($x)`, plus 1 when the rest is at least 0.5, and -0.0 when that is 0 for a negative `$x`.
- Python, Ruby, Dart: `-7 % 3` gives 2. In the port, `-7 % 3` gives -1. Use `(($a % $b) + $b) % $b`.
- Java, Kotlin, C#, Rust, C++, Go: `7 / 2` gives 3. In the port, `7 / 2` gives 3.5. Use `intdiv($a, $b)`.
- TypeScript, Java, Kotlin, C#, Dart: `"é😀".length` gives 3. In the port, `strlen("é😀")` gives 6. Use `strlen(mb_convert_encoding($s, "UTF-16LE", "UTF-8")) / 2`.
- Python, Java, Kotlin, Ruby, Dart: `str(1.0)` gives 1.0. In the port, `(string)1.0` gives 1. Use `number_format($x, 1, ".", "")` for a whole number below 1e7.
- TypeScript, Python, Java, Kotlin, C#, Ruby, Rust, C++, Dart, Go: `"1e3" == "1000"` gives false. In the port, `"1e3" == "1000"` gives true. Use `===`.
