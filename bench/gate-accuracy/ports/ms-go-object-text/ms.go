// Package ms is a Go port of vercel/ms (MIT licensed; see LICENSE).
package ms

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

const (
	s  = 1000.0
	m  = s * 60
	h  = m * 60
	d  = h * 24
	w  = d * 7
	y  = d * 365.25
	mo = y / 12
)

// Options mirrors the JavaScript options object.
type Options struct {
	Long bool
}

// Undefined represents the JavaScript value undefined.
type Undefined struct{}

// BigInt represents a JavaScript bigint as its decimal text.
type BigInt string

// JsObject is an insertion-ordered JavaScript object.
type JsObject struct {
	Keys []string
	Vals []any
}

// Get returns the value stored under key.
func (o *JsObject) Get(key string) (any, bool) {
	for i, k := range o.Keys {
		if k == key {
			return o.Vals[i], true
		}
	}
	return nil, false
}

// Set stores a value, keeping the original position of an existing key.
func (o *JsObject) Set(key string, val any) {
	for i, k := range o.Keys {
		if k == key {
			o.Vals[i] = val
			return
		}
	}
	o.Keys = append(o.Keys, key)
	o.Vals = append(o.Vals, val)
}

type jsErr struct {
	typ string
	msg string
}

func (e *jsErr) Error() string  { return e.msg }
func (e *jsErr) JSName() string { return e.typ }

func newError(msg string) error       { return &jsErr{"Error", msg} }
func newTypeError(msg string) error   { return &jsErr{"TypeError", msg} }
func newSyntaxError(msg string) error { return &jsErr{"SyntaxError", msg} }
func newRangeError(msg string) error  { return &jsErr{"RangeError", msg} }
func bigIntStringifyError() error     { return newTypeError("Do not know how to serialize a BigInt") }

// Ms mirrors the exported ms() function.
func Ms(value any, options *Options) (any, error) {
	switch v := value.(type) {
	case string:
		return Parse(v)
	case float64:
		return Format(v, options)
	default:
		s, err := JSONStringify(value)
		if err != nil {
			return nil, err
		}
		return nil, newError("Value provided to ms() must be a string or number. value=" + s)
	}
}

// Parse parses a millisecond string.
func Parse(value any) (float64, error) {
	str, ok := value.(string)
	if !ok || utf16Len(str) == 0 || utf16Len(str) > 100 {
		s, err := JSONStringify(value)
		if err != nil {
			return 0, err
		}
		return 0, newError("Value provided to ms.parse() must be a string with length between 1 and 99. value=" + s)
	}

	valStr, unit, matched := matchParseString(str)
	if !matched {
		return math.NaN(), nil
	}

	n, err := parseJSFloat(valStr)
	if err != nil {
		return math.NaN(), nil
	}

	switch unit {
	case "", "ms", "msec", "msecs", "millisecond", "milliseconds":
		return n, nil
	case "s", "sec", "secs", "second", "seconds":
		return n * s, nil
	case "m", "min", "mins", "minute", "minutes":
		return n * m, nil
	case "h", "hr", "hrs", "hour", "hours":
		return n * h, nil
	case "d", "day", "days":
		return n * d, nil
	case "w", "week", "weeks":
		return n * w, nil
	case "mo", "month", "months":
		return n * mo, nil
	case "y", "yr", "yrs", "year", "years":
		return n * y, nil
	default:
		s, err := JSONStringify(str)
		if err != nil {
			return 0, err
		}
		return 0, newError(fmt.Sprintf("Unknown unit %q provided to ms.parse(). value=%s", unit, s))
	}
}

// ParseStrict mirrors parseStrict(); at runtime it is identical to Parse.
func ParseStrict(value any) (float64, error) {
	return Parse(value)
}

// Format mirrors the exported format() function.
func Format(ms float64, options *Options) (string, error) {
	if math.IsNaN(ms) || math.IsInf(ms, 0) {
		return "", newError("Value provided to ms.format() must be of type number.")
	}
	if options != nil && options.Long {
		return fmtLong(ms), nil
	}
	return fmtShort(ms), nil
}

func fmtShort(ms float64) string {
	msAbs := math.Abs(ms)
	if msAbs >= y {
		return NumberToString(jsRound(ms/y)) + "y"
	}
	if msAbs >= mo {
		return NumberToString(jsRound(ms/mo)) + "mo"
	}
	if msAbs >= w {
		return NumberToString(jsRound(ms/w)) + "w"
	}
	if msAbs >= d {
		return NumberToString(jsRound(ms/d)) + "d"
	}
	if msAbs >= h {
		return NumberToString(jsRound(ms/h)) + "h"
	}
	if msAbs >= m {
		return NumberToString(jsRound(ms/m)) + "m"
	}
	if msAbs >= s {
		return NumberToString(jsRound(ms/s)) + "s"
	}
	return NumberToString(ms) + "ms"
}

func fmtLong(ms float64) string {
	msAbs := math.Abs(ms)
	if msAbs >= y {
		return plural(ms, msAbs, y, "year")
	}
	if msAbs >= mo {
		return plural(ms, msAbs, mo, "month")
	}
	if msAbs >= w {
		return plural(ms, msAbs, w, "week")
	}
	if msAbs >= d {
		return plural(ms, msAbs, d, "day")
	}
	if msAbs >= h {
		return plural(ms, msAbs, h, "hour")
	}
	if msAbs >= m {
		return plural(ms, msAbs, m, "minute")
	}
	if msAbs >= s {
		return plural(ms, msAbs, s, "second")
	}
	return NumberToString(ms) + " ms"
}

func plural(ms, msAbs, n float64, name string) string {
	isPlural := msAbs >= n*1.5
	out := NumberToString(jsRound(ms/n)) + " " + name
	if isPlural {
		out += "s"
	}
	return out
}

// jsRound implements JavaScript Math.round (ties toward +Infinity, preserves -0).
func jsRound(x float64) float64 {
	if math.IsNaN(x) || math.IsInf(x, 0) || x == 0 {
		return x
	}
	if x > 0 && x < 0.5 {
		return 0
	}
	if x < 0 && x >= -0.5 {
		return math.Copysign(0, -1)
	}
	if math.Abs(x) >= 4503599627370496 {
		return x
	}
	f := math.Floor(x)
	if x-f >= 0.5 {
		return f + 1
	}
	return f
}

// NumberToString implements ECMAScript Number::toString for radix 10.
func NumberToString(x float64) string {
	if math.IsNaN(x) {
		return "NaN"
	}
	if x == 0 {
		return "0"
	}
	if math.IsInf(x, 1) {
		return "Infinity"
	}
	if math.IsInf(x, -1) {
		return "-Infinity"
	}
	neg := x < 0
	if neg {
		x = -x
	}
	e := strconv.FormatFloat(x, 'e', -1, 64)
	epos := strings.IndexByte(e, 'e')
	mantissa := e[:epos]
	exp, _ := strconv.Atoi(e[epos+1:])
	digits := strings.Replace(mantissa, ".", "", 1)
	k := len(digits)
	n := exp + 1

	var out string
	switch {
	case k <= n && n <= 21:
		out = digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		out = digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		out = "0." + strings.Repeat("0", -n) + digits
	default:
		ex := n - 1
		sign := "+"
		if ex < 0 {
			sign = "-"
			ex = -ex
		}
		if k == 1 {
			out = digits + "e" + sign + strconv.Itoa(ex)
		} else {
			out = digits[:1] + "." + digits[1:] + "e" + sign + strconv.Itoa(ex)
		}
	}
	if neg {
		out = "-" + out
	}
	return out
}

// utf16Len counts JavaScript string length (UTF-16 code units).
func utf16Len(s string) int {
	n := 0
	for i := 0; i < len(s); {
		r, size := decodeWTF8(s, i)
		if r > 0xFFFF {
			n += 2
		} else {
			n++
		}
		i += size
	}
	return n
}

// matchParseString matches the regex from index.ts without backtracking surprises.
func matchParseString(str string) (value, unit string, ok bool) {
	i := 0
	n := len(str)
	if i < n && str[i] == '-' {
		i++
	}
	digitsStart := i
	for i < n && str[i] >= '0' && str[i] <= '9' {
		i++
	}
	intDigits := i - digitsStart
	if i < n && str[i] == '.' {
		j := i + 1
		for j < n && str[j] >= '0' && str[j] <= '9' {
			j++
		}
		if j > i+1 {
			i = j
		} else if intDigits == 0 {
			return "", "", false
		}
	} else if intDigits == 0 {
		return "", "", false
	}
	valueEnd := i
	for i < n && str[i] == ' ' {
		i++
	}
	unitStart := i
	rawUnit := str[unitStart:]
	lower, valid := asciiLowerUnit(rawUnit)
	if !valid {
		return "", "", false
	}
	return str[:valueEnd], lower, true
}

// asciiLowerUnit validates the unit regex (ASCII case-insensitive).
func asciiLowerUnit(u string) (string, bool) {
	if len(u) == 0 {
		return "", true
	}
	var b strings.Builder
	for i := 0; i < len(u); i++ {
		c := u[i]
		if c >= 'a' && c <= 'z' {
			b.WriteByte(c)
		} else if c >= 'A' && c <= 'Z' {
			b.WriteByte(c + 32)
		} else {
			return "", false
		}
	}
	s := b.String()
	switch s {
	case "milliseconds", "millisecond", "msecs", "msec", "ms",
		"seconds", "second", "secs", "sec", "s",
		"minutes", "minute", "mins", "min", "m",
		"hours", "hour", "hrs", "hr", "h",
		"days", "day", "d",
		"weeks", "week", "w",
		"months", "month", "mo",
		"years", "year", "yrs", "yr", "y":
		return s, true
	}
	return "", false
}

// parseJSFloat parses the regex-matched decimal (always valid).
func parseJSFloat(s string) (float64, error) {
	if strings.HasPrefix(s, ".") {
		s = "0" + s
	} else if strings.HasPrefix(s, "-.") {
		s = "-0" + s[1:]
	}
	return strconv.ParseFloat(s, 64)
}
