# Ports to Go

Originals: TypeScript, Python, JavaScript, Java, Kotlin, C#, PHP, Ruby, Rust, C++, Dart. The port needs `go` on this computer.

```sh
rewa plan --pair "<original language>->go" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Put go.mod and an importable package at the root of the port directory. Standard library only.
- When the original can throw, return (T, error). The message must equal the original message.
- For an error name other than Error, declare var ErrRange = errors.New("...") at top level and panic(ErrRange) for RangeError, ErrType for TypeError. An error class of the program is a type of the same name with an Error method.
- Pass a missing or null argument as a nil pointer, slice, map or interface.
- If the original reads the clock or randomness, declare var Now = time.Now or var Rand *rand.Rand and use them.
- Write float64(x * y) around a product that you add to or subtract from. On ARM processors, such as those of a Mac, Go joins both steps, and the last digit can differ.

## Types

Text `string`. Whole number `int64`. Number `float64`. True or false `bool`. Decimal `string`. Bytes `[]byte`. Date `time.Time`. List `[]T`. Set `map[T]struct{}`. Map `map[K]V`. No value `nil`.

## Errors

`panic ErrRange` for RangeError. `panic ErrType` for TypeError. `error` for Error, RuntimeException, Exception. `ErrValue` for ValueError, RangeError, IllegalArgumentException. `ErrType` for TypeError, ClassCastException, NullPointerException. `ErrKey` for KeyError, NoSuchElementException, KeyNotFoundException. `panic ErrDivByZero` for ZeroDivisionError. `ErrSyntax` for SyntaxError, DateTimeParseException, ParseException. `ErrRange` for IndexOutOfBoundsException, ArithmeticException, ArgumentOutOfRangeException. `ErrIndex` for ArrayIndexOutOfBoundsException, StringIndexOutOfBoundsException, IndexOutOfRangeException. `ErrUnsupported` for UnsupportedOperationException, NotSupportedException, NotImplementedException. `ErrDivByZero` for DivideByZeroException, DivisionByZeroError, ArithmeticError.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- TypeScript, Java, Kotlin: `Math.round(-2.5)` gives -2. In the port, `math.Round(-2.5)` gives -3. Use `math.Floor(x)`, plus 1 when the rest is at least 0.5, then `math.Copysign(r, x)`.
- Python, Ruby, Dart: `-7 % 3` gives 2. In the port, `-7 % 3` gives -1. Use `((a % b) + b) % b`.
- TypeScript, Python, PHP, Dart: `7 / 2` gives 3.5. In the port, `7 / 2` gives 3. Use `float64(a) / float64(b)`.
- TypeScript, Java, Kotlin, C#, Dart: `"é😀".length` gives 3. In the port, `len("é😀")` gives 6. Use `len(utf16.Encode([]rune(s)))`.
- Python, Java, Kotlin, Ruby, Dart: `str(1.0)` gives 1.0. In the port, `fmt.Sprint(1.0)` gives 1. Use `strconv.FormatFloat(x, 'f', 1, 64)` for a whole number below 1e7.
- Python, Java, Kotlin, C#, C++, Dart: `float(" 12 ")` gives 12. In the port, `strconv.ParseFloat(" 12 ", 64)` gives an error. Use `strings.TrimSpace` first.
