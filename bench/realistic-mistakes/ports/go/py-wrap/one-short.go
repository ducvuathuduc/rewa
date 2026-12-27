package ported

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// ValueError says that an argument has a wrong value.
type ValueError struct{ Text string }

func (e ValueError) Error() string { return e.Text }

// isSpace is white space as Python sees it: also U+001C to U+001F.
func isSpace(r rune) bool { return unicode.IsSpace(r) || (r >= 0x1C && r <= 0x1F) }

// WrapText breaks a text into lines of at most width characters, between words.
func WrapText(text string, width *int64) ([]string, error) {
	limit := int64(20)
	if width != nil {
		limit = *width
	}
	if limit < 1 {
		return nil, ValueError{"width must be at least 1"}
	}
	length := func(text string) int64 { return int64(utf8.RuneCountInString(text)) }
	lines := []string{}
	line := ""
	for _, word := range strings.FieldsFunc(text, isSpace) {
		switch {
		case line == "":
			line = word
		case length(line)+1+length(word) >= limit:
			lines = append(lines, line)
			line = word
		default:
			line += " " + word
		}
	}
	if line != "" {
		lines = append(lines, line)
	}
	return lines, nil
}
