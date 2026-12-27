// Package report prints a cart.
package report

import (
	"strings"
	"unicode/utf16"

	"shop/cart"
	"shop/money"
	"shop/names"
)

// Report prints one row for each line of the cart and one for the total.
func Report(lines []string, symbol string) (string, error) {
	var items []cart.Item
	for _, line := range lines {
		if blank(line) {
			continue
		}
		item, err := cart.ParseItem(line)
		if err != nil {
			return "", err
		}
		items = append(items, item)
	}
	if len(items) == 0 {
		return names.Empty, nil
	}
	row := func(name string, amount float64) string {
		missing := names.Width - len(utf16.Encode([]rune(name)))
		return name + strings.Repeat(" ", max(missing, 0)) + money.Money(amount, symbol)
	}
	var rows []string
	for _, item := range items {
		rows = append(rows, row(item.Name, cart.LineTotal(item)))
	}
	rows = append(rows, row(names.Total, cart.Total(items)))
	return strings.Join(rows, "\n"), nil
}

func blank(line string) bool {
	return strings.Trim(line, "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff") == ""
}
