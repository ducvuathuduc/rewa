package ported

import (
	"strconv"
	"strings"
	"unicode"
)

// SyntaxError says that a text is not a duration.
type SyntaxError struct{ Text string }

func (e SyntaxError) Error() string { return e.Text }

type unit struct {
	name   string
	factor float64
}

var units = []unit{{"ms", 1}, {"s", 1000}, {"m", 60000}, {"h", 3600000}, {"d", 86400000}}

// isSpace is white space as JavaScript sees it.
func isSpace(r rune) bool { return r == 0xFEFF || (r != 0x85 && unicode.IsSpace(r)) }

// ParseDuration gives the milliseconds of a duration: "1h30m" gives 5400000.
func ParseDuration(text string) (float64, error) {
	input := strings.TrimFunc(text, isSpace)
	if input == "" {
		return 0, SyntaxError{"empty duration"}
	}
	bad := SyntaxError{"bad duration: " + input}
	var total int32
	for rest := input; rest != ""; {
		digits := 0
		for digits < len(rest) && rest[digits] >= '0' && rest[digits] <= '9' {
			digits++
		}
		if digits == 0 {
			return 0, bad
		}
		count, _ := strconv.ParseFloat(rest[:digits], 64)
		found := false
		for _, u := range units {
			if strings.HasPrefix(rest[digits:], u.name) {
				total += int32(int64(count * u.factor))
				rest = rest[digits+len(u.name):]
				found = true
				break
			}
		}
		if !found {
			return 0, bad
		}
	}
	return float64(total), nil
}
