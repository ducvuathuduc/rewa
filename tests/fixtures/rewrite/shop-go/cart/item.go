// Package cart reads the lines of a cart and adds them up.
package cart

import (
	"errors"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// Item is one line of a cart.
type Item struct {
	Name  string  `json:"name"`
	Price float64 `json:"price"`
	Count float64 `json:"count"`
}

var itemLine = regexp.MustCompile(`^(\w+) (\d+(?:\.\d+)?)(?: x (\d+))?$`)

// trim takes away what JavaScript calls white space.
func trim(text string) string {
	return strings.TrimFunc(text, func(r rune) bool { return r == '\uFEFF' || (unicode.IsSpace(r) && r != '\u0085') })
}

// ParseItem reads `apple 1.5 x 3`. The last two words may be missing.
func ParseItem(line string) (Item, error) {
	m := itemLine.FindStringSubmatch(trim(line))
	if m == nil {
		return Item{}, errors.New("not an item: " + line)
	}
	if m[3] == "" {
		m[3] = "1"
	}
	price, _ := strconv.ParseFloat(m[2], 64)
	count, _ := strconv.ParseFloat(m[3], 64)
	return Item{Name: m[1], Price: price, Count: count}, nil
}

// LineTotal is the price of one line.
func LineTotal(item Item) float64 {
	return float64(item.Price * item.Count * (1 - Discount(item.Count)))
}
