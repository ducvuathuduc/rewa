// Package caseanything is a Go port of the case-anything string case
// conversion library. Behaviour mirrors the TypeScript original.
package caseanything

import (
	"math"
	"strconv"
	"strings"

	"bench.local/g3-case/internal/jsval"
)

// ---------------------------------------------------------------------------
// Unicode normalization (NFC / NFD) matching JavaScript String.normalize.
// ---------------------------------------------------------------------------

func cccOf(r rune) uint8 { return combiningClass[r] }

func decomposeRunes(s string) []rune {
	in := []rune(s)
	out := make([]rune, 0, len(in))
	for _, r := range in {
		if r >= 0xAC00 && r <= 0xD7A3 {
			si := int(r - 0xAC00)
			out = append(out, rune(0x1100+si/588), rune(0x1161+(si%588)/28))
			if t := si % 28; t != 0 {
				out = append(out, rune(0x11A7+t))
			}
			continue
		}
		if d, ok := nfdDecomp[r]; ok {
			for _, dr := range d {
				out = append(out, dr)
			}
			continue
		}
		out = append(out, r)
	}
	return out
}

func canonicalOrder(rs []rune) {
	for i := 0; i < len(rs); {
		if cccOf(rs[i]) == 0 {
			i++
			continue
		}
		j := i + 1
		for j < len(rs) && cccOf(rs[j]) != 0 {
			j++
		}
		// Stable insertion sort by combining class.
		for a := i + 1; a < j; a++ {
			c := rs[a]
			cc := cccOf(c)
			b := a - 1
			for b >= i && cccOf(rs[b]) > cc {
				rs[b+1] = rs[b]
				b--
			}
			rs[b+1] = c
		}
		i = j
	}
}

func composeRunes(a, b rune) (rune, bool) {
	if a >= 0x1100 && a <= 0x1112 && b >= 0x1161 && b <= 0x1175 {
		return rune(0xAC00 + (int(a-0x1100)*21+int(b-0x1161))*28), true
	}
	if a >= 0xAC00 && a <= 0xD7A3 && (a-0xAC00)%28 == 0 && b >= 0x11A8 && b <= 0x11C2 {
		return a + (b - 0x11A7), true
	}
	if c, ok := composePairs[[2]rune{a, b}]; ok {
		return c, true
	}
	return 0, false
}

func nfdString(s string) string {
	rs := decomposeRunes(s)
	canonicalOrder(rs)
	return string(rs)
}

func nfcString(s string) string {
	rs := decomposeRunes(s)
	canonicalOrder(rs)
	if len(rs) == 0 {
		return ""
	}
	out := make([]rune, 0, len(rs))
	starterPos := -1
	var starter rune
	var lastCCC uint8
	for _, ch := range rs {
		cc := cccOf(ch)
		if starterPos >= 0 && (lastCCC == 0 || lastCCC < cc) {
			if comp, ok := composeRunes(starter, ch); ok {
				out[starterPos] = comp
				starter = comp
				continue
			}
		}
		if cc == 0 {
			starterPos = len(out)
			starter = ch
			lastCCC = 0
		} else {
			lastCCC = cc
		}
		out = append(out, ch)
	}
	return string(out)
}

// ---------------------------------------------------------------------------
// JavaScript whitespace, trim and case conversion.
// ---------------------------------------------------------------------------

func isJSSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0x00A0, 0x1680, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF:
		return true
	}
	return r >= 0x2000 && r <= 0x200A
}

func jsTrim(s string) string {
	rs := []rune(s)
	start, end := 0, len(rs)
	for start < end && isJSSpace(rs[start]) {
		start++
	}
	for end > start && isJSSpace(rs[end-1]) {
		end--
	}
	return string(rs[start:end])
}

func inRanges(r rune, ranges [][2]rune) bool {
	lo, hi := 0, len(ranges)-1
	for lo <= hi {
		mid := (lo + hi) / 2
		if r < ranges[mid][0] {
			hi = mid - 1
		} else if r > ranges[mid][1] {
			lo = mid + 1
		} else {
			return true
		}
	}
	return false
}

func jsToUpper(s string) string {
	var b strings.Builder
	for _, r := range s {
		if m, ok := upperMap[r]; ok {
			b.WriteString(m)
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func jsToLower(s string) string {
	rs := []rune(s)
	var b strings.Builder
	for i, r := range rs {
		if r == 0x03A3 {
			preceded := false
			for j := i - 1; j >= 0; j-- {
				c := rs[j]
				if inRanges(c, ignorableRanges) {
					continue
				}
				preceded = inRanges(c, casedRanges)
				break
			}
			if preceded {
				followed := false
				for j := i + 1; j < len(rs); j++ {
					c := rs[j]
					if inRanges(c, ignorableRanges) {
						continue
					}
					followed = inRanges(c, casedRanges)
					break
				}
				if !followed {
					b.WriteRune(0x03C2)
					continue
				}
			}
			b.WriteRune(0x03C3)
			continue
		}
		if m, ok := lowerMap[r]; ok {
			b.WriteString(m)
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// ---------------------------------------------------------------------------
// JS value helpers.
// ---------------------------------------------------------------------------

func jsNumberToString(f float64) string {
	if math.IsNaN(f) {
		return "NaN"
	}
	if math.IsInf(f, 1) {
		return "Infinity"
	}
	if math.IsInf(f, -1) {
		return "-Infinity"
	}
	if f == 0 {
		return "0"
	}
	abs := math.Abs(f)
	if abs >= 1e-6 && abs < 1e21 {
		return strconv.FormatFloat(f, 'f', -1, 64)
	}
	s := strconv.FormatFloat(f, 'e', -1, 64)
	if idx := strings.IndexByte(s, 'e'); idx >= 0 {
		mant, exp := s[:idx], s[idx+1:]
		sign := ""
		if len(exp) > 0 && (exp[0] == '+' || exp[0] == '-') {
			sign = exp[:1]
			exp = exp[1:]
		}
		exp = strings.TrimLeft(exp, "0")
		if exp == "" {
			exp = "0"
		}
		s = mant + "e" + sign + exp
	}
	return s
}

func jsTruthy(v any) bool {
	switch x := v.(type) {
	case nil:
		return false
	case jsval.Undefined:
		return false
	case bool:
		return x
	case string:
		return x != ""
	case float64:
		return x != 0 && !math.IsNaN(x)
	case float32:
		return x != 0 && !math.IsNaN(float64(x))
	case int:
		return x != 0
	case int64:
		return x != 0
	case uint64:
		return x != 0
	case jsval.BigInt:
		t := strings.TrimPrefix(string(x), "-")
		return strings.TrimLeft(t, "0") != ""
	default:
		// arrays, objects and other values are truthy in JS
		return true
	}
}

func jsToString(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case jsval.Undefined:
		return "undefined"
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	case float64:
		return jsNumberToString(x)
	case float32:
		return jsNumberToString(float64(x))
	case int:
		return strconv.FormatInt(int64(x), 10)
	case int64:
		return strconv.FormatInt(x, 10)
	case uint64:
		return strconv.FormatUint(x, 10)
	case jsval.BigInt:
		return string(x)
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			if e == nil || jsval.IsUndefined(e) {
				parts[i] = ""
			} else {
				parts[i] = jsToString(e)
			}
		}
		return strings.Join(parts, ",")
	case []string:
		return strings.Join(x, ",")
	default:
		return "[object Object]"
	}
}

func keepJoinString(v any) string {
	switch x := v.(type) {
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			if e == nil || jsval.IsUndefined(e) {
				parts[i] = ""
			} else {
				parts[i] = jsToString(e)
			}
		}
		return strings.Join(parts, ",")
	case []string:
		return strings.Join(x, ",")
	default:
		panic(jsval.NewTypeError("keep.join is not a function"))
	}
}

// ---------------------------------------------------------------------------
// Character class regex emulation for keep option filtering.
// ---------------------------------------------------------------------------

type classAtom struct {
	single bool
	r      rune
	mask   uint8
}

const (
	maskDigit    uint8 = 1 << iota // \d
	maskNotDigit                   // \D
	maskSpace                      // \s
	maskNotSpace                   // \S
	maskWord                       // \w
	maskNotWord                    // \W
)

func isASCIIDigit(r rune) bool { return r >= '0' && r <= '9' }
func isASCIIWord(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '_'
}
func isHexDigit(r rune) bool {
	return (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F')
}
func hexVal(r rune) rune {
	switch {
	case r >= '0' && r <= '9':
		return r - '0'
	case r >= 'a' && r <= 'f':
		return r - 'a' + 10
	default:
		return r - 'A' + 10
	}
}

type classSet struct {
	ranges [][2]rune
	mask   uint8
}

func (cs *classSet) addRange(a, b rune) {
	cs.ranges = append(cs.ranges, [2]rune{a, b})
}

func (cs *classSet) addAtom(a classAtom) {
	if a.single {
		cs.addRange(a.r, a.r)
	} else {
		cs.mask |= a.mask
	}
}

func (cs *classSet) contains(r rune) bool {
	for _, rg := range cs.ranges {
		if r >= rg[0] && r <= rg[1] {
			return true
		}
	}
	if cs.mask&maskDigit != 0 && isASCIIDigit(r) {
		return true
	}
	if cs.mask&maskNotDigit != 0 && !isASCIIDigit(r) {
		return true
	}
	if cs.mask&maskSpace != 0 && isJSSpace(r) {
		return true
	}
	if cs.mask&maskNotSpace != 0 && !isJSSpace(r) {
		return true
	}
	if cs.mask&maskWord != 0 && isASCIIWord(r) {
		return true
	}
	if cs.mask&maskNotWord != 0 && !isASCIIWord(r) {
		return true
	}
	return false
}

func syntaxErr(pattern, reason string) *jsval.JSError {
	return jsval.NewSyntaxError("Invalid regular expression: /" + pattern + "/g: " + reason)
}

func parseClassAtom(rs []rune, i int, pattern string) (classAtom, int, *jsval.JSError) {
	if rs[i] != '\\' {
		return classAtom{single: true, r: rs[i]}, i + 1, nil
	}
	j := i + 1
	if j >= len(rs) {
		return classAtom{}, j, syntaxErr(pattern, "Unterminated character class")
	}
	e := rs[j]
	switch e {
	case 'b':
		return classAtom{single: true, r: 0x08}, j + 1, nil
	case 'f':
		return classAtom{single: true, r: 0x0C}, j + 1, nil
	case 'n':
		return classAtom{single: true, r: 0x0A}, j + 1, nil
	case 'r':
		return classAtom{single: true, r: 0x0D}, j + 1, nil
	case 't':
		return classAtom{single: true, r: 0x09}, j + 1, nil
	case 'v':
		return classAtom{single: true, r: 0x0B}, j + 1, nil
	case '0':
		// Legacy NUL escape (octal forms beyond \0 are not needed here).
		return classAtom{single: true, r: 0}, j + 1, nil
	case 'd':
		return classAtom{mask: maskDigit}, j + 1, nil
	case 'D':
		return classAtom{mask: maskNotDigit}, j + 1, nil
	case 's':
		return classAtom{mask: maskSpace}, j + 1, nil
	case 'S':
		return classAtom{mask: maskNotSpace}, j + 1, nil
	case 'w':
		return classAtom{mask: maskWord}, j + 1, nil
	case 'W':
		return classAtom{mask: maskNotWord}, j + 1, nil
	case 'x':
		if j+2 < len(rs) && isHexDigit(rs[j+1]) && isHexDigit(rs[j+2]) {
			r := hexVal(rs[j+1])<<4 | hexVal(rs[j+2])
			return classAtom{single: true, r: r}, j + 3, nil
		}
		return classAtom{single: true, r: 'x'}, j + 1, nil
	case 'u':
		if j+4 < len(rs) && isHexDigit(rs[j+1]) && isHexDigit(rs[j+2]) && isHexDigit(rs[j+3]) && isHexDigit(rs[j+4]) {
			r := hexVal(rs[j+1])<<12 | hexVal(rs[j+2])<<8 | hexVal(rs[j+3])<<4 | hexVal(rs[j+4])
			return classAtom{single: true, r: r}, j + 5, nil
		}
		return classAtom{single: true, r: 'u'}, j + 1, nil
	case 'c':
		if j+1 < len(rs) && ((rs[j+1] >= 'a' && rs[j+1] <= 'z') || (rs[j+1] >= 'A' && rs[j+1] <= 'Z')) {
			return classAtom{single: true, r: rs[j+1] % 32}, j + 2, nil
		}
		return classAtom{single: true, r: '\\'}, j + 1, nil
	default:
		return classAtom{single: true, r: e}, j + 1, nil
	}
}

type simpleAtom struct {
	wildcard bool
	match    func(rune) bool
}

type compiledPattern struct {
	atoms []simpleAtom
}

// compileNegatedClass compiles a JS non-unicode regex pattern of the form
// "[^" + content + "]" (with optional trailing pattern characters if content
// contained an unescaped closing bracket).
func compileNegatedClass(content string) (*compiledPattern, *jsval.JSError) {
	pattern := "[^" + content + "]"
	rs := []rune(pattern)
	if len(rs) < 3 || rs[0] != '[' || rs[1] != '^' {
		return nil, syntaxErr(pattern, "Invalid regular expression")
	}
	i := 2
	var set classSet
	closed := false
	for i < len(rs) {
		if rs[i] == ']' {
			i++
			closed = true
			break
		}
		atom, ni, err := parseClassAtom(rs, i, pattern)
		if err != nil {
			return nil, err
		}
		i = ni
		if atom.single && i < len(rs) && rs[i] == '-' && i+1 < len(rs) && rs[i+1] != ']' {
			atom2, ni2, err2 := parseClassAtom(rs, i+1, pattern)
			if err2 != nil {
				return nil, err2
			}
			if atom2.single {
				if atom2.r < atom.r {
					return nil, syntaxErr(pattern, "Range out of order in character class")
				}
				set.addRange(atom.r, atom2.r)
				i = ni2
				continue
			}
		}
		set.addAtom(atom)
	}
	if !closed {
		return nil, syntaxErr(pattern, "Unterminated character class")
	}
	negated := set
	atoms := []simpleAtom{{match: func(r rune) bool { return !negated.contains(r) }}}
	// Optional trailing pattern characters after an early closing bracket.
	for i < len(rs) {
		ch := rs[i]
		if ch == '\\' || ch == '[' {
			if ch == '\\' {
				a, ni, err := parseClassAtom(rs, i, pattern)
				if err != nil {
					return nil, err
				}
				if a.single {
					rr := a.r
					atoms = append(atoms, simpleAtom{match: func(r rune) bool { return r == rr }})
				} else {
					mask := a.mask
					atoms = append(atoms, simpleAtom{match: func(r rune) bool {
						return (&classSet{mask: mask}).contains(r)
					}})
				}
				i = ni
				continue
			}
			// A second character class: parse it conservatively.
			// Find its closing bracket and compile recursively.
			j := i + 1
			if j < len(rs) && rs[j] == '^' {
				j++
			}
			if j < len(rs) && rs[j] == ']' {
				j++
			}
			for j < len(rs) && rs[j] != ']' {
				if rs[j] == '\\' && j+1 < len(rs) {
					j += 2
				} else {
					j++
				}
			}
			if j >= len(rs) {
				return nil, syntaxErr(pattern, "Unterminated character class")
			}
			inner := string(rs[i+1 : j])
			neg2 := false
			if strings.HasPrefix(inner, "^") {
				neg2 = true
				inner = inner[1:]
			}
			sub, err := compileNegatedClass(inner)
			if err != nil {
				return nil, err
			}
			var subMatch func(rune) bool
			if neg2 {
				// compileNegatedClass returns a negated inner set; the inner set
				// itself is its complement.
				m := sub.atoms[0].match
				subMatch = func(r rune) bool { return !m(r) }
			} else {
				// Build positive inner membership.
				m := sub.atoms[0].match
				subMatch = func(r rune) bool { return !m(r) }
			}
			atoms = append(atoms, simpleAtom{match: subMatch})
			i = j + 1
			continue
		}
		if ch == '.' {
			atoms = append(atoms, simpleAtom{match: func(r rune) bool {
				return r != '\n' && r != '\r' && r != 0x2028 && r != 0x2029
			}})
			i++
			continue
		}
		rr := ch
		atoms = append(atoms, simpleAtom{match: func(r rune) bool { return r == rr }})
		i++
	}
	return &compiledPattern{atoms: atoms}, nil
}

func replaceMatches(s string, cp *compiledPattern) string {
	rs := []rune(s)
	var b strings.Builder
	n := len(rs)
	l := len(cp.atoms)
	for i := 0; i < n; {
		if i+l <= n {
			ok := true
			for k := 0; k < l; k++ {
				if !cp.atoms[k].match(rs[i+k]) {
					ok = false
					break
				}
			}
			if ok {
				i += l
				continue
			}
		}
		b.WriteRune(rs[i])
		i++
	}
	return b.String()
}

// ---------------------------------------------------------------------------
// magicSplit regex emulation.
// ---------------------------------------------------------------------------

type span struct{ start, end int }

func isMagicLower(r rune) bool {
	return (r >= 'a' && r <= 'z') || (r >= 0xE0 && r <= 0xF6) ||
		(r >= 0xF8 && r <= 0xFF) || (r >= 0x0430 && r <= 0x044F)
}

func isMagicUpper(r rune) bool {
	return (r >= 'A' && r <= 'Z') || (r >= 0xC0 && r <= 0xD6) ||
		(r >= 0xD8 && r <= 0xDF) || (r >= 0x0410 && r <= 0x042F)
}

func isMagicDigit(r rune) bool { return r >= '0' && r <= '9' }

func magicMatches(rs []rune) []span {
	var res []span
	n := len(rs)
	for i := 0; i < n; {
		if i == 0 && isMagicLower(rs[i]) {
			j := i + 1
			for j < n && isMagicLower(rs[j]) {
				j++
			}
			res = append(res, span{i, j})
			i = j
			continue
		}
		if isMagicUpper(rs[i]) && i+1 < n && isMagicLower(rs[i+1]) {
			j := i + 2
			for j < n && isMagicLower(rs[j]) {
				j++
			}
			res = append(res, span{i, j})
			i = j
			continue
		}
		if isMagicLower(rs[i]) {
			j := i + 1
			for j < n && isMagicLower(rs[j]) {
				j++
			}
			res = append(res, span{i, j})
			i = j
			continue
		}
		if isMagicDigit(rs[i]) {
			j := i + 1
			for j < n && isMagicDigit(rs[j]) {
				j++
			}
			res = append(res, span{i, j})
			i = j
			continue
		}
		if isMagicUpper(rs[i]) {
			j := i + 1
			for j < n && isMagicUpper(rs[j]) {
				j++
			}
			end := j
			if j < n && isMagicLower(rs[j]) && j-i >= 2 {
				end = j - 1
			}
			if end > i {
				res = append(res, span{i, end})
				i = end
				continue
			}
		}
		i++
	}
	return res
}

func spaceMatches(rs []rune) []span {
	var res []span
	n := len(rs)
	for i := 0; i < n; {
		if !isJSSpace(rs[i]) {
			j := i + 1
			for j < n && !isJSSpace(rs[j]) {
				j++
			}
			res = append(res, span{i, j})
			i = j
		} else {
			i++
		}
	}
	return res
}

func getPartsAndIndexes(rs []rune, matches []span) ([]string, []string) {
	var parts, prefixes []string
	lastEnd := 0
	for _, m := range matches {
		parts = append(parts, string(rs[m.start:m.end]))
		prefixes = append(prefixes, jsTrim(string(rs[lastEnd:m.start])))
		lastEnd = m.end
	}
	tail := jsTrim(string(rs[lastEnd:]))
	if tail != "" {
		parts = append(parts, "")
		prefixes = append(prefixes, tail)
	}
	return parts, prefixes
}

// ---------------------------------------------------------------------------
// Options and splitAndPrefix.
// ---------------------------------------------------------------------------

type config struct {
	strip      bool
	keep       any
	keepTruthy bool
	prefix     any
}

func readConfig(options *map[string]any, defaultKeepSpecial bool, overridePrefix *string) config {
	cfg := config{prefix: ""}
	if options == nil {
		cfg.strip = !defaultKeepSpecial
		cfg.keepTruthy = false
		if overridePrefix != nil {
			cfg.prefix = *overridePrefix
		}
		return cfg
	}
	mm := *options
	if mm != nil {
		if raw, ok := mm["keepSpecialCharacters"]; ok && !jsval.IsUndefined(raw) {
			if b, isBool := raw.(bool); isBool && !b {
				cfg.strip = true
			}
		} else {
			cfg.strip = true
		}
		if raw, ok := mm["keep"]; ok {
			cfg.keep = raw
			cfg.keepTruthy = jsTruthy(raw)
		}
		if raw, ok := mm["prefix"]; ok && !jsval.IsUndefined(raw) {
			cfg.prefix = raw
		}
	} else {
		cfg.strip = true
	}
	if overridePrefix != nil {
		cfg.prefix = *overridePrefix
	}
	return cfg
}

func prefixMatchesWS(v any) bool {
	if s, ok := v.(string); ok {
		for _, r := range s {
			if isJSSpace(r) {
				return true
			}
		}
		return false
	}
	if v == nil {
		panic(jsval.NewTypeError("Cannot read properties of null (reading 'match')"))
	}
	if jsval.IsUndefined(v) {
		panic(jsval.NewTypeError("Cannot read properties of undefined (reading 'match')"))
	}
	panic(jsval.NewTypeError("prefix.match is not a function"))
}

func jsPrefixOr(prefixVal any, foundPrefix string) string {
	if foundPrefix != "" {
		return foundPrefix
	}
	return jsToString(prefixVal)
}

func splitAndPrefix(str string, cfg config) []string {
	normal := nfcString(jsTrim(str))
	rs := []rune(normal)
	hasSpaces := strings.ContainsRune(normal, ' ')
	var matches []span
	if hasSpaces {
		matches = spaceMatches(rs)
	} else {
		matches = magicMatches(rs)
	}
	parts, prefixes := getPartsAndIndexes(rs, matches)
	words := make([]string, 0, len(parts))
	for i := range parts {
		foundPrefix := prefixes[i]
		part := parts[i]
		if cfg.strip {
			if cfg.keepTruthy {
				joined := keepJoinString(cfg.keep)
				matcher, err := compileNegatedClass("a-zA-ZØßø0-9" + joined)
				if err != nil {
					panic(err)
				}
				part = replaceMatches(nfdString(part), matcher)
			} else {
				part = nfdString(part)
				part = stripToAllowed(part)
				foundPrefix = ""
			}
		}
		if cfg.keepTruthy && foundPrefix != "" {
			joined := keepJoinString(cfg.keep)
			matcher, err := compileNegatedClass(joined)
			if err != nil {
				panic(err)
			}
			foundPrefix = replaceMatches(foundPrefix, matcher)
		}
		var word string
		if i == 0 {
			word = foundPrefix + part
		} else if foundPrefix == "" && part == "" {
			word = ""
		} else if !hasSpaces {
			word = jsPrefixOr(cfg.prefix, foundPrefix) + part
		} else if foundPrefix == "" && prefixMatchesWS(cfg.prefix) {
			word = " " + part
		} else {
			word = jsPrefixOr(cfg.prefix, foundPrefix) + part
		}
		if word != "" {
			words = append(words, word)
		}
	}
	return words
}

func stripToAllowed(s string) string {
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') ||
			r == 0x00D8 || r == 0x00DF || r == 0x00F8 {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func capitaliseWord(s string) string {
	rs := []rune(s)
	if len(rs) == 0 {
		return ""
	}
	idx := 0
	matches := magicMatches(rs)
	if len(matches) > 0 {
		idx = matches[0].start
	} else if rs[0] > 0xFFFF {
		// The original slices UTF-16 code units here: with no magic match the
		// first unit is a lone high surrogate, which has no case mapping.
		return string(rs[0]) + jsToLower(string(rs[1:]))
	}
	if idx >= len(rs) {
		return ""
	}
	return jsToUpper(string(rs[:idx+1])) + jsToLower(string(rs[idx+1:]))
}

func firstCharMatchesMagic(s string) bool {
	rs := []rune(s)
	if len(rs) == 0 {
		return false
	}
	r := rs[0]
	if r > 0xFFFF {
		return false
	}
	return isMagicLower(r) || isMagicUpper(r) || isMagicDigit(r)
}

// ---------------------------------------------------------------------------
// Public API.
// ---------------------------------------------------------------------------

func strPtr(s string) *string { return &s }

func optionList(options []any, defaultKeepSpecial bool) *map[string]any {
	if len(options) == 0 {
		return nil
	}
	v := options[0]
	if jsval.IsUndefined(v) {
		return nil
	}
	switch x := v.(type) {
	case map[string]any:
		return &x
	case *map[string]any:
		return x
	}
	if defaultKeepSpecial {
		empty := map[string]any{}
		return &empty
	}
	return nil
}

func splitPublic(str string, options []any, defaultKeepSpecial bool, overridePrefix *string) []string {
	cfg := readConfig(optionList(options, defaultKeepSpecial), defaultKeepSpecial, overridePrefix)
	return splitAndPrefix(str, cfg)
}

func CamelCase(str string, options ...any) string {
	words := splitPublic(str, options, false, nil)
	var b strings.Builder
	for i, w := range words {
		if i == 0 || !firstCharMatchesMagic(w) {
			b.WriteString(jsToLower(w))
		} else {
			b.WriteString(capitaliseWord(w))
		}
	}
	return b.String()
}

func PascalCase(str string, options ...any) string {
	words := splitPublic(str, options, false, nil)
	var b strings.Builder
	for _, w := range words {
		b.WriteString(capitaliseWord(w))
	}
	return b.String()
}

func UpperCamelCase(str string, options ...any) string {
	return PascalCase(str, options...)
}

func KebabCase(str string, options ...any) string {
	words := splitPublic(str, options, false, strPtr("-"))
	return jsToLower(strings.Join(words, ""))
}

func SnakeCase(str string, options ...any) string {
	words := splitPublic(str, options, false, strPtr("_"))
	return jsToLower(strings.Join(words, ""))
}

func ConstantCase(str string, options ...any) string {
	words := splitPublic(str, options, false, strPtr("_"))
	return jsToUpper(strings.Join(words, ""))
}

func TrainCase(str string, options ...any) string {
	words := splitPublic(str, options, false, strPtr("-"))
	var b strings.Builder
	for _, w := range words {
		b.WriteString(capitaliseWord(w))
	}
	return b.String()
}

func AdaCase(str string, options ...any) string {
	words := splitPublic(str, options, false, strPtr("_"))
	var b strings.Builder
	for _, w := range words {
		b.WriteString(capitaliseWord(w))
	}
	return b.String()
}

func CobolCase(str string, options ...any) string {
	words := splitPublic(str, options, false, strPtr("-"))
	return jsToUpper(strings.Join(words, ""))
}

func DotNotation(str string, options ...any) string {
	words := splitPublic(str, options, false, strPtr("."))
	return strings.Join(words, "")
}

func PathCase(str string, options ...any) string {
	words := splitPublic(str, options, true, nil)
	var b strings.Builder
	for i, w := range words {
		prefix := "/"
		if i == 0 || strings.HasPrefix(w, "/") {
			prefix = ""
		}
		b.WriteString(prefix)
		b.WriteString(w)
	}
	return b.String()
}

func SpaceCase(str string, options ...any) string {
	words := splitPublic(str, options, true, strPtr(" "))
	return strings.Join(words, "")
}

func CapitalCase(str string, options ...any) string {
	words := splitPublic(str, options, true, strPtr(" "))
	var b strings.Builder
	for _, w := range words {
		b.WriteString(capitaliseWord(w))
	}
	return b.String()
}

func LowerCase(str string, options ...any) string {
	words := splitPublic(str, options, true, strPtr(" "))
	return jsToLower(strings.Join(words, ""))
}

func UpperCase(str string, options ...any) string {
	words := splitPublic(str, options, true, strPtr(" "))
	return jsToUpper(strings.Join(words, ""))
}
