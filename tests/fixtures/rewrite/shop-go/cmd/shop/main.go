package main

import (
	"fmt"
	"os"

	"shop/report"
)

func main() {
	args := os.Args[1:]
	symbol := "$"
	if len(args) > 0 {
		symbol, args = args[0], args[1:]
	}
	text, err := report.Report(args, symbol)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(text)
}
