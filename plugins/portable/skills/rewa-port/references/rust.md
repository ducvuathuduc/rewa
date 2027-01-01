# Ports to Rust

Originals: TypeScript, Python, JavaScript, Java, Kotlin, C#, PHP, Ruby, C++, Dart, Go. The port needs `rustc` on this computer.

```sh
rewa plan --pair "<original language>->rust" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write a Cargo library (src/lib.rs with top-level pub fn) or one port.rs. Crates listed under [dependencies] are built with Cargo.
- When the original can throw, return Result<T, (&'static str, String)> with the error name and the exact message. An error enum of your own works too, when its variants carry those names. A panic fails the check.
- Borrowed parameters (&str, &[T], Option<&T>), narrower integers and impl AsRef<str> are accepted. An argument the original changes in place is &mut.
- Objects are structs with the original names in snake_case, and Option for what may be missing. A value of several types is an enum with one variant per type.
- A field that can be missing and also null is an Option. Take Option<Option<T>> when the original tells the two apart: None is missing, Some(None) is null.
- A class is a struct with `pub fn new`. Each getter and each public field of the original is a method with `&self`, or a public field of the struct. A `new` that can fail returns a Result.

## Types

Text `String`. Whole number `i64`. Number `f64`. True or false `bool`. Decimal `String`. Bytes `Vec<u8>`. Date `std::time::SystemTime`. List `Vec<T>`. Set `HashSet<T>`. Map `HashMap<K, V>`. No value `()`.

## Errors

`ValueError` for RangeError, IllegalArgumentException, NumberFormatException. `Error` for RuntimeError, Exception, RuntimeException. `RangeError` for OverflowError, IndexOutOfBoundsException, ArithmeticException. `TypeError` for AttributeError, ClassCastException, NullPointerException. `IndexError` for ArrayIndexOutOfBoundsException, StringIndexOutOfBoundsException, IndexOutOfRangeException. `KeyError` for NoSuchElementException, KeyNotFoundException, ErrKey. `SyntaxError` for DateTimeParseException, ParseException, JsonException. `NotImplementedError` for UnsupportedOperationException, NotSupportedException, NotImplementedException. `ZeroDivisionError` for DivideByZeroException, DivisionByZeroError, ArithmeticError.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- TypeScript, Java, Kotlin: `Math.round(-2.5)` gives -2. In the port, `(-2.5_f64).round()` gives -3. Use `x.floor()`, plus 1 when the rest is at least 0.5, then `r.copysign(x)`.
- Python, Ruby, Dart: `-7 % 3` gives 2. In the port, `-7 % 3` gives -1. Use `a.rem_euclid(b)` when `b` is positive.
- TypeScript, Python, PHP, Dart: `7 / 2` gives 3.5. In the port, `7 / 2` gives 3. Use `a as f64 / b as f64`.
- TypeScript, Java, Kotlin, C#, Dart: `"é😀".length` gives 3. In the port, `"é😀".len()` gives 6. Use `s.encode_utf16().count()`.
- Python, Java, Kotlin, Ruby, Dart: `str(1.0)` gives 1.0. In the port, `1.0_f64.to_string()` gives 1. Use `format!("{x:?}")` for a whole number below 1e7.
- Python, Java, Kotlin, C#, C++, Dart: `float(" 12 ")` gives 12. In the port, `" 12 ".parse::<f64>()` gives an error. Use `s.trim().parse()`.
