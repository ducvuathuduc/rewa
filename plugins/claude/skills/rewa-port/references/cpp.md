# Ports to C++

Originals: TypeScript, JavaScript, Python, Java, Kotlin, C#, PHP, Ruby, Rust, Dart, Go. The port needs `c++` on this computer.

```sh
rewa plan --pair "<original language>->cpp" --repo <original>
rewa gate --repo <original> --port-dir <port> --approve
```

## How the port must look

- Declare the public functions in a header (.hpp) and define them in a .cpp file, or write one .cpp file. REWA compiles them as C++23 or C++20.
- Throw where the original throws, with exactly the same message: std::invalid_argument, std::out_of_range, std::runtime_error, or a std::exception class named like the original error.
- Objects are plain structs with the original names, std::optional for what may be missing, and enum class for fixed texts. A value of several types is a std::variant.
- An argument the original changes in place is a non-const reference. Signed overflow, an index out of bounds and a crash fail the check.

## Types

Text `std::string`. Whole number `std::int64_t`. Number `double`. True or false `bool`. Decimal `std::string`. Bytes `std::vector<std::uint8_t>`. Date `std::chrono::system_clock::time_point`. List `std::vector<T>`. Set `std::set<T>`. Map `std::map<K, V>`. No value `void`.

## Errors

`runtime_error` for Error, RuntimeError, Exception. `invalid_argument` for RangeError, TypeError, SyntaxError. `out_of_range` for OverflowError, IndexError, KeyError. `domain_error` for ZeroDivisionError, DivideByZeroException, DivisionByZeroError. `logic_error` for NotImplementedError, UnsupportedOperationException, NotSupportedException.

## Measured differences

Each line was run in both languages. `rewa plan` prints the lines for the calls in your source.

- TypeScript, Java, Kotlin: `Math.round(-2.5)` gives -2. In the port, `std::round(-2.5)` gives -3. Use `std::floor(x)`, plus 1 when the rest is at least 0.5, then `std::copysign(r, x)`.
- Python, Ruby, Dart: `-7 % 3` gives 2. In the port, `-7 % 3` gives -1. Use `((a % b) + b) % b`.
- TypeScript, Python, PHP, Dart: `7 / 2` gives 3.5. In the port, `7 / 2` gives 3. Use `static_cast<double>(a) / b`.
- TypeScript, Java, Kotlin, C#, Dart: `"é😀".length` gives 3. In the port, `std::string("é😀").size()` gives 6. Use the number of bytes with `(c & 0xC0) != 0x80`, plus those from 0xF0.
- Python, Java, Kotlin, Ruby, Dart: `str(1.0)` gives 1.0. In the port, `std::to_string(1.0)` gives 1.000000. Use `std::to_chars` with `std::chars_format::fixed` from 1e-3 to 1e7, plus `.0` for a whole number.
- Java, Kotlin, C#, Dart: `Double.parseDouble("1_000")` gives an error. In the port, `std::stod("1_000")` gives 1. Use `std::stod(s, &end)`, then throw when it leaves more than white space.
