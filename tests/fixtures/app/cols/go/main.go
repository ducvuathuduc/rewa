// A right port in Go. It passes bytes that are no text on as they are.
package main

import (
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"
)

// Like toUpperCase in JavaScript: ß becomes SS, which strings.ToUpper does not do.
func jsUpper(text string) string {
	return strings.ReplaceAll(strings.ToUpper(text), "ß", "SS")
}

func fail(why string, code int) {
	fmt.Fprintln(os.Stderr, "cols: "+why)
	os.Exit(code)
}

func main() {
	prefix := os.Getenv("COLS_PREFIX")
	args := os.Args[1:]
	var files []string
	width, sep, upper, out := 6, " ", false, ""
	hasOut := false
	for i := 0; i < len(args); i++ {
		name, value, joined := args[i], "", false
		if at := strings.Index(name, "="); strings.HasPrefix(name, "--") && at > 0 {
			name, value, joined = name[:at], name[at+1:], true
		}
		take := func() string {
			if joined {
				return value
			}
			i++
			if i == len(args) {
				fail(name+" needs a value", 2)
			}
			return args[i]
		}
		switch {
		case name == "--width":
			given := take()
			if !regexp.MustCompile(`^[0-9]+$`).MatchString(given) {
				fail(given+" is no width", 2)
			}
			width, _ = strconv.Atoi(given)
		case name == "--sep":
			sep = take()
		case name == "--out":
			out, hasOut = take(), true
		case name == "--upper":
			upper = true
		case strings.HasPrefix(name, "--"):
			fail("unknown option "+name, 2)
		default:
			files = append(files, name)
		}
	}
	var data []byte
	var err error
	if len(files) > 0 {
		data, err = os.ReadFile(files[0])
	} else {
		data, err = io.ReadAll(os.Stdin)
	}
	if err != nil {
		// The words of the system are Go's own ones.
		fail("cannot read "+files[0], 1)
	}
	lines := strings.Split(string(data), "\n")
	if lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
	}
	var said strings.Builder
	for _, line := range lines {
		words := strings.Split(line, sep)
		if len(words) == 0 {
			words = []string{""}
		}
		for i, word := range words {
			if i > 0 {
				said.WriteString("|")
			}
			said.WriteString(word)
			if n := len(utf16.Encode([]rune(word))); n < width {
				said.WriteString(strings.Repeat(" ", width-n))
			}
		}
		said.WriteString("\n")
	}
	text := said.String()
	if upper {
		text = jsUpper(text)
	}
	text = prefix + text
	if hasOut {
		err = os.WriteFile(out, []byte(text), 0o644)
	} else {
		_, err = os.Stdout.WriteString(text)
	}
	if err != nil {
		fail("cannot write "+out, 1)
	}
}
