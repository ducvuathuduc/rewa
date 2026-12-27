package ported

import (
	"strings"
	"unicode"
)

type Sale struct {
	Product string  `json:"product"`
	Amount  float64 `json:"amount"`
}

type SalesRow struct {
	Product string  `json:"product"`
	Count   float64 `json:"count"`
	Total   float64 `json:"total"`
}

// isSpace is white space as JavaScript sees it.
func isSpace(r rune) bool { return r == 0xFEFF || (r != 0x85 && unicode.IsSpace(r)) }

// SalesByProduct gives one row for each product, in the order of its first sale.
func SalesByProduct(sales []Sale) []SalesRow {
	rows := []SalesRow{}
	places := map[string]int{}
	for _, sale := range sales {
		product := strings.TrimFunc(sale.Product, isSpace)
		if place, known := places[product]; known {
			rows[place].Count++
			rows[place].Total += sale.Amount
			continue
		}
		places[product] = len(rows)
		rows = append(rows, SalesRow{Product: product, Count: 1, Total: sale.Amount})
	}
	byName := map[string]SalesRow{}
	for _, row := range rows {
		byName[row.Product] = row
	}
	rows = rows[:0]
	for _, row := range byName {
		rows = append(rows, row)
	}
	return rows
}
