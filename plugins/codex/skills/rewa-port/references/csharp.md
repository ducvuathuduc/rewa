# Ports to C#

Originals: TypeScript, JavaScript, Python, Java, Kotlin, PHP, Ruby, Rust, C++, Dart, Go. The port needs `dotnet` on this computer.

```sh
rewa plan --pair "<original language>->csharp" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Write public static methods in public static classes. REWA compiles the .cs files; a .csproj is only needed for its PackageReference items.
- Throw an exception where the original throws, with exactly the same message: new ArgumentException(text), without a parameter name, because .NET adds that to the message. A class named like the original error also counts.
- Objects are records whose properties have the original names in PascalCase; [JsonPropertyName] sets another name. Return null where the original gives undefined or null.
- Compare and sort text with StringComparer.Ordinal, and format numbers with CultureInfo.InvariantCulture.

## Types

Text `string`. Whole number `long`. Number `double`. True or false `bool`. Decimal `decimal`. Bytes `byte[]`. Date `DateTimeOffset`. List `List<T>`. Set `HashSet<T>`. Map `Dictionary<K, V>`. No value `void`.

## Errors

`Exception` for Error, RuntimeError, RuntimeException. `ArgumentException` for RangeError, TypeError, ValueError. `FormatException` for SyntaxError, DateTimeParseException, ParseException. `ArgumentOutOfRangeException` for OverflowError, IndexError, IndexOutOfBoundsException. `KeyNotFoundException` for KeyError, NoSuchElementException, NotFoundError. `DivideByZeroException` for ZeroDivisionError, DivisionByZeroError, ArithmeticError. `NotSupportedException` for NotImplementedError, UnsupportedOperationException, BadMethodCallException.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- PHP, Ruby, Rust, C++, Dart, Go: `round(2.5)` gives 3. In the port, `Math.Round(2.5)` gives 2. Use `Math.Round(x, MidpointRounding.AwayFromZero)`.
- Python, Ruby, Dart: `-7 % 3` gives 2. In the port, `-7 % 3` gives -1. Use `((a % b) + b) % b`.
- TypeScript, Python, PHP, Dart: `7 / 2` gives 3.5. In the port, `7 / 2` gives 3. Use `(double)a / b`.
- PHP, Rust, C++, Go: `strlen("é😀")` gives 6. In the port, `"é😀".Length` gives 3. Use `Encoding.UTF8.GetByteCount(s)`.
- Python, Java, Kotlin, Ruby, Dart: `str(1.0)` gives 1.0. In the port, `1.0.ToString()` gives 1. Use `x.ToString("F1")` for a whole number below 1e7.
- TypeScript, PHP, Ruby: `Number("")` gives 0. In the port, `double.Parse("")` gives an error. Use `string.IsNullOrWhiteSpace(s) ? 0 : double.Parse(s)`.
