// Package sample is the sample library in Go; see tests/fixtures/kits/typescript/src/sample.ts.
package sample

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type Line struct {
	Name     string  `json:"name"`
	Quantity float64 `json:"quantity"`
	Price    float64 `json:"price"`
}

type Range struct {
	Start int64 `json:"start"`
	End   int64 `json:"end"`
}

// ErrValue is text that is no range.
var ErrValue = errors.New("invalid range")

// RangeError is a number outside the numbers a function takes.
type RangeError struct{ message string }

func (e *RangeError) Error() string { return e.message }

func Slug(title string, max *float64) string {
	var out []byte
	for _, c := range title {
		if c >= 'A' && c <= 'Z' {
			c += 'a' - 'A'
		}
		if c >= 'a' && c <= 'z' || c >= '0' && c <= '9' {
			out = append(out, byte(c))
		} else if len(out) > 0 && out[len(out)-1] != '-' {
			out = append(out, '-')
		}
	}
	if max != nil && float64(len(out)) > *max {
		out = out[:int(math.Max(0, *max))]
	}
	return strings.TrimSuffix(string(out), "-")
}

func Median(values []float64) *float64 {
	var sorted []float64
	for _, v := range values {
		if !math.IsNaN(v) && !math.IsInf(v, 0) {
			sorted = append(sorted, v)
		}
	}
	if len(sorted) == 0 {
		return nil
	}
	slices.SortStableFunc(sorted, func(a, b float64) int {
		if a < b {
			return -1
		} else if a > b {
			return 1
		}
		return 0
	})
	mid := len(sorted) / 2
	middle := sorted[mid]
	if len(sorted)%2 == 0 {
		middle = (sorted[mid-1] + sorted[mid]) / 2
	}
	return &middle
}

func WordCount(text string) map[string]int64 {
	counts := map[string]int64{}
	for _, word := range strings.Split(text, " ") {
		if word != "" {
			counts[word]++
		}
	}
	return counts
}

var rangePattern = regexp.MustCompile(`^([0-9]{1,9})-([0-9]{1,9})$`)

func ParseRange(spec string) (Range, error) {
	m := rangePattern.FindStringSubmatch(spec)
	if m == nil {
		return Range{}, fmt.Errorf("%w: %s", ErrValue, spec)
	}
	start, _ := strconv.ParseInt(m[1], 10, 64)
	end, _ := strconv.ParseInt(m[2], 10, 64)
	if start > end {
		return Range{}, &RangeError{fmt.Sprintf("range ends before it starts: %d > %d", start, end)}
	}
	return Range{start, end}, nil
}

func Total(lines []Line, discount *float64) float64 {
	sum := 0.0
	for _, line := range lines {
		sum += float64(line.Quantity * line.Price)
	}
	rate := 0.0
	if discount != nil {
		rate = *discount
	}
	return sum - float64(sum*rate)
}

func Chunk(items []string, size float64) ([][]string, error) {
	if !(size >= 1) {
		return nil, &RangeError{"size must be at least 1"}
	}
	step := int(math.Min(size, float64(max(1, len(items)))))
	return slices.Collect(slices.Chunk(items, step)), nil
}

func Rotate(items []float64) {
	if len(items) > 0 {
		first := items[0]
		copy(items, items[1:])
		items[len(items)-1] = first
	}
}

func Initials(name *string) *string {
	if name == nil {
		return nil
	}
	var out strings.Builder
	for _, word := range strings.Split(*name, " ") {
		for _, c := range word {
			out.WriteRune(c)
			break
		}
	}
	initials := out.String()
	return &initials
}

func DigitSum(n int64) int64 {
	var sum int64
	for _, c := range strconv.FormatInt(n, 10) {
		if c != '-' {
			sum += int64(c - '0')
		}
	}
	return sum
}
