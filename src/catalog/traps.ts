// Calls that look the same in two languages and give different results.
//
// Every expression was run in its own language, and `scripts/catalog-traps.ts`
// runs the whole table again: add no line that it cannot check. A trap is a
// record per language, so one row serves that language as original and as port.

/** The expression as a text prints it, its result, and the expression to run when the printed one is not enough. */
export type Run = readonly [code: string, gives: string, run?: string];

export interface Row {
  /** Finds the construct in a source text; `\1` is a name declared with the right type, for a call that almost any file has. Without it the row is only used for a port. */
  readonly find?: RegExp;
  /** The same inputs in the same order for every language. */
  readonly runs: readonly Run[];
  /** What a port writes to get the result in the key (one result, or all of the original's joined with `|`), and a run that proves it. */
  readonly use?: Readonly<Record<string, readonly [text: string, run: string]>>;
}

/** One topic: a row per language id. JavaScript uses the `typescript` row. */
export type Trap = Readonly<Record<string, Row>>;

const MOD = /[\w)\]]\s*%=?\s*[\w($]/;
/** Go and C++ write `%d` in texts, so for them only before the first text of a line. */
const MOD_BEFORE_TEXT = /^[^"\n]*[\w)\]]\s*%=?\s*[\w(]/m;
const DIVIDE = /[\w)\]]\s+\/\s+[\w($]/;
const REST = "plus 1 when the rest is at least 0.5";

/** Most important first: `trapsFor` cuts the list. */
export const TRAPS: readonly Trap[] = [
  {
    typescript: {
      find: /\bMath\.round\(/,
      runs: [["Math.round(2.5)", "3"], ["Math.round(-2.5)", "-2"]],
      use: {
        "2|-2": ["`Math.round(x)`, minus 1 when it is odd and `x % 1` is a half", "((x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r; })(2.5)"],
        "3|-3": ["`Math.sign(x) * Math.round(Math.abs(x))`", "Math.sign(-2.5) * Math.round(Math.abs(-2.5))"],
      },
    },
    python: {
      find: /\bround\(/,
      runs: [["round(2.5)", "2"], ["round(-2.5)", "-2"]],
      use: {
        "3|-2": [`\`math.floor(x)\`, ${REST}`, "math.floor(2.5) + (2.5 - math.floor(2.5) >= 0.5)"],
        "3|-3": ["`Decimal(x).quantize(Decimal(1), ROUND_HALF_UP)`", "decimal.Decimal(2.5).quantize(decimal.Decimal(1), decimal.ROUND_HALF_UP)"],
      },
    },
    java: {
      find: /\bMath\.round\(/,
      runs: [["Math.round(2.5)", "3"], ["Math.round(-2.5)", "-2"]],
      use: {
        "2|-2": ["`Math.rint(x)`", "(long) Math.rint(2.5)"],
        "3|-3": ["`new BigDecimal(x).setScale(0, RoundingMode.HALF_UP)`", "new BigDecimal(-2.5).setScale(0, RoundingMode.HALF_UP)"],
      },
    },
    kotlin: {
      find: /\.roundTo(?:Int|Long)\(/,
      runs: [["2.5.roundToLong()", "3"], ["(-2.5).roundToLong()", "-2"]],
      use: {
        "2|-2": ["`kotlin.math.round(x)`", "round(2.5).toLong()"],
        "3|-3": ["`BigDecimal(x).setScale(0, RoundingMode.HALF_UP)`", "BigDecimal(-2.5).setScale(0, RoundingMode.HALF_UP)"],
      },
    },
    csharp: {
      find: /\bMath\.Round\(/,
      runs: [["Math.Round(2.5)", "2"], ["Math.Round(-2.5)", "-2"]],
      use: {
        "3|-2": [`\`Math.Floor(x)\`, ${REST}, then \`Math.CopySign(r, x)\``, "Math.CopySign(Math.Floor(2.5) + (2.5 - Math.Floor(2.5) >= 0.5 ? 1 : 0), 2.5)"],
        "3|-3": ["`Math.Round(x, MidpointRounding.AwayFromZero)`", "Math.Round(2.5, MidpointRounding.AwayFromZero)"],
      },
    },
    php: {
      find: /\bround\(/,
      runs: [["round(2.5)", "3"], ["round(-2.5)", "-3"]],
      use: {
        "2|-2": ["`round($x, 0, PHP_ROUND_HALF_EVEN)`", "round(2.5, 0, PHP_ROUND_HALF_EVEN)"],
        "3|-2": [`\`floor($x)\`, ${REST}, and -0.0 when that is 0 for a negative \`$x\``, "floor(-2.5) + (-2.5 - floor(-2.5) >= 0.5 ? 1 : 0)"],
      },
    },
    ruby: {
      find: /\.round\b/,
      runs: [["2.5.round", "3"], ["-2.5.round", "-3"]],
      use: {
        "2|-2": ["`x.round(half: :even)`", "2.5.round(half: :even)"],
        "3|-2": [`\`x.floor\`, ${REST}`, "-2.5.floor + (-2.5 - -2.5.floor >= 0.5 ? 1 : 0)"],
      },
    },
    go: {
      find: /\bmath\.Round\(/,
      runs: [["math.Round(2.5)", "3"], ["math.Round(-2.5)", "-3"]],
      use: {
        "2|-2": ["`math.RoundToEven(x)`", "math.RoundToEven(2.5)"],
        "3|-2": [`\`math.Floor(x)\`, ${REST}, then \`math.Copysign(r, x)\``, "func() float64 { f := math.Floor(-2.5); if -2.5-f >= 0.5 { f++ }; return math.Copysign(f, -2.5) }()"],
      },
    },
    rust: {
      find: /\.round\(\)/,
      runs: [["2.5_f64.round()", "3"], ["(-2.5_f64).round()", "-3"]],
      use: {
        "2|-2": ["`x.round_ties_even()`", "2.5_f64.round_ties_even()"],
        "3|-2": [`\`x.floor()\`, ${REST}, then \`r.copysign(x)\``, "{ let x = -2.5_f64; let f = x.floor(); (if x - f >= 0.5 { f + 1.0 } else { f }).copysign(x) }"],
      },
    },
    cpp: {
      find: /\b(?:ll?)?round\(/,
      runs: [["std::round(2.5)", "3"], ["std::round(-2.5)", "-3"]],
      use: {
        "2|-2": ["`std::nearbyint(x)`", "std::nearbyint(2.5)"],
        "3|-2": [`\`std::floor(x)\`, ${REST}, then \`std::copysign(r, x)\``, "std::copysign(std::floor(-2.5) + (-2.5 - std::floor(-2.5) >= 0.5), -2.5)"],
      },
    },
    dart: {
      find: /\.round(?:ToDouble)?\(\)/,
      runs: [["2.5.round()", "3"], ["(-2.5).round()", "-3"]],
      use: {
        "2|-2": ["`x.round()`, minus its `sign` when it is odd and `x % 1` is a half", "((double x) { final r = x.round(); return r.isOdd && x % 1 == 0.5 ? r - r.sign : r; })(2.5)"],
        "3|-2": [`\`x.floor()\`, ${REST}`, "(-2.5).floor() + (-2.5 - (-2.5).floor() >= 0.5 ? 1 : 0)"],
      },
    },
  },
  {
    typescript: { find: MOD, runs: [["-7 % 3", "-1"]], use: { "2": ["`((a % b) + b) % b`", "((-7 % 3) + 3) % 3"] } },
    python: { find: MOD, runs: [["-7 % 3", "2"]], use: { "-1": ["`abs(a) % abs(b)`, negated when `a` is negative", "-(abs(-7) % abs(3))"] } },
    java: { find: MOD, runs: [["-7 % 3", "-1"]], use: { "2": ["`Math.floorMod(a, b)`", "Math.floorMod(-7, 3)"] } },
    kotlin: { find: MOD, runs: [["-7 % 3", "-1"]], use: { "2": ["`a.mod(b)`", "(-7).mod(3)"] } },
    csharp: { find: MOD, runs: [["-7 % 3", "-1"]], use: { "2": ["`((a % b) + b) % b`", "((-7 % 3) + 3) % 3"] } },
    php: { find: MOD, runs: [["-7 % 3", "-1"]], use: { "2": ["`(($a % $b) + $b) % $b`", "((-7 % 3) + 3) % 3"] } },
    ruby: { find: MOD, runs: [["-7 % 3", "2"]], use: { "-1": ["`a.remainder(b)`", "-7.remainder(3)"] } },
    go: { find: MOD_BEFORE_TEXT, runs: [["-7 % 3", "-1"]], use: { "2": ["`((a % b) + b) % b`", "((-7 % 3) + 3) % 3"] } },
    rust: { find: MOD, runs: [["-7 % 3", "-1"]], use: { "2": ["`a.rem_euclid(b)` when `b` is positive", "(-7_i64).rem_euclid(3)"] } },
    cpp: { find: MOD_BEFORE_TEXT, runs: [["-7 % 3", "-1"]], use: { "2": ["`((a % b) + b) % b`", "((-7 % 3) + 3) % 3"] } },
    dart: { find: MOD, runs: [["-7 % 3", "2"]], use: { "-1": ["`a.remainder(b)`", "(-7).remainder(3)"] } },
  },
  {
    typescript: {
      find: DIVIDE,
      runs: [["7 / 2", "3.5"], ["-7 / 2", "-3.5"]],
      use: { "3|-3": ["`Math.trunc(a / b)`", "Math.trunc(7 / 2)"], "3|-4": ["`Math.floor(a / b)`", "Math.floor(7 / 2)"] },
    },
    python: {
      find: DIVIDE,
      runs: [["7 / 2", "3.5"], ["-7 / 2", "-3.5"]],
      use: { "3|-3": ["`abs(a) // abs(b)`, negated when the signs differ", "abs(7) // abs(2)"], "3|-4": ["`a // b`", "7 // 2"] },
    },
    java: {
      find: DIVIDE,
      runs: [["7 / 2", "3"], ["-7 / 2", "-3"]],
      use: { "3.5": ["`(double) a / b`", "(double) 7 / 2"], "-4": ["`Math.floorDiv(a, b)`", "Math.floorDiv(-7, 2)"] },
    },
    kotlin: {
      find: DIVIDE,
      runs: [["7 / 2", "3"], ["-7 / 2", "-3"]],
      use: { "3.5": ["`a.toDouble() / b`", "7.toDouble() / 2"], "-4": ["`a.floorDiv(b)`", "(-7).floorDiv(2)"] },
    },
    csharp: {
      find: DIVIDE,
      runs: [["7 / 2", "3"], ["-7 / 2", "-3"]],
      use: { "3.5": ["`(double)a / b`", "(double)7 / 2"], "-4": ["`(a - ((a % b) + b) % b) / b`", "(-7 - ((-7 % 2) + 2) % 2) / 2"] },
    },
    php: {
      find: DIVIDE,
      runs: [["7 / 2", "3.5"], ["-7 / 2", "-3.5"]],
      use: { "3|-3": ["`intdiv($a, $b)`", "intdiv(7, 2)"], "3|-4": ["`intdiv($a - (($a % $b) + $b) % $b, $b)`", "intdiv(7 - ((7 % 2) + 2) % 2, 2)"] },
    },
    ruby: {
      find: DIVIDE,
      runs: [["7 / 2", "3"], ["-7 / 2", "-4"]],
      use: { "3.5": ["`a.fdiv(b)`", "7.fdiv(2)"], "-3": ["`a.abs / b.abs`, negated when the signs differ", "-(-7.abs / 2.abs)"] },
    },
    go: {
      find: DIVIDE,
      runs: [["7 / 2", "3"], ["-7 / 2", "-3"]],
      use: { "3.5": ["`float64(a) / float64(b)`", "float64(7) / float64(2)"], "-4": ["`(a - ((a % b) + b) % b) / b`", "(-7 - ((-7 % 2) + 2) % 2) / 2"] },
    },
    rust: {
      find: DIVIDE,
      runs: [["7 / 2", "3"], ["-7 / 2", "-3"]],
      use: { "3.5": ["`a as f64 / b as f64`", "7 as f64 / 2 as f64"], "-4": ["`a.div_euclid(b)` when `b` is positive", "(-7_i64).div_euclid(2)"] },
    },
    cpp: {
      find: DIVIDE,
      runs: [["7 / 2", "3"], ["-7 / 2", "-3"]],
      use: { "3.5": ["`static_cast<double>(a) / b`", "static_cast<double>(7) / 2"], "-4": ["`(a - ((a % b) + b) % b) / b`", "(-7 - ((-7 % 2) + 2) % 2) / 2"] },
    },
    dart: {
      find: DIVIDE,
      runs: [["7 / 2", "3.5"], ["-7 / 2", "-3.5"]],
      use: { "3|-3": ["`a ~/ b`", "7 ~/ 2"], "3|-4": ["`(a - a % b) ~/ b` when `b` is positive", "(7 - 7 % 2) ~/ 2"] },
    },
  },
  {
    typescript: { find: /\bMath\.trunc\(/, runs: [["Math.trunc(-7 / 2)", "-3"]], use: { "-4": ["`Math.floor(a / b)`", "Math.floor(-7 / 2)"] } },
    python: { find: /[\w)\]]\s*\/\/=?\s*[\w(]/, runs: [["-7 // 2", "-4"]], use: { "-3": ["`abs(a) // abs(b)`, negated when the signs differ", "-(abs(-7) // abs(2))"] } },
    java: { find: DIVIDE, runs: [["-7 / 2", "-3"]], use: { "-4": ["`Math.floorDiv(a, b)`", "Math.floorDiv(-7, 2)"] } },
    kotlin: { find: DIVIDE, runs: [["-7 / 2", "-3"]], use: { "-4": ["`a.floorDiv(b)`", "(-7).floorDiv(2)"] } },
    csharp: { find: DIVIDE, runs: [["-7 / 2", "-3"]], use: { "-4": ["`(a - ((a % b) + b) % b) / b`", "(-7 - ((-7 % 2) + 2) % 2) / 2"] } },
    php: { find: /\bintdiv\(/, runs: [["intdiv(-7, 2)", "-3"]], use: { "-4": ["`intdiv($a - (($a % $b) + $b) % $b, $b)`", "intdiv(-7 - ((-7 % 2) + 2) % 2, 2)"] } },
    go: { find: DIVIDE, runs: [["-7 / 2", "-3"]], use: { "-4": ["`(a - ((a % b) + b) % b) / b`", "(-7 - ((-7 % 2) + 2) % 2) / 2"] } },
    rust: { find: DIVIDE, runs: [["-7 / 2", "-3"]], use: { "-4": ["`a.div_euclid(b)` when `b` is positive", "(-7_i64).div_euclid(2)"] } },
    cpp: { find: DIVIDE, runs: [["-7 / 2", "-3"]], use: { "-4": ["`(a - ((a % b) + b) % b) / b`", "(-7 - ((-7 % 2) + 2) % 2) / 2"] } },
    dart: { find: /~\//, runs: [["-7 ~/ 2", "-3"]], use: { "-4": ["`(a - a % b) ~/ b` when `b` is positive", "(-7 - -7 % 2) ~/ 2"] } },
  },
  {
    typescript: {
      find: /\.length\b|\.char(?:Code)?At\(/,
      runs: [['"é😀".length', "3"]],
      use: { "2": ["`[...s].length`", '[..."é😀"].length'], "6": ["`Buffer.byteLength(s)`", 'Buffer.byteLength("é😀")'] },
    },
    python: {
      find: /\blen\(/,
      runs: [['len("é😀")', "2"]],
      use: { "3": ['`len(s.encode("utf-16-le")) // 2`', 'len("é😀".encode("utf-16-le")) // 2'], "6": ["`len(s.encode())`", 'len("é😀".encode())'] },
    },
    java: {
      find: /\.length\(\)|\.charAt\(/,
      runs: [['"é😀".length()', "3"]],
      use: { "2": ["`s.codePointCount(0, s.length())`", '"é😀".codePointCount(0, 3)'], "6": ["`s.getBytes(UTF_8).length`", '"é😀".getBytes(StandardCharsets.UTF_8).length'] },
    },
    kotlin: {
      find: /\.length\b/,
      runs: [['"é😀".length', "3"]],
      use: { "2": ["`s.codePointCount(0, s.length)`", '"é😀".codePointCount(0, 3)'], "6": ["`s.encodeToByteArray().size`", '"é😀".encodeToByteArray().size'] },
    },
    csharp: {
      find: /\.Length\b/,
      runs: [['"é😀".Length', "3"]],
      use: { "2": ["`s.EnumerateRunes().Count()`", '"é😀".EnumerateRunes().Count()'], "6": ["`Encoding.UTF8.GetByteCount(s)`", 'Encoding.UTF8.GetByteCount("é😀")'] },
    },
    php: {
      find: /\bstrlen\(/,
      runs: [['strlen("é😀")', "6"]],
      use: {
        "2": ['`mb_strlen($s, "UTF-8")`', 'mb_strlen("é😀", "UTF-8")'],
        "3": ['`strlen(mb_convert_encoding($s, "UTF-16LE", "UTF-8")) / 2`', 'strlen(mb_convert_encoding("é😀", "UTF-16LE", "UTF-8")) / 2'],
      },
    },
    ruby: {
      find: /\.(?:length|size)\b/,
      runs: [['"é😀".length', "2"]],
      use: { "3": ['`s.encode("UTF-16LE").bytesize / 2`', '"é😀".encode("UTF-16LE").bytesize / 2'], "6": ["`s.bytesize`", '"é😀".bytesize'] },
    },
    go: {
      find: /\b(\w+)(?:, \w+)* string\b[^]{0,2000}?\blen\(\1\)/,
      runs: [['len("é😀")', "6"]],
      use: { "2": ["`utf8.RuneCountInString(s)`", 'utf8.RuneCountInString("é😀")'], "3": ["`len(utf16.Encode([]rune(s)))`", 'len(utf16.Encode([]rune("é😀")))'] },
    },
    rust: {
      find: /\b(\w+): (?:&(?:'\w+ )?)?(?:str|String)\b[^]{0,2000}?\b\1\.len\(\)/,
      runs: [['"é😀".len()', "6"]],
      use: { "2": ["`s.chars().count()`", '"é😀".chars().count()'], "3": ["`s.encode_utf16().count()`", '"é😀".encode_utf16().count()'] },
    },
    cpp: {
      find: /\bstring(?:_view)?[\s&]+(\w+)\b[^]{0,2000}?\b\1\.(?:size|length)\(\)/,
      runs: [['std::string("é😀").size()', "6"]],
      use: {
        "2": ["the number of bytes with `(c & 0xC0) != 0x80`", 'std::ranges::count_if(std::string("é😀"), [](char c) { return (c & 0xC0) != 0x80; })'],
        "3": ["the number of bytes with `(c & 0xC0) != 0x80`, plus those from 0xF0", '[] { int units = 0; for (const unsigned char c : std::string("é😀")) units += ((c & 0xC0) != 0x80) + (c >= 0xF0); return units; }()'],
      },
    },
    dart: {
      find: /\bString\??\s+(\w+)\b[^]{0,2000}?\b\1[!?]?\.length\b|\.codeUnit(?:At\(|s\b)/,
      runs: [['"é😀".length', "3"]],
      use: { "2": ["`s.runes.length`", '"é😀".runes.length'], "6": ["`utf8.encode(s).length`", 'utf8.encode("é😀").length'] },
    },
  },
  {
    typescript: {
      find: /\$\{|\bString\(|\.toString\(|\.join\(/,
      runs: [["String(1.0)", "1"], ["String(123456789.0)", "123456789"], ["String(1e21)", "1e+21"], ["String(1e-7)", "1e-7"], ["String(-0)", "0"]],
      use: { "1.0": ["`x.toFixed(1)` for a whole number below 1e7", "(1.0).toFixed(1)"] },
    },
    python: {
      find: /\bstr\(|\bf["']|\.format\(|\brepr\(/,
      runs: [["str(1.0)", "1.0"], ["str(123456789.0)", "123456789.0"], ["str(1e21)", "1e+21"], ["str(1e-7)", "1e-07"], ["str(-0.0)", "-0.0"]],
      use: {
        "1": ["`str(int(x))` for a whole number below 1e14", "str(int(1.0))"],
        "1|1.23456789e+08|1e+21|1e-07|-0": ["`str(int(x))` for a whole number below 1e6, and an exponent such as `1e+06` from there", "str(int(1.0))"],
      },
    },
    java: {
      find: /\bString\.valueOf\(|\.toString\(|" \+|\+ "/,
      runs: [["String.valueOf(1.0)", "1.0"], ["String.valueOf(123456789.0)", "1.23456789E8"], ["String.valueOf(1e21)", "1.0E21"], ["String.valueOf(1e-7)", "1.0E-7"], ["String.valueOf(-0.0)", "-0.0"]],
      use: {
        "1": ["`String.valueOf((long) x)` for a whole number below 1e14", "String.valueOf((long) 1.0)"],
        "1|1.23456789e+08|1e+21|1e-07|-0": ["`String.valueOf((long) x)` for a whole number below 1e6, and an exponent such as `1e+06` from there", "String.valueOf((long) 1.0)"],
      },
    },
    kotlin: {
      find: /\$\{|\$[a-z]|\.toString\(/,
      runs: [["1.0.toString()", "1.0"], ["123456789.0.toString()", "1.23456789E8"], ["1e21.toString()", "1.0E21"], ["1e-7.toString()", "1.0E-7"], ["(-0.0).toString()", "-0.0"]],
      use: {
        "1": ["`x.toLong().toString()` for a whole number below 1e14", "1.0.toLong().toString()"],
        "1|1.23456789e+08|1e+21|1e-07|-0": ["`x.toLong().toString()` for a whole number below 1e6, and an exponent such as `1e+06` from there", "1.0.toLong().toString()"],
      },
    },
    csharp: {
      find: /\$"|\.ToString\(|" \+|\+ "/,
      runs: [["1.0.ToString()", "1"], ["123456789.0.ToString()", "123456789"], ["1e21.ToString()", "1E+21"], ["1e-7.ToString()", "1E-07"], ["(-0.0).ToString()", "-0"]],
      use: { "1.0": ['`x.ToString("F1")` for a whole number below 1e7', '1.0.ToString("F1")'] },
    },
    php: {
      find: /\(string\)|\bstrval\(|["'] \.|\. ["']/,
      runs: [["(string)1.0", "1"], ["(string)123456789.0", "123456789"], ["(string)1e21", "1.0E+21"], ["(string)1e-7", "1.0E-7"], ["(string)-0.0", "-0"]],
      use: { "1.0": ['`number_format($x, 1, ".", "")` for a whole number below 1e7', 'number_format(1.0, 1, ".", "")'] },
    },
    ruby: {
      find: /#\{|\.to_s\b/,
      runs: [["1.0.to_s", "1.0"], ["123456789.0.to_s", "123456789.0"], ["1e21.to_s", "1.0e+21"], ["1e-7.to_s", "1.0e-07"], ["-0.0.to_s", "-0.0"]],
      use: {
        "1": ["`x.to_i.to_s` for a whole number below 1e14", "1.0.to_i.to_s"],
        "1|1.23456789e+08|1e+21|1e-07|-0": ["`x.to_i.to_s` for a whole number below 1e6, and an exponent such as `1e+06` from there", "1.0.to_i.to_s"],
      },
    },
    go: {
      find: /\bfmt\.Sprint\(|"%[vg]"/,
      runs: [["fmt.Sprint(1.0)", "1"], ["fmt.Sprint(123456789.0)", "1.23456789e+08"], ["fmt.Sprint(1e21)", "1e+21"], ["fmt.Sprint(1e-7)", "1e-07"], ["fmt.Sprint(math.Copysign(0, -1))", "-0"]],
      use: {
        "1.0": ["`strconv.FormatFloat(x, 'f', 1, 64)` for a whole number below 1e7", "strconv.FormatFloat(1.0, 'f', 1, 64)"],
        "1|123456789|1e+21|1e-7|0": [
          "`strconv.FormatFloat(x, 'f', -1, 64)` from 1e-6 to 1e21, `'e'` outside with `e-7` for `e-07`, and `0` for -0",
          'func() string { text := func(x float64) string { if x == 0 { return "0" }; if a := math.Abs(x); a >= 1e-6 && a < 1e21 { return strconv.FormatFloat(x, \'f\', -1, 64) }; return strings.Replace(strconv.FormatFloat(x, \'e\', -1, 64), "e-0", "e-", 1) }; return strings.Join([]string{text(1), text(123456789), text(1e21), text(1e-7), text(math.Copysign(0, -1))}, "|") }()',
        ],
        "123456789": ["`strconv.FormatFloat(x, 'f', -1, 64)` for a whole number below 1e14", "strconv.FormatFloat(123456789.0, 'f', -1, 64)"],
      },
    },
    rust: {
      find: /\b(\w+): f(?:32|64)\b[^]{0,2000}?(?:\b\1\.to_string\(\)|\{\1\}|\{\}[^\n]*\b\1\b)/,
      runs: [["1.0_f64.to_string()", "1"], ["123456789.0_f64.to_string()", "123456789"], ["1e21_f64.to_string()", "1000000000000000000000"], ["1e-7_f64.to_string()", "0.0000001"], ["(-0.0_f64).to_string()", "-0"]],
      use: {
        "1.0": ['`format!("{x:?}")` for a whole number below 1e7', 'format!("{:?}", 1.0)'],
        "1|123456789|1e+21|1e-7|0": [
          '`x.to_string()` from 1e-6 to 1e21, `format!("{x:e}")` outside with `e+21` for `e21`, and `0` for -0',
          '{ let text = |x: f64| { if x == 0.0 { return "0".to_string(); } let a = x.abs(); if a >= 1e-6 && a < 1e21 { return x.to_string(); } let s = format!("{x:e}"); if a >= 1.0 { s.replace(\'e\', "e+") } else { s } }; [1.0, 123456789.0, 1e21, 1e-7, -0.0].map(text).join("|") }',
        ],
      },
    },
    cpp: {
      find: /\b(?:double|float) (\w+)\b[^]{0,2000}?\bto_string\(\1\b/,
      runs: [["std::to_string(1.0)", "1.000000"], ["std::to_string(123456789.0)", "123456789.000000"], ["std::to_string(1e21)", "1000000000000000000000.000000"], ["std::to_string(1e-7)", "0.000000"], ["std::to_string(-0.0)", "-0.000000"]],
      use: {
        "1.0": ["`std::to_chars` with `std::chars_format::fixed` from 1e-3 to 1e7, plus `.0` for a whole number", 'digits(1.0, std::chars_format::fixed) + ".0"'],
        "1": ["`std::to_chars` with `std::chars_format::fixed` from 1e-4 to 1e15", "digits(1.0, std::chars_format::fixed)"],
        "1|123456789|1e+21|1e-7|0": [
          "the digits of `std::to_chars` with `std::chars_format::scientific`, without an exponent from 1e-6 to 1e21, with `e-7` for `e-07` outside, and `0` for -0",
          '[] { std::string all; for (const double x : {1.0, 123456789.0, 1e21, 1e-7, -0.0}) { std::string s = digits(x, std::chars_format::scientific); const int e = std::stoi(s.substr(s.find(\'e\') + 1)); s.resize(s.find(\'e\')); if (x == 0) s = "0"; else if (e < -6 || e > 20) s += std::format("e{:+}", e); else { std::erase(s, \'.\'); if (e < 0) s = "0." + std::string(-e - 1, \'0\') + s; else if (s.size() <= e + 1) s.resize(e + 1, \'0\'); else s.insert(e + 1, "."); } all += "|" + s; } return all.substr(1); }()',
        ],
        "1|1.23456789e+08|1e+21|1e-07|-0": ["`std::to_chars` with `std::chars_format::general`", '[] { std::string all; for (const double x : {1.0, 123456789.0, 1e21, 1e-7, -0.0}) all += "|" + digits(x, std::chars_format::general); return all.substr(1); }()'],
        "1|123456789|1.0E+21|1.0E-7|-0": ['`std::format("{:.14g}", x)`, with `1.0E+21` for `1e+21` and `1.0E-7` for `1e-07`', 'std::format("{:.14g}", 1.0)'],
      },
    },
    dart: {
      find: /\b(?:double|num)\??\s+(\w+)\b[^]{0,2000}?(?:\$\{?\1\b(?!\.to)|\b\1\.toString\(\))/,
      runs: [["1.0.toString()", "1.0"], ["123456789.0.toString()", "123456789.0"], ["1e21.toString()", "1e+21"], ["1e-7.toString()", "1e-7"], ["(-0.0).toString()", "-0.0"]],
      use: {
        "1": ["`x.toStringAsFixed(0)` for a whole number below 1e14", "1.0.toStringAsFixed(0)"],
        "1|123456789|1e+21|1e-7|0": ["`x.toString()` without `.0` at the end, and `0` for -0", '[1.0, 123456789.0, 1e21, 1e-7, -0.0].map((x) => x == 0 ? "0" : x.toString().replaceFirst(RegExp(r"\\.0$"), "")).join("|")'],
        "1|1.23456789e+08|1e+21|1e-07|-0": [
          "`x.toStringAsExponential()` below 1e-4 and from 1e6, with `e+08` for `e+8`, and else `x.toString()` without `.0` at the end",
          '[1.0, 123456789.0, 1e21, 1e-7, -0.0].map((x) => x != 0 && (x < 1e-4 || x >= 1e6) ? x.toStringAsExponential().replaceFirstMapped(RegExp(r"([+-])(\\d)$"), (m) => "${m[1]}0${m[2]}") : x.toString().replaceFirst(RegExp(r"\\.0$"), "")).join("|")',
        ],
        "1.000000": ["`x.toStringAsFixed(6)`", "1.0.toStringAsFixed(6)"],
        "1.23456789E8": ["`x.toStringAsExponential()` below 1e-3 and from 1e7, with `E8` for `e+8` and `1.0E21` for `1e+21`", '123456789.0.toStringAsExponential().replaceFirst("e+", "E")'],
        "1.0e+21": ["`x.toStringAsExponential()` below 1e-4 and from 1e16, with `1.0e+21` for `1e+21` and `e-07` for `e-7`", '1e21.toStringAsExponential().replaceFirst("e", ".0e")'],
        "1e-07": ["`x.toStringAsExponential()` below 1e-4 and from 1e16, with `e-07` for `e-7`", '1e-7.toStringAsExponential().replaceFirst("e-", "e-0")'],
      },
    },
  },
  {
    typescript: { find: /[!=]==?/, runs: [['"1e3" == "1000"', "false"], ['"ab".slice(0, 1) == "a"', "true"]] },
    python: { find: /[!=]=/, runs: [['"1e3" == "1000"', "false"], ['"ab"[0:1] == "a"', "true"]] },
    java: { find: /[!=]=\s*"|"\s*[!=]=/, runs: [['"1e3" == "1000"', "false"], ['"ab".substring(0, 1) == "a"', "false"]], use: { true: ["`a.equals(b)`", '"ab".substring(0, 1).equals("a")'] } },
    kotlin: { find: /[!=]=/, runs: [['"1e3" == "1000"', "false"], ['"ab".take(1) == "a"', "true"]] },
    csharp: { find: /[!=]=/, runs: [['"1e3" == "1000"', "false"], ['"ab".Substring(0, 1) == "a"', "true"]] },
    php: { find: /[^!=]==[^=]/, runs: [['"1e3" == "1000"', "true"], ['substr("ab", 0, 1) == "a"', "true"]], use: { false: ["`===`", '"1e3" === "1000"'] } },
    ruby: { find: /[!=]=/, runs: [['"1e3" == "1000"', "false"], ['"ab"[0, 1] == "a"', "true"]] },
    go: { find: /[!=]=\s*"|"\s*[!=]=/, runs: [['"1e3" == "1000"', "false"], ['"ab"[0:1] == "a"', "true"]] },
    rust: { find: /[!=]=\s*"|"\s*[!=]=/, runs: [['"1e3" == "1000"', "false"], ['&"ab"[0..1] == "a"', "true"]] },
    cpp: { find: /[!=]=\s*"|"\s*[!=]=/, runs: [['std::string("1e3") == "1000"', "false"], ['std::string("ab").substr(0, 1) == "a"', "true"]], use: { true: ["`std::stod(a) == std::stod(b)` when both are numbers", 'std::stod("1e3") == std::stod("1000")'] } },
    dart: { find: /[!=]=\s*["']|["']\s*[!=]=/, runs: [['"1e3" == "1000"', "false"], ['"ab".substring(0, 1) == "a"', "true"]], use: { true: ["`num.parse(a) == num.parse(b)` when both are numbers", 'num.parse("1e3") == num.parse("1000")'] } },
  },
  {
    typescript: { find: /\.(?:sort|toSorted)\(\)/, runs: [["[10, 9, 1].sort()", "1, 10, 9"]], use: { "1, 9, 10": ["`xs.sort((a, b) => a - b)`", "[10, 9, 1].sort((a, b) => a - b)"] } },
    python: { find: /\bsorted\(|\.sort\(/, runs: [["sorted([10, 9, 1])", "1, 9, 10"]], use: { "1, 10, 9": ["`sorted(xs, key=str)`", "sorted([10, 9, 1], key=str)"] } },
    java: {
      find: /\.sort(?:ed)?\(/,
      runs: [["Stream.of(10, 9, 1).sorted().toList()", "1, 9, 10"]],
      use: { "1, 10, 9": ["`Comparator.comparing(String::valueOf)`", "Stream.of(10, 9, 1).sorted(Comparator.comparing(String::valueOf)).toList()"] },
    },
    kotlin: { find: /\.sort(?:ed)?\(\)/, runs: [["listOf(10, 9, 1).sorted()", "1, 9, 10"]], use: { "1, 10, 9": ["`xs.sortedBy { it.toString() }`", "listOf(10, 9, 1).sortedBy { it.toString() }"] } },
    csharp: {
      find: /\.Sort\(|\.Order\(/,
      runs: [["new[] { 10, 9, 1 }.Order()", "1, 9, 10"]],
      use: { "1, 10, 9": ["`xs.OrderBy(x => x.ToString(), StringComparer.Ordinal)`", "new[] { 10, 9, 1 }.OrderBy(x => x.ToString(), StringComparer.Ordinal)"] },
    },
    php: { find: /\bsort\(/, runs: [["sort($numbers)", "1, 9, 10", "sorted([10, 9, 1])"]], use: { "1, 10, 9": ["`sort($xs, SORT_STRING)`", "sorted([10, 9, 1], SORT_STRING)"] } },
    ruby: { find: /\.sort\b/, runs: [["[10, 9, 1].sort", "1, 9, 10"]], use: { "1, 10, 9": ["`xs.sort_by(&:to_s)`", "[10, 9, 1].sort_by(&:to_s)"] } },
    go: {
      find: /\bslices\.Sort(?:ed)?\(|\bsort\.(?:Ints|Float64s)\(/,
      runs: [["slices.Sort(numbers)", "1, 9, 10", "slices.Sorted(slices.Values([]int{10, 9, 1}))"]],
      use: { "1, 10, 9": ["`fmt.Sprint` of both items as the sort key", "slices.SortedFunc(slices.Values([]int{10, 9, 1}), func(a, b int) int { return strings.Compare(fmt.Sprint(a), fmt.Sprint(b)) })"] },
    },
    rust: {
      find: /\.sort(?:_unstable)?\(\)/,
      runs: [["numbers.sort()", "1, 9, 10", "{ let mut xs = vec![10, 9, 1]; xs.sort(); xs }"]],
      use: { "1, 10, 9": ["`xs.sort_by_key(|x| x.to_string())`", "{ let mut xs = vec![10, 9, 1]; xs.sort_by_key(|x| x.to_string()); xs }"] },
    },
    cpp: {
      find: /\b(?:stable_)?sort\((?:\w+|[^,\n]+\.begin\(\), [^,\n]+\.end\(\))\)/,
      runs: [["std::ranges::sort(numbers)", "1, 9, 10", "[] { std::vector<int> xs{10, 9, 1}; std::ranges::sort(xs); return xs; }()"]],
      use: { "1, 10, 9": ["`std::to_string` of both items as the sort key", "[] { std::vector<int> xs{10, 9, 1}; std::ranges::sort(xs, {}, [](int x) { return std::to_string(x); }); return xs; }()"] },
    },
    dart: { find: /\.sort\(\)/, runs: [["[10, 9, 1]..sort()", "1, 9, 10"]], use: { "1, 10, 9": ['`xs.sort((a, b) => "$a".compareTo("$b"))`', '[10, 9, 1]..sort((a, b) => "$a".compareTo("$b"))'] } },
  },
  {
    typescript: { find: /\bNumber\(/, runs: [['Number("")', "0"], ['Number(" 12 ")', "12"], ['Number("1_000")', "NaN"]] },
    python: { find: /\b(?:float|int)\(/, runs: [['float("")', "an error"], ['float(" 12 ")', "12", 'int(float(" 12 "))'], ['float("1_000")', "1000", 'int(float("1_000"))']], use: { "0": ["`float(s) if s.strip() else 0.0`", 'int(float("") if "".strip() else 0.0)'] } },
    java: { find: /\bparse(?:Double|Float)\(/, runs: [['Double.parseDouble("")', "an error"], ['Double.parseDouble(" 12 ")', "12", '(long) Double.parseDouble(" 12 ")'], ['Double.parseDouble("1_000")', "an error"]], use: { "0": ["`s.isBlank() ? 0 : Double.parseDouble(s)`", '(long) ("".isBlank() ? 0 : Double.parseDouble(""))'] } },
    kotlin: { find: /\.toDouble\(\)/, runs: [['"".toDouble()', "an error"], ['" 12 ".toDouble()', "12", '" 12 ".toDouble().toLong()'], ['"1_000".toDouble()', "an error"]], use: { "0": ["`if (s.isBlank()) 0.0 else s.toDouble()`", '(if ("".isBlank()) 0.0 else "".toDouble()).toLong()'] } },
    csharp: { find: /\bdouble\.Parse\(/, runs: [['double.Parse("")', "an error"], ['double.Parse(" 12 ")', "12"], ['double.Parse("1_000")', "an error"]], use: { "0": ["`string.IsNullOrWhiteSpace(s) ? 0 : double.Parse(s)`", 'string.IsNullOrWhiteSpace("") ? 0 : double.Parse("")'] } },
    php: { find: /\(float\)|\bfloatval\(/, runs: [['(float)""', "0"], ['(float)" 12 "', "12"], ['(float)"1_000"', "1"]], use: { "an error": ["`is_numeric($s)` first, then throw", 'is_numeric("") ? 0 : "an error"'] } },
    ruby: { find: /\.to_f\b/, runs: [['"".to_f', "0", '"".to_f.to_i'], ['" 12 ".to_f', "12", '" 12 ".to_f.to_i'], ['"1_000".to_f', "1000", '"1_000".to_f.to_i']], use: { "an error": ["`Float(s)`", 'Float("")'] } },
    go: { find: /\bstrconv\.(?:ParseFloat|ParseInt|Atoi)\(/, runs: [['strconv.ParseFloat("", 64)', "an error"], ['strconv.ParseFloat(" 12 ", 64)', "an error"], ['strconv.ParseFloat("1_000", 64)', "1000"]], use: { "0": ["`strings.TrimSpace` first, and 0 for an empty text", 'func() float64 { if strings.TrimSpace("") == "" { return 0 }; return 1 }()'], "12": ["`strings.TrimSpace` first", 'strconv.ParseFloat(strings.TrimSpace(" 12 "), 64)'] } },
    rust: { find: /\.parse(?:::<[fiu]\w+>)?\(\)/, runs: [['"".parse::<f64>()', "an error"], ['" 12 ".parse::<f64>()', "an error"], ['"1_000".parse::<f64>()', "an error"]], use: { "0": ["`s.trim()` first, and 0.0 for an empty text", 'if "".trim().is_empty() { 0.0 } else { 1.0 }'], "12": ["`s.trim().parse()`", '" 12 ".trim().parse::<f64>()'] } },
    cpp: {
      find: /\bsto(?:i|u?ll?|f|l?d)\(/,
      runs: [['std::stod("")', "an error"], ['std::stod(" 12 ")', "12"], ['std::stod("1_000")', "1"]],
      use: {
        "0|12|NaN": [
          "0 for a blank text, and NaN when `std::stod(s, &end)` throws or leaves more than white space",
          '[] { std::string all; for (const std::string s : {"", " 12 ", "1_000"}) { double x = 0; std::size_t end = 0; const auto blank = [&] { return s.find_first_not_of(" \\t\\r\\n", end) == s.npos; }; if (!blank()) { try { x = std::stod(s, &end); } catch (const std::exception&) {} if (!blank()) x = NAN; } all += "|" + (std::isnan(x) ? "NaN" : text(x)); } return all.substr(1); }()',
        ],
        "0": ["`std::stod(s)`, and 0 when it throws `std::invalid_argument`", '[] { try { return std::stod(""); } catch (const std::invalid_argument&) { return 0.0; } }()'],
        "0|12|1000": ["`std::erase(s, '_')` first, then `std::stod(s)`, and 0 when it throws `std::invalid_argument`", '[] { std::string all; for (std::string s : {"", " 12 ", "1_000"}) { std::erase(s, \'_\'); double x = 0; try { x = std::stod(s); } catch (const std::invalid_argument&) {} all += "|" + text(x); } return all.substr(1); }()'],
        "1000": ["`std::erase(s, '_')` first, then throw when `std::stod(s, &end)` leaves more than white space", "[] { std::string s = \"1_000\"; std::erase(s, '_'); return std::stod(s); }()"],
        "an error|12|an error": ["`std::stod(s, &end)`, then throw when it leaves more than white space", '[] { const std::string s = "1_000"; std::size_t end; const double x = std::stod(s, &end); return s.find_first_not_of(" \\t\\r\\n", end) == s.npos ? x : throw std::invalid_argument(s); }()'],
        "an error": ["`std::from_chars`, then throw when it does not stop at the end", '[] { const std::string s = " 12 "; double x; const auto [at, code] = std::from_chars(s.data(), s.data() + s.size(), x); return code == std::errc{} && at == s.data() + s.size() ? x : throw std::invalid_argument(s); }()'],
        "an error|an error|1000": ["`std::erase(s, '_')` first, then `std::from_chars`, and throw when it does not stop at the end", '[] { std::string all; for (std::string s : {"", " 12 ", "1_000"}) { std::erase(s, \'_\'); double x; const auto [at, code] = std::from_chars(s.data(), s.data() + s.size(), x); all += "|" + (code == std::errc{} && at == s.data() + s.size() ? text(x) : "an error"); } return all.substr(1); }()'],
      },
    },
    dart: {
      find: /\b(?:double|num|int)\.parse\(/,
      runs: [['double.parse("")', "an error"], ['double.parse(" 12 ")', "12", 'double.parse(" 12 ").toInt()'], ['double.parse("1_000")', "an error"]],
      use: {
        "0|12|NaN": ["`s.trim().isEmpty ? 0 : double.tryParse(s) ?? double.nan`", '["", " 12 ", "1_000"].map((s) => s.trim().isEmpty ? 0 : double.tryParse(s) ?? double.nan).map((x) => x.isNaN ? x : x.toInt()).join("|")'],
        "0": ["`double.parse` for the number at the start of the text, and 0 without one", 'double.parse(RegExp(r"^\\s*[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?").stringMatch("") ?? "0").toInt()'],
        "0|12|1000": ['`double.parse` for the number at the start of `s.replaceAll("_", "")`, and 0 without one', '["", " 12 ", "1_000"].map((s) => double.parse(RegExp(r"^\\s*[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?").stringMatch(s.replaceAll("_", "")) ?? "0").toInt()).join("|")'],
        "1000": ['`double.parse(s.replaceAll("_", ""))`', 'double.parse("1_000".replaceAll("_", "")).toInt()'],
        "1": ["`double.parse` for the number at the start of the text", 'double.parse(RegExp(r"^\\s*[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?").stringMatch("1_000")!).toInt()'],
        "an error": ["`s != s.trim()` first, then throw", '" 12 " != " 12 ".trim() ? throw FormatException() : 12'],
        "an error|an error|1000": ['`s != s.trim()` first, then throw, and else `double.parse(s.replaceAll("_", ""))`', '["", " 12 ", "1_000"].map((s) => s != s.trim() ? "an error" : double.tryParse(s.replaceAll("_", ""))?.toInt() ?? "an error").join("|")'],
      },
    },
  },
  {
    typescript: { find: /\bObject\.(?:keys|entries|values)\(|\bnew Map\b/, runs: [["Object.keys({ b: 1, 2: 1, a: 1 })", "2, b, a"]], use: { "b, 2, a": ["a `Map`", '[...new Map([["b", 1], ["2", 1], ["a", 1]]).keys()]'] } },
    python: { find: /\.(?:items|keys|values)\(\)|\bdict\(/, runs: [['list({"b": 1, "2": 1, "a": 1})', "b, 2, a"]] },
    java: { find: /\bHashMap\b/, runs: [["new HashMap<>(entries).keySet()", "a, 2, b", 'Stream.of("b", "2", "a").collect(Collectors.toMap(k -> k, k -> 1, (x, y) -> x, HashMap::new)).keySet()']], use: { "b, 2, a": ["`LinkedHashMap`", 'Stream.of("b", "2", "a").collect(Collectors.toMap(k -> k, k -> 1, (x, y) -> x, LinkedHashMap::new)).keySet()'] } },
    kotlin: { find: /\b(?:mutableM|m|linkedM)apOf\(/, runs: [['mapOf("b" to 1, "2" to 1, "a" to 1).keys', "b, 2, a"]] },
    csharp: { find: /\bDictionary</, runs: [['new Dictionary<string, int> { ["b"] = 1, ["2"] = 1, ["a"] = 1 }.Keys', "b, 2, a"]] },
    php: { find: /\bforeach\b|\barray_keys\(/, runs: [['array_keys(["b" => 1, "2" => 1, "a" => 1])', "b, 2, a"]] },
    ruby: { find: /\.(?:each|keys|to_h|map)\b/, runs: [['{ "b" => 1, "2" => 1, "a" => 1 }.keys', "b, 2, a"]] },
    go: { runs: [["maps.Keys(m)", "another order on each run", 'orders(func() string { return fmt.Sprint(slices.Collect(maps.Keys(map[string]int{"b": 1, "2": 1, "a": 1}))) })']], use: { "2, b, a": ["a slice that keeps the order of the keys", 'strings.Join([]string{"2", "b", "a"}, ", ")'], "b, 2, a": ["a slice that keeps the order of the keys", 'strings.Join([]string{"b", "2", "a"}, ", ")'] } },
    rust: { runs: [["HashMap::from(pairs).keys()", "another order on each run", 'orders(|| HashMap::from([("b", 1), ("2", 1), ("a", 1)]).into_keys().collect::<Vec<_>>().join(", "))']], use: { "2, b, a": ["a `Vec` of pairs", 'vec![("2", 1), ("b", 1), ("a", 1)].iter().map(|p| p.0).collect::<Vec<_>>()'], "b, 2, a": ["a `Vec` of pairs", 'vec![("b", 1), ("2", 1), ("a", 1)].iter().map(|p| p.0).collect::<Vec<_>>()'] } },
    cpp: {
      find: /\bmap</,
      runs: [['std::map<std::string, int>{ {"b", 1}, {"2", 1}, {"a", 1} } | std::views::keys', "2, a, b"]],
      use: {
        "2, b, a": ["a `std::vector` of pairs", 'std::vector<std::pair<std::string, int>>{ {"2", 1}, {"b", 1}, {"a", 1} } | std::views::keys'],
        "b, 2, a": ["a `std::vector` of pairs", 'std::vector<std::pair<std::string, int>>{ {"b", 1}, {"2", 1}, {"a", 1} } | std::views::keys'],
      },
    },
    dart: {
      find: /\.(?:keys|entries)\b|\b[a-z]\w*\.values\b/,
      runs: [['{"b": 1, "2": 1, "a": 1}.keys', "b, 2, a"]],
      use: {
        "2, b, a": ["the whole-number keys in ascending order, then the others", '[...{"b": 1, "2": 1, "a": 1}.keys.where((k) => int.tryParse(k) != null), ...{"b": 1, "2": 1, "a": 1}.keys.where((k) => int.tryParse(k) == null)]'],
        "2, a, b": ["a `SplayTreeMap`", 'SplayTreeMap.of({"b": 1, "2": 1, "a": 1}).keys'],
      },
    },
  },
  {
    typescript: { find: /\|\s*0\b|\bMath\.imul\(/, runs: [["2147483647 + 1", "2147483648"]], use: { "-2147483648": ["`(a + b) | 0`, and `Math.imul(a, b)`", "(2147483647 + 1) | 0"] } },
    python: { runs: [["2147483647 + 1", "2147483648"]], use: { "-2147483648": ["`(x + 2**31) % 2**32 - 2**31`", "(2147483648 + 2**31) % 2**32 - 2**31"] } },
    java: { find: /\bint\b/, runs: [["Integer.MAX_VALUE + 1", "-2147483648"]], use: { "2147483648": ["`long`", "Integer.MAX_VALUE + 1L"] } },
    kotlin: { find: /\bInt\b/, runs: [["Int.MAX_VALUE + 1", "-2147483648"]], use: { "2147483648": ["`Long`", "Int.MAX_VALUE + 1L"] } },
    csharp: { find: /\bint\b/, runs: [["int.MaxValue + one", "-2147483648"]], use: { "2147483648": ["`long`", "int.MaxValue + 1L"] } },
    php: { runs: [["2147483647 + 1", "2147483648"]], use: { "-2147483648": ["`(($x + 2**31) & 0xFFFFFFFF) - 2**31`", "((2147483648 + 2**31) & 0xFFFFFFFF) - 2**31"] } },
    ruby: { runs: [["2147483647 + 1", "2147483648"]], use: { "-2147483648": ["`(x + 2**31) % 2**32 - 2**31`", "(2147483648 + 2**31) % 2**32 - 2**31"] } },
    go: { find: /\bint64\b/, runs: [["2147483647 + 1", "2147483648"]], use: { "-2147483648": ["`int32`", "func() int32 { x := int32(math.MaxInt32); x++; return x }()"] } },
    rust: { find: /\bi32\b/, runs: [["i32::MAX + 1", "an error"]], use: { "-2147483648": ["`a.wrapping_add(b)`", "i32::MAX.wrapping_add(1)"], "2147483648": ["`i64`", "i32::MAX as i64 + 1"] } },
    cpp: {
      find: /\bint64_t\b/,
      runs: [["std::int64_t{INT32_MAX} + 1", "2147483648"]],
      use: {
        "-2147483648": ["`static_cast<std::int32_t>(x)` on the `std::int64_t`", "static_cast<std::int32_t>(std::int64_t{INT32_MAX} + 1)"],
        "an error": ["`std::in_range<std::int32_t>(x)`, else throw", '[] { const std::int64_t x = std::int64_t{INT32_MAX} + 1; return std::in_range<std::int32_t>(x) ? x : throw std::overflow_error(""); }()'],
      },
    },
    dart: { runs: [["2147483647 + 1", "2147483648"]], use: { "-2147483648": ["`x.toSigned(32)`", "(2147483647 + 1).toSigned(32)"], "an error": ["`x == x.toSigned(32)`, else throw", '2147483648 == 2147483648.toSigned(32) ? 0 : throw RangeError("")'] } },
  },
  {
    typescript: { find: /\bBigInt\(|\d+n\b/, runs: [["2 ** 63", "9223372036854776000"]], use: { "9223372036854775808": ["`BigInt`", "2n ** 63n"], "-9223372036854775808": ["`BigInt.asIntN(64, x)`", "BigInt.asIntN(64, 2n ** 63n)"] } },
    python: { find: /\*\*|<<|\bpow\(/, runs: [["2**63", "9223372036854775808"]], use: { "-9223372036854775808": ["`(x + 2**63) % 2**64 - 2**63`", "(2**63 + 2**63) % 2**64 - 2**63"] } },
    java: { find: /\blong\b/, runs: [["Long.MAX_VALUE + 1", "-9223372036854775808"]], use: { "9223372036854775808": ["`BigInteger`, or `Math.addExact` to fail", "java.math.BigInteger.TWO.pow(63)"] } },
    kotlin: { find: /\bLong\b/, runs: [["Long.MAX_VALUE + 1", "-9223372036854775808"]], use: { "9223372036854775808": ["`BigInteger`, or `Math.addExact` to fail", "java.math.BigInteger.TWO.pow(63)"] } },
    csharp: { find: /\blong\b/, runs: [["long.MaxValue + one", "-9223372036854775808"]], use: { "9223372036854775808": ["`BigInteger`, or `checked` to fail", "System.Numerics.BigInteger.Pow(2, 63)"] } },
    php: { find: /\*\*|<<|\bPHP_INT_MAX\b/, runs: [["PHP_INT_MAX + 1", "9.2233720368548E+18"]] },
    ruby: { find: /\*\*|\bpow\(/, runs: [["2**63", "9223372036854775808"]], use: { "-9223372036854775808": ["`(x + 2**63) % 2**64 - 2**63`", "(2**63 + 2**63) % 2**64 - 2**63"] } },
    go: { find: /\bint64\b/, runs: [["math.MaxInt64 + one", "-9223372036854775808"]], use: { "9223372036854775808": ["`math/big`, or fail before the overflow", "new(big.Int).Lsh(big.NewInt(1), 63)"] } },
    rust: { find: /\bi64\b/, runs: [["i64::MAX + 1", "an error"]], use: { "9223372036854775808": ["`i128`, or `checked_add` to fail", "1_i128 << 63"], "-9223372036854775808": ["`a.wrapping_add(b)`", "i64::MAX.wrapping_add(1)"] } },
    // C++ leaves the sum undefined, and the script lets the compiler say so.
    cpp: {
      runs: [["INT64_MAX + 1", "undefined behaviour", "defined([] { return INT64_MAX + 1; })"]],
      use: {
        "-9223372036854775808": ["`static_cast<std::int64_t>(std::uint64_t(a) + std::uint64_t(b))`", "static_cast<std::int64_t>(std::uint64_t(INT64_MAX) + std::uint64_t(1))"],
        "9223372036854775808": ["`__int128`, or `b > INT64_MAX - a` to fail", "static_cast<__int128>(INT64_MAX) + 1"],
        "9223372036854776000": ["`__int128` for a `bigint`, and `double` for a `number`", "[] { std::string s = digits(std::pow(2.0, 63), std::chars_format::scientific); s.resize(s.find('e')); std::erase(s, '.'); s.resize(19, '0'); return s; }()"],
        "an error": ["`b > INT64_MAX - a` first, then throw", '[] { const std::int64_t a = INT64_MAX, b = 1; return b > INT64_MAX - a ? throw std::overflow_error("") : a + b; }()'],
      },
    },
    dart: {
      find: /<<|\bpow\(/,
      runs: [["9223372036854775807 + 1", "-9223372036854775808"]],
      use: {
        "9223372036854775808": ["`BigInt`, or its `isValidInt` to fail", "BigInt.two.pow(63)"],
        "9223372036854776000": ["`BigInt` for a `bigint`, and `double` for a `number`", 'pow(2.0, 63).toString().replaceFirst(".0", "")'],
        "an error": ["`BigInt` for the sum, then throw unless `isValidInt`", '(BigInt.from(9223372036854775807) + BigInt.one).isValidInt ? 0 : throw RangeError("")'],
      },
    },
  },
  {
    typescript: { find: /<<|>>/, runs: [["1 << 32", "1"]], use: { "4294967296": ["`a * 2 ** n`, or `BigInt` past 2^53", "1 * 2 ** 32"] } },
    python: { find: /<</, runs: [["1 << 32", "4294967296"]], use: { "1": ["`(a << (n & 31)) & 0xFFFFFFFF`", "(1 << (32 & 31)) & 0xFFFFFFFF"] } },
    java: { find: /<<|>>/, runs: [["1 << 32", "1"]], use: { "4294967296": ["`1L << n`", "1L << 32"] } },
    kotlin: { find: /\bsh[lr]\b/, runs: [["1 shl 32", "1"]], use: { "4294967296": ["`1L shl n`", "1L shl 32"] } },
    csharp: { find: /<<|>>/, runs: [["1 << 32", "1"]], use: { "4294967296": ["`1L << n`", "1L << 32"] } },
    php: { find: /<<(?!<)/, runs: [["1 << 32", "4294967296"]], use: { "1": ["`($a << ($n & 31)) & 0xFFFFFFFF`", "(1 << (32 & 31)) & 0xFFFFFFFF"] } },
    ruby: { find: /\d\s*<<|\b[a-z]\s*<<\s*\d/, runs: [["1 << 32", "4294967296"]], use: { "1": ["`(a << (n & 31)) & 0xFFFFFFFF`", "(1 << (32 & 31)) & 0xFFFFFFFF"] } },
    go: { find: /<</, runs: [["1 << 32", "4294967296"]], use: { "1": ["`int32(a) << (n & 31)`", "int32(1) << (32 & 31)"] } },
    rust: { find: /\s<<=?\s/, runs: [["1_i64 << 32", "4294967296"]], use: { "1": ["`a.wrapping_shl(n)` on an `i32`", "1_i32.wrapping_shl(32)"] } },
    cpp: { find: /(?:[=(,|&^]|\breturn)\s*(?:\d\w*\s*<<|\w+\s*<<\s*\d)|<<=/, runs: [["std::int64_t{1} << 32", "4294967296"]], use: { "1": ["`static_cast<std::int32_t>(a) << (n & 31)`", "static_cast<std::int32_t>(1) << (32 & 31)"] } },
    dart: { find: /<</, runs: [["1 << 32", "4294967296"]], use: { "1": ["`(a << (n & 31)).toSigned(32)`", "(1 << (32 & 31)).toSigned(32)"] } },
  },
  {
    typescript: { find: /\bMath\.round\(/, runs: [["Math.round(-0.3)", "-0", 'Object.is(Math.round(-0.3), -0) ? "-0" : "0"']], use: { "0": ["`r + 0`", 'Object.is(Math.round(-0.3) + 0, 0) ? "0" : "-0"'] } },
    python: { find: /\bround\(/, runs: [["round(-0.3)", "0"]], use: { "-0": ["`math.copysign(r, x)`", "f'{math.copysign(round(-0.3), -0.3):g}'"] } },
    java: { find: /\bMath\.round\(/, runs: [["Math.round(-0.3)", "0"]], use: { "-0": ["`Math.copySign((double) r, x)`", 'String.format("%.0f", Math.copySign((double) Math.round(-0.3), -0.3))'] } },
    kotlin: { find: /\.roundTo(?:Int|Long)\(/, runs: [["(-0.3).roundToLong()", "0"]], use: { "-0": ["`r.toDouble().withSign(x)`", '"%.0f".format((-0.3).roundToLong().toDouble().withSign(-0.3))'] } },
    csharp: { find: /\bMath\.Round\(/, runs: [["Math.Round(-0.3)", "-0"]], use: { "0": ["`(long)r`", "(long)Math.Round(-0.3)"] } },
    php: { find: /\bround\(/, runs: [["round(-0.3)", "-0"]], use: { "0": ["`(int)$r`", "(int)round(-0.3)"] } },
    ruby: { find: /\.round\b/, runs: [["-0.3.round", "0"]], use: { "-0": ["`-0.0` when `r` is 0 for a negative `x`", 'format("%g", -0.3.round.zero? ? -0.0 : 1.0)'] } },
    go: { find: /\bmath\.Round\(/, runs: [["math.Round(-0.3)", "-0"]], use: { "0": ["`int64(r)`", "int64(math.Round(-0.3))"] } },
    rust: { find: /\.round\(\)/, runs: [["(-0.3_f64).round()", "-0"]], use: { "0": ["`r as i64`", "(-0.3_f64).round() as i64"] } },
    cpp: { find: /\bround\(/, runs: [["std::round(-0.3)", "-0"]], use: { "0": ["`static_cast<std::int64_t>(r)`", "static_cast<std::int64_t>(std::round(-0.3))"] } },
    dart: { find: /\.round\(\)/, runs: [["(-0.3).round()", "0"]], use: { "-0": ["`-0.0` when `r` is 0 for a negative `x`", "((-0.3).round() == 0 ? -0.0 : 1.0).toStringAsFixed(0)"] } },
  },
  {
    typescript: { find: /\|\|/, runs: [['"" || "x"', "x"]], use: { '""': ["`??`", '"" ?? "x"'] } },
    python: { find: /\bor\b/, runs: [['"" or "x"', "x"]], use: { '""': ['`"x" if s is None else s`', '"x" if "" is None else ""'] } },
    java: { find: /\.orElse\(/, runs: [['Optional.ofNullable("").orElse("x")', '""']], use: { x: ['`s == null || s.isEmpty() ? "x" : s`', '"".isEmpty() ? "x" : ""'] } },
    kotlin: { find: /\?:/, runs: [['"" ?: "x"', '""']], use: { x: ['`if (s.isNullOrEmpty()) "x" else s`', 'if ("".isNullOrEmpty()) "x" else ""'] } },
    csharp: { find: /\?\?/, runs: [['"" ?? "x"', '""']], use: { x: ['`string.IsNullOrEmpty(s) ? "x" : s`', 'string.IsNullOrEmpty("") ? "x" : ""'] } },
    php: { find: /\?:/, runs: [['"" ?: "x"', "x"]], use: { '""': ["`??`", '"" ?? "x"'] } },
    ruby: { find: /\|\|/, runs: [['"" || "x"', '""']], use: { x: ['`s.nil? || s.empty? ? "x" : s`', '"".empty? ? "x" : ""'] } },
    go: { find: /\bcmp\.Or\(/, runs: [['cmp.Or("", "x")', "x"]] },
    rust: { find: /\.unwrap_or(?:_else)?\(/, runs: [['Some("").unwrap_or("x")', '""']], use: { x: ['`.filter(|s| !s.is_empty()).unwrap_or("x")`', 'Some("").filter(|s| !s.is_empty()).unwrap_or("x")'] } },
    cpp: { find: /\.value_or\(/, runs: [['std::optional<std::string>("").value_or("x")', '""']], use: { x: ['`s.empty() ? "x" : s`', 'std::string("").empty() ? "x" : ""'] } },
    dart: { find: /\?\?/, runs: [['"" ?? "x"', '""']], use: { x: ['`s == null || s.isEmpty ? "x" : s`', '"".isEmpty ? "x" : ""'] } },
  },
  {
    typescript: { find: /\.sort\(|\.toSorted\(/, runs: [['["a", "B"].sort()', "B, a"], ['["10", "9"].sort()', "10, 9"]] },
    python: { find: /\bsorted\(|\.sort\(/, runs: [['sorted(["a", "B"])', "B, a"], ['sorted(["10", "9"])', "10, 9"]] },
    java: { find: /\.sort(?:ed)?\(/, runs: [['Stream.of("a", "B").sorted().toList()', "B, a"], ['Stream.of("10", "9").sorted().toList()', "10, 9"]] },
    kotlin: { find: /\.sort(?:ed)?\w*\(/, runs: [['listOf("a", "B").sorted()', "B, a"], ['listOf("10", "9").sorted()', "10, 9"]] },
    csharp: {
      find: /\.Sort\(|\.Order(?:By)?\(|\.CompareTo\(/,
      runs: [['new[] { "a", "B" }.Order()', "a, B"], ['new[] { "10", "9" }.Order()', "10, 9"]],
      use: { "B, a": ["`xs.Order(StringComparer.Ordinal)`", 'new[] { "a", "B" }.Order(StringComparer.Ordinal)'] },
    },
    php: {
      find: /\bu?sort\(/,
      runs: [["sort($texts)", "B, a", 'sorted(["a", "B"])'], ["sort($texts)", "9, 10", 'sorted(["10", "9"])']],
      use: { "10, 9": ["`sort($xs, SORT_STRING)`", 'sorted(["10", "9"], SORT_STRING)'] },
    },
    ruby: { find: /\.sort\b/, runs: [['["a", "B"].sort', "B, a"], ['["10", "9"].sort', "10, 9"]] },
    go: { find: /\bslices\.Sort|\bsort\.(?:Strings|Slice)/, runs: [["slices.Sort(texts)", "B, a", 'slices.Sorted(slices.Values([]string{"a", "B"}))'], ["slices.Sort(texts)", "10, 9", 'slices.Sorted(slices.Values([]string{"10", "9"}))']] },
    rust: { find: /\.sort(?:_\w+)?\(/, runs: [["texts.sort()", "B, a", '{ let mut xs = vec!["a", "B"]; xs.sort(); xs }'], ["texts.sort()", "10, 9", '{ let mut xs = vec!["10", "9"]; xs.sort(); xs }']] },
    cpp: {
      find: /\b(?:stable_)?sort\(/,
      runs: [["std::ranges::sort(texts)", "B, a", '[] { std::vector<std::string> xs{"a", "B"}; std::ranges::sort(xs); return xs; }()'], ["std::ranges::sort(texts)", "10, 9", '[] { std::vector<std::string> xs{"10", "9"}; std::ranges::sort(xs); return xs; }()']],
      use: { "9, 10": ["`std::stod` of both items as the sort key when they are numbers", '[] { std::vector<std::string> xs{"10", "9"}; std::ranges::sort(xs, {}, [](const std::string& s) { return std::stod(s); }); return xs; }()'] },
    },
    dart: {
      find: /\.sort\(/,
      runs: [['["a", "B"]..sort()', "B, a"], ['["10", "9"]..sort()', "10, 9"]],
      use: { "9, 10": ["`num.parse` of both items as the sort key when they are numbers", '["10", "9"]..sort((a, b) => num.parse(a).compareTo(num.parse(b)))'] },
    },
  },
  {
    typescript: { find: /\bJSON\.stringify\(/, runs: [['JSON.stringify({ a: "<é/" })', '{"a":"<é/"}']] },
    python: { find: /\bjson\.dumps?\(/, runs: [['json.dumps({"a": "<é/"})', '{"a": "<\\u00e9/"}']], use: { '{"a":"<é/"}': ['`ensure_ascii=False, separators=(",", ":")`', 'json.dumps({"a": "<é/"}, ensure_ascii=False, separators=(",", ":"))'] } },
    csharp: {
      find: /\bJsonSerializer\.Serialize\(/,
      runs: [['JsonSerializer.Serialize(new { a = "<é/" })', '{"a":"\\u003C\\u00E9/"}']],
      use: { '{"a":"<é/"}': ["`JavaScriptEncoder.UnsafeRelaxedJsonEscaping`", 'JsonSerializer.Serialize(new { a = "<é/" }, new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping })'] },
    },
    php: { find: /\bjson_encode\(/, runs: [['json_encode(["a" => "<é/"])', '{"a":"<\\u00e9\\/"}']], use: { '{"a":"<é/"}': ["`JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES`", 'json_encode(["a" => "<é/"], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)'] } },
    ruby: { find: /\.to_json\b|\bJSON\.generate\(/, runs: [['JSON.generate({ a: "<é/" })', '{"a":"<é/"}']] },
    go: {
      find: /\bjson\.(?:Marshal(?:Indent)?|NewEncoder)\(/,
      runs: [['json.Marshal(map[string]any{"a": "<é/"})', '{"a":"\\u003cé/"}']],
      use: { '{"a":"<é/"}': ["an encoder with `SetEscapeHTML(false)`", 'func() string { var b strings.Builder; e := json.NewEncoder(&b); e.SetEscapeHTML(false); e.Encode(map[string]any{"a": "<é/"}); return strings.TrimSpace(b.String()) }()'] },
    },
    dart: {
      find: /\bjsonEncode\(|\bjson\.encode\(|\bJsonEncoder\b/,
      runs: [['jsonEncode({"a": "<é/"})', '{"a":"<é/"}']],
      use: {
        '{"a":"\\u003cé/"}': ["`jsonEncode(x)` with `\\u003c`, `\\u003e` and `\\u0026` for `<`, `>` and `&`", 'jsonEncode({"a": "<é/"}).replaceAll("<", r"\\u003c")'],
        '{"a":"<\\u00e9\\/"}': ["`jsonEncode(x)` with `\\/` for `/`, and `\\u00e9` for `é` and every other code unit from 0x80", 'jsonEncode({"a": "<é/"}).replaceAll("/", r"\\/").replaceAllMapped(RegExp("[\\u0080-\\uffff]"), (m) => "\\\\u${m[0]!.codeUnitAt(0).toRadixString(16).padLeft(4, "0")}")'],
      },
    },
  },
  {
    typescript: { find: /\.(?:slice|substring|substr)\(/, runs: [['"abc".slice(1, 9)', "bc"]] },
    python: { find: /\[[^[\]\n]*:[^[\]\n]*\]/, runs: [['"abc"[1:9]', "bc"]] },
    java: { find: /\.substring\(/, runs: [['"abc".substring(1, 9)', "an error"]], use: { bc: ["`Math.min(end, s.length())`", '"abc".substring(1, Math.min(9, 3))'] } },
    kotlin: { find: /\.substring\(/, runs: [['"abc".substring(1, 9)', "an error"]], use: { bc: ["`s.drop(start).take(length)`", '"abc".drop(1).take(8)'] } },
    csharp: { find: /\.Substring\(/, runs: [['"abc".Substring(1, 8)', "an error"]], use: { bc: ["`Math.Min(length, s.Length - start)`", '"abc".Substring(1, Math.Min(8, 3 - 1))'] } },
    php: { find: /\bsubstr\(/, runs: [['substr("abc", 1, 8)', "bc"]] },
    ruby: { find: /\[\w+(?:, ?|\.\.)/, runs: [['"abc"[1, 8]', "bc"]] },
    go: { find: /\w\[[^[\]\n]*:[^[\]\n]+\]/, runs: [['"abc"[1:nine]', "an error"]], use: { bc: ["`min(end, len(s))`", '"abc"[1:min(nine, 3)]'] } },
    rust: { find: /\w\[[^[\]\n]*\.\.[^[\]\n]+\]/, runs: [['&"abc"[1..9]', "an error"]], use: { bc: ["`s.chars().skip(start).take(length)`", '"abc".chars().skip(1).take(8).collect::<String>()'] } },
    cpp: { find: /\.substr\(/, runs: [['std::string("abc").substr(1, 8)', "bc"]], use: { "an error": ["`end > s.size()` first, then throw", '[] { const std::string s = "abc"; const std::size_t end = 9; return end > s.size() ? throw std::out_of_range("") : s.substr(1, end - 1); }()'] } },
    dart: { find: /\.substring\(/, runs: [['"abc".substring(1, 9)', "an error"]], use: { bc: ["`min(end, s.length)`", '"abc".substring(1, min(9, 3))'] } },
  },
  {
    typescript: { find: /\.split\(/, runs: [['"a,,".split(",").length', "3"]] },
    python: { find: /\.split\(/, runs: [['len("a,,".split(","))', "3"]] },
    java: { find: /\.split\(/, runs: [['"a,,".split(",").length', "1"]], use: { "3": ['`s.split(",", -1)`', '"a,,".split(",", -1).length'] } },
    kotlin: { find: /\.split\(/, runs: [['"a,,".split(",").size', "3"]] },
    csharp: { find: /\.Split\(/, runs: [["\"a,,\".Split(',').Length", "3"]] },
    php: { find: /\bexplode\(/, runs: [['count(explode(",", "a,,"))', "3"]] },
    ruby: { find: /\.split\b/, runs: [['"a,,".split(",").length', "1"]], use: { "3": ['`s.split(",", -1)`', '"a,,".split(",", -1).length'] } },
    go: { find: /\bstrings\.Split\(/, runs: [['len(strings.Split("a,,", ","))', "3"]] },
    rust: { find: /\.split\(/, runs: [["\"a,,\".split(',').count()", "3"]] },
    cpp: {
      find: /\bgetline\([^()\n]*,\s*'/,
      runs: [["while (std::getline(in, part, ','))", "2", "[] { std::istringstream in(\"a,,\"); std::string part; int parts = 0; while (std::getline(in, part, ',')) parts++; return parts; }()"]],
      use: {
        "3": ["`std::views::split(s, ',')`", "std::ranges::distance(std::views::split(std::string_view(\"a,,\"), ','))"],
        "1": ["`parts.pop_back()` while the last part is empty", '[] { std::vector<std::string> parts{"a", ""}; while (!parts.empty() && parts.back().empty()) parts.pop_back(); return parts.size(); }()'],
      },
    },
    dart: {
      find: /\.split\(/,
      runs: [['"a,,".split(",").length', "3"]],
      use: {
        "1": ["`parts.removeLast()` while the last part is empty", '(() { final parts = "a,,".split(","); while (parts.isNotEmpty && parts.last.isEmpty) parts.removeLast(); return parts.length; })()'],
        "2": ["`parts.removeLast()` once when the last part is empty", '(() { final parts = "a,,".split(","); if (parts.last.isEmpty) parts.removeLast(); return parts.length; })()'],
      },
    },
  },
  {
    typescript: { find: /\.replace\(\s*["'`\w]/, runs: [['"aa".replace("a", "b")', "ba"]], use: { bb: ["`s.replaceAll(a, b)`", '"aa".replaceAll("a", "b")'] } },
    python: { find: /\.replace\(/, runs: [['"aa".replace("a", "b")', "bb"]], use: { ba: ["`s.replace(a, b, 1)`", '"aa".replace("a", "b", 1)'] } },
    java: { find: /\.replace\(/, runs: [['"aa".replace("a", "b")', "bb"]], use: { ba: ["`s.replaceFirst(Pattern.quote(a), b)`", '"aa".replaceFirst(Pattern.quote("a"), "b")'] } },
    kotlin: { find: /\.replace\(/, runs: [['"aa".replace("a", "b")', "bb"]], use: { ba: ["`s.replaceFirst(a, b)`", '"aa".replaceFirst("a", "b")'] } },
    csharp: { find: /\.Replace\(/, runs: [['"aa".Replace("a", "b")', "bb"]], use: { ba: ["`new Regex(Regex.Escape(a)).Replace(s, b, 1)`", 'new Regex(Regex.Escape("a")).Replace("aa", "b", 1)'] } },
    php: { find: /\bstr_replace\(/, runs: [['str_replace("a", "b", "aa")', "bb"]], use: { ba: ["`preg_replace` with a limit of 1", 'preg_replace("/a/", "b", "aa", 1)'] } },
    ruby: { find: /\.sub\(/, runs: [['"aa".sub("a", "b")', "ba"]], use: { bb: ["`s.gsub(a, b)`", '"aa".gsub("a", "b")'] } },
    go: { find: /\bstrings\.ReplaceAll\(/, runs: [['strings.ReplaceAll("aa", "a", "b")', "bb"]], use: { ba: ["`strings.Replace(s, a, b, 1)`", 'strings.Replace("aa", "a", "b", 1)'] } },
    rust: { find: /\.replace\(/, runs: [['"aa".replace("a", "b")', "bb"]], use: { ba: ["`s.replacen(a, b, 1)`", '"aa".replacen("a", "b", 1)'] } },
    cpp: {
      find: /\.replace\(/,
      runs: [['s.replace(s.find("a"), 1, "b")', "ba", 'std::string("aa").replace(std::string("aa").find("a"), 1, "b")']],
      use: { bb: ["`s.find(a, at)` and `s.replace(at, a.size(), b)` in a loop", '[] { std::string s = "aa"; for (std::size_t at = 0; (at = s.find("a", at)) != s.npos; at++) s.replace(at, 1, "b"); return s; }()'] },
    },
    dart: { find: /\.replaceAll\(/, runs: [['"aa".replaceAll("a", "b")', "bb"]], use: { ba: ["`s.replaceFirst(a, b)`", '"aa".replaceFirst("a", "b")'] } },
  },
  {
    typescript: { find: /\$\/[a-z]*[.,;)\s]/, runs: [['/a$/.test("a\\n")', "false"]], use: { true: ["`\\n?$`", '/a\\n?$/.test("a\\n")'] } },
    python: { find: /\bre\.\w+\([^\n]*\$["']/, runs: [['re.search("a$", "a\\n") is not None', "true"]], use: { false: ["`\\Z`", 're.search(r"a\\Z", "a\\n") is not None'] } },
    java: { find: /\$"/, runs: [['Pattern.compile("a$").matcher("a\\n").find()', "true"]], use: { false: ["`\\\\z`", 'Pattern.compile("a\\\\z").matcher("a\\n").find()'] } },
    kotlin: { find: /\$"+\)/, runs: [['Regex("a$").containsMatchIn("a\\n")', "true"]], use: { false: ["`\\\\z`", 'Regex("a\\\\z").containsMatchIn("a\\n")'] } },
    csharp: { find: /\$"\s*[,)]/, runs: [['Regex.IsMatch("a\\n", "a$")', "true"]], use: { false: ["`\\\\z`", 'Regex.IsMatch("a\\n", "a\\\\z")'] } },
    php: { find: /\$\/[a-zA-Z]*["']/, runs: [["preg_match('/a$/', \"a\\n\") === 1", "true"]], use: { false: ["`\\z`", "preg_match('/a\\z/', \"a\\n\") === 1"] } },
    ruby: { find: /\$\//, runs: [['/a$/.match?("a\\n")', "true"]], use: { false: ["`\\z`", '/a\\z/.match?("a\\n")'] } },
    go: { find: /\bregexp\.\w+\([^\n]*\$\)?["`]/, runs: [['regexp.MatchString("a$", "a\\n")', "false"]], use: { true: ["`\\n?$`", 'regexp.MatchString("a\\n?$", "a\\n")'] } },
    cpp: { find: /\bregex\b[^\n]*\$\)?"/, runs: [['std::regex_search("a\\n", std::regex("a$"))', "false"]], use: { true: ["`\\n?$`", 'std::regex_search("a\\n", std::regex("a\\n?$"))'] } },
    dart: { find: /\bRegExp\([^\n]*\$\)?["']/, runs: [['RegExp(r"a$").hasMatch("a\\n")', "false"]], use: { true: ["`\\n?$`", 'RegExp(r"a\\n?$").hasMatch("a\\n")'] } },
  },
  {
    typescript: { find: /\.trim(?:Start|End)?\(\)/, runs: [['"\\u00a0x".trim()', "x"], ['"\\ufeffx".trim()', "x"], ['"\\u0085x".trim()', "unchanged"]] },
    python: { find: /\.[lr]?strip\(\)/, runs: [['"\\u00a0x".strip()', "x"], ['"\\ufeffx".strip()', "unchanged"], ['"\\u0085x".strip()', "x"]] },
    java: { find: /\.(?:trim|strip)\(\)/, runs: [['"\\u00a0x".strip()', "unchanged"], ['"\\ufeffx".strip()', "unchanged"], ['"\\u0085x".strip()', "unchanged"]], use: { x: ['`s.replaceAll("(?U)^\\\\s+|\\\\s+$", "")`', '"\\u00a0x".replaceAll("(?U)^\\\\s+|\\\\s+$", "")'] } },
    kotlin: { find: /\.trim\(\)/, runs: [['"\\u00a0x".trim()', "x"], ['"\\ufeffx".trim()', "unchanged"], ['"\\u0085x".trim()', "unchanged"]] },
    csharp: { find: /\.Trim\(\)/, runs: [['"\\u00a0x".Trim()', "x"], ['"\\ufeffx".Trim()', "unchanged"], ['"\\u0085x".Trim()', "x"]] },
    php: { find: /\btrim\(/, runs: [['trim("\\u{a0}x")', "unchanged"], ['trim("\\u{feff}x")', "unchanged"], ['trim("\\u{85}x")', "unchanged"]], use: { x: ["`preg_replace('/^\\s+|\\s+$/u', '', $s)`", "preg_replace('/^\\s+|\\s+$/u', '', \"\\u{a0}x\")"] } },
    ruby: { find: /\.strip\b/, runs: [['"\\u00a0x".strip', "unchanged"], ['"\\ufeffx".strip', "unchanged"], ['"\\u0085x".strip', "unchanged"]], use: { x: ['`s.gsub(/\\A[[:space:]]+|[[:space:]]+\\z/, "")`', '"\\u00a0x".gsub(/\\A[[:space:]]+|[[:space:]]+\\z/, "")'] } },
    go: { find: /\bstrings\.TrimSpace\(/, runs: [['strings.TrimSpace("\\u00a0x")', "x"], ['strings.TrimSpace("\\ufeffx")', "unchanged"], ['strings.TrimSpace("\\u0085x")', "x"]] },
    rust: { find: /\.trim(?:_start|_end)?\(\)/, runs: [['"\\u{a0}x".trim()', "x"], ['"\\u{feff}x".trim()', "unchanged"], ['"\\u{85}x".trim()', "x"]] },
    cpp: {
      find: /\bfind_first_not_of\(|\bisspace\(/,
      runs: [['std::string_view("\\u00a0x") | std::views::drop_while(isspace)', "unchanged", 'std::string_view("\\u00a0x") | std::views::drop_while(space)'], ['std::string_view("\\ufeffx") | std::views::drop_while(isspace)', "unchanged", 'std::string_view("\\ufeffx") | std::views::drop_while(space)'], ['std::string_view("\\u0085x") | std::views::drop_while(isspace)', "unchanged", 'std::string_view("\\u0085x") | std::views::drop_while(space)']],
      use: { x: ['`s.starts_with(space)` for each white space of the original, such as `"\\u00a0"`', '[] { std::string s = "\\u00a0x"; for (const std::string space : {" ", "\\u00a0", "\\u3000"}) while (s.starts_with(space)) s.erase(0, space.size()); return s; }()'] },
    },
    dart: {
      find: /\.trim(?:Left|Right)?\(\)/,
      runs: [['"\\u00a0x".trim()', "x"], ['"\\ufeffx".trim()', "x"], ['"\\u0085x".trim()', "x"]],
      use: {
        "x|x|unchanged": ['`s.replaceAll(RegExp(r"^\\s+|\\s+$"), "")`', '"\\u0085x".replaceAll(RegExp(r"^\\s+|\\s+$"), "")'],
        "x|unchanged|x": ['`s.replaceAll(RegExp(r"^(?:(?!\\ufeff)[\\s\\x85])+|(?:(?!\\ufeff)[\\s\\x85])+$"), "")`', '["\\u00a0x", "\\ufeffx", "\\u0085x"].map((s) => s.replaceAll(RegExp(r"^(?:(?!\\ufeff)[\\s\\x85])+|(?:(?!\\ufeff)[\\s\\x85])+$"), "") == "x" ? "x" : "unchanged").join("|")'],
        "unchanged|unchanged|unchanged": ['`s.replaceAll(RegExp(r"^[ \\t-\\r]+|[ \\t-\\r]+$"), "")`', '"\\u00a0x".replaceAll(RegExp(r"^[ \\t-\\r]+|[ \\t-\\r]+$"), "")'],
        unchanged: ['`s.replaceAll(RegExp(r"^[^\\S\\ufeff]+|[^\\S\\ufeff]+$"), "")`', '"\\ufeffx".replaceAll(RegExp(r"^[^\\S\\ufeff]+|[^\\S\\ufeff]+$"), "")'],
      },
    },
  },
  {
    typescript: { find: /\.toFixed\(/, runs: [["(0.125).toFixed(2)", "0.13"]], use: { "0.12": ["`Math.trunc(x * 100) / 100` when `x * 8` is odd, so exactly at a half, and the truncated number even", "((x) => (x * 8 % 2 === 1 && Math.trunc(x * 100) % 2 === 0 ? Math.trunc(x * 100) / 100 : x).toFixed(2))(0.125)"] } },
    python: { find: /[:%]\.\d+f/, runs: [['f"{0.125:.2f}"', "0.12"]], use: { "0.13": ['`Decimal(x).quantize(Decimal("0.01"), ROUND_HALF_UP)`', 'decimal.Decimal(0.125).quantize(decimal.Decimal("0.01"), decimal.ROUND_HALF_UP)'] } },
    java: { find: /%\.\d+f/, runs: [['String.format("%.2f", 0.125)', "0.13"]], use: { "0.12": ["`new BigDecimal(x).setScale(2, RoundingMode.HALF_EVEN)`", "new BigDecimal(0.125).setScale(2, RoundingMode.HALF_EVEN)"] } },
    kotlin: { find: /%\.\d+f/, runs: [['"%.2f".format(0.125)', "0.13"]], use: { "0.12": ["`BigDecimal(x).setScale(2, RoundingMode.HALF_EVEN)`", "BigDecimal(0.125).setScale(2, RoundingMode.HALF_EVEN)"] } },
    csharp: { find: /[":][FN]\d/, runs: [['0.125.ToString("F2")', "0.12"]], use: { "0.13": ["`x * 1.0000000000000002` when `x * 8` is odd, so exactly at a half", '(0.125 * 1.0000000000000002).ToString("F2")'] } },
    php: { find: /\bnumber_format\(|%\.\d+f/, runs: [["number_format(0.125, 2)", "0.13"]], use: { "0.12": ["`number_format(round($x, 2, PHP_ROUND_HALF_EVEN), 2)`", "number_format(round(0.125, 2, PHP_ROUND_HALF_EVEN), 2)"] } },
    ruby: { find: /%\.\d+f/, runs: [['format("%.2f", 0.125)', "0.12"]], use: { "0.13": ['`format("%.2f", x.to_r.round(2))`', 'format("%.2f", 0.125.to_r.round(2))'] } },
    go: { find: /%\.\d+f|'f', \d/, runs: [['fmt.Sprintf("%.2f", 0.125)', "0.12"]], use: { "0.13": ["`math.Nextafter(x, 2*x)` when `x * 8` is odd, so exactly at a half", 'fmt.Sprintf("%.2f", math.Nextafter(0.125, 2*0.125))'] } },
    rust: { find: /\{\w*:[^{}\s]*\.\d+\}/, runs: [['format!("{:.2}", 0.125)', "0.12"]], use: { "0.13": ["`x * (1.0 + f64::EPSILON)` when `x * 8.0` is odd, so exactly at a half", 'format!("{:.2}", 0.125 * (1.0 + f64::EPSILON))'] } },
    cpp: { find: /[:%]\.\d+f|\bsetprecision\(/, runs: [['std::format("{:.2f}", 0.125)', "0.12"]], use: { "0.13": ["`std::nextafter(x, 2 * x)` when `x * 8` is odd, so exactly at a half", 'std::format("{:.2f}", std::nextafter(0.125, 2 * 0.125))'] } },
    dart: {
      find: /\.toStringAsFixed\(/,
      runs: [["0.125.toStringAsFixed(2)", "0.13"]],
      use: { "0.12": ["`(x * 100).truncate() / 100` when `x * 8` is odd, so exactly at a half, and the truncated number even", "((double x) => (x * 8 % 2 == 1 && (x * 100).truncate().isEven ? (x * 100).truncate() / 100 : x).toStringAsFixed(2))(0.125)"] },
    },
  },
  {
    typescript: { find: DIVIDE, runs: [["1 / 0", "Infinity"]] },
    python: { find: DIVIDE, runs: [["1.0 / 0", "an error"]] },
    java: { runs: [["1.0 / 0", "Infinity"]] },
    kotlin: { runs: [["1.0 / 0", "Infinity"]] },
    csharp: { runs: [["1.0 / 0", "Infinity"]] },
    php: { find: DIVIDE, runs: [["1.0 / 0", "an error"]] },
    ruby: { runs: [["1.0 / 0", "Infinity"]] },
    go: { runs: [["1.0 / zero", "Infinity"]] },
    rust: { runs: [["1.0 / 0.0", "Infinity"]] },
    cpp: { runs: [["1.0 / 0.0", "Infinity"]], use: { "an error": ["`b == 0` first, then throw", '0.0 == 0 ? throw std::domain_error("") : 1.0 / 0.0'] } },
    dart: { find: DIVIDE, runs: [["1 / 0", "Infinity"]], use: { "an error": ["`b == 0` first, then throw", "0 == 0 ? throw ArgumentError() : 1 / 0"] } },
  },
  {
    // Python and Ruby keep the digits that every other sum loses (Neumaier), so a plain loop ends one digit off.
    typescript: { find: /\.reduce\(/, runs: [["[0.1, 0.2, 0.3].reduce((a, b) => a + b, 0)", "0.6000000000000001"]], use: { "0.6": ["`t = s + x; c += Math.abs(s) >= Math.abs(x) ? s - t + x : x - t + s; s = t` for every `x`, then `Number.isFinite(c) ? s + c : s`", "(() => { let s = 0, c = 0; for (const x of [0.1, 0.2, 0.3]) { const t = s + x; c += Math.abs(s) >= Math.abs(x) ? s - t + x : x - t + s; s = t; } return Number.isFinite(c) ? s + c : s; })()"] } },
    python: { find: /\bsum\(/, runs: [["sum([0.1, 0.2, 0.3])", "0.6"]], use: { "0.6000000000000001": ["`functools.reduce(operator.add, xs, 0.0)`", '__import__("functools").reduce(lambda a, b: a + b, [0.1, 0.2, 0.3], 0.0)'] } },
    java: { find: /\.sum\(\)/, runs: [["DoubleStream.of(0.1, 0.2, 0.3).sum()", "0.6"]], use: { "0.6000000000000001": ["`s += x` in a loop", "((Callable<Double>) () -> { double s = 0; for (double x : new double[] {0.1, 0.2, 0.3}) s += x; return s; }).call()"] } },
    kotlin: { find: /\.sum(?:Of)?\b/, runs: [["listOf(0.1, 0.2, 0.3).sum()", "0.6000000000000001"]], use: { "0.6": ["`DoubleStream.of(*xs).sum()`", "java.util.stream.DoubleStream.of(0.1, 0.2, 0.3).sum()"] } },
    csharp: { find: /\.Sum\(/, runs: [["new[] { 0.1, 0.2, 0.3 }.Sum()", "0.6000000000000001"]], use: { "0.6": ["`t = s + x; c += Math.Abs(s) >= Math.Abs(x) ? s - t + x : x - t + s; s = t` for every `x`, then `double.IsFinite(c) ? s + c : s`", "((Func<double>)(() => { double s = 0, c = 0; foreach (var x in new[] { 0.1, 0.2, 0.3 }) { var t = s + x; c += Math.Abs(s) >= Math.Abs(x) ? s - t + x : x - t + s; s = t; } return double.IsFinite(c) ? s + c : s; }))()"] } },
    php: { find: /\barray_sum\(/, runs: [["array_sum([0.1, 0.2, 0.3])", "0.6000000000000001", "var_export(array_sum([0.1, 0.2, 0.3]), true)"]], use: { "0.6": ["`$t = $s + $x; $c += abs($s) >= abs($x) ? $s - $t + $x : $x - $t + $s; $s = $t` for every `$x`, then `is_finite($c) ? $s + $c : $s`", "(function () { $s = $c = 0.0; foreach ([0.1, 0.2, 0.3] as $x) { $t = $s + $x; $c += abs($s) >= abs($x) ? $s - $t + $x : $x - $t + $s; $s = $t; } return var_export(is_finite($c) ? $s + $c : $s, true); })()"] } },
    ruby: { find: /\.sum\b/, runs: [["[0.1, 0.2, 0.3].sum", "0.6"]], use: { "0.6000000000000001": ["`xs.reduce(0.0, :+)`", "[0.1, 0.2, 0.3].reduce(0.0, :+)"] } },
    go: { runs: [["s += x", "0.6000000000000001", "func() float64 { s := 0.0; for _, x := range []float64{0.1, 0.2, 0.3} { s += x }; return s }()"]], use: { "0.6": ["`t := s + x`, `c += s - t + x` when `math.Abs(s) >= math.Abs(x)` and `c += x - t + s` otherwise, `s = t` for every `x`, then `s + c`, or `s` when `c` is not finite", "func() float64 { s, c := 0.0, 0.0; for _, x := range []float64{0.1, 0.2, 0.3} { t := s + x; if math.Abs(s) >= math.Abs(x) { c += s - t + x } else { c += x - t + s }; s = t }; return s + c }()"] } },
    rust: { find: /\.sum(?:::<f(?:32|64)>)?\(\)/, runs: [["[0.1, 0.2, 0.3].iter().sum::<f64>()", "0.6000000000000001"]], use: { "0.6": ["`let t = s + x; c += if s.abs() >= x.abs() { s - t + x } else { x - t + s }; s = t;` for every `x`, then `if c.is_finite() { s + c } else { s }`", "{ let (mut s, mut c) = (0.0f64, 0.0f64); for x in [0.1f64, 0.2, 0.3] { let t = s + x; c += if s.abs() >= x.abs() { s - t + x } else { x - t + s }; s = t; } if c.is_finite() { s + c } else { s } }"] } },
    cpp: { find: /\bstd::(?:accumulate|reduce)\(/, runs: [["std::accumulate(xs.begin(), xs.end(), 0.0)", "0.6000000000000001", '[] { std::vector<double> xs{0.1, 0.2, 0.3}; return std::accumulate(xs.begin(), xs.end(), 0.0) == 0.6 ? "0.6" : "0.6000000000000001"; }()']], use: { "0.6": ["`t = s + x; c += std::abs(s) >= std::abs(x) ? s - t + x : x - t + s; s = t;` for every `x`, then `std::isfinite(c) ? s + c : s`", '[] { double s = 0, c = 0; for (double x : {0.1, 0.2, 0.3}) { double t = s + x; c += std::abs(s) >= std::abs(x) ? s - t + x : x - t + s; s = t; } return s + c == 0.6 ? "0.6" : "0.6000000000000001"; }()'] } },
    dart: { find: /\.(?:reduce|fold)\(/, runs: [["[0.1, 0.2, 0.3].reduce((a, b) => a + b)", "0.6000000000000001"]], use: { "0.6": ["`t = s + x; c += s.abs() >= x.abs() ? s - t + x : x - t + s; s = t;` for every `x`, then `c.isFinite ? s + c : s`", "(() { var s = 0.0, c = 0.0; for (final x in [0.1, 0.2, 0.3]) { final t = s + x; c += s.abs() >= x.abs() ? s - t + x : x - t + s; s = t; } return c.isFinite ? s + c : s; })()"] } },
  },
  {
    typescript: { find: /\.toUpperCase\(/, runs: [['"ß".toUpperCase()', "SS"]] },
    python: { find: /\.upper\(/, runs: [['"ß".upper()', "SS"]] },
    java: { find: /\.toUpperCase\(/, runs: [['"ß".toUpperCase()', "SS"]] },
    kotlin: { find: /\.uppercase\(/, runs: [['"ß".uppercase()', "SS"]] },
    csharp: { find: /\.ToUpper(?:Invariant)?\(/, runs: [['"ß".ToUpperInvariant()', "ß"]] },
    php: { find: /\b(?:mb_)?strtoupper\(/, runs: [['strtoupper("ß")', "ß"]], use: { SS: ["`mb_strtoupper($s)`", 'mb_strtoupper("ß")'] } },
    ruby: { find: /\.upcase\b/, runs: [['"ß".upcase', "SS"]] },
    go: { find: /\bstrings\.ToUpper\(/, runs: [['strings.ToUpper("ß")', "ß"]] },
    rust: { find: /\.to_uppercase\(\)/, runs: [['"ß".to_uppercase()', "SS"]] },
    cpp: { find: /\btoupper\(/, runs: [['std::string_view("ß") | std::views::transform(toupper)', "ß", 'std::string_view("ß") | std::views::transform(upper)']], use: { SS: ["a table for the letters outside ASCII, such as `SS` for `ß`", 'std::regex_replace("ß", std::regex("ß"), "SS")'] } },
    dart: { find: /\.toUpperCase\(/, runs: [['"ß".toUpperCase()', "ß"]], use: { SS: ['`s.toUpperCase().replaceAll("ß", "SS")`', '"ß".toUpperCase().replaceAll("ß", "SS")'] } },
  },
  {
    typescript: { find: /\.get(?:UTC)?Day\(/, runs: [['new Date("2024-01-28").getUTCDay()', "0"]], use: { "6": ["`(d.getUTCDay() + 6) % 7`", '(new Date("2024-01-28").getUTCDay() + 6) % 7'], "7": ["`d.getUTCDay() || 7`", 'new Date("2024-01-28").getUTCDay() || 7'] } },
    python: { find: /\.weekday\(/, runs: [["date(2024, 1, 28).weekday()", "6"]], use: { "0": ["`d.isoweekday() % 7`", "date(2024, 1, 28).isoweekday() % 7"], "7": ["`d.isoweekday()`", "date(2024, 1, 28).isoweekday()"] } },
    java: { find: /\.getDayOfWeek\(/, runs: [["LocalDate.of(2024, 1, 28).getDayOfWeek().getValue()", "7"]], use: { "0": ["`d.getDayOfWeek().getValue() % 7`", "LocalDate.of(2024, 1, 28).getDayOfWeek().getValue() % 7"], "6": ["`d.getDayOfWeek().getValue() - 1`", "LocalDate.of(2024, 1, 28).getDayOfWeek().getValue() - 1"] } },
    kotlin: { find: /\.dayOfWeek\b/, runs: [["LocalDate.of(2024, 1, 28).dayOfWeek.value", "7"]], use: { "0": ["`d.dayOfWeek.value % 7`", "LocalDate.of(2024, 1, 28).dayOfWeek.value % 7"], "6": ["`d.dayOfWeek.value - 1`", "LocalDate.of(2024, 1, 28).dayOfWeek.value - 1"] } },
    csharp: { find: /\.DayOfWeek\b/, runs: [["(int)new DateTime(2024, 1, 28).DayOfWeek", "0"]], use: { "6": ["`((int)d.DayOfWeek + 6) % 7`", "((int)new DateTime(2024, 1, 28).DayOfWeek + 6) % 7"] } },
    php: { find: /\b(?:date|format)\(["'][wN]/, runs: [['(new DateTime("2024-01-28"))->format("w")', "0"]], use: { "6": ["`format(\"N\") - 1`", '(new DateTime("2024-01-28"))->format("N") - 1'], "7": ["`format(\"N\")`", '(new DateTime("2024-01-28"))->format("N")'] } },
    ruby: { find: /\.wday\b/, runs: [["Date.new(2024, 1, 28).wday", "0"]], use: { "6": ["`(d.wday + 6) % 7`", "(Date.new(2024, 1, 28).wday + 6) % 7"], "7": ["`d.cwday`", "Date.new(2024, 1, 28).cwday"] } },
    go: { find: /\.Weekday\(\)/, runs: [["int(time.Date(2024, 1, 28, 0, 0, 0, 0, time.UTC).Weekday())", "0"]], use: { "6": ["`(int(t.Weekday()) + 6) % 7`", "(int(time.Date(2024, 1, 28, 0, 0, 0, 0, time.UTC).Weekday()) + 6) % 7"] } },
    cpp: { find: /\bc_encoding\(|\btm_wday\b/, runs: [["std::chrono::weekday(std::chrono::year(2024) / 1 / 28).c_encoding()", "0"]], use: { "6": ["`(d.c_encoding() + 6) % 7`", "(std::chrono::weekday(std::chrono::year(2024) / 1 / 28).c_encoding() + 6) % 7"], "7": ["`d.iso_encoding()`", "std::chrono::weekday(std::chrono::year(2024) / 1 / 28).iso_encoding()"] } },
    dart: { find: /\.weekday\b/, runs: [["DateTime.utc(2024, 1, 28).weekday", "7"]], use: { "0": ["`d.weekday % 7`", "DateTime.utc(2024, 1, 28).weekday % 7"], "6": ["`d.weekday - 1`", "DateTime.utc(2024, 1, 28).weekday - 1"] } },
  },
  {
    typescript: { find: /\.(?:sort|toSorted)\(\s*[^)\s]/, runs: [["xs.sort(compare)", "equal items in their old order", 'order(marked().sort((a, b) => a % 2 - b % 2))']] },
    python: { find: /\bsorted\(|\.sort\(/, runs: [["sorted(xs, key=key)", "equal items in their old order", "order(sorted(range(50), key=lambda x: x % 2))"]] },
    java: { find: /\.sort(?:ed)?\(/, runs: [["xs.sort(comparator)", "equal items in their old order", "order(IntStream.range(0, 50).boxed().sorted(Comparator.comparing(x -> x % 2)).toList())"]] },
    kotlin: { find: /\.sort(?:ed)?(?:By|With)\w*/, runs: [["xs.sortedBy(key)", "equal items in their old order", "order((0 until 50).sortedBy { it % 2 })"]] },
    csharp: { runs: [["xs.Sort(comparison)", "equal items in another order", "order(sortedInPlace())"]], use: { "equal items in their old order": ["`xs.OrderBy(key)`", "order(Enumerable.Range(0, 50).OrderBy(x => x % 2).ToList())"] } },
    php: { find: /\bu?sort\(/, runs: [["usort($xs, $compare)", "equal items in their old order", "order(usorted(range(0, 49), fn($a, $b) => $a % 2 <=> $b % 2))"]] },
    ruby: { runs: [["xs.sort_by(&key)", "equal items in another order", "order((0...50).sort_by { |x| x % 2 })"]], use: { "equal items in their old order": ["`xs.each_with_index.sort_by { |x, i| [key(x), i] }`", "order((0...50).each_with_index.sort_by { |x, i| [x % 2, i] }.map(&:first))"] } },
    go: { runs: [["sort.Slice(xs, less)", "equal items in another order", "order(func(xs []int) { sort.Slice(xs, func(i, j int) bool { return xs[i]%2 < xs[j]%2 }) })"]], use: { "equal items in their old order": ["`slices.SortStableFunc`", "order(func(xs []int) { slices.SortStableFunc(xs, func(a, b int) int { return a%2 - b%2 }) })"] } },
    rust: { runs: [["xs.sort_unstable_by(compare)", "equal items in another order", "order(|xs| xs.sort_unstable_by_key(|x| x % 2))"]], use: { "equal items in their old order": ["`xs.sort_by`", "order(|xs| xs.sort_by_key(|x| x % 2))"] } },
    cpp: { runs: [["std::sort(xs.begin(), xs.end(), compare)", "equal items in another order", "order([](auto& xs) { std::sort(xs.begin(), xs.end(), [](int a, int b) { return a % 2 < b % 2; }); })"]], use: { "equal items in their old order": ["`std::stable_sort`", "order([](auto& xs) { std::stable_sort(xs.begin(), xs.end(), [](int a, int b) { return a % 2 < b % 2; }); })"] } },
    dart: { runs: [["xs.sort(compare)", "equal items in another order", "order(List.generate(50, (i) => i)..sort((a, b) => a % 2 - b % 2))"]], use: { "equal items in their old order": ["`xs.indexed` with the index as the second sort key", "order([for (final (_, x) in List.generate(50, (i) => i).indexed.toList()..sort((a, b) => a.$2 % 2 != b.$2 % 2 ? a.$2 % 2 - b.$2 % 2 : a.$1 - b.$1)) x])"] } },
  },
];

const row = (trap: Trap, language: string): Row | undefined => trap[language === "javascript" ? "typescript" : language];

interface Difference {
  readonly original: string;
  readonly gives: string;
  /** Second half of the line: what the port's call gives and what to write. */
  readonly port: string;
}

/** The first input whose result differs between an original and a port. */
function difference(trap: Trap, source: string, target: string): Difference | undefined {
  const from = row(trap, source);
  const to = row(trap, target);
  if (from === undefined || to === undefined) return undefined;
  const at = from.runs.findIndex(([, gives], i) => to.runs[i] !== undefined && to.runs[i]![1] !== gives);
  if (at === -1) return undefined;
  const [code, gives] = from.runs[at]!;
  const [other, result] = to.runs[at]!;
  const use = to.use?.[from.runs.map((r) => r[1]).join("|")] ?? to.use?.[gives];
  return { original: `\`${code}\``, gives, port: `\`${other}\` gives ${result}.${use === undefined ? "" : ` Use ${use[0]}.`}` };
}

/** Lines `trapsFor` returns at most. */
const MOST = 8;
/** Lines of a reference page, and how many original languages a line has to matter to. */
const PAGE = 6;
const SHARED = 3;

/** What a port of `text` has to watch for: one line per construct that occurs in it. */
export function trapsFor(source: string, target: string, text: string): string[] {
  return TRAPS.flatMap((trap) => {
    if (row(trap, source)?.find?.test(text) !== true) return [];
    const d = difference(trap, source, target);
    return d === undefined ? [] : [`${d.original} gives ${d.gives}. In the port, ${d.port}`];
  }).slice(0, MOST);
}

/** The lines that matter to most originals of one target, for its reference page. */
export function trapsInto(target: string, sources: readonly string[], title: (id: string) => string): string[] {
  const originals = sources.filter((id) => id !== "javascript" || !sources.includes("typescript"));
  return TRAPS.flatMap((trap) => {
    const groups = new Map<string, { line: string; from: string[] }>();
    for (const source of originals) {
      const d = difference(trap, source, target);
      if (d === undefined) continue;
      const key = `${d.gives}|${d.port}`;
      const group = groups.get(key) ?? { line: `${d.original} gives ${d.gives}. In the port, ${d.port}`, from: [] };
      group.from.push(title(source));
      groups.set(key, group);
    }
    const [largest] = [...groups.values()].sort((a, b) => b.from.length - a.from.length);
    return largest === undefined || largest.from.length < Math.min(SHARED, originals.length) ? [] : [`${largest.from.join(", ")}: ${largest.line}`];
  }).slice(0, PAGE);
}
