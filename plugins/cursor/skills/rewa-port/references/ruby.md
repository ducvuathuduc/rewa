# Ports to Ruby

Originals: TypeScript, JavaScript, Python, Java, Kotlin, C#, PHP, Rust, C++, Dart, Go. The port needs `ruby` on this computer.

```sh
rewa plan --pair "<original language>->ruby" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write module functions, class methods or top-level methods. YARD tags (@param values [Array<Float>], @return [Float, nil]) tell REWA the types.
- Raise an error where the original throws, with exactly the same message. ArgumentError, RuntimeError or a class named like the original error all count.
- A record arrives as a Hash with symbol keys and a dictionary with string keys. Return a Hash, a Struct or a Data; nil stands for undefined and null.
- A whole number arrives as an Integer unless the tag says Float: use fdiv or to_f before a division.

## Types

Text `String`. Whole number `Integer`. Number `Float`. True or false `Boolean`. Decimal `BigDecimal`. Bytes `String`. Date `Time`. List `Array<T>`. Set `Set<T>`. Map `Hash{K => V}`. No value `nil`.

## Errors

`RuntimeError` for Error, Exception, RuntimeException. `ArgumentError` for RangeError, SyntaxError, ValueError. `RangeError` for OverflowError, IndexOutOfBoundsException, ArithmeticException. `TypeError` for AttributeError, ClassCastException, NullPointerException. `IndexError` for ArrayIndexOutOfBoundsException, StringIndexOutOfBoundsException, IndexOutOfRangeException. `KeyError` for NoSuchElementException, KeyNotFoundException, NotFoundError. `NotImplementedError` for UnsupportedOperationException, NotSupportedException, NotImplementedException. `ZeroDivisionError` for DivideByZeroException, DivisionByZeroError, ArithmeticError.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- TypeScript, Java, Kotlin: `Math.round(-2.5)` gives -2. In the port, `-2.5.round` gives -3. Use `x.floor`, plus 1 when the rest is at least 0.5.
- TypeScript, Java, Kotlin, C#, PHP, Rust, C++, Go: `-7 % 3` gives -1. In the port, `-7 % 3` gives 2. Use `a.remainder(b)`.
- Java, Kotlin, C#, Rust, C++, Go: `-7 / 2` gives -3. In the port, `-7 / 2` gives -4. Use `a.abs / b.abs`, negated when the signs differ.
- TypeScript, Java, Kotlin, C#, Dart: `"é😀".length` gives 3. In the port, `"é😀".length` gives 2. Use `s.encode("UTF-16LE").bytesize / 2`.
- TypeScript, C#, PHP, Rust: `String(1.0)` gives 1. In the port, `1.0.to_s` gives 1.0. Use `x.to_i.to_s` for a whole number below 1e14.
- Python, Java, Kotlin, C#, Rust, C++, Dart, Go: `float("")` gives an error. In the port, `"".to_f` gives 0. Use `Float(s)`.
