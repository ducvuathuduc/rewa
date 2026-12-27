// Package money rounds amounts and writes them down.
package money

import (
	"math"
	"math/big"
	"strconv"
	"strings"
)

// Cents rounds to two digits after the point, halves up.
func Cents(amount float64) float64 {
	// Without float64 a computer with an ARM processor joins this product and the subtraction below into one step.
	hundred := float64(amount * 100)
	down := math.Floor(hundred)
	whole := down
	if hundred-down >= 0.5 {
		whole = down + 1
	}
	return math.Copysign(whole, hundred) / 100
}

// Money writes an amount with its currency in front.
func Money(amount float64, symbol string) string {
	sign := ""
	if amount < 0 {
		sign = "-"
	}
	return sign + symbol + twoDigits(math.Abs(Cents(amount)))
}

// twoDigits is toFixed(2): halves of the exact value go up, and from 1e21 on the shortest form is printed.
func twoDigits(value float64) string {
	switch {
	case math.IsNaN(value):
		return "NaN"
	case math.IsInf(value, 0):
		return "Infinity"
	case value >= 1e21:
		return strings.Replace(strconv.FormatFloat(value, 'e', -1, 64), "e+0", "e+", 1)
	}
	return new(big.Rat).SetFloat64(value).FloatString(2)
}
