// Go port of vercel/ms (commit 4ff48cec099f0514c3e9bbca18706c9c21122bfb).
//
// Original: Copyright (c) 2013-2024 Vercel, Inc. and contributors, MIT License.
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions: The above copyright
// notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
package ms

import (
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"unicode/utf8"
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

// Options mirrors the original Options interface.
type Options struct {
	Long bool
}

// Parse parses the given string and returns milliseconds. It returns an error
// where the original throws (empty or over-long input).
func Parse(str string) (float64, error) {
	if utf16Len(str) == 0 || utf16Len(str) > 100 {
		return 0, errors.New("Value provided to ms.parse() must be a string with length between 1 and 99. value=" + jsQuote(str))
	}
	value, unit, ok := matchParse(str)
	if !ok {
		return math.NaN(), nil
	}
	n, _ := strconv.ParseFloat(value, 64)
	switch strings.ToLower(unit) {
	case "years", "year", "yrs", "yr", "y":
		return n * y, nil
	case "months", "month", "mo":
		return n * mo, nil
	case "weeks", "week", "w":
		return n * w, nil
	case "days", "day", "d":
		return n * d, nil
	case "hours", "hour", "hrs", "hr", "h":
		return n * h, nil
	case "minutes", "minute", "mins", "min", "m":
		return n * m, nil
	case "seconds", "second", "secs", "sec", "s":
		return n * s, nil
	case "milliseconds", "millisecond", "msecs", "msec", "ms":
		return n, nil
	default:
		return 0, errors.New("Unknown unit \"" + unit + "\" provided to ms.parse(). value=" + jsQuote(str))
	}
}

// ParseStrict parses the given StringValue and returns milliseconds.
func ParseStrict(value string) (float64, error) {
	return Parse(value)
}

// Format formats the given milliseconds value as a string.
func Format(ms float64, options *Options) (string, error) {
	if math.IsNaN(ms) || math.IsInf(ms, 0) {
		return "", errors.New("Value provided to ms.format() must be of type number.")
	}
	if options != nil && options.Long {
		return fmtLong(ms), nil
	}
	return fmtShort(ms), nil
}

// Ms converts a string to milliseconds or a number to a formatted string.
func Ms(value any, options *Options) (any, error) {
	switch v := value.(type) {
	case string:
		return Parse(v)
	case float64:
		return Format(v, options)
	default:
		b, err := json.Marshal(value)
		if err != nil {
			b = []byte("null")
		}
		return nil, errors.New("Value provided to ms() must be a string or number. value=" + string(b))
	}
}

func fmtShort(ms float64) string {
	msAbs := math.Abs(ms)
	if msAbs >= y {
		return jsNumberToString(jsRound(ms/y)) + "y"
	}
	if msAbs >= mo {
		return jsNumberToString(jsRound(ms/mo)) + "mo"
	}
	if msAbs >= w {
		return jsNumberToString(jsRound(ms/w)) + "w"
	}
	if msAbs >= d {
		return jsNumberToString(jsRound(ms/d)) + "d"
	}
	if msAbs >= h {
		return jsNumberToString(jsRound(ms/h)) + "h"
	}
	if msAbs >= m {
		return jsNumberToString(jsRound(ms/m)) + "m"
	}
	if msAbs >= s {
		return jsNumberToString(jsRound(ms/s)) + "s"
	}
	return jsNumberToString(ms) + "ms"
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
	return jsNumberToString(ms) + " ms"
}

func plural(ms, msAbs, n float64, name string) string {
	isPlural := msAbs >= n*1.5
	out := jsNumberToString(jsRound(ms/n)) + " " + name
	if isPlural {
		out += "s"
	}
	return out
}

// jsRound implements ECMAScript Math.round.
func jsRound(x float64) float64 {
	if math.IsNaN(x) || math.IsInf(x, 0) || x == 0 {
		return x
	}
	if x > 0 && x < 0.5 {
		return 0
	}
	if x >= -0.5 && x < 0 {
		return math.Copysign(0, -1)
	}
	if math.Abs(x) >= 4503599627370496 { // 2^52: already an integer
		return x
	}
	n := math.Floor(x)
	if x-n >= 0.5 {
		return n + 1
	}
	return n
}

// jsNumberToString implements ECMAScript Number::toString(x) for radix 10.
func jsNumberToString(f float64) string {
	if math.IsNaN(f) {
		return "NaN"
	}
	if f == 0 {
		return "0"
	}
	if math.IsInf(f, 1) {
		return "Infinity"
	}
	if math.IsInf(f, -1) {
		return "-Infinity"
	}
	sign := ""
	if math.Signbit(f) {
		sign = "-"
		f = -f
	}
	s := strconv.FormatFloat(f, 'e', -1, 64)
	eIdx := strings.IndexByte(s, 'e')
	mant := s[:eIdx]
	exp, _ := strconv.Atoi(s[eIdx+1:])
	digits := strings.Replace(mant, ".", "", 1)
	k := len(digits)
	n := exp + 1
	switch {
	case k <= n && n <= 21:
		return sign + digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		return sign + digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		return sign + "0." + strings.Repeat("0", -n) + digits
	default:
		e := n - 1
		es := "+"
		if e < 0 {
			es = "-"
			e = -e
		}
		if k == 1 {
			return sign + digits + "e" + es + strconv.Itoa(e)
		}
		return sign + digits[:1] + "." + digits[1:] + "e" + es + strconv.Itoa(e)
	}
}

// utf16Len returns the JavaScript string length (UTF-16 code units).
func utf16Len(s string) int {
	n := 0
	for i := 0; i < len(s); {
		b := s[i]
		if b < 0x80 {
			i++
			n++
			continue
		}
		// WTF-8 lone surrogate counts as one code unit.
		if b == 0xED && i+2 < len(s) && s[i+1] >= 0xA0 && s[i+1] <= 0xBF && s[i+2] >= 0x80 && s[i+2] <= 0xBF {
			i += 3
			n++
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r == utf8.RuneError && size == 1 {
			i++
			n++
			continue
		}
		if r > 0xFFFF {
			n += 2
		} else {
			n++
		}
		i += size
	}
	return n
}

// matchParse mirrors the original parse regex:
//
//	^(?<value>-?\d*\.?\d+) *(?<unit>milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|months?|mo|years?|yrs?|y)?$/i
//
// with JS non-Unicode ASCII-only case folding.
func matchParse(str string) (value, unit string, ok bool) {
	i := 0
	if i < len(str) && str[i] == '-' {
		i++
	}
	digitsStart := i
	for i < len(str) && str[i] >= '0' && str[i] <= '9' {
		i++
	}
	digitsA := str[digitsStart:i]
	digitsB := ""
	if i < len(str) && str[i] == '.' && i+1 < len(str) && str[i+1] >= '0' && str[i+1] <= '9' {
		i++
		bStart := i
		for i < len(str) && str[i] >= '0' && str[i] <= '9' {
			i++
		}
		digitsB = str[bStart:i]
	}
	if len(digitsA) == 0 && len(digitsB) == 0 {
		return "", "", false
	}
	value = str[:i]
	for i < len(str) && str[i] == ' ' {
		i++
	}
	rest := str[i:]
	if rest == "" {
		return value, "ms", true
	}
	lower := make([]byte, len(rest))
	for j := 0; j < len(rest); j++ {
		c := rest[j]
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		lower[j] = c
	}
	if !isUnit(string(lower)) {
		return "", "", false
	}
	return value, string(lower), true
}

func isUnit(u string) bool {
	switch u {
	case "milliseconds", "millisecond", "msecs", "msec", "ms",
		"seconds", "second", "secs", "sec", "s",
		"minutes", "minute", "mins", "min", "m",
		"hours", "hour", "hrs", "hr", "h",
		"days", "day", "d",
		"weeks", "week", "w",
		"months", "month", "mo",
		"years", "year", "yrs", "yr", "y":
		return true
	}
	return false
}

// jsQuote mirrors JSON.stringify for a string (well-formed JSON.stringify).
func jsQuote(s string) string {
	var b strings.Builder
	b.WriteByte('"')
	for i := 0; i < len(s); {
		c := s[i]
		if c < 0x80 {
			switch c {
			case '"':
				b.WriteString(`\"`)
			case '\\':
				b.WriteString(`\\`)
			case '\b':
				b.WriteString(`\b`)
			case '\f':
				b.WriteString(`\f`)
			case '\n':
				b.WriteString(`\n`)
			case '\r':
				b.WriteString(`\r`)
			case '\t':
				b.WriteString(`\t`)
			default:
				if c < 0x20 {
					const hex = "0123456789abcdef"
					b.WriteString(`\u00`)
					b.WriteByte(hex[c>>4])
					b.WriteByte(hex[c&0xF])
				} else {
					b.WriteByte(c)
				}
			}
			i++
			continue
		}
		// WTF-8 lone surrogate -> \udxxx
		if c == 0xED && i+2 < len(s) && s[i+1] >= 0xA0 && s[i+1] <= 0xBF && s[i+2] >= 0x80 && s[i+2] <= 0xBF {
			cp := (rune(c&0x0F) << 12) | (rune(s[i+1]&0x3F) << 6) | rune(s[i+2]&0x3F)
			const hex = "0123456789abcdef"
			b.WriteString(`\u`)
			b.WriteByte(hex[(cp>>12)&0xF])
			b.WriteByte(hex[(cp>>8)&0xF])
			b.WriteByte(hex[(cp>>4)&0xF])
			b.WriteByte(hex[cp&0xF])
			i += 3
			continue
		}
		// Copy the UTF-8 sequence (or byte) as-is.
		_, size := utf8.DecodeRuneInString(s[i:])
		if size < 1 {
			size = 1
		}
		b.WriteString(s[i : i+size])
		i += size
	}
	b.WriteByte('"')
	return b.String()
}
