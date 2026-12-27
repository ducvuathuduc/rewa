package ported

import "math"

type OrderLine struct {
	Price    float64  `json:"price"`
	Quantity float64  `json:"quantity"`
	Discount *float64 `json:"discount,omitempty"`
}

// roundHalfUp is Math.round: halves go up.
func roundHalfUp(value float64) float64 {
	floor := math.Floor(value)
	if value-floor >= 0.5 {
		floor++
	}
	return math.Copysign(floor, value)
}

// OrderTotal is what the customer pays, in cents. Each line is rounded, then the tax is added.
func OrderTotal(lines []OrderLine, taxRate *float64) float64 {
	rate := 0.2
	if taxRate != nil {
		rate = *taxRate
	}
	net := 0.0
	for _, line := range lines {
		discount := 0.0
		if line.Discount != nil {
			discount = *line.Discount
		}
		net += roundHalfUp(line.Price * line.Quantity * (1 - discount))
	}
	return net + roundHalfUp(net*rate)
}
