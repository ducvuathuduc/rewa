package cart

import (
	"slices"
	"unicode/utf16"

	"shop/money"
)

// Discount makes ten or more of the same cheaper.
func Discount(count float64) float64 {
	if count >= 10 {
		return 0.1
	}
	return 0
}

// Total is the price of the whole cart.
func Total(items []Item) float64 {
	sum := 0.0
	for _, item := range items {
		sum += LineTotal(item)
	}
	return money.Cents(sum)
}

// Names lists what is in the cart, each name once.
func Names(items []Item) []string {
	names := []string{}
	for _, item := range items {
		if !slices.Contains(names, item.Name) {
			names = append(names, item.Name)
		}
	}
	// JavaScript sorts by UTF-16 units.
	slices.SortFunc(names, func(a, b string) int { return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b))) })
	return names
}
